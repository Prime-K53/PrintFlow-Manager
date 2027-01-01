/**
 * PrintFlow Manager — Scheduled Renewal Invoicing Engine
 *
 * Generates advance renewal invoices a configurable number of days before the
 * current subscription period ends (`SUBSCRIPTION_RENEWAL_LEAD_DAYS`, default 7),
 * evaluated using `Africa/Blantyre` calendar day boundaries:
 *   - Prices strictly through `resolveEffectivePrice` for the upcoming period.
 *   - Safe under repeated or concurrent execution via row locking + partial
 *     unique index `uq_sub_invoice_one_renewal_per_period`.
 *   - Catches up cleanly after downtime when `current_period_end` has passed.
 *   - Skips cancelled subscriptions, already-paid/prepaid periods, trials,
 *     suspended subscriptions, and pending payment states.
 *   - Respects pending downgrades scheduled to take effect at renewal.
 *   - Flags custom-priced / quote-only (Diamond), unpriced, ineligible downgrade,
 *     or incomplete-seller-profile renewals in `subscription_renewal_flags` for
 *     platform admin review instead of guessing an amount.
 */
import crypto from 'node:crypto';
import type { ServerDatabase } from '../db.ts';
import { AccountingError } from './accountingEngine.ts';
import {
  BILLING_TIMEZONE,
  diffCalendarDaysInZone,
  enqueueSubscriptionNotification,
  getRenewalLeadDays,
  getZonedDateKey,
} from './subscriptionNotificationService.ts';
import { resolveEffectivePrice, syncEffectivePriceVersions } from './subscriptionPricingService.ts';
import { SUBSCRIPTION_INVOICE_DUE_DAYS } from './platformSellerProfileService.ts';
import {
  addCalendarMonths,
  createSubscriptionInvoice,
  deriveEffectiveSubscriptionStatus,
  formatMoneyCents,
  getPlanById,
  parseMoneyCents,
  writeSubscriptionAuditEvent,
  type BillingCycle,
  type Queryable,
} from './subscriptionService.ts';
import { SEAT_PRICE_ITEM_KEY } from './subscriptionSeatsService.ts';
import { resolveAddonsForRenewal } from './subscriptionAddonService.ts';

export type RenewalFlagReason =
  | 'quote_only_plan'
  | 'custom_billing_cycle'
  | 'unpriced_plan'
  | 'unpriced_seats'
  | 'seller_profile_incomplete'
  | 'downgrade_ineligible'
  | 'addon_unpriced'
  | 'addon_ineligible_on_plan'
  | 'addon_included_in_plan';

export interface RenewalFlagRecord {
  id: number;
  companyId: number;
  companyName?: string | null;
  subscriptionId: number;
  planId: number | null;
  planDisplayName?: string | null;
  billingCycle: string;
  targetPeriodStart: string;
  targetPeriodEnd: string;
  flagReason: RenewalFlagReason;
  details: Record<string, unknown>;
  status: 'open' | 'resolved' | 'dismissed';
  createdAt: string;
  updatedAt: string;
  resolvedBy: number | null;
  resolvedAt: string | null;
  resolutionNotes: string | null;
}

export interface ScheduledRenewalResult {
  companyId: number;
  action:
    | 'created'
    | 'flagged'
    | 'skipped_no_subscription'
    | 'skipped_cancelled'
    | 'skipped_status'
    | 'skipped_no_period_end'
    | 'skipped_not_due'
    | 'skipped_prepaid_future'
    | 'skipped_already_invoiced';
  invoiceId?: number;
  invoiceNumber?: string;
  flagId?: number;
  flagReason?: RenewalFlagReason;
  targetPeriodStart?: string;
  targetPeriodEnd?: string;
  daysUntilEnd?: number;
  amount?: string;
}

export interface ScheduledRenewalBatchResult {
  evaluated: number;
  created: number;
  flagged: number;
  skipped: number;
  errors: Array<{ companyId: number; error: string }>;
  results: ScheduledRenewalResult[];
}

export function computeRenewalPeriodBounds(
  currentPeriodEnd: Date,
  billingCycle: 'monthly' | 'annual'
): { periodStart: Date; periodEnd: Date } {
  const periodStart = new Date(currentPeriodEnd.getTime());
  const months = billingCycle === 'annual' ? 12 : 1;
  const periodEnd = addCalendarMonths(periodStart, months);
  return { periodStart, periodEnd };
}

function isRenewalUniqueViolation(err: unknown): boolean {
  const pgErr = err as { code?: string; constraint?: string } | null;
  return (
    pgErr?.code === '23505' &&
    String(pgErr.constraint || '').toLowerCase() === 'uq_sub_invoice_one_renewal_per_period'
  );
}

async function upsertRenewalFlag(
  tx: Queryable,
  params: {
    companyId: number;
    subscriptionId: number;
    planId: number | null;
    billingCycle: string;
    targetPeriodStart: Date;
    targetPeriodEnd: Date;
    flagReason: RenewalFlagReason;
    details: Record<string, unknown>;
    now: Date;
  }
): Promise<{ id: number; newlyCreated: boolean }> {
  const res = await tx.query<{ id: number; xmax: string }>(
    `INSERT INTO public.subscription_renewal_flags (
       company_id, subscription_id, plan_id, billing_cycle,
       target_period_start, target_period_end, flag_reason, details,
       status, created_at, updated_at
     ) VALUES (
       $1, $2, $3, $4,
       $5::timestamptz, $6::timestamptz, $7, $8::jsonb,
       'open', $9::timestamptz, $9::timestamptz
     )
     ON CONFLICT (subscription_id, target_period_start, target_period_end, flag_reason)
     DO UPDATE SET
       details = EXCLUDED.details,
       updated_at = EXCLUDED.updated_at
     RETURNING id, xmax::text AS xmax`,
    [
      params.companyId,
      params.subscriptionId,
      params.planId,
      params.billingCycle,
      params.targetPeriodStart.toISOString(),
      params.targetPeriodEnd.toISOString(),
      params.flagReason,
      JSON.stringify(params.details),
      params.now.toISOString(),
    ]
  );
  const row = res.rows[0];
  const newlyCreated = row.xmax === '0';
  if (newlyCreated) {
    await writeSubscriptionAuditEvent(tx, {
      companyId: params.companyId,
      actorUserId: null,
      actorUsername: 'system',
      actorScope: 'system',
      eventType: 'RENEWAL_ADMIN_REVIEW_FLAGGED',
      entityType: 'subscription_renewal_flags',
      entityId: Number(row.id),
      newState: {
        subscriptionId: params.subscriptionId,
        planId: params.planId,
        billingCycle: params.billingCycle,
        flagReason: params.flagReason,
        targetPeriodStart: params.targetPeriodStart.toISOString(),
        targetPeriodEnd: params.targetPeriodEnd.toISOString(),
        details: params.details,
      },
    });
  }
  return { id: Number(row.id), newlyCreated };
}

/**
 * Evaluates a single company's subscription inside the caller's transaction
 * (must run under system DB context because it reads system-only price versions
 * and writes `subscription_renewal_flags` + `subscription_invoices`).
 */
export async function runScheduledRenewalInvoicingForCompany(
  tx: Queryable,
  companyId: number,
  options: { now?: Date; leadDays?: number } = {}
): Promise<ScheduledRenewalResult> {
  const now = options.now ?? new Date();
  const leadDays = options.leadDays ?? getRenewalLeadDays();

  // Lock subscription row to serialize concurrent renewal runs for this tenant.
  const locked = await tx.query<any>(
    `SELECT * FROM subscriptions WHERE company_id = $1 FOR UPDATE`,
    [companyId]
  );
  if (locked.rows.length === 0) {
    return { companyId, action: 'skipped_no_subscription' };
  }
  const sub = locked.rows[0];
  const subId = Number(sub.id);

  // Skip cancelled or scheduled-to-cancel subscriptions immediately.
  if (sub.status === 'cancelled' || Boolean(sub.cancel_at_period_end)) {
    return { companyId, action: 'skipped_cancelled' };
  }

  const effective = deriveEffectiveSubscriptionStatus(
    {
      status: sub.status,
      trialEndsAt: sub.trial_ends_at ? new Date(sub.trial_ends_at).toISOString() : null,
      currentPeriodEnd: sub.current_period_end ? new Date(sub.current_period_end).toISOString() : null,
      graceEndsAt: sub.grace_ends_at ? new Date(sub.grace_ends_at).toISOString() : null,
      cancelAtPeriodEnd: Boolean(sub.cancel_at_period_end),
    },
    now
  );

  // Only renew active subscriptions, or catch up after downtime for grace/read_only that lapsed without cancellation.
  if (effective.status === 'cancelled') {
    return { companyId, action: 'skipped_cancelled' };
  }
  if (!['active', 'grace', 'read_only'].includes(effective.status)) {
    return { companyId, action: 'skipped_status' };
  }

  if (!sub.current_period_end) {
    return { companyId, action: 'skipped_no_period_end' };
  }
  const currentPeriodStart = sub.current_period_start ? new Date(sub.current_period_start) : null;
  const currentPeriodEnd = new Date(sub.current_period_end);
  if (Number.isNaN(currentPeriodEnd.getTime())) {
    return { companyId, action: 'skipped_no_period_end' };
  }

  // Skip prepaid future periods (already paid beyond current moment).
  if (
    currentPeriodStart &&
    !Number.isNaN(currentPeriodStart.getTime()) &&
    currentPeriodStart.getTime() > now.getTime() &&
    currentPeriodEnd.getTime() > currentPeriodStart.getTime()
  ) {
    return { companyId, action: 'skipped_prepaid_future' };
  }

  const daysUntilEnd = diffCalendarDaysInZone(currentPeriodEnd, now, BILLING_TIMEZONE);
  if (daysUntilEnd > leadDays) {
    return { companyId, action: 'skipped_not_due', daysUntilEnd };
  }

  // Determine target plan & billing cycle, honoring any pending downgrade effective at/before period end.
  let targetPlanId = Number(sub.plan_id);
  let targetCycle = String(sub.billing_cycle || 'monthly') as BillingCycle;
  let honoringPendingDowngrade = false;
  if (sub.pending_plan_id) {
    const effAt = sub.pending_change_effective_at ? new Date(sub.pending_change_effective_at) : null;
    if (!effAt || Number.isNaN(effAt.getTime()) || effAt.getTime() <= currentPeriodEnd.getTime()) {
      targetPlanId = Number(sub.pending_plan_id);
      targetCycle = String(sub.pending_billing_cycle || sub.billing_cycle || 'monthly') as BillingCycle;
      honoringPendingDowngrade = true;
    }
  }

  const targetPlan = await getPlanById(tx, targetPlanId);
  const boundsCycle: 'monthly' | 'annual' = targetCycle === 'annual' ? 'annual' : 'monthly';
  const { periodStart: targetPeriodStart, periodEnd: targetPeriodEnd } = computeRenewalPeriodBounds(
    currentPeriodEnd,
    boundsCycle
  );

  // Check if this target period is already covered by a non-void/non-cancelled renewal invoice.
  const existingInv = await tx.query<{ id: number; status: string }>(
    `SELECT id, status
       FROM subscription_invoices
      WHERE company_id = $1
        AND subscription_id = $2
        AND invoice_type = 'renewal'
        AND status NOT IN ('void', 'cancelled')
        AND (
          (renewal_period_start = $3::timestamptz AND renewal_period_end = $4::timestamptz)
          OR (renewal_period_end IS NOT NULL AND renewal_period_end >= $4::timestamptz AND status = 'paid')
        )
      ORDER BY id DESC
      LIMIT 1`,
    [companyId, subId, targetPeriodStart.toISOString(), targetPeriodEnd.toISOString()]
  );
  if (existingInv.rows.length > 0) {
    return {
      companyId,
      action: 'skipped_already_invoiced',
      invoiceId: Number(existingInv.rows[0].id),
      targetPeriodStart: targetPeriodStart.toISOString(),
      targetPeriodEnd: targetPeriodEnd.toISOString(),
      daysUntilEnd,
    };
  }

  // Flag missing/inactive pending downgrade target for admin instead of silently billing the wrong plan.
  if (!targetPlan || !targetPlan.isActive) {
    const flag = await upsertRenewalFlag(tx, {
      companyId,
      subscriptionId: subId,
      planId: targetPlan?.id ?? targetPlanId,
      billingCycle: targetCycle,
      targetPeriodStart,
      targetPeriodEnd,
      flagReason: 'downgrade_ineligible',
      details: {
        honoringPendingDowngrade,
        planActive: Boolean(targetPlan?.isActive),
        currentPlanId: Number(sub.plan_id),
      },
      now,
    });
    return {
      companyId,
      action: 'flagged',
      flagId: flag.id,
      flagReason: 'downgrade_ineligible',
      targetPeriodStart: targetPeriodStart.toISOString(),
      targetPeriodEnd: targetPeriodEnd.toISOString(),
      daysUntilEnd,
    };
  }

  // Flag custom-priced / quote-only (Diamond) plans instead of guessing an amount.
  if (targetPlan.isQuoteOnly || targetCycle === 'custom') {
    const flagReason = targetPlan.isQuoteOnly ? 'quote_only_plan' : 'custom_billing_cycle';
    const { getLatestAcceptedQuoteForCompany } = await import('./subscriptionQuoteService.ts');
    const latestQuote = await getLatestAcceptedQuoteForCompany(tx, companyId);
    const flag = await upsertRenewalFlag(tx, {
      companyId,
      subscriptionId: subId,
      planId: targetPlan.id,
      billingCycle: targetCycle,
      targetPeriodStart,
      targetPeriodEnd,
      flagReason,
      details: {
        planSlug: targetPlan.slug,
        planDisplayName: targetPlan.displayName,
        ...(latestQuote
          ? {
              latestQuoteId: latestQuote.id,
              latestQuoteNumber: latestQuote.quoteNumber,
              latestQuoteRevision: latestQuote.revisionNumber,
              latestQuoteTotal: latestQuote.totalAmount,
              latestQuoteCurrency: latestQuote.currency,
              latestQuotePeriodMonths: latestQuote.periodMonths,
              latestQuoteExtraSeats: latestQuote.extraSeats,
              customTermsSummary: latestQuote.termsAndConditions.slice(0, 240),
            }
          : {}),
      },
      now,
    });
    await enqueueSubscriptionNotification(tx, {
      companyId,
      subscriptionId: subId,
      eventType: 'quote_renewal_due',
      eventIdempotencyKey: `quote_renewal_due:${subId}:${targetPeriodStart.toISOString().slice(0, 10)}`,
      entityType: 'subscription_renewal_flags',
      entityId: flag.id,
      data: {
        planName: targetPlan.displayName,
        renewalDate: targetPeriodStart.toISOString(),
        quoteNumber: latestQuote?.quoteNumber ?? null,
      },
      now,
    });
    return {
      companyId,
      action: 'flagged',
      flagId: flag.id,
      flagReason,
      targetPeriodStart: targetPeriodStart.toISOString(),
      targetPeriodEnd: targetPeriodEnd.toISOString(),
      daysUntilEnd,
    };
  }

  // Sync due price versions and resolve price for the upcoming renewal date via the single shared function.
  await syncEffectivePriceVersions(tx, now);
  const resolvedPrice = await resolveEffectivePrice(tx, {
    companyId,
    itemType: 'plan',
    itemKey: targetPlan.slug,
    billingCycle: boundsCycle,
    asOf: targetPeriodStart,
    isRenewal: true,
  });

  if (parseMoneyCents(resolvedPrice.unitPrice) <= 0n) {
    const flag = await upsertRenewalFlag(tx, {
      companyId,
      subscriptionId: subId,
      planId: targetPlan.id,
      billingCycle: boundsCycle,
      targetPeriodStart,
      targetPeriodEnd,
      flagReason: 'unpriced_plan',
      details: {
        planSlug: targetPlan.slug,
        planDisplayName: targetPlan.displayName,
        resolvedPrice: resolvedPrice.unitPrice,
      },
      now,
    });
    return {
      companyId,
      action: 'flagged',
      flagId: flag.id,
      flagReason: 'unpriced_plan',
      targetPeriodStart: targetPeriodStart.toISOString(),
      targetPeriodEnd: targetPeriodEnd.toISOString(),
      daysUntilEnd,
    };
  }

  // Determine billable purchased seats (honoring scheduled reduction).
  // Admin-granted `extra_seats` are NEVER billed.
  const honoringPendingSeatReduction =
    sub.pending_purchased_extra_seats !== null && sub.pending_purchased_extra_seats !== undefined;
  const renewalSeats = honoringPendingSeatReduction
    ? Number(sub.pending_purchased_extra_seats)
    : Number(sub.purchased_extra_seats ?? 0);
  const adminGrantSeatsUnbilled = Number(sub.extra_seats ?? 0);

  const planSubtotalCents = parseMoneyCents(resolvedPrice.unitPrice);
  let totalRenewalCents = planSubtotalCents;
  const seatMeta: Record<string, unknown> = {
    purchasedSeatsBilled: renewalSeats,
    honoringPendingSeatReduction,
    adminGrantSeatsUnbilled,
  };

  if (renewalSeats > 0) {
    const resolvedSeatPrice = await resolveEffectivePrice(tx, {
      companyId,
      itemType: 'seat',
      itemKey: SEAT_PRICE_ITEM_KEY,
      billingCycle: boundsCycle,
      asOf: targetPeriodStart,
      isRenewal: true,
    });
    const seatUnitCents = parseMoneyCents(resolvedSeatPrice.unitPrice);
    if (resolvedSeatPrice.priceVersionId === null || seatUnitCents <= 0n) {
      const flag = await upsertRenewalFlag(tx, {
        companyId,
        subscriptionId: subId,
        planId: targetPlan.id,
        billingCycle: boundsCycle,
        targetPeriodStart,
        targetPeriodEnd,
        flagReason: 'unpriced_seats',
        details: {
          planSlug: targetPlan.slug,
          purchasedSeatsBilled: renewalSeats,
          adminGrantSeatsUnbilled,
          honoringPendingSeatReduction,
        },
        now,
      });
      return {
        companyId,
        action: 'flagged',
        flagId: flag.id,
        flagReason: 'unpriced_seats',
        targetPeriodStart: targetPeriodStart.toISOString(),
        targetPeriodEnd: targetPeriodEnd.toISOString(),
        daysUntilEnd,
      };
    }
    const seatSubtotalCents = seatUnitCents * BigInt(renewalSeats);
    totalRenewalCents += seatSubtotalCents;
    seatMeta.planSubtotal = formatMoneyCents(planSubtotalCents);
    seatMeta.seatUnitPrice = formatMoneyCents(seatUnitCents);
    seatMeta.seatSubtotal = formatMoneyCents(seatSubtotalCents);
    seatMeta.seatPriceVersionId = resolvedSeatPrice.priceVersionId;
    seatMeta.seatPriceVersionNumber = resolvedSeatPrice.versionNumber;
    seatMeta.seatPriceSource = resolvedSeatPrice.source;
  }

  // Collect active recurring add-ons for this renewal period and flag any issues
  // (unpriced, ineligible on target plan, or already included in target plan).
  const addonResolution = await resolveAddonsForRenewal(tx, {
    companyId,
    targetPlanSlug: targetPlan.slug,
    targetPlanFeatures: (targetPlan.features ?? {}) as Record<string, boolean>,
    billingCycle: boundsCycle,
    targetPeriodStart,
    now,
  });
  for (const af of addonResolution.flags) {
    await upsertRenewalFlag(tx, {
      companyId,
      subscriptionId: subId,
      planId: targetPlan.id,
      billingCycle: boundsCycle,
      targetPeriodStart,
      targetPeriodEnd,
      flagReason: af.flagReason,
      details: af.details,
      now,
    });
  }
  const addonLines = addonResolution.includedLines;
  const addonTotalCents = addonResolution.totalAddonCents;
  totalRenewalCents += addonTotalCents;
  const addonMeta: Record<string, unknown> =
    addonLines.length > 0
      ? {
          addonLines,
          addonSubtotal: formatMoneyCents(addonTotalCents),
          ...(seatMeta.planSubtotal ? {} : { planSubtotal: formatMoneyCents(planSubtotalCents) }),
        }
      : {};

  const startKey = getZonedDateKey(targetPeriodStart, BILLING_TIMEZONE);
  const endKey = getZonedDateKey(targetPeriodEnd, BILLING_TIMEZONE);
  const idempotencyKey = `auto-renewal:sub:${subId}:${startKey}:${endKey}`;
  const reqHash = crypto
    .createHash('sha256')
    .update(
      JSON.stringify({
        v: 3,
        invoiceType: 'renewal',
        planSlug: targetPlan.slug.toLowerCase(),
        billingCycle: boundsCycle,
        purchasedSeatsBilled: renewalSeats,
        addonLines: addonLines.map(l => ({
          companyAddonId: l.companyAddonId,
          addonSlug: l.addonSlug,
          quantity: l.quantity,
        })),
        targetPeriodStart: targetPeriodStart.toISOString(),
        targetPeriodEnd: targetPeriodEnd.toISOString(),
      })
    )
    .digest('hex');

  // Due date aligns with current period end when generated in advance, or +7 days on downtime catch-up.
  const dueAt =
    currentPeriodEnd.getTime() > now.getTime()
      ? currentPeriodEnd
      : new Date(now.getTime() + SUBSCRIPTION_INVOICE_DUE_DAYS * 24 * 60 * 60 * 1000);

  let invoice: any;
  const spName = `auto_ren_${crypto.randomBytes(4).toString('hex')}`;
  await tx.query(`SAVEPOINT ${spName}`);
  try {
    invoice = await createSubscriptionInvoice(tx, {
      companyId,
      subscriptionId: subId,
      invoiceType: 'renewal',
      planId: targetPlan.id,
      billingCycle: boundsCycle,
      subtotal: formatMoneyCents(totalRenewalCents),
      prorationCredit: '0.00',
      priceVersionId: resolvedPrice.priceVersionId,
      priceSource: resolvedPrice.source,
      dueAt,
      now,
      renewalPeriodStart: targetPeriodStart,
      renewalPeriodEnd: targetPeriodEnd,
      notes: `Scheduled renewal for period ${startKey} to ${endKey}${honoringPendingDowngrade ? ' (pending downgrade applied)' : ''}${renewalSeats > 0 ? ` including ${renewalSeats} purchased extra seat(s)` : ''}${honoringPendingSeatReduction ? ' (scheduled seat reduction applied)' : ''}${addonLines.length > 0 ? ` including ${addonLines.length} add-on(s)` : ''}`,
      metadata: {
        pricingSource: 'server',
        scheduledRenewal: true,
        honoringPendingDowngrade,
        targetPlanSlug: targetPlan.slug,
        priceVersionId: resolvedPrice.priceVersionId,
        priceVersionNumber: resolvedPrice.versionNumber,
        priceResolutionSource: resolvedPrice.source,
        grandfatherUntil: resolvedPrice.grandfatherUntil,
        renewalPeriodStart: targetPeriodStart.toISOString(),
        renewalPeriodEnd: targetPeriodEnd.toISOString(),
        billingTimezone: BILLING_TIMEZONE,
        ...seatMeta,
        ...addonMeta,
      },
      createdBy: null,
      actorScope: 'system',
    });

    await tx.query(
      `UPDATE subscription_invoices
          SET idempotency_key = $2,
              idempotency_request_hash = $3
        WHERE company_id = $1 AND id = $4`,
      [companyId, idempotencyKey, reqHash, invoice.id]
    );
    await tx.query(`RELEASE SAVEPOINT ${spName}`);
  } catch (err) {
    await tx.query(`ROLLBACK TO SAVEPOINT ${spName}`).catch(() => {});
    await tx.query(`RELEASE SAVEPOINT ${spName}`).catch(() => {});

    if (isRenewalUniqueViolation(err)) {
      return {
        companyId,
        action: 'skipped_already_invoiced',
        targetPeriodStart: targetPeriodStart.toISOString(),
        targetPeriodEnd: targetPeriodEnd.toISOString(),
        daysUntilEnd,
      };
    }
    if (err instanceof AccountingError && err.code === 'SELLER_PROFILE_INCOMPLETE') {
      const flag = await upsertRenewalFlag(tx, {
        companyId,
        subscriptionId: subId,
        planId: targetPlan.id,
        billingCycle: boundsCycle,
        targetPeriodStart,
        targetPeriodEnd,
        flagReason: 'seller_profile_incomplete',
        details: { error: err.message },
        now,
      });
      return {
        companyId,
        action: 'flagged',
        flagId: flag.id,
        flagReason: 'seller_profile_incomplete',
        targetPeriodStart: targetPeriodStart.toISOString(),
        targetPeriodEnd: targetPeriodEnd.toISOString(),
        daysUntilEnd,
      };
    }
    throw err;
  }

  // Auto-resolve any prior open flag for this same subscription & period.
  await tx.query(
    `UPDATE public.subscription_renewal_flags
        SET status = 'resolved',
            resolved_at = $4::timestamptz,
            resolution_notes = 'Auto-resolved after renewal invoice creation',
            updated_at = $4::timestamptz
      WHERE subscription_id = $1
        AND target_period_start = $2::timestamptz
        AND target_period_end = $3::timestamptz
        AND status = 'open'`,
    [subId, targetPeriodStart.toISOString(), targetPeriodEnd.toISOString(), now.toISOString()]
  );

  // Queue advance renewal email + in-app renewal_due notification (deduped with reminder sweep).
  const bucket = daysUntilEnd <= 1 ? '1d' : daysUntilEnd <= 3 ? '3d' : 'advance';
  await enqueueSubscriptionNotification(tx, {
    companyId,
    subscriptionId: subId,
    invoiceId: Number(invoice.id),
    eventType: 'renewal_upcoming',
    eventRef: String(invoice.invoice_number),
    eventIdempotencyKey: `sub:${subId}:renewal_notice:${startKey}:${bucket}`,
    now,
    data: {
      planName: targetPlan.displayName,
      billingCycle: boundsCycle,
      invoiceNumber: String(invoice.invoice_number),
      amount: String(invoice.total_amount),
      currency: String(invoice.currency || 'MWK'),
      dueAt: dueAt.toISOString(),
      periodStart: targetPeriodStart.toISOString(),
      periodEnd: targetPeriodStart.toISOString(),
      renewalDate: targetPeriodStart.toISOString(),
      daysRemaining: Math.max(0, daysUntilEnd),
    },
  });

  return {
    companyId,
    action: 'created',
    invoiceId: Number(invoice.id),
    invoiceNumber: String(invoice.invoice_number),
    targetPeriodStart: targetPeriodStart.toISOString(),
    targetPeriodEnd: targetPeriodEnd.toISOString(),
    daysUntilEnd,
    amount: String(invoice.total_amount),
  };
}

export async function runScheduledRenewalInvoicingAll(
  db: ServerDatabase,
  options: { now?: Date; leadDays?: number; companyId?: number | null } = {}
): Promise<ScheduledRenewalBatchResult> {
  const companyIds = options.companyId
    ? [options.companyId]
    : await db.withSystemDb(async tx => {
        const res = await tx.query<{ company_id: number }>(
          `SELECT DISTINCT company_id FROM subscriptions ORDER BY company_id ASC`
        );
        return res.rows.map(r => Number(r.company_id));
      });

  const batch: ScheduledRenewalBatchResult = {
    evaluated: 0,
    created: 0,
    flagged: 0,
    skipped: 0,
    errors: [],
    results: [],
  };

  for (const companyId of companyIds) {
    batch.evaluated += 1;
    try {
      const result = await db.withSystemDb(tx =>
        runScheduledRenewalInvoicingForCompany(tx, companyId, options)
      );
      batch.results.push(result);
      if (result.action === 'created') batch.created += 1;
      else if (result.action === 'flagged') batch.flagged += 1;
      else batch.skipped += 1;
    } catch (err: any) {
      batch.errors.push({ companyId, error: err?.message || String(err) });
    }
  }

  return batch;
}

export async function listRenewalFlags(
  tx: Queryable,
  opts: { status?: string | null; companyId?: number | null } = {}
): Promise<RenewalFlagRecord[]> {
  const conds: string[] = [];
  const args: unknown[] = [];
  if (opts.status && ['open', 'resolved', 'dismissed'].includes(opts.status)) {
    args.push(opts.status);
    conds.push(`f.status = $${args.length}`);
  }
  if (opts.companyId) {
    args.push(opts.companyId);
    conds.push(`f.company_id = $${args.length}`);
  }
  const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
  const res = await tx.query<any>(
    `SELECT f.*, c.name AS company_name, sp.display_name AS plan_display_name
       FROM public.subscription_renewal_flags f
       JOIN companies c ON c.id = f.company_id
       LEFT JOIN subscription_plans sp ON sp.id = f.plan_id
      ${where}
      ORDER BY f.status = 'open' DESC, f.target_period_start ASC, f.id DESC
      LIMIT 200`,
    args
  );
  return res.rows.map((r: any) => ({
    id: Number(r.id),
    companyId: Number(r.company_id),
    companyName: r.company_name ?? null,
    subscriptionId: Number(r.subscription_id),
    planId: r.plan_id ? Number(r.plan_id) : null,
    planDisplayName: r.plan_display_name ?? null,
    billingCycle: String(r.billing_cycle),
    targetPeriodStart: new Date(r.target_period_start).toISOString(),
    targetPeriodEnd: new Date(r.target_period_end).toISOString(),
    flagReason: String(r.flag_reason) as RenewalFlagReason,
    details: r.details && typeof r.details === 'object' ? r.details : {},
    status: String(r.status) as 'open' | 'resolved' | 'dismissed',
    createdAt: new Date(r.created_at).toISOString(),
    updatedAt: new Date(r.updated_at).toISOString(),
    resolvedBy: r.resolved_by ? Number(r.resolved_by) : null,
    resolvedAt: r.resolved_at ? new Date(r.resolved_at).toISOString() : null,
    resolutionNotes: r.resolution_notes ?? null,
  }));
}

export async function resolveRenewalFlag(
  tx: Queryable,
  params: {
    flagId: number;
    status: 'resolved' | 'dismissed';
    resolutionNotes: string;
    actor: { userId: number; username: string };
  }
): Promise<RenewalFlagRecord> {
  const notes = String(params.resolutionNotes || '').trim();
  if (notes.length < 3) {
    throw new AccountingError(
      400,
      'Resolution notes must be at least 3 characters.',
      'RESOLUTION_NOTES_REQUIRED'
    );
  }
  const upd = await tx.query<any>(
    `UPDATE public.subscription_renewal_flags
        SET status = $2,
            resolved_by = $3,
            resolved_at = NOW(),
            resolution_notes = $4,
            updated_at = NOW()
      WHERE id = $1
      RETURNING *`,
    [params.flagId, params.status, params.actor.userId, notes]
  );
  if (upd.rows.length === 0) {
    throw new AccountingError(404, 'Renewal review flag not found.', 'RENEWAL_FLAG_NOT_FOUND');
  }
  const r = upd.rows[0];
  await writeSubscriptionAuditEvent(tx, {
    companyId: Number(r.company_id),
    actorUserId: params.actor.userId,
    actorUsername: params.actor.username,
    actorScope: 'platform_admin',
    eventType: 'RENEWAL_ADMIN_REVIEW_RESOLVED',
    entityType: 'subscription_renewal_flags',
    entityId: Number(r.id),
    newState: { status: params.status, resolutionNotes: notes },
    reason: notes,
  });
  const list = await listRenewalFlags(tx, { companyId: Number(r.company_id) });
  return list.find(item => item.id === Number(r.id))!;
}
