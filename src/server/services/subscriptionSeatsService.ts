/**
 * PrintFlow Manager — Tenant Purchased Extra Seats Service
 *
 * Strictly enforces docs/SUBSCRIPTION_RULES.md:
 *   - Admin-granted seats (`subscriptions.extra_seats`) stay completely separate
 *     from tenant-purchased seats (`subscriptions.purchased_extra_seats`).
 *     Admin grants are NEVER billed on renewals or seat purchases.
 *   - Commercial policy (eligible plans, max quantity, proration rule) lives in
 *     system-only `public.subscription_seat_policy` and starts unconfigured (NULL).
 *     Seat price lives in immutable `public.subscription_price_versions` with
 *     `item_type = 'seat'`, `item_key = 'extra_seat'`.
 *     Missing policy or price FAILS CLOSED — never guesses MWK 0.00 or caps.
 *   - All monetary math uses BigInt minor units and exact HALF_UP rounding.
 *   - Seat activation happens ONLY inside `verifyManualPayment` on platform admin
 *     approval — never on invoice creation or payment submission.
 *   - Seat reductions apply from the next renewal period and NEVER delete users.
 */
import crypto from 'node:crypto';
import { AccountingError } from './accountingEngine.ts';
import {
  BILLING_TIMEZONE,
  diffCalendarDaysInZone,
  enqueueSubscriptionNotification,
} from './subscriptionNotificationService.ts';
import { resolveEffectivePrice, syncEffectivePriceVersions } from './subscriptionPricingService.ts';
import {
  createSubscriptionInvoice,
  deriveEffectiveSubscriptionStatus,
  formatMoneyCents,
  getCompanySubscription,
  getPlanById,
  isAdminOverrideExpired,
  normalizeIdempotencyKey,
  parseMoneyCents,
  writeSubscriptionAuditEvent,
  type BillingCycle,
  type Queryable,
} from './subscriptionService.ts';

export const SEAT_PRICE_ITEM_KEY = 'extra_seat';
export const SEAT_ADDON_KIND = 'extra_seats';

export type SeatProrationRule =
  | 'daily_half_up'
  | 'full_period_no_proration'
  | 'first_day_next_period';

export const VALID_SEAT_PRORATION_RULES: ReadonlySet<SeatProrationRule> = new Set([
  'daily_half_up',
  'full_period_no_proration',
  'first_day_next_period',
]);

export interface SeatPolicyRecord {
  eligiblePlanSlugs: string[] | null;
  maxPurchasedSeats: number | null;
  prorationRule: SeatProrationRule | null;
  isConfigured: boolean;
  missingFields: string[];
  updatedBy: number | null;
  updatedAt: string | null;
}

export interface SeatPurchaseMetadata {
  addonKind: 'extra_seats';
  pricingSource: 'server';
  seatQuantity: number;
  currentPurchasedSeats: number;
  targetPurchasedSeats: number;
  adminGrantSeatsUnbilled: number;
  unitPrice: string;
  currency: string;
  fullPeriodCharge: string;
  proratedCharge: string;
  prorationRule: SeatProrationRule;
  totalPeriodDays: number | null;
  remainingDays: number | null;
  basePeriodStart: string | null;
  basePeriodEnd: string | null;
  priceVersionId: number | null;
  priceVersionNumber: number | null;
  priceResolutionSource: string;
  planSlug: string;
  billingCycle: 'monthly' | 'annual';
  billingTimezone: string;
}

export interface SeatPurchaseQuote {
  quantity: number;
  currentPurchasedSeats: number;
  targetPurchasedSeats: number;
  adminGrantSeatsUnbilled: number;
  planBaseSeats: number | null;
  projectedTotalSeats: number | null;
  planSlug: string;
  planDisplayName: string;
  billingCycle: 'monthly' | 'annual';
  currency: string;
  unitPrice: string;
  fullPeriodCharge: string;
  proratedCharge: string;
  totalDue: string;
  prorationRule: SeatProrationRule;
  totalPeriodDays: number | null;
  remainingDays: number | null;
  currentPeriodStart: string | null;
  currentPeriodEnd: string | null;
  priceVersionId: number | null;
  priceVersionNumber: number | null;
  priceResolutionSource: string;
  maxPurchasedSeats: number;
  activatesOn: 'payment_approval' | 'next_period';
  metadata: SeatPurchaseMetadata;
}

export interface TenantSeatSummary {
  companyId: number;
  planSlug: string | null;
  planDisplayName: string | null;
  billingCycle: string | null;
  effectiveStatus: string;
  planBaseSeats: number | null;
  adminGrantSeats: number;
  adminGrantExpired: boolean;
  purchasedExtraSeats: number;
  pendingPurchasedExtraSeats: number | null;
  pendingSeatsEffectiveAt: string | null;
  effectiveSeatLimit: number | null;
  activeUsers: number;
  availableSeats: number | null;
  isOverLimit: boolean;
  overLimitBy: number;
  projectedLimitAfterReduction: number | null;
  wouldBeOverLimitAfterReduction: boolean;
  overLimitByAfterReduction: number;
  policyConfigured: boolean;
  policyMissingFields: string[];
  pricingConfigured: boolean;
  currentUnitPrice: string | null;
  currency: string;
  eligiblePlanSlugs: string[] | null;
  isCurrentPlanEligible: boolean;
  maxPurchasedSeats: number | null;
  prorationRule: SeatProrationRule | null;
  canPurchaseSeats: boolean;
  purchaseBlockedReason: string | null;
  purchaseBlockedCode: string | null;
}

/** Exact integer HALF_UP division for positive BigInt numerator/denominator. */
export function divideRoundHalfUp(numerator: bigint, denominator: bigint): bigint {
  if (denominator <= 0n) {
    throw new Error('Denominator must be positive for HALF_UP division.');
  }
  if (numerator <= 0n) return 0n;
  return (numerator * 2n + denominator) / (2n * denominator);
}

/** Computes exact BigInt minor-unit seat charge under the configured proration rule. */
export function computeSeatProratedChargeCents(params: {
  unitPriceCents: bigint;
  quantity: number;
  prorationRule: SeatProrationRule;
  periodStart: Date | null;
  periodEnd: Date | null;
  now: Date;
}): {
  fullPeriodCents: bigint;
  proratedCents: bigint;
  totalPeriodDays: number | null;
  remainingDays: number | null;
} {
  const fullPeriodCents = params.unitPriceCents * BigInt(params.quantity);
  if (params.prorationRule !== 'daily_half_up') {
    return {
      fullPeriodCents,
      proratedCents: fullPeriodCents,
      totalPeriodDays: null,
      remainingDays: null,
    };
  }
  if (!params.periodStart || !params.periodEnd) {
    throw new AccountingError(
      409,
      'Active billing period dates are required to prorate extra seats.',
      'SEAT_PERIOD_MISSING'
    );
  }
  const rawTotalDays = diffCalendarDaysInZone(params.periodEnd, params.periodStart, BILLING_TIMEZONE);
  const totalPeriodDays = Math.max(1, rawTotalDays);
  const rawRemaining = diffCalendarDaysInZone(params.periodEnd, params.now, BILLING_TIMEZONE);
  const remainingDays = Math.max(0, Math.min(totalPeriodDays, rawRemaining));
  if (remainingDays <= 0) {
    throw new AccountingError(
      409,
      'Your current billing period ends today. Extra seats cannot be prorated for 0 remaining days; add seats after renewal.',
      'SEAT_PERIOD_ENDING_TODAY'
    );
  }
  const proratedCents = divideRoundHalfUp(
    fullPeriodCents * BigInt(remainingDays),
    BigInt(totalPeriodDays)
  );
  return { fullPeriodCents, proratedCents, totalPeriodDays, remainingDays };
}

export function isSeatPurchaseInvoice(inv: any): boolean {
  return Boolean(
    inv &&
      inv.invoice_type === 'addon' &&
      inv.metadata &&
      typeof inv.metadata === 'object' &&
      inv.metadata.addonKind === SEAT_ADDON_KIND
  );
}

function normalizeSlugs(raw: unknown): string[] | null {
  if (raw === null || raw === undefined) return null;
  if (!Array.isArray(raw)) return null;
  return Array.from(
    new Set(
      raw
        .map(s => String(s || '').trim().toLowerCase())
        .filter(Boolean)
    )
  );
}

function buildSeatPolicyRecord(row: any): SeatPolicyRecord {
  const eligiblePlanSlugs = normalizeSlugs(row?.eligible_plan_slugs);
  const maxPurchasedSeats =
    row?.max_purchased_seats !== null && row?.max_purchased_seats !== undefined
      ? Number(row.max_purchased_seats)
      : null;
  const rawRule = row?.proration_rule ? String(row.proration_rule) : null;
  const prorationRule =
    rawRule && VALID_SEAT_PRORATION_RULES.has(rawRule as SeatProrationRule)
      ? (rawRule as SeatProrationRule)
      : null;

  const missingFields: string[] = [];
  if (eligiblePlanSlugs === null) missingFields.push('eligiblePlanSlugs');
  if (maxPurchasedSeats === null || !Number.isInteger(maxPurchasedSeats) || maxPurchasedSeats <= 0) {
    missingFields.push('maxPurchasedSeats');
  }
  if (prorationRule === null) missingFields.push('prorationRule');

  return {
    eligiblePlanSlugs,
    maxPurchasedSeats,
    prorationRule,
    isConfigured: missingFields.length === 0,
    missingFields,
    updatedBy: row?.updated_by ? Number(row.updated_by) : null,
    updatedAt: row?.updated_at ? new Date(row.updated_at).toISOString() : null,
  };
}

export async function getSeatPolicy(tx: Queryable): Promise<SeatPolicyRecord> {
  const res = await tx.query<any>(
    `SELECT eligible_plan_slugs, max_purchased_seats, proration_rule, updated_by, updated_at
       FROM public.subscription_seat_policy
      WHERE id = 1
      LIMIT 1`
  );
  return buildSeatPolicyRecord(res.rows[0] ?? null);
}

export async function updateSeatPolicy(
  tx: Queryable,
  params: {
    eligiblePlanSlugs?: string[] | null;
    maxPurchasedSeats?: number | null;
    prorationRule?: SeatProrationRule | null;
    reason: string;
    actor: { userId: number; username: string };
  }
): Promise<SeatPolicyRecord> {
  const reason = String(params.reason || '').trim();
  if (reason.length < 3) {
    throw new AccountingError(400, 'A reason of at least 3 characters is required.', 'REASON_REQUIRED');
  }

  const prev = await getSeatPolicy(tx);

  let nextEligible = prev.eligiblePlanSlugs;
  if (params.eligiblePlanSlugs !== undefined) {
    if (params.eligiblePlanSlugs === null) {
      nextEligible = null;
    } else if (!Array.isArray(params.eligiblePlanSlugs)) {
      throw new AccountingError(400, 'eligiblePlanSlugs must be an array of plan slugs or null.', 'INVALID_SEAT_POLICY');
    } else {
      const normalized = normalizeSlugs(params.eligiblePlanSlugs) ?? [];
      if (normalized.length > 0) {
        const planRes = await tx.query<{ slug: string }>(
          `SELECT LOWER(slug) AS slug FROM subscription_plans WHERE LOWER(slug) = ANY($1::text[])`,
          [normalized]
        );
        const found = new Set(planRes.rows.map(r => r.slug));
        const unknown = normalized.filter(s => !found.has(s));
        if (unknown.length > 0) {
          throw new AccountingError(
            400,
            `Unknown plan slug(s) in eligiblePlanSlugs: ${unknown.join(', ')}.`,
            'INVALID_SEAT_POLICY'
          );
        }
      }
      nextEligible = normalized;
    }
  }

  let nextMax = prev.maxPurchasedSeats;
  if (params.maxPurchasedSeats !== undefined) {
    if (params.maxPurchasedSeats === null) {
      nextMax = null;
    } else if (
      !Number.isInteger(params.maxPurchasedSeats) ||
      params.maxPurchasedSeats <= 0 ||
      params.maxPurchasedSeats > 10000
    ) {
      throw new AccountingError(
        400,
        'maxPurchasedSeats must be an integer between 1 and 10000, or null.',
        'INVALID_SEAT_POLICY'
      );
    } else {
      nextMax = params.maxPurchasedSeats;
    }
  }

  let nextRule = prev.prorationRule;
  if (params.prorationRule !== undefined) {
    if (params.prorationRule === null) {
      nextRule = null;
    } else if (!VALID_SEAT_PRORATION_RULES.has(params.prorationRule)) {
      throw new AccountingError(
        400,
        'prorationRule must be daily_half_up, full_period_no_proration, first_day_next_period, or null.',
        'INVALID_SEAT_POLICY'
      );
    } else {
      nextRule = params.prorationRule;
    }
  }

  const upd = await tx.query<any>(
    `INSERT INTO public.subscription_seat_policy (
       id, eligible_plan_slugs, max_purchased_seats, proration_rule, updated_by, updated_at
     ) VALUES (1, $1::jsonb, $2, $3, $4, NOW())
     ON CONFLICT (id) DO UPDATE
       SET eligible_plan_slugs = EXCLUDED.eligible_plan_slugs,
           max_purchased_seats = EXCLUDED.max_purchased_seats,
           proration_rule = EXCLUDED.proration_rule,
           updated_by = EXCLUDED.updated_by,
           updated_at = NOW()
     RETURNING eligible_plan_slugs, max_purchased_seats, proration_rule, updated_by, updated_at`,
    [nextEligible === null ? null : JSON.stringify(nextEligible), nextMax, nextRule, params.actor.userId]
  );

  const updated = buildSeatPolicyRecord(upd.rows[0]);
  await writeSubscriptionAuditEvent(tx, {
    companyId: null,
    actorUserId: params.actor.userId,
    actorUsername: params.actor.username,
    actorScope: 'platform_admin',
    eventType: 'SEAT_POLICY_UPDATED',
    entityType: 'subscription_seat_policy',
    entityId: 1,
    previousState: prev,
    newState: updated,
    reason,
  });

  return updated;
}

async function countActiveUsersForCompany(tx: Queryable, companyId: number): Promise<number> {
  const res = await tx.query<{ cnt: string }>(
    `SELECT COUNT(*)::text AS cnt
       FROM company_memberships
      WHERE company_id = $1
        AND is_active = TRUE
        AND revoked_at IS NULL
        AND (expires_on IS NULL OR expires_on >= CURRENT_DATE)`,
    [companyId]
  );
  return Number(res.rows[0]?.cnt ?? 0);
}

function toIsoOrNull(v: unknown): string | null {
  if (!v) return null;
  const d = v instanceof Date ? v : new Date(String(v));
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

export async function getTenantSeatSummary(
  tx: Queryable,
  companyId: number,
  now: Date = new Date()
): Promise<TenantSeatSummary> {
  const [sub, policy, activeUsers] = await Promise.all([
    getCompanySubscription(tx, companyId),
    getSeatPolicy(tx),
    countActiveUsersForCompany(tx, companyId),
  ]);

  if (!sub) {
    return {
      companyId,
      planSlug: null,
      planDisplayName: null,
      billingCycle: null,
      effectiveStatus: 'missing',
      planBaseSeats: null,
      adminGrantSeats: 0,
      adminGrantExpired: false,
      purchasedExtraSeats: 0,
      pendingPurchasedExtraSeats: null,
      pendingSeatsEffectiveAt: null,
      effectiveSeatLimit: null,
      activeUsers,
      availableSeats: null,
      isOverLimit: false,
      overLimitBy: 0,
      projectedLimitAfterReduction: null,
      wouldBeOverLimitAfterReduction: false,
      overLimitByAfterReduction: 0,
      policyConfigured: policy.isConfigured,
      policyMissingFields: policy.missingFields,
      pricingConfigured: false,
      currentUnitPrice: null,
      currency: 'MWK',
      eligiblePlanSlugs: policy.eligiblePlanSlugs,
      isCurrentPlanEligible: false,
      maxPurchasedSeats: policy.maxPurchasedSeats,
      prorationRule: policy.prorationRule,
      canPurchaseSeats: false,
      purchaseBlockedReason: 'No active subscription found for this workspace.',
      purchaseBlockedCode: 'SUBSCRIPTION_NOT_FOUND',
    };
  }

  const plan = await getPlanById(tx, sub.planId);
  const derived = deriveEffectiveSubscriptionStatus(
    {
      status: sub.status,
      trialEndsAt: sub.trialEndsAt,
      currentPeriodEnd: sub.currentPeriodEnd,
      graceEndsAt: sub.graceEndsAt,
      cancelAtPeriodEnd: sub.cancelAtPeriodEnd,
    },
    now
  );

  const overrideExpired = isAdminOverrideExpired(sub.adminOverrideExpiresAt, now);
  const adminGrantSeats = overrideExpired ? 0 : Number(sub.extraSeats ?? 0);
  const purchasedExtraSeats = Number(sub.purchasedExtraSeats ?? 0);
  const pendingPurchasedExtraSeats =
    sub.pendingPurchasedExtraSeats !== null && sub.pendingPurchasedExtraSeats !== undefined
      ? Number(sub.pendingPurchasedExtraSeats)
      : null;
  const customMaxUsers =
    !overrideExpired && sub.customAllowances && sub.customAllowances.maxUsers !== undefined
      ? sub.customAllowances.maxUsers
      : undefined;
  const rawBaseSeats = customMaxUsers !== undefined ? customMaxUsers : plan?.maxUsers ?? null;
  const planBaseSeats =
    rawBaseSeats === null || rawBaseSeats === undefined ? null : Number(rawBaseSeats);

  const effectiveSeatLimit =
    planBaseSeats === null ? null : planBaseSeats + adminGrantSeats + purchasedExtraSeats;
  const availableSeats =
    effectiveSeatLimit === null ? null : Math.max(0, effectiveSeatLimit - activeUsers);
  const isOverLimit = effectiveSeatLimit !== null && activeUsers > effectiveSeatLimit;
  const overLimitBy = isOverLimit ? activeUsers - effectiveSeatLimit! : 0;

  const projectedLimitAfterReduction =
    planBaseSeats === null || pendingPurchasedExtraSeats === null
      ? null
      : planBaseSeats + adminGrantSeats + pendingPurchasedExtraSeats;
  const wouldBeOverLimitAfterReduction =
    projectedLimitAfterReduction !== null && activeUsers > projectedLimitAfterReduction;
  const overLimitByAfterReduction = wouldBeOverLimitAfterReduction
    ? activeUsers - projectedLimitAfterReduction!
    : 0;

  const billingCycle = sub.billingCycle === 'annual' ? 'annual' : sub.billingCycle === 'monthly' ? 'monthly' : null;
  let pricingConfigured = false;
  let currentUnitPrice: string | null = null;
  let currency = plan?.currency || 'MWK';

  if (billingCycle) {
    await syncEffectivePriceVersions(tx, now);
    const resolved = await resolveEffectivePrice(tx, {
      companyId,
      itemType: 'seat',
      itemKey: SEAT_PRICE_ITEM_KEY,
      billingCycle,
      asOf: now,
    });
    if (resolved.priceVersionId !== null && parseMoneyCents(resolved.unitPrice) > 0n) {
      pricingConfigured = true;
      currentUnitPrice = resolved.unitPrice;
      currency = resolved.currency;
    }
  }

  const normalizedSlug = String(plan?.slug || '').toLowerCase();
  const isCurrentPlanEligible =
    policy.eligiblePlanSlugs !== null &&
    !plan?.isQuoteOnly &&
    policy.eligiblePlanSlugs.includes(normalizedSlug);

  let purchaseBlockedReason: string | null = null;
  let purchaseBlockedCode: string | null = null;

  if (derived.status !== 'active') {
    purchaseBlockedCode = 'SUBSCRIPTION_NOT_ACTIVE';
    purchaseBlockedReason = 'Extra seats can only be purchased while your subscription is active.';
  } else if (!billingCycle || plan?.isQuoteOnly) {
    purchaseBlockedCode = 'PLAN_NOT_ELIGIBLE_FOR_SEATS';
    purchaseBlockedReason = 'Self-service extra seats are not available on custom or quote-only plans.';
  } else if (!policy.isConfigured) {
    purchaseBlockedCode = 'SEAT_POLICY_NOT_CONFIGURED';
    purchaseBlockedReason = `Extra seat purchasing is awaiting platform policy configuration (${policy.missingFields.join(', ')}).`;
  } else if (!isCurrentPlanEligible) {
    purchaseBlockedCode = 'PLAN_NOT_ELIGIBLE_FOR_SEATS';
    purchaseBlockedReason = `The ${plan?.displayName || normalizedSlug} plan is not eligible for self-service extra seats.`;
  } else if (!pricingConfigured) {
    purchaseBlockedCode = 'SEAT_PRICE_NOT_CONFIGURED';
    purchaseBlockedReason = 'Extra seat pricing has not been configured yet by platform administration.';
  } else if (pendingPurchasedExtraSeats !== null) {
    purchaseBlockedCode = 'PENDING_SEAT_REDUCTION_EXISTS';
    purchaseBlockedReason = 'Cancel your scheduled seat reduction before purchasing additional seats.';
  } else if (policy.maxPurchasedSeats !== null && purchasedExtraSeats >= policy.maxPurchasedSeats) {
    purchaseBlockedCode = 'SEAT_QUANTITY_EXCEEDS_MAX';
    purchaseBlockedReason = `Maximum purchased extra seats (${policy.maxPurchasedSeats}) already reached.`;
  }

  return {
    companyId,
    planSlug: plan?.slug ?? null,
    planDisplayName: plan?.displayName ?? null,
    billingCycle: sub.billingCycle,
    effectiveStatus: derived.status,
    planBaseSeats,
    adminGrantSeats,
    adminGrantExpired: overrideExpired,
    purchasedExtraSeats,
    pendingPurchasedExtraSeats,
    pendingSeatsEffectiveAt: sub.pendingSeatsEffectiveAt ?? null,
    effectiveSeatLimit,
    activeUsers,
    availableSeats,
    isOverLimit,
    overLimitBy,
    projectedLimitAfterReduction,
    wouldBeOverLimitAfterReduction,
    overLimitByAfterReduction,
    policyConfigured: policy.isConfigured,
    policyMissingFields: policy.missingFields,
    pricingConfigured,
    currentUnitPrice,
    currency,
    eligiblePlanSlugs: policy.eligiblePlanSlugs,
    isCurrentPlanEligible,
    maxPurchasedSeats: policy.maxPurchasedSeats,
    prorationRule: policy.prorationRule,
    canPurchaseSeats: purchaseBlockedCode === null,
    purchaseBlockedReason,
    purchaseBlockedCode,
  };
}

export async function previewSeatPurchaseQuote(
  tx: Queryable,
  params: {
    companyId: number;
    quantity: number;
    now?: Date;
  }
): Promise<SeatPurchaseQuote> {
  const now = params.now ?? new Date();
  const quantity = Number(params.quantity);
  if (!Number.isInteger(quantity) || quantity <= 0 || quantity > 1000) {
    throw new AccountingError(
      400,
      'Seat quantity must be a whole number greater than zero.',
      'INVALID_SEAT_QUANTITY'
    );
  }

  const subRes = await tx.query<any>(
    `SELECT * FROM subscriptions WHERE company_id = $1 LIMIT 1`,
    [params.companyId]
  );
  if (subRes.rows.length === 0) {
    throw new AccountingError(404, 'Subscription not found.', 'SUBSCRIPTION_NOT_FOUND');
  }
  const sub = subRes.rows[0];
  const derived = deriveEffectiveSubscriptionStatus(
    {
      status: sub.status,
      trialEndsAt: toIsoOrNull(sub.trial_ends_at),
      currentPeriodEnd: toIsoOrNull(sub.current_period_end),
      graceEndsAt: toIsoOrNull(sub.grace_ends_at),
      cancelAtPeriodEnd: Boolean(sub.cancel_at_period_end),
    },
    now
  );
  if (derived.status !== 'active') {
    throw new AccountingError(
      409,
      `Extra seats can only be purchased on an active subscription (current status: ${derived.status}).`,
      'SUBSCRIPTION_NOT_ACTIVE'
    );
  }

  const plan = await getPlanById(tx, Number(sub.plan_id));
  if (!plan || !plan.isActive) {
    throw new AccountingError(409, 'Current subscription plan is not active.', 'PLAN_NOT_ELIGIBLE_FOR_SEATS');
  }
  if (plan.isQuoteOnly || (sub.billing_cycle !== 'monthly' && sub.billing_cycle !== 'annual')) {
    throw new AccountingError(
      409,
      'Self-service extra seats are not available on custom or quote-only plans.',
      'PLAN_NOT_ELIGIBLE_FOR_SEATS'
    );
  }

  const policy = await getSeatPolicy(tx);
  if (!policy.isConfigured || !policy.eligiblePlanSlugs || !policy.maxPurchasedSeats || !policy.prorationRule) {
    throw new AccountingError(
      409,
      `Extra seat policy is not yet configured (${policy.missingFields.join(', ')}). Platform administration must configure eligible plans, maximum quantity, and proration rule first.`,
      'SEAT_POLICY_NOT_CONFIGURED'
    );
  }

  if (!policy.eligiblePlanSlugs.includes(plan.slug.toLowerCase())) {
    throw new AccountingError(
      409,
      `Your current plan (${plan.displayName}) is not eligible for self-service extra seats.`,
      'PLAN_NOT_ELIGIBLE_FOR_SEATS'
    );
  }

  if (sub.pending_purchased_extra_seats !== null && sub.pending_purchased_extra_seats !== undefined) {
    throw new AccountingError(
      409,
      'You have a scheduled seat reduction pending for the next renewal. Cancel it before purchasing additional seats.',
      'PENDING_SEAT_REDUCTION_EXISTS'
    );
  }

  const currentPurchasedSeats = Number(sub.purchased_extra_seats ?? 0);
  const targetPurchasedSeats = currentPurchasedSeats + quantity;
  if (targetPurchasedSeats > policy.maxPurchasedSeats) {
    throw new AccountingError(
      409,
      `Requested total (${targetPurchasedSeats} purchased extra seats) exceeds the configured maximum of ${policy.maxPurchasedSeats}.`,
      'SEAT_QUANTITY_EXCEEDS_MAX'
    );
  }

  const billingCycle = sub.billing_cycle as 'monthly' | 'annual';
  await syncEffectivePriceVersions(tx, now);
  const resolvedPrice = await resolveEffectivePrice(tx, {
    companyId: params.companyId,
    itemType: 'seat',
    itemKey: SEAT_PRICE_ITEM_KEY,
    billingCycle,
    asOf: now,
  });

  const unitPriceCents = parseMoneyCents(resolvedPrice.unitPrice);
  if (resolvedPrice.priceVersionId === null || unitPriceCents <= 0n) {
    throw new AccountingError(
      409,
      `Extra seat price for ${billingCycle} billing has not been configured yet.`,
      'SEAT_PRICE_NOT_CONFIGURED'
    );
  }

  const periodStart = sub.current_period_start ? new Date(sub.current_period_start) : null;
  const periodEnd = sub.current_period_end ? new Date(sub.current_period_end) : null;
  const { fullPeriodCents, proratedCents, totalPeriodDays, remainingDays } =
    computeSeatProratedChargeCents({
      unitPriceCents,
      quantity,
      prorationRule: policy.prorationRule,
      periodStart,
      periodEnd,
      now,
    });

  if (proratedCents <= 0n) {
    throw new AccountingError(
      409,
      'Computed prorated seat charge is zero; unable to issue invoice.',
      'SEAT_CHARGE_ZERO'
    );
  }

  const overrideExpired = isAdminOverrideExpired(sub.admin_override_expires_at, now);
  const adminGrantSeatsUnbilled = overrideExpired ? 0 : Number(sub.extra_seats ?? 0);
  const customMaxUsers =
    !overrideExpired &&
    sub.custom_allowances &&
    typeof sub.custom_allowances === 'object' &&
    sub.custom_allowances.maxUsers !== undefined
      ? Number(sub.custom_allowances.maxUsers)
      : null;
  const planBaseSeats = customMaxUsers !== null ? customMaxUsers : plan.maxUsers ?? null;
  const projectedTotalSeats =
    planBaseSeats === null ? null : planBaseSeats + adminGrantSeatsUnbilled + targetPurchasedSeats;

  const fullPeriodCharge = formatMoneyCents(fullPeriodCents);
  const proratedCharge = formatMoneyCents(proratedCents);
  const metadata: SeatPurchaseMetadata = {
    addonKind: SEAT_ADDON_KIND,
    pricingSource: 'server',
    seatQuantity: quantity,
    currentPurchasedSeats,
    targetPurchasedSeats,
    adminGrantSeatsUnbilled,
    unitPrice: formatMoneyCents(unitPriceCents),
    currency: resolvedPrice.currency,
    fullPeriodCharge,
    proratedCharge,
    prorationRule: policy.prorationRule,
    totalPeriodDays,
    remainingDays,
    basePeriodStart: periodStart ? periodStart.toISOString() : null,
    basePeriodEnd: periodEnd ? periodEnd.toISOString() : null,
    priceVersionId: resolvedPrice.priceVersionId,
    priceVersionNumber: resolvedPrice.versionNumber,
    priceResolutionSource: resolvedPrice.source,
    planSlug: plan.slug,
    billingCycle,
    billingTimezone: BILLING_TIMEZONE,
  };

  return {
    quantity,
    currentPurchasedSeats,
    targetPurchasedSeats,
    adminGrantSeatsUnbilled,
    planBaseSeats,
    projectedTotalSeats,
    planSlug: plan.slug,
    planDisplayName: plan.displayName,
    billingCycle,
    currency: resolvedPrice.currency,
    unitPrice: formatMoneyCents(unitPriceCents),
    fullPeriodCharge,
    proratedCharge,
    totalDue: proratedCharge,
    prorationRule: policy.prorationRule,
    totalPeriodDays,
    remainingDays,
    currentPeriodStart: periodStart ? periodStart.toISOString() : null,
    currentPeriodEnd: periodEnd ? periodEnd.toISOString() : null,
    priceVersionId: resolvedPrice.priceVersionId,
    priceVersionNumber: resolvedPrice.versionNumber,
    priceResolutionSource: resolvedPrice.source,
    maxPurchasedSeats: policy.maxPurchasedSeats,
    activatesOn:
      policy.prorationRule === 'first_day_next_period' ? 'next_period' : 'payment_approval',
    metadata,
  };
}

export async function createSeatPurchaseInvoice(
  tx: Queryable,
  params: {
    companyId: number;
    quantity: number;
    createdBy: number;
    idempotencyKey?: string | null;
    now?: Date;
  }
): Promise<{ invoice: any; quote: SeatPurchaseQuote; idempotentReplay: boolean }> {
  const now = params.now ?? new Date();
  const key = normalizeIdempotencyKey(params.idempotencyKey);
  if (!key) {
    throw new AccountingError(
      400,
      'Idempotency-Key header is required when creating a seat purchase invoice.',
      'IDEMPOTENCY_KEY_REQUIRED'
    );
  }

  // Lock #0: advisory xact lock for this idempotency key
  const digest = crypto
    .createHash('sha256')
    .update(`sub_seat_inv_idem_v1:${params.companyId}:${key}`)
    .digest();
  await tx.query(`SELECT pg_advisory_xact_lock($1::integer, $2::integer)`, [
    digest.readInt32BE(0),
    digest.readInt32BE(4),
  ]);

  const reqHash = crypto
    .createHash('sha256')
    .update(JSON.stringify({ v: 1, addonKind: SEAT_ADDON_KIND, quantity: Number(params.quantity) }))
    .digest('hex');

  const replayRes = await tx.query<any>(
    `SELECT * FROM subscription_invoices
      WHERE company_id = $1
        AND invoice_type = 'addon'
        AND idempotency_key = $2
      LIMIT 1`,
    [params.companyId, key]
  );
  if (replayRes.rows.length > 0) {
    const existing = replayRes.rows[0];
    const storedHash = String(existing.idempotency_request_hash || '').trim().toLowerCase();
    const bufA = Buffer.from(storedHash, 'hex');
    const bufB = Buffer.from(reqHash, 'hex');
    if (bufA.length !== bufB.length || !crypto.timingSafeEqual(bufA, bufB)) {
      throw new AccountingError(
        409,
        'Idempotency key was already used with a different seat purchase request.',
        'IDEMPOTENCY_KEY_REUSED'
      );
    }
    return {
      invoice: existing,
      quote: existing.metadata as SeatPurchaseQuote,
      idempotentReplay: true,
    };
  }

  // Lock subscription row to serialize against concurrent seat mutations/reductions.
  const lockedSub = await tx.query<any>(
    `SELECT * FROM subscriptions WHERE company_id = $1 FOR UPDATE`,
    [params.companyId]
  );
  if (lockedSub.rows.length === 0) {
    throw new AccountingError(404, 'Subscription not found.', 'SUBSCRIPTION_NOT_FOUND');
  }
  const sub = lockedSub.rows[0];

  const quote = await previewSeatPurchaseQuote(tx, {
    companyId: params.companyId,
    quantity: params.quantity,
    now,
  });

  const periodNote =
    quote.prorationRule === 'daily_half_up' && quote.remainingDays !== null && quote.totalPeriodDays !== null
      ? ` (prorated ${quote.remainingDays}/${quote.totalPeriodDays} days)`
      : '';

  const invoice = await createSubscriptionInvoice(tx, {
    companyId: params.companyId,
    subscriptionId: Number(sub.id),
    invoiceType: 'addon',
    planId: Number(sub.plan_id),
    billingCycle: quote.billingCycle,
    subtotal: quote.totalDue,
    prorationCredit: '0.00',
    priceVersionId: quote.priceVersionId,
    priceSource: quote.priceResolutionSource,
    now,
    notes: `Extra user seats: +${quote.quantity} (${quote.currentPurchasedSeats} -> ${quote.targetPurchasedSeats} purchased seats)${periodNote}. Activates on payment approval.`,
    metadata: quote.metadata as unknown as Record<string, unknown>,
    createdBy: params.createdBy,
    actorScope: 'owner',
  });

  await tx.query(
    `UPDATE subscription_invoices
        SET idempotency_key = $2,
            idempotency_request_hash = $3
      WHERE company_id = $1 AND id = $4`,
    [params.companyId, key, reqHash, invoice.id]
  );

  await writeSubscriptionAuditEvent(tx, {
    companyId: params.companyId,
    actorUserId: params.createdBy,
    actorUsername: `user:${params.createdBy}`,
    actorScope: 'owner',
    eventType: 'SEAT_PURCHASE_INVOICE_CREATED',
    entityType: 'subscription_invoices',
    entityId: Number(invoice.id),
    newState: {
      invoiceNumber: invoice.invoice_number,
      seatQuantity: quote.quantity,
      currentPurchasedSeats: quote.currentPurchasedSeats,
      targetPurchasedSeats: quote.targetPurchasedSeats,
      unitPrice: quote.unitPrice,
      totalDue: quote.totalDue,
      prorationRule: quote.prorationRule,
    },
  });

  return {
    invoice: { ...invoice, idempotency_key: key, idempotency_request_hash: reqHash },
    quote,
    idempotentReplay: false,
  };
}

/**
 * Validates that an approved seat-purchase invoice can still be applied against
 * the locked subscription row inside `verifyManualPayment`.
 */
export async function assertSeatPurchaseInvoiceStillValid(
  tx: Queryable,
  params: {
    lockedSubRow: any;
    invoiceRow: any;
    now: Date;
  }
): Promise<SeatPurchaseMetadata> {
  const { lockedSubRow, invoiceRow, now } = params;
  const meta = invoiceRow.metadata as SeatPurchaseMetadata;
  const qty = Number(meta?.seatQuantity ?? 0);
  if (!Number.isInteger(qty) || qty <= 0) {
    throw new AccountingError(409, 'Seat purchase invoice has invalid seat quantity metadata.', 'INVALID_SEAT_QUANTITY');
  }

  const effective = deriveEffectiveSubscriptionStatus(
    {
      status: lockedSubRow.status,
      trialEndsAt: toIsoOrNull(lockedSubRow.trial_ends_at),
      currentPeriodEnd: toIsoOrNull(lockedSubRow.current_period_end),
      graceEndsAt: toIsoOrNull(lockedSubRow.grace_ends_at),
      cancelAtPeriodEnd: Boolean(lockedSubRow.cancel_at_period_end),
    },
    now
  );
  if (effective.status === 'suspended' || effective.status === 'cancelled') {
    throw new AccountingError(
      409,
      `Cannot activate extra seats while subscription is ${effective.status}.`,
      'SUBSCRIPTION_NOT_ACTIVE'
    );
  }
  if (meta.basePeriodEnd) {
    const curEnd = toIsoOrNull(lockedSubRow.current_period_end);
    if (!curEnd || curEnd !== meta.basePeriodEnd) {
      throw new AccountingError(
        409,
        'The billing period has changed since this seat purchase invoice was issued. Reject this payment or issue a fresh invoice.',
        'SEAT_PERIOD_ROLLED_OVER'
      );
    }
  }

  const policy = await getSeatPolicy(tx);
  const currentPurchased = Number(lockedSubRow.purchased_extra_seats ?? 0);
  if (policy.maxPurchasedSeats !== null && currentPurchased + qty > policy.maxPurchasedSeats) {
    throw new AccountingError(
      409,
      `Activating +${qty} seats would exceed the configured maximum of ${policy.maxPurchasedSeats} purchased seats.`,
      'SEAT_QUANTITY_EXCEEDS_MAX'
    );
  }

  return meta;
}

/**
 * Atomically activates purchased extra seats on the locked subscription row.
 * Called ONLY from inside `verifyManualPayment` on platform admin approval.
 */
export async function applySeatPurchaseActivation(
  tx: Queryable,
  params: {
    companyId: number;
    subscriptionId: number;
    invoiceId: number;
    invoiceNumber: string;
    paymentSubmissionId: number;
    lockedSubRow: any;
    meta: SeatPurchaseMetadata;
    actor: { userId: number; username: string };
  }
): Promise<number> {
  const prevPurchased = Number(params.lockedSubRow.purchased_extra_seats ?? 0);
  const newPurchased = prevPurchased + Number(params.meta.seatQuantity);

  await tx.query(
    `UPDATE subscriptions
        SET purchased_extra_seats = $2,
            updated_at = NOW()
      WHERE company_id = $1 AND id = $3`,
    [params.companyId, newPurchased, params.subscriptionId]
  );

  await writeSubscriptionAuditEvent(tx, {
    companyId: params.companyId,
    actorUserId: params.actor.userId,
    actorUsername: params.actor.username,
    actorScope: 'platform_admin',
    eventType: 'SEATS_PURCHASED_ACTIVATED',
    entityType: 'subscriptions',
    entityId: params.subscriptionId,
    previousState: {
      purchasedExtraSeats: prevPurchased,
      adminGrantSeats: Number(params.lockedSubRow.extra_seats ?? 0),
    },
    newState: {
      purchasedExtraSeats: newPurchased,
      addedSeats: Number(params.meta.seatQuantity),
      adminGrantSeats: Number(params.lockedSubRow.extra_seats ?? 0),
      invoiceId: params.invoiceId,
      invoiceNumber: params.invoiceNumber,
      paymentSubmissionId: params.paymentSubmissionId,
    },
  });

  await enqueueSubscriptionNotification(tx, {
    companyId: params.companyId,
    subscriptionId: params.subscriptionId,
    invoiceId: params.invoiceId,
    paymentSubmissionId: params.paymentSubmissionId,
    eventType: 'payment_allocated',
    eventRef: params.invoiceNumber,
    eventIdempotencyKey: `sub:${params.subscriptionId}:seats_activated:${params.paymentSubmissionId}`,
    data: {
      invoiceNumber: params.invoiceNumber,
      amount: params.meta.proratedCharge,
      currency: params.meta.currency,
      seatQuantity: params.meta.seatQuantity,
      purchasedExtraSeats: newPurchased,
      activationSource: 'manual_payment',
    },
  });

  return newPurchased;
}

/**
 * Schedules a reduction of purchased extra seats effective from the next period.
 * NEVER deletes or deactivates existing users.
 */
export async function scheduleSeatReduction(
  tx: Queryable,
  params: {
    companyId: number;
    targetPurchasedSeats: number;
    actor: { userId: number; username: string };
    now?: Date;
  }
): Promise<{
  summary: TenantSeatSummary;
  warning: string | null;
}> {
  const now = params.now ?? new Date();
  const target = Number(params.targetPurchasedSeats);
  if (!Number.isInteger(target) || target < 0) {
    throw new AccountingError(
      400,
      'targetPurchasedSeats must be a whole number of 0 or more.',
      'INVALID_SEAT_QUANTITY'
    );
  }

  const subRes = await tx.query<any>(
    `SELECT * FROM subscriptions WHERE company_id = $1 FOR UPDATE`,
    [params.companyId]
  );
  if (subRes.rows.length === 0) {
    throw new AccountingError(404, 'Subscription not found.', 'SUBSCRIPTION_NOT_FOUND');
  }
  const sub = subRes.rows[0];
  const currentPurchased = Number(sub.purchased_extra_seats ?? 0);
  if (target >= currentPurchased) {
    throw new AccountingError(
      400,
      `Target purchased seats (${target}) must be lower than your current purchased seats (${currentPurchased}).`,
      'INVALID_SEAT_REDUCTION'
    );
  }

  const effectiveAt = toIsoOrNull(sub.current_period_end);
  await tx.query(
    `UPDATE subscriptions
        SET pending_purchased_extra_seats = $2,
            pending_seats_effective_at = $3::timestamptz,
            updated_at = NOW()
      WHERE company_id = $1 AND id = $4`,
    [params.companyId, target, effectiveAt, Number(sub.id)]
  );

  await writeSubscriptionAuditEvent(tx, {
    companyId: params.companyId,
    actorUserId: params.actor.userId,
    actorUsername: params.actor.username,
    actorScope: 'owner',
    eventType: 'SEAT_REDUCTION_SCHEDULED',
    entityType: 'subscriptions',
    entityId: Number(sub.id),
    previousState: {
      purchasedExtraSeats: currentPurchased,
      pendingPurchasedExtraSeats: sub.pending_purchased_extra_seats ?? null,
    },
    newState: {
      purchasedExtraSeats: currentPurchased,
      pendingPurchasedExtraSeats: target,
      pendingSeatsEffectiveAt: effectiveAt,
    },
  });

  const summary = await getTenantSeatSummary(tx, params.companyId, now);
  const warning = summary.wouldBeOverLimitAfterReduction
    ? `You currently have ${summary.activeUsers} active user(s), which exceeds the projected limit of ${summary.projectedLimitAfterReduction} by ${summary.overLimitByAfterReduction}. No users will be deleted automatically, but new invitations and reactivations will be blocked until active users are below the new limit.`
    : null;

  return { summary, warning };
}

export async function cancelScheduledSeatReduction(
  tx: Queryable,
  params: {
    companyId: number;
    actor: { userId: number; username: string };
    now?: Date;
  }
): Promise<TenantSeatSummary> {
  const now = params.now ?? new Date();
  const subRes = await tx.query<any>(
    `SELECT * FROM subscriptions WHERE company_id = $1 FOR UPDATE`,
    [params.companyId]
  );
  if (subRes.rows.length === 0) {
    throw new AccountingError(404, 'Subscription not found.', 'SUBSCRIPTION_NOT_FOUND');
  }
  const sub = subRes.rows[0];
  if (sub.pending_purchased_extra_seats === null || sub.pending_purchased_extra_seats === undefined) {
    throw new AccountingError(409, 'No scheduled seat reduction exists.', 'NO_PENDING_SEAT_REDUCTION');
  }

  await tx.query(
    `UPDATE subscriptions
        SET pending_purchased_extra_seats = NULL,
            pending_seats_effective_at = NULL,
            updated_at = NOW()
      WHERE company_id = $1 AND id = $2`,
    [params.companyId, Number(sub.id)]
  );

  await writeSubscriptionAuditEvent(tx, {
    companyId: params.companyId,
    actorUserId: params.actor.userId,
    actorUsername: params.actor.username,
    actorScope: 'owner',
    eventType: 'SEAT_REDUCTION_CANCELLED',
    entityType: 'subscriptions',
    entityId: Number(sub.id),
    previousState: {
      pendingPurchasedExtraSeats: Number(sub.pending_purchased_extra_seats),
      pendingSeatsEffectiveAt: toIsoOrNull(sub.pending_seats_effective_at),
    },
    newState: {
      pendingPurchasedExtraSeats: null,
      pendingSeatsEffectiveAt: null,
    },
  });

  return getTenantSeatSummary(tx, params.companyId, now);
}
