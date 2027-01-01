/**
 * PrintFlow Manager — Subscription Add-ons Full Lifecycle Service
 *
 * Enforces docs/SUBSCRIPTION_RULES.md:
 *   - All monetary math uses exact BigInt minor units (HALF_UP rounding).
 *   - Catalogue prices are versioned in `subscription_price_versions` (30-day
 *     minimum notice for increases, immediate decreases, immutable ledger).
 *   - Tenant purchases create immutable `subscription_invoices` rows with
 *     idempotency keys and advisory locks; entitlements unlock ONLY after
 *     manual payment approval inside the same transaction.
 *   - Reversals and full refund payouts revoke entitlements immediately.
 *   - Plan upgrades/downgrades never guess auto-refund/credit/termination rules:
 *     affected active add-ons are flagged for explicit commercial decision
 *     (`included_review_required` / `ineligible_review_required`).
 *   - Existing legacy `company_subscription_addons` rows keep working unchanged.
 */
import crypto from 'node:crypto';
import { AccountingError } from './accountingEngine.ts';
import { enqueueSubscriptionNotification } from './subscriptionNotificationService.ts';
import {
  PRICE_INCREASE_MIN_NOTICE_DAYS,
  recordPriceVersion,
  resolveEffectivePrice,
  syncEffectivePriceVersions,
  type PriceVersionRecord,
} from './subscriptionPricingService.ts';
import {
  ADDON_BILLING_PERIODS,
  ADDON_TYPES,
  allowedCyclesForBillingPeriod,
  calculateAddonProration,
  classifyAddonForPlanChange,
  classifyAddonForRenewal,
  evaluateAddonEligibilityForSubscription,
  formatExactMoneyCents,
  isValidAddonSlug,
  parseExactMoneyCents,
  type AddonBillingCycle,
  type AddonBillingPeriod,
  type AddonPlanChangeStatus,
  type AddonProrationResult,
  type AddonType,
} from './subscriptionAddonMath.ts';
import {
  createSubscriptionInvoice,
  deriveEffectiveSubscriptionStatus,
  getCompanySubscription,
  getPlanById,
  parseMoneyCents,
  writeSubscriptionAuditEvent,
  type ActorScope,
  type Queryable,
} from './subscriptionService.ts';

export interface SubscriptionAddonRecord {
  id: number;
  slug: string;
  displayName: string;
  description: string | null;
  addonType: AddonType;
  billingPeriod: AddonBillingPeriod;
  currency: string;
  monthlyPrice: string;
  annualPrice: string;
  compatibleTiers: string[];
  requiredEntitlements: string[];
  grantedEntitlements: string[];
  allowanceDelta: Record<string, unknown>;
  allowMultiple: boolean;
  isRecurring: boolean;
  isActive: boolean;
  retiredAt: string | null;
  retiredBy: number | null;
  retireReason: string | null;
  createdBy: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface PlatformAddonView extends SubscriptionAddonRecord {
  activeSubscriberCount: number;
  scheduledPriceChanges: PriceVersionRecord[];
  effectiveMonthlyPrice: string;
  effectiveAnnualPrice: string;
  effectiveOneTimePrice: string;
  monthlyPriceVersionId: number | null;
  annualPriceVersionId: number | null;
  oneTimePriceVersionId: number | null;
}

export interface CompanySubscriptionAddonRecord {
  id: number;
  companyId: number;
  subscriptionId: number;
  addonId: number;
  addonSlug: string;
  addonDisplayName: string;
  addonType: AddonType;
  addonIsActive: boolean;
  addonRetiredAt: string | null;
  isRecurring: boolean;
  quantity: number;
  status: 'active' | 'cancelled' | 'expired' | 'reversed' | 'refunded';
  billingCycle: AddonBillingCycle | null;
  unitPrice: string | null;
  currency: string | null;
  priceVersionId: number | null;
  sourceInvoiceId: number | null;
  sourcePaymentSubmissionId: number | null;
  activatedAt: string;
  expiresAt: string | null;
  cancelledAt: string | null;
  cancelAtPeriodEnd: boolean;
  cancelReason: string | null;
  reversedAt: string | null;
  refundedAt: string | null;
  planChangeStatus: AddonPlanChangeStatus | null;
  planChangeNote: string | null;
  grantedEntitlements: string[];
  allowanceDelta: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

function toIso(v: unknown): string | null {
  if (!v) return null;
  if (v instanceof Date) return v.toISOString();
  const d = new Date(String(v));
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function toStringArray(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  return Array.from(
    new Set(
      v
        .map(x => String(x ?? '').trim())
        .filter(Boolean)
    )
  );
}

function toPlainObject(v: unknown): Record<string, unknown> {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
  return v as Record<string, unknown>;
}

function sha256(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

async function acquireAdvisoryKey(tx: Queryable, namespace: string, key: string): Promise<void> {
  const digest = sha256(`${namespace}:${key}`);
  const intKey = BigInt.asIntN(64, BigInt(`0x${digest.slice(0, 16)}`));
  await tx.query(`SELECT pg_advisory_xact_lock($1::bigint)`, [intKey.toString()]);
}

function normalizeIdempotencyKey(raw: unknown): string | null {
  if (raw === undefined || raw === null) return null;
  const trimmed = String(raw).trim();
  if (!trimmed) return null;
  if (trimmed.length < 4 || trimmed.length > 128) {
    throw new AccountingError(
      400,
      'Idempotency key must be between 4 and 128 characters.',
      'INVALID_IDEMPOTENCY_KEY'
    );
  }
  return trimmed;
}

function parseAddonPriceCents(raw: unknown, field: string): bigint {
  if (raw === undefined || raw === null || String(raw).trim() === '') return 0n;
  let cents: bigint;
  try {
    cents = parseExactMoneyCents(raw as string | number);
  } catch {
    throw new AccountingError(400, `${field} must be a valid monetary amount (up to 2 decimals).`, 'INVALID_ADDON_PRICE');
  }
  if (cents < 0n) {
    throw new AccountingError(400, `${field} cannot be negative.`, 'INVALID_ADDON_PRICE');
  }
  return cents;
}

export function mapAddonRow(r: any): SubscriptionAddonRecord {
  const bpRaw = String(r.billing_period || (r.is_recurring === false ? 'one_time' : 'both'));
  const billingPeriod: AddonBillingPeriod = (ADDON_BILLING_PERIODS as readonly string[]).includes(bpRaw)
    ? (bpRaw as AddonBillingPeriod)
    : 'both';
  return {
    id: Number(r.id),
    slug: String(r.slug),
    displayName: String(r.display_name),
    description: r.description ? String(r.description) : null,
    addonType: String(r.addon_type) as AddonType,
    billingPeriod,
    currency: String(r.currency || 'MWK').toUpperCase(),
    monthlyPrice: formatExactMoneyCents(parseMoneyCents(r.monthly_price ?? '0.00')),
    annualPrice: formatExactMoneyCents(parseMoneyCents(r.annual_price ?? '0.00')),
    compatibleTiers: toStringArray(r.compatible_tiers),
    requiredEntitlements: toStringArray(r.required_entitlements),
    grantedEntitlements: toStringArray(r.granted_entitlements),
    allowanceDelta: toPlainObject(r.allowance_delta),
    allowMultiple: Boolean(r.allow_multiple),
    isRecurring: r.is_recurring !== false && billingPeriod !== 'one_time',
    isActive: Boolean(r.is_active),
    retiredAt: toIso(r.retired_at),
    retiredBy: r.retired_by !== null && r.retired_by !== undefined ? Number(r.retired_by) : null,
    retireReason: r.retire_reason ? String(r.retire_reason) : null,
    createdBy: r.created_by !== null && r.created_by !== undefined ? Number(r.created_by) : null,
    createdAt: toIso(r.created_at) || new Date().toISOString(),
    updatedAt: toIso(r.updated_at) || new Date().toISOString(),
  };
}

export function mapCompanyAddonRow(r: any): CompanySubscriptionAddonRecord {
  return {
    id: Number(r.id),
    companyId: Number(r.company_id),
    subscriptionId: Number(r.subscription_id),
    addonId: Number(r.addon_id),
    addonSlug: String(r.addon_slug ?? r.slug ?? ''),
    addonDisplayName: String(r.addon_display_name ?? r.display_name ?? ''),
    addonType: String(r.addon_type ?? 'module') as AddonType,
    addonIsActive: Boolean(r.addon_is_active ?? r.is_active ?? true),
    addonRetiredAt: toIso(r.addon_retired_at ?? r.retired_at),
    isRecurring: r.is_recurring !== false,
    quantity: Number(r.quantity || 1),
    status: String(r.status) as CompanySubscriptionAddonRecord['status'],
    billingCycle: r.billing_cycle ? (String(r.billing_cycle) as AddonBillingCycle) : null,
    unitPrice: r.unit_price !== null && r.unit_price !== undefined
      ? formatExactMoneyCents(parseMoneyCents(r.unit_price))
      : null,
    currency: r.currency ? String(r.currency).toUpperCase() : null,
    priceVersionId: r.price_version_id !== null && r.price_version_id !== undefined ? Number(r.price_version_id) : null,
    sourceInvoiceId: r.source_invoice_id !== null && r.source_invoice_id !== undefined ? Number(r.source_invoice_id) : null,
    sourcePaymentSubmissionId:
      r.source_payment_submission_id !== null && r.source_payment_submission_id !== undefined
        ? Number(r.source_payment_submission_id)
        : null,
    activatedAt: toIso(r.activated_at) || new Date().toISOString(),
    expiresAt: toIso(r.expires_at),
    cancelledAt: toIso(r.cancelled_at),
    cancelAtPeriodEnd: Boolean(r.cancel_at_period_end),
    cancelReason: r.cancel_reason ? String(r.cancel_reason) : null,
    reversedAt: toIso(r.reversed_at),
    refundedAt: toIso(r.refunded_at),
    planChangeStatus: r.plan_change_status ? (String(r.plan_change_status) as AddonPlanChangeStatus) : null,
    planChangeNote: r.plan_change_note ? String(r.plan_change_note) : null,
    grantedEntitlements: toStringArray(r.granted_entitlements),
    allowanceDelta: toPlainObject(r.allowance_delta),
    createdAt: toIso(r.created_at) || new Date().toISOString(),
    updatedAt: toIso(r.updated_at) || new Date().toISOString(),
  };
}

async function assertValidEntitlementKeys(tx: Queryable, keys: string[], field: string): Promise<void> {
  if (keys.length === 0) return;
  const res = await tx.query<{ key: string }>(
    `SELECT key FROM subscription_entitlements WHERE key = ANY($1::text[])`,
    [keys]
  );
  const found = new Set(res.rows.map(r => String(r.key)));
  const unknown = keys.filter(k => !found.has(k));
  if (unknown.length > 0) {
    throw new AccountingError(
      400,
      `Unknown entitlement key(s) in ${field}: ${unknown.join(', ')}.`,
      'INVALID_ENTITLEMENT_KEY'
    );
  }
}

async function assertValidCompatibleTiers(tx: Queryable, tiers: string[]): Promise<string[]> {
  const normalized = Array.from(new Set(tiers.map(t => String(t).trim().toLowerCase()).filter(Boolean)));
  if (normalized.length === 0) {
    throw new AccountingError(400, 'At least one eligible plan tier must be selected.', 'INVALID_COMPATIBLE_TIERS');
  }
  const res = await tx.query<{ slug: string }>(
    `SELECT LOWER(slug) AS slug FROM subscription_plans WHERE LOWER(slug) = ANY($1::text[])`,
    [normalized]
  );
  const valid = new Set(res.rows.map(r => String(r.slug)));
  const unknown = normalized.filter(t => !valid.has(t));
  if (unknown.length > 0) {
    throw new AccountingError(
      400,
      `Unknown eligible plan slug(s): ${unknown.join(', ')}.`,
      'INVALID_COMPATIBLE_TIERS'
    );
  }
  return normalized;
}

export async function getAddonById(tx: Queryable, addonId: number): Promise<SubscriptionAddonRecord | null> {
  const res = await tx.query<any>(`SELECT * FROM subscription_addons WHERE id = $1 LIMIT 1`, [addonId]);
  return res.rows.length > 0 ? mapAddonRow(res.rows[0]) : null;
}

export async function getAddonBySlug(tx: Queryable, slug: string): Promise<SubscriptionAddonRecord | null> {
  const normalized = String(slug || '').trim().toLowerCase();
  if (!normalized) return null;
  const res = await tx.query<any>(
    `SELECT * FROM subscription_addons WHERE LOWER(slug) = $1 LIMIT 1`,
    [normalized]
  );
  return res.rows.length > 0 ? mapAddonRow(res.rows[0]) : null;
}

// ─── Platform Admin Catalogue Management ─────────────────────────────────────

export async function listPlatformAddons(
  tx: Queryable,
  opts: { includeRetired?: boolean; now?: Date } = {}
): Promise<PlatformAddonView[]> {
  const now = opts.now ?? new Date();
  await syncEffectivePriceVersions(tx, now);
  const where = opts.includeRetired === false ? `WHERE sa.is_active = TRUE AND sa.retired_at IS NULL` : '';
  const res = await tx.query<any>(
    `SELECT sa.*,
            COALESCE((
              SELECT COUNT(*)::int
                FROM company_subscription_addons csa
               WHERE csa.addon_id = sa.id
                 AND csa.status = 'active'
                 AND (csa.expires_at IS NULL OR csa.expires_at > $1::timestamptz)
            ), 0) AS active_subscriber_count
       FROM subscription_addons sa
       ${where}
      ORDER BY sa.is_active DESC, sa.display_name ASC, sa.id ASC`,
    [now.toISOString()]
  );

  const schedRes = await tx.query<any>(
    `SELECT * FROM subscription_price_versions
      WHERE item_type = 'addon' AND status = 'scheduled' AND effective_from > $1::timestamptz
      ORDER BY effective_from ASC, version_number ASC`,
    [now.toISOString()]
  );
  const scheduledByKey = new Map<string, PriceVersionRecord[]>();
  for (const r of schedRes.rows) {
    const key = String(r.item_key).toLowerCase();
    if (!scheduledByKey.has(key)) scheduledByKey.set(key, []);
    scheduledByKey.get(key)!.push({
      id: Number(r.id),
      itemType: 'addon',
      itemKey: String(r.item_key),
      planId: null,
      billingCycle: String(r.billing_cycle) as PriceVersionRecord['billingCycle'],
      versionNumber: Number(r.version_number),
      unitPrice: formatExactMoneyCents(parseMoneyCents(r.unit_price)),
      currency: String(r.currency || 'MWK'),
      effectiveFrom: toIso(r.effective_from) || now.toISOString(),
      noticeSentAt: toIso(r.notice_sent_at),
      changeKind: String(r.change_kind) as PriceVersionRecord['changeKind'],
      status: String(r.status) as PriceVersionRecord['status'],
      defaultGrandfatherRule: String(r.default_grandfather_rule || 'until_next_renewal') as PriceVersionRecord['defaultGrandfatherRule'],
      annualPriceOverride: Boolean(r.annual_price_override),
      reason: r.reason ? String(r.reason) : null,
      createdBy: r.created_by ? Number(r.created_by) : null,
      createdAt: toIso(r.created_at) || now.toISOString(),
      cancelledBy: r.cancelled_by ? Number(r.cancelled_by) : null,
      cancelledAt: toIso(r.cancelled_at),
      cancelReason: r.cancel_reason ? String(r.cancel_reason) : null,
    });
  }

  const views: PlatformAddonView[] = [];
  for (const row of res.rows) {
    const addon = mapAddonRow(row);
    const [mPrice, aPrice, oPrice] = await Promise.all([
      addon.billingPeriod === 'monthly' || addon.billingPeriod === 'both'
        ? resolveEffectivePrice(tx, { itemType: 'addon', itemKey: addon.slug, billingCycle: 'monthly', asOf: now })
        : Promise.resolve(null),
      addon.billingPeriod === 'annual' || addon.billingPeriod === 'both'
        ? resolveEffectivePrice(tx, { itemType: 'addon', itemKey: addon.slug, billingCycle: 'annual', asOf: now })
        : Promise.resolve(null),
      addon.billingPeriod === 'one_time'
        ? resolveEffectivePrice(tx, { itemType: 'addon', itemKey: addon.slug, billingCycle: 'one_time', asOf: now })
        : Promise.resolve(null),
    ]);

    views.push({
      ...addon,
      activeSubscriberCount: Number(row.active_subscriber_count ?? 0),
      scheduledPriceChanges: scheduledByKey.get(addon.slug.toLowerCase()) ?? [],
      effectiveMonthlyPrice: mPrice ? mPrice.unitPrice : addon.monthlyPrice,
      effectiveAnnualPrice: aPrice ? aPrice.unitPrice : addon.annualPrice,
      effectiveOneTimePrice: oPrice ? oPrice.unitPrice : addon.monthlyPrice,
      monthlyPriceVersionId: mPrice?.priceVersionId ?? null,
      annualPriceVersionId: aPrice?.priceVersionId ?? null,
      oneTimePriceVersionId: oPrice?.priceVersionId ?? null,
    });
  }
  return views;
}

export async function createPlatformAddon(
  tx: Queryable,
  input: {
    slug: string;
    displayName: string;
    description?: string | null;
    addonType?: AddonType;
    billingPeriod?: AddonBillingPeriod;
    currency?: string;
    monthlyPrice?: string | number;
    annualPrice?: string | number;
    oneTimePrice?: string | number;
    compatibleTiers?: string[];
    requiredEntitlements?: string[];
    grantedEntitlements?: string[];
    allowanceDelta?: Record<string, unknown>;
    allowMultiple?: boolean;
    reason?: string | null;
  },
  actor: { userId: number; username: string },
  now: Date = new Date()
): Promise<SubscriptionAddonRecord> {
  const slug = String(input.slug || '').trim().toLowerCase();
  if (!isValidAddonSlug(slug)) {
    throw new AccountingError(
      400,
      'Add-on key must be 3–64 characters using lowercase letters, digits, dots, underscores, or hyphens.',
      'INVALID_ADDON_SLUG'
    );
  }
  const existing = await getAddonBySlug(tx, slug);
  if (existing) {
    throw new AccountingError(409, `Add-on '${slug}' already exists.`, 'ADDON_SLUG_EXISTS');
  }
  const displayName = String(input.displayName || '').trim();
  if (displayName.length < 2 || displayName.length > 140) {
    throw new AccountingError(400, 'displayName must be between 2 and 140 characters.', 'INVALID_DISPLAY_NAME');
  }
  const addonType = (input.addonType || 'module') as AddonType;
  if (!(ADDON_TYPES as readonly string[]).includes(addonType)) {
    throw new AccountingError(400, `addonType must be one of: ${ADDON_TYPES.join(', ')}.`, 'INVALID_ADDON_TYPE');
  }
  const billingPeriod = (input.billingPeriod || 'both') as AddonBillingPeriod;
  if (!(ADDON_BILLING_PERIODS as readonly string[]).includes(billingPeriod)) {
    throw new AccountingError(
      400,
      `billingPeriod must be one of: ${ADDON_BILLING_PERIODS.join(', ')}.`,
      'INVALID_BILLING_PERIOD'
    );
  }
  const currency = String(input.currency || 'MWK').trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) {
    throw new AccountingError(400, 'currency must be a 3-letter ISO code.', 'INVALID_CURRENCY');
  }

  const compatibleTiers = await assertValidCompatibleTiers(tx, input.compatibleTiers ?? ['gold']);
  const requiredEntitlements = toStringArray(input.requiredEntitlements ?? []);
  const grantedEntitlements = toStringArray(input.grantedEntitlements ?? []);
  await assertValidEntitlementKeys(tx, requiredEntitlements, 'requiredEntitlements');
  await assertValidEntitlementKeys(tx, grantedEntitlements, 'grantedEntitlements');

  const allowanceDelta = toPlainObject(input.allowanceDelta);
  if (addonType === 'module' && grantedEntitlements.length === 0) {
    throw new AccountingError(
      400,
      'Module add-ons must grant at least one entitlement key.',
      'GRANTED_ENTITLEMENTS_REQUIRED'
    );
  }

  const monthlyCents =
    billingPeriod === 'one_time'
      ? parseAddonPriceCents(input.oneTimePrice ?? input.monthlyPrice, 'oneTimePrice')
      : parseAddonPriceCents(input.monthlyPrice, 'monthlyPrice');
  const annualCents =
    billingPeriod === 'one_time'
      ? 0n
      : parseAddonPriceCents(input.annualPrice, 'annualPrice');
  const isRecurring = billingPeriod !== 'one_time';

  const insertRes = await tx.query<any>(
    `INSERT INTO subscription_addons (
       slug, display_name, description, addon_type, billing_period, currency,
       monthly_price, annual_price, compatible_tiers, required_entitlements,
       granted_entitlements, allowance_delta, allow_multiple, is_recurring,
       is_active, created_by
     ) VALUES (
       $1, $2, $3, $4, $5, $6,
       $7::NUMERIC(14,2), $8::NUMERIC(14,2), $9::jsonb, $10::jsonb,
       $11::jsonb, $12::jsonb, $13, $14,
       TRUE, $15
     )
     RETURNING *`,
    [
      slug,
      displayName,
      input.description ? String(input.description).trim() : null,
      addonType,
      billingPeriod,
      currency,
      formatExactMoneyCents(monthlyCents),
      formatExactMoneyCents(annualCents),
      JSON.stringify(compatibleTiers),
      JSON.stringify(requiredEntitlements),
      JSON.stringify(grantedEntitlements),
      JSON.stringify(allowanceDelta),
      Boolean(input.allowMultiple),
      isRecurring,
      actor.userId,
    ]
  );
  const addon = mapAddonRow(insertRes.rows[0]);

  const reason = input.reason ? String(input.reason).trim() : `Initial add-on catalogue creation for ${slug}`;
  const cycles = allowedCyclesForBillingPeriod(billingPeriod);
  for (const cycle of cycles) {
    const unitPrice =
      cycle === 'annual' ? formatExactMoneyCents(annualCents) : formatExactMoneyCents(monthlyCents);
    await recordPriceVersion(tx, {
      itemType: 'addon',
      itemKey: addon.slug,
      billingCycle: cycle,
      unitPrice,
      currency: addon.currency,
      effectiveFrom: now,
      defaultGrandfatherRule: cycle === 'one_time' ? 'none' : 'until_next_renewal',
      reason,
      actor,
      now,
    });
  }

  await writeSubscriptionAuditEvent(tx, {
    companyId: null,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    actorScope: 'platform_admin',
    eventType: 'ADDON_CREATED',
    entityType: 'subscription_addons',
    entityId: addon.id,
    newState: addon as unknown as Record<string, unknown>,
    reason,
  });

  return addon;
}

export async function updatePlatformAddon(
  tx: Queryable,
  addonId: number,
  input: {
    displayName?: string;
    description?: string | null;
    billingPeriod?: AddonBillingPeriod;
    compatibleTiers?: string[];
    requiredEntitlements?: string[];
    grantedEntitlements?: string[];
    allowanceDelta?: Record<string, unknown>;
    allowMultiple?: boolean;
    monthlyPrice?: string | number;
    annualPrice?: string | number;
    oneTimePrice?: string | number;
    effectiveFrom?: string | Date | null;
    notifyTenants?: boolean;
    reason?: string | null;
  },
  actor: { userId: number; username: string },
  now: Date = new Date()
): Promise<{
  addon: SubscriptionAddonRecord;
  priceChanges: Array<{ cycle: AddonBillingCycle; appliedImmediately: boolean; changeKind: string; version: PriceVersionRecord; notificationsQueued: number }>;
}> {
  const locked = await tx.query<any>(
    `SELECT * FROM subscription_addons WHERE id = $1 FOR UPDATE`,
    [addonId]
  );
  if (locked.rows.length === 0) {
    throw new AccountingError(404, 'Add-on not found.', 'ADDON_NOT_FOUND');
  }
  const previous = mapAddonRow(locked.rows[0]);

  const displayName =
    input.displayName !== undefined ? String(input.displayName).trim() : previous.displayName;
  if (displayName.length < 2 || displayName.length > 140) {
    throw new AccountingError(400, 'displayName must be between 2 and 140 characters.', 'INVALID_DISPLAY_NAME');
  }
  const description =
    input.description !== undefined
      ? input.description ? String(input.description).trim() : null
      : previous.description;
  const billingPeriod =
    input.billingPeriod !== undefined ? input.billingPeriod : previous.billingPeriod;
  if (!(ADDON_BILLING_PERIODS as readonly string[]).includes(billingPeriod)) {
    throw new AccountingError(
      400,
      `billingPeriod must be one of: ${ADDON_BILLING_PERIODS.join(', ')}.`,
      'INVALID_BILLING_PERIOD'
    );
  }
  const compatibleTiers =
    input.compatibleTiers !== undefined
      ? await assertValidCompatibleTiers(tx, input.compatibleTiers)
      : previous.compatibleTiers;
  const requiredEntitlements =
    input.requiredEntitlements !== undefined
      ? toStringArray(input.requiredEntitlements)
      : previous.requiredEntitlements;
  const grantedEntitlements =
    input.grantedEntitlements !== undefined
      ? toStringArray(input.grantedEntitlements)
      : previous.grantedEntitlements;
  await assertValidEntitlementKeys(tx, requiredEntitlements, 'requiredEntitlements');
  await assertValidEntitlementKeys(tx, grantedEntitlements, 'grantedEntitlements');

  if (previous.addonType === 'module' && grantedEntitlements.length === 0) {
    throw new AccountingError(
      400,
      'Module add-ons must grant at least one entitlement key.',
      'GRANTED_ENTITLEMENTS_REQUIRED'
    );
  }

  const allowanceDelta =
    input.allowanceDelta !== undefined ? toPlainObject(input.allowanceDelta) : previous.allowanceDelta;
  const allowMultiple =
    input.allowMultiple !== undefined ? Boolean(input.allowMultiple) : previous.allowMultiple;
  const isRecurring = billingPeriod !== 'one_time';

  const priceChanges: Array<{
    cycle: AddonBillingCycle;
    appliedImmediately: boolean;
    changeKind: string;
    version: PriceVersionRecord;
    notificationsQueued: number;
  }> = [];

  const priceReason = input.reason ? String(input.reason).trim() : `Price update for add-on ${previous.slug}`;
  const requestedPrices: Array<{ cycle: AddonBillingCycle; raw: string | number }> = [];
  if (billingPeriod === 'one_time') {
    if (input.oneTimePrice !== undefined) requestedPrices.push({ cycle: 'one_time', raw: input.oneTimePrice });
    else if (input.monthlyPrice !== undefined) requestedPrices.push({ cycle: 'one_time', raw: input.monthlyPrice });
  } else {
    if (input.monthlyPrice !== undefined && (billingPeriod === 'monthly' || billingPeriod === 'both')) {
      requestedPrices.push({ cycle: 'monthly', raw: input.monthlyPrice });
    }
    if (input.annualPrice !== undefined && (billingPeriod === 'annual' || billingPeriod === 'both')) {
      requestedPrices.push({ cycle: 'annual', raw: input.annualPrice });
    }
  }

  let nextCachedMonthly = previous.monthlyPrice;
  let nextCachedAnnual = previous.annualPrice;

  for (const item of requestedPrices) {
    const cents = parseAddonPriceCents(item.raw, `${item.cycle}Price`);
    const formatted = formatExactMoneyCents(cents);
    const currentResolved = await resolveEffectivePrice(tx, {
      itemType: 'addon',
      itemKey: previous.slug,
      billingCycle: item.cycle,
      asOf: now,
    });
    if (
      currentResolved.priceVersionId !== null &&
      parseMoneyCents(currentResolved.unitPrice) === cents &&
      !input.effectiveFrom
    ) {
      continue;
    }
    const rec = await recordPriceVersion(tx, {
      itemType: 'addon',
      itemKey: previous.slug,
      planDisplayName: displayName,
      billingCycle: item.cycle,
      unitPrice: formatted,
      currency: previous.currency,
      effectiveFrom: input.effectiveFrom ?? null,
      notifyTenants: input.notifyTenants === true,
      defaultGrandfatherRule: item.cycle === 'one_time' ? 'none' : 'until_next_renewal',
      reason: priceReason,
      actor,
      now,
    });
    priceChanges.push({ cycle: item.cycle, ...rec });
    if (rec.appliedImmediately) {
      if (item.cycle === 'annual') nextCachedAnnual = formatted;
      else nextCachedMonthly = formatted;
    }
  }

  const updRes = await tx.query<any>(
    `UPDATE subscription_addons
        SET display_name = $2,
            description = $3,
            billing_period = $4,
            compatible_tiers = $5::jsonb,
            required_entitlements = $6::jsonb,
            granted_entitlements = $7::jsonb,
            allowance_delta = $8::jsonb,
            allow_multiple = $9,
            is_recurring = $10,
            monthly_price = $11::NUMERIC(14,2),
            annual_price = $12::NUMERIC(14,2),
            updated_at = NOW()
      WHERE id = $1
      RETURNING *`,
    [
      addonId,
      displayName,
      description,
      billingPeriod,
      JSON.stringify(compatibleTiers),
      JSON.stringify(requiredEntitlements),
      JSON.stringify(grantedEntitlements),
      JSON.stringify(allowanceDelta),
      allowMultiple,
      isRecurring,
      nextCachedMonthly,
      nextCachedAnnual,
    ]
  );
  const updated = mapAddonRow(updRes.rows[0]);

  await writeSubscriptionAuditEvent(tx, {
    companyId: null,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    actorScope: 'platform_admin',
    eventType: 'ADDON_UPDATED',
    entityType: 'subscription_addons',
    entityId: addonId,
    previousState: previous as unknown as Record<string, unknown>,
    newState: {
      ...(updated as unknown as Record<string, unknown>),
      priceVersionsCreated: priceChanges.map(p => ({
        cycle: p.cycle,
        versionId: p.version.id,
        unitPrice: p.version.unitPrice,
        effectiveFrom: p.version.effectiveFrom,
        status: p.version.status,
      })),
    },
    reason: input.reason ?? null,
  });

  return { addon: updated, priceChanges };
}

export async function retirePlatformAddon(
  tx: Queryable,
  addonId: number,
  params: { reason: string; actor: { userId: number; username: string } }
): Promise<SubscriptionAddonRecord> {
  const reason = String(params.reason || '').trim();
  if (reason.length < 3) {
    throw new AccountingError(
      400,
      'A reason of at least 3 characters is required to retire an add-on.',
      'RETIRE_REASON_REQUIRED'
    );
  }
  const locked = await tx.query<any>(
    `SELECT * FROM subscription_addons WHERE id = $1 FOR UPDATE`,
    [addonId]
  );
  if (locked.rows.length === 0) {
    throw new AccountingError(404, 'Add-on not found.', 'ADDON_NOT_FOUND');
  }
  const prev = mapAddonRow(locked.rows[0]);
  if (!prev.isActive && prev.retiredAt) {
    return prev;
  }
  const upd = await tx.query<any>(
    `UPDATE subscription_addons
        SET is_active = FALSE,
            retired_at = COALESCE(retired_at, NOW()),
            retired_by = $2,
            retire_reason = $3,
            updated_at = NOW()
      WHERE id = $1
      RETURNING *`,
    [addonId, params.actor.userId, reason]
  );
  const retired = mapAddonRow(upd.rows[0]);

  await writeSubscriptionAuditEvent(tx, {
    companyId: null,
    actorUserId: params.actor.userId,
    actorUsername: params.actor.username,
    actorScope: 'platform_admin',
    eventType: 'ADDON_RETIRED',
    entityType: 'subscription_addons',
    entityId: addonId,
    previousState: { isActive: prev.isActive, retiredAt: prev.retiredAt },
    newState: { isActive: false, retiredAt: retired.retiredAt, retireReason: reason },
    reason,
  });
  return retired;
}

export async function reactivatePlatformAddon(
  tx: Queryable,
  addonId: number,
  params: { reason?: string | null; actor: { userId: number; username: string } }
): Promise<SubscriptionAddonRecord> {
  const locked = await tx.query<any>(
    `SELECT * FROM subscription_addons WHERE id = $1 FOR UPDATE`,
    [addonId]
  );
  if (locked.rows.length === 0) {
    throw new AccountingError(404, 'Add-on not found.', 'ADDON_NOT_FOUND');
  }
  const prev = mapAddonRow(locked.rows[0]);
  if (prev.isActive && !prev.retiredAt) {
    return prev;
  }
  const upd = await tx.query<any>(
    `UPDATE subscription_addons
        SET is_active = TRUE,
            retired_at = NULL,
            retired_by = NULL,
            retire_reason = NULL,
            updated_at = NOW()
      WHERE id = $1
      RETURNING *`,
    [addonId]
  );
  const active = mapAddonRow(upd.rows[0]);
  await writeSubscriptionAuditEvent(tx, {
    companyId: null,
    actorUserId: params.actor.userId,
    actorUsername: params.actor.username,
    actorScope: 'platform_admin',
    eventType: 'ADDON_REACTIVATED',
    entityType: 'subscription_addons',
    entityId: addonId,
    previousState: { isActive: prev.isActive, retiredAt: prev.retiredAt },
    newState: { isActive: true, retiredAt: null },
    reason: params.reason ?? null,
  });
  return active;
}

// ─── Tenant Queries, Preview, Purchase & Cancellation ────────────────────────

export async function listCompanyAddons(
  tx: Queryable,
  companyId: number,
  opts: { includeInactive?: boolean } = {}
): Promise<CompanySubscriptionAddonRecord[]> {
  const where = opts.includeInactive === false ? `AND csa.status = 'active'` : '';
  const res = await tx.query<any>(
    `SELECT csa.*,
            sa.slug AS addon_slug,
            sa.display_name AS addon_display_name,
            sa.addon_type,
            sa.is_active AS addon_is_active,
            sa.retired_at AS addon_retired_at,
            sa.is_recurring,
            sa.granted_entitlements,
            sa.allowance_delta
       FROM company_subscription_addons csa
       JOIN subscription_addons sa ON sa.id = csa.addon_id
      WHERE csa.company_id = $1
        ${where}
      ORDER BY CASE WHEN csa.status = 'active' THEN 0 ELSE 1 END,
               csa.activated_at DESC,
               csa.id DESC`,
    [companyId]
  );
  return res.rows.map(mapCompanyAddonRow);
}

export async function listTenantAddonCatalogue(
  tx: Queryable,
  params: { companyId: number; now?: Date }
) {
  const now = params.now ?? new Date();
  await syncEffectivePriceVersions(tx, now);

  const sub = await getCompanySubscription(tx, params.companyId);
  const effectiveSub = sub
    ? deriveEffectiveSubscriptionStatus(sub, now)
    : null;
  const plan = sub ? await getPlanById(tx, sub.planId) : null;
  const planSlug = plan ? plan.slug : '';
  const planFeatures: Record<string, boolean> =
    plan && plan.features && typeof plan.features === 'object' ? (plan.features as Record<string, boolean>) : {};

  const owned = await listCompanyAddons(tx, params.companyId, { includeInactive: true });
  const activeOwnedSlugs = new Set(
    owned
      .filter(a => a.status === 'active' && (!a.expiresAt || new Date(a.expiresAt).getTime() > now.getTime()))
      .map(a => a.addonSlug.toLowerCase())
  );

  // Also flag any open/pending addon invoices so the tenant UI can link directly to Invoices & Payments.
  const openInvRes = await tx.query<any>(
    `SELECT id, invoice_number, status, total_amount, currency, metadata
       FROM subscription_invoices
      WHERE company_id = $1
        AND invoice_type = 'addon'
        AND status IN ('open', 'pending_verification', 'rejected')
      ORDER BY id DESC`,
    [params.companyId]
  );
  const openInvoiceBySlug = new Map<string, { id: number; invoiceNumber: string; status: string; totalAmount: string; currency: string }>();
  for (const inv of openInvRes.rows) {
    const slug = String(inv.metadata?.addonSlug || '').toLowerCase();
    if (slug && !openInvoiceBySlug.has(slug)) {
      openInvoiceBySlug.set(slug, {
        id: Number(inv.id),
        invoiceNumber: String(inv.invoice_number),
        status: String(inv.status),
        totalAmount: formatExactMoneyCents(parseMoneyCents(inv.total_amount)),
        currency: String(inv.currency || 'MWK'),
      });
    }
  }

  const catalogueRes = await tx.query<any>(
    `SELECT * FROM subscription_addons
      WHERE (is_active = TRUE AND retired_at IS NULL)
         OR id IN (
           SELECT addon_id FROM company_subscription_addons
            WHERE company_id = $1 AND status = 'active'
         )
      ORDER BY is_active DESC, display_name ASC, id ASC`,
    [params.companyId]
  );

  const items = [];
  for (const row of catalogueRes.rows) {
    const addon = mapAddonRow(row);
    const cycles = allowedCyclesForBillingPeriod(addon.billingPeriod);
    const prices: Record<string, { unitPrice: string; currency: string; isConfigured: boolean; priceVersionId: number | null; priceSource: string; scheduledNext: PriceVersionRecord | null }> = {};
    for (const cycle of cycles) {
      const resolved = await resolveEffectivePrice(tx, {
        companyId: params.companyId,
        itemType: 'addon',
        itemKey: addon.slug,
        billingCycle: cycle,
        asOf: now,
        isRenewal: false,
      });
      prices[cycle] = {
        unitPrice: resolved.unitPrice,
        currency: resolved.currency,
        isConfigured: parseMoneyCents(resolved.unitPrice) > 0n,
        priceVersionId: resolved.priceVersionId,
        priceSource: resolved.source,
        scheduledNext: resolved.scheduledNext,
      };
    }

    const eligibility = evaluateAddonEligibilityForSubscription({
      addon,
      planSlug,
      planFeatures,
      subscriptionStatus: effectiveSub?.status || 'none',
      activeAddonSlugs: activeOwnedSlugs,
    });

    items.push({
      ...addon,
      allowedBillingCycles: cycles,
      prices,
      eligibility,
      openInvoice: openInvoiceBySlug.get(addon.slug.toLowerCase()) ?? null,
    });
  }

  return {
    subscriptionStatus: effectiveSub?.status ?? null,
    planSlug,
    planDisplayName: plan?.displayName ?? null,
    billingCycle: sub?.billingCycle ?? null,
    currentPeriodStart: sub?.currentPeriodStart ?? null,
    currentPeriodEnd: sub?.currentPeriodEnd ?? null,
    minPriceIncreaseNoticeDays: PRICE_INCREASE_MIN_NOTICE_DAYS,
    catalogue: items,
    ownedAddons: owned,
  };
}

export async function previewAddonPurchase(
  tx: Queryable,
  params: {
    companyId: number;
    addonSlug: string;
    billingCycle?: AddonBillingCycle;
    quantity?: number;
    now?: Date;
  }
): Promise<{
  addon: SubscriptionAddonRecord;
  billingCycle: AddonBillingCycle;
  currency: string;
  unitPrice: string;
  priceVersionId: number | null;
  priceVersionNumber: number | null;
  priceSource: string;
  scheduledNext: PriceVersionRecord | null;
  periodStart: string | null;
  periodEnd: string | null;
  proration: AddonProrationResult;
}> {
  const now = params.now ?? new Date();
  await syncEffectivePriceVersions(tx, now);

  const addon = await getAddonBySlug(tx, params.addonSlug);
  if (!addon) {
    throw new AccountingError(404, 'Add-on not found.', 'ADDON_NOT_FOUND');
  }
  const sub = await getCompanySubscription(tx, params.companyId);
  if (!sub) {
    throw new AccountingError(404, 'Subscription not found.', 'SUBSCRIPTION_NOT_FOUND');
  }
  const effectiveSub = deriveEffectiveSubscriptionStatus(sub, now);
  const plan = await getPlanById(tx, sub.planId);
  if (!plan) {
    throw new AccountingError(404, 'Current plan not found.', 'PLAN_NOT_FOUND');
  }

  const allowedCycles = allowedCyclesForBillingPeriod(addon.billingPeriod);
  const requestedCycle: AddonBillingCycle =
    params.billingCycle ??
    (addon.billingPeriod === 'one_time'
      ? 'one_time'
      : sub.billingCycle === 'annual' && allowedCycles.includes('annual')
        ? 'annual'
        : allowedCycles[0]);

  const quantity = Math.floor(Number(params.quantity ?? 1));
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 1000) {
    throw new AccountingError(400, 'quantity must be an integer between 1 and 1000.', 'INVALID_QUANTITY');
  }
  if (!addon.allowMultiple && quantity > 1) {
    throw new AccountingError(
      400,
      `Add-on '${addon.displayName}' does not allow multiple quantities.`,
      'ADDON_QUANTITY_NOT_ALLOWED'
    );
  }

  const ownedRes = await tx.query<{ slug: string }>(
    `SELECT LOWER(sa.slug) AS slug
       FROM company_subscription_addons csa
       JOIN subscription_addons sa ON sa.id = csa.addon_id
      WHERE csa.company_id = $1
        AND csa.status = 'active'
        AND (csa.expires_at IS NULL OR csa.expires_at > $2::timestamptz)`,
    [params.companyId, now.toISOString()]
  );
  const activeSlugs = new Set(ownedRes.rows.map(r => String(r.slug)));

  const eligibility = evaluateAddonEligibilityForSubscription({
    addon,
    planSlug: plan.slug,
    planFeatures: (plan.features || {}) as Record<string, boolean>,
    subscriptionStatus: effectiveSub.status,
    activeAddonSlugs: activeSlugs,
    billingCycle: requestedCycle,
  });
  if (!eligibility.allowed) {
    throw new AccountingError(409, eligibility.reason || 'Add-on is not eligible.', eligibility.code || 'ADDON_NOT_ELIGIBLE');
  }

  const resolvedPrice = await resolveEffectivePrice(tx, {
    companyId: params.companyId,
    itemType: 'addon',
    itemKey: addon.slug,
    billingCycle: requestedCycle,
    asOf: now,
    isRenewal: false,
  });
  if (parseMoneyCents(resolvedPrice.unitPrice) <= 0n) {
    throw new AccountingError(
      409,
      `Pricing for add-on '${addon.displayName}' (${requestedCycle}) has not been configured yet.`,
      'ADDON_PRICE_NOT_CONFIGURED'
    );
  }

  const periodStart = sub.currentPeriodStart ? new Date(sub.currentPeriodStart) : now;
  const periodEnd = sub.currentPeriodEnd ? new Date(sub.currentPeriodEnd) : null;
  if (requestedCycle !== 'one_time') {
    if (!periodEnd || Number.isNaN(periodEnd.getTime()) || periodEnd.getTime() <= now.getTime()) {
      throw new AccountingError(
        409,
        'An active billing period window is required to prorate this recurring add-on.',
        'SUBSCRIPTION_PERIOD_MISSING'
      );
    }
  }

  const proration = calculateAddonProration({
    unitPrice: resolvedPrice.unitPrice,
    quantity,
    billingCycle: requestedCycle,
    periodStart,
    periodEnd: periodEnd ?? periodStart,
    now,
  });

  if (parseMoneyCents(proration.proratedAmount) <= 0n) {
    throw new AccountingError(
      409,
      'Calculated prorated amount is zero (period is ending). Please wait for renewal before purchasing this add-on.',
      'ADDON_PRORATION_ZERO'
    );
  }

  return {
    addon,
    billingCycle: requestedCycle,
    currency: resolvedPrice.currency,
    unitPrice: resolvedPrice.unitPrice,
    priceVersionId: resolvedPrice.priceVersionId,
    priceVersionNumber: resolvedPrice.versionNumber,
    priceSource: resolvedPrice.source,
    scheduledNext: resolvedPrice.scheduledNext,
    periodStart: requestedCycle === 'one_time' ? null : periodStart.toISOString(),
    periodEnd: requestedCycle === 'one_time' || !periodEnd ? null : periodEnd.toISOString(),
    proration,
  };
}

export async function createAddonPurchaseInvoice(
  tx: Queryable,
  params: {
    companyId: number;
    addonSlug: string;
    billingCycle?: AddonBillingCycle;
    quantity?: number;
    idempotencyKey?: string | null;
    actor: { userId: number; username: string; scope: ActorScope };
    now?: Date;
  }
) {
  const now = params.now ?? new Date();
  const idempotencyKey = normalizeIdempotencyKey(params.idempotencyKey);
  const slug = String(params.addonSlug || '').trim().toLowerCase();
  const qty = Math.floor(Number(params.quantity ?? 1));
  const reqHash = sha256(
    JSON.stringify({
      v: 1,
      invoiceType: 'addon',
      addonSlug: slug,
      billingCycle: params.billingCycle ?? null,
      quantity: qty,
    })
  );

  // Serialize per-company addon invoice creation (idempotency & duplicate guard).
  await acquireAdvisoryKey(tx, 'addon_invoice', `${params.companyId}:${idempotencyKey ?? slug}`);

  if (idempotencyKey) {
    const replay = await tx.query<any>(
      `SELECT * FROM subscription_invoices
        WHERE company_id = $1 AND invoice_type = 'addon' AND idempotency_key = $2
        LIMIT 1`,
      [params.companyId, idempotencyKey]
    );
    if (replay.rows.length > 0) {
      const existing = replay.rows[0];
      if (existing.idempotency_request_hash && existing.idempotency_request_hash !== reqHash) {
        throw new AccountingError(
          409,
          'This Idempotency-Key was already used with a different add-on purchase request.',
          'IDEMPOTENCY_KEY_REUSED'
        );
      }
      return { invoice: existing, idempotentReplay: true, proration: existing.metadata?.proration ?? null };
    }
  }

  // Prevent duplicate open/pending invoice for the same add-on.
  const openDup = await tx.query<{ id: number; invoice_number: string }>(
    `SELECT id, invoice_number
       FROM subscription_invoices
      WHERE company_id = $1
        AND invoice_type = 'addon'
        AND status IN ('open', 'pending_verification')
        AND LOWER(COALESCE(metadata->>'addonSlug', '')) = $2
      LIMIT 1`,
    [params.companyId, slug]
  );
  if (openDup.rows.length > 0) {
    throw new AccountingError(
      409,
      `An open add-on invoice (${openDup.rows[0].invoice_number}) already exists for this add-on. Pay or void it before creating another.`,
      'ADDON_INVOICE_ALREADY_OPEN'
    );
  }

  const preview = await previewAddonPurchase(tx, {
    companyId: params.companyId,
    addonSlug: slug,
    billingCycle: params.billingCycle,
    quantity: qty,
    now,
  });

  const sub = await getCompanySubscription(tx, params.companyId);
  if (!sub) {
    throw new AccountingError(404, 'Subscription not found.', 'SUBSCRIPTION_NOT_FOUND');
  }

  const invoice = await createSubscriptionInvoice(tx, {
    companyId: params.companyId,
    subscriptionId: sub.id,
    invoiceType: 'addon',
    planId: null,
    billingCycle: preview.billingCycle,
    subtotal: preview.proration.proratedAmount,
    prorationCredit: '0.00',
    priceVersionId: preview.priceVersionId,
    priceSource: preview.priceSource,
    now,
    notes:
      preview.billingCycle === 'one_time'
        ? `One-time add-on: ${preview.addon.displayName} (qty ${preview.proration.quantity})`
        : `Prorated add-on: ${preview.addon.displayName} (${preview.proration.remainingDays}/${preview.proration.totalDays} days remaining, qty ${preview.proration.quantity})`,
    metadata: {
      pricingSource: 'server',
      addonPurchase: true,
      addonId: preview.addon.id,
      addonSlug: preview.addon.slug,
      addonDisplayName: preview.addon.displayName,
      addonType: preview.addon.addonType,
      isRecurring: preview.addon.isRecurring,
      quantity: preview.proration.quantity,
      unitPrice: preview.unitPrice,
      currency: preview.currency,
      billingCycle: preview.billingCycle,
      periodStart: preview.periodStart,
      periodEnd: preview.periodEnd,
      proration: preview.proration,
      priceVersionId: preview.priceVersionId,
      priceVersionNumber: preview.priceVersionNumber,
      priceResolutionSource: preview.priceSource,
      grantedEntitlements: preview.addon.grantedEntitlements,
    },
    createdBy: params.actor.userId,
    actorScope: params.actor.scope,
  });

  if (idempotencyKey) {
    await tx.query(
      `UPDATE subscription_invoices
          SET idempotency_key = $2,
              idempotency_request_hash = $3
        WHERE company_id = $1 AND id = $4`,
      [params.companyId, idempotencyKey, reqHash, invoice.id]
    );
  }

  await writeSubscriptionAuditEvent(tx, {
    companyId: params.companyId,
    actorUserId: params.actor.userId,
    actorUsername: params.actor.username,
    actorScope: params.actor.scope,
    eventType: 'ADDON_INVOICE_REQUESTED',
    entityType: 'subscription_invoices',
    entityId: Number(invoice.id),
    newState: {
      invoiceNumber: invoice.invoice_number,
      addonId: preview.addon.id,
      addonSlug: preview.addon.slug,
      billingCycle: preview.billingCycle,
      quantity: preview.proration.quantity,
      proratedAmount: preview.proration.proratedAmount,
      currency: preview.currency,
      periodEnd: preview.periodEnd,
    },
  });

  return {
    invoice: {
      ...invoice,
      idempotency_key: idempotencyKey,
      idempotency_request_hash: idempotencyKey ? reqHash : null,
    },
    idempotentReplay: false,
    proration: preview.proration,
  };
}

export async function cancelTenantAddonAtPeriodEnd(
  tx: Queryable,
  params: {
    companyId: number;
    companyAddonId: number;
    reason?: string | null;
    actor: { userId: number; username: string; scope: ActorScope };
    now?: Date;
  }
): Promise<CompanySubscriptionAddonRecord> {
  const now = params.now ?? new Date();
  const res = await tx.query<any>(
    `SELECT csa.*, sa.slug AS addon_slug, sa.display_name AS addon_display_name,
            sa.addon_type, sa.is_active AS addon_is_active, sa.retired_at AS addon_retired_at,
            sa.is_recurring, sa.granted_entitlements, sa.allowance_delta
       FROM company_subscription_addons csa
       JOIN subscription_addons sa ON sa.id = csa.addon_id
      WHERE csa.company_id = $1 AND csa.id = $2
      FOR UPDATE OF csa`,
    [params.companyId, params.companyAddonId]
  );
  if (res.rows.length === 0) {
    throw new AccountingError(404, 'Add-on subscription not found.', 'COMPANY_ADDON_NOT_FOUND');
  }
  const existing = mapCompanyAddonRow(res.rows[0]);
  if (existing.status !== 'active') {
    throw new AccountingError(
      409,
      `Cannot cancel an add-on that is already ${existing.status}.`,
      'ADDON_NOT_ACTIVE'
    );
  }
  if (!existing.isRecurring || existing.billingCycle === 'one_time') {
    throw new AccountingError(
      409,
      'One-time add-ons do not renew and cannot be cancelled at period end.',
      'ADDON_NOT_RECURRING'
    );
  }
  if (existing.cancelAtPeriodEnd) {
    return existing;
  }

  const reason = params.reason ? String(params.reason).trim() : null;
  const upd = await tx.query<any>(
    `UPDATE company_subscription_addons
        SET cancel_at_period_end = TRUE,
            cancelled_at = $3::timestamptz,
            cancel_reason = $4,
            updated_at = NOW()
      WHERE company_id = $1 AND id = $2
      RETURNING *`,
    [params.companyId, params.companyAddonId, now.toISOString(), reason]
  );
  const updated = mapCompanyAddonRow({
    ...res.rows[0],
    ...upd.rows[0],
  });

  await writeSubscriptionAuditEvent(tx, {
    companyId: params.companyId,
    actorUserId: params.actor.userId,
    actorUsername: params.actor.username,
    actorScope: params.actor.scope,
    eventType: 'ADDON_CANCELLATION_SCHEDULED',
    entityType: 'company_subscription_addons',
    entityId: updated.id,
    previousState: { cancelAtPeriodEnd: false, status: existing.status, expiresAt: existing.expiresAt },
    newState: { cancelAtPeriodEnd: true, status: updated.status, expiresAt: updated.expiresAt },
    reason,
  });

  await enqueueSubscriptionNotification(tx, {
    companyId: params.companyId,
    subscriptionId: updated.subscriptionId,
    eventType: 'subscription_cancelled',
    eventRef: `addon:${updated.id}:cancel`,
    eventIdempotencyKey: `addon:${updated.id}:cancel:${updated.expiresAt || now.toISOString().slice(0, 10)}`,
    data: {
      planName: `Add-on: ${updated.addonDisplayName}`,
      periodEnd: updated.expiresAt,
      reversalReason: reason || 'Scheduled cancellation at period end',
    },
  }).catch(() => {});

  return updated;
}

export async function resumeTenantAddon(
  tx: Queryable,
  params: {
    companyId: number;
    companyAddonId: number;
    reason?: string | null;
    actor: { userId: number; username: string; scope: ActorScope };
    now?: Date;
  }
): Promise<CompanySubscriptionAddonRecord> {
  const now = params.now ?? new Date();
  const res = await tx.query<any>(
    `SELECT csa.*, sa.slug AS addon_slug, sa.display_name AS addon_display_name,
            sa.addon_type, sa.is_active AS addon_is_active, sa.retired_at AS addon_retired_at,
            sa.is_recurring, sa.granted_entitlements, sa.allowance_delta
       FROM company_subscription_addons csa
       JOIN subscription_addons sa ON sa.id = csa.addon_id
      WHERE csa.company_id = $1 AND csa.id = $2
      FOR UPDATE OF csa`,
    [params.companyId, params.companyAddonId]
  );
  if (res.rows.length === 0) {
    throw new AccountingError(404, 'Add-on subscription not found.', 'COMPANY_ADDON_NOT_FOUND');
  }
  const existing = mapCompanyAddonRow(res.rows[0]);
  if (existing.status !== 'active') {
    throw new AccountingError(409, `Add-on is ${existing.status} and cannot be resumed.`, 'ADDON_NOT_ACTIVE');
  }
  if (existing.expiresAt && new Date(existing.expiresAt).getTime() <= now.getTime()) {
    throw new AccountingError(409, 'Add-on period has already ended.', 'ADDON_PERIOD_ENDED');
  }
  if (!existing.addonIsActive || existing.addonRetiredAt) {
    throw new AccountingError(409, 'Retired add-ons cannot be resumed for renewal.', 'ADDON_RETIRED');
  }
  if (!existing.cancelAtPeriodEnd) {
    return existing;
  }

  const upd = await tx.query<any>(
    `UPDATE company_subscription_addons
        SET cancel_at_period_end = FALSE,
            cancelled_at = NULL,
            cancel_reason = NULL,
            updated_at = NOW()
      WHERE company_id = $1 AND id = $2
      RETURNING *`,
    [params.companyId, params.companyAddonId]
  );
  const updated = mapCompanyAddonRow({
    ...res.rows[0],
    ...upd.rows[0],
  });

  await writeSubscriptionAuditEvent(tx, {
    companyId: params.companyId,
    actorUserId: params.actor.userId,
    actorUsername: params.actor.username,
    actorScope: params.actor.scope,
    eventType: 'ADDON_CANCELLATION_WITHDRAWN',
    entityType: 'company_subscription_addons',
    entityId: updated.id,
    previousState: { cancelAtPeriodEnd: true },
    newState: { cancelAtPeriodEnd: false },
    reason: params.reason ?? null,
  });
  return updated;
}

// ─── Hooks for Payment Approval, Renewal, Reversal, Refund & Plan Change ─────

export async function activateAddonFromPaidInvoice(
  tx: Queryable,
  params: {
    companyId: number;
    subscriptionId: number;
    invoice: any;
    paymentSubmissionId: number | null;
    subscriptionCurrentPeriodEnd: string | null;
    actor: { userId: number; username: string };
    now?: Date;
  }
): Promise<CompanySubscriptionAddonRecord | null> {
  const now = params.now ?? new Date();
  const meta = toPlainObject(params.invoice.metadata);
  const addonId = Number(meta.addonId || 0);
  if (!Number.isInteger(addonId) || addonId <= 0) {
    return null;
  }
  const addon = await getAddonById(tx, addonId);
  if (!addon) {
    throw new AccountingError(404, 'Add-on linked to this invoice no longer exists.', 'ADDON_NOT_FOUND');
  }
  const quantity = Math.max(1, Math.floor(Number(meta.quantity || 1)));
  const billingCycle = String(meta.billingCycle || params.invoice.billing_cycle || 'monthly') as AddonBillingCycle;
  const isRecurring = billingCycle !== 'one_time' && addon.isRecurring;
  const expiresAtIso = isRecurring
    ? (typeof meta.periodEnd === 'string' ? meta.periodEnd : params.subscriptionCurrentPeriodEnd)
    : null;
  const unitPrice = formatExactMoneyCents(parseMoneyCents(meta.unitPrice ?? params.invoice.subtotal));
  const currency = String(params.invoice.currency || addon.currency || 'MWK').toUpperCase();

  const insertRes = await tx.query<any>(
    `INSERT INTO company_subscription_addons (
       company_id, subscription_id, addon_id, quantity, status,
       billing_cycle, unit_price, currency, price_version_id,
       source_invoice_id, source_payment_submission_id,
       activated_at, expires_at, activated_by, cancel_at_period_end, metadata
     ) VALUES (
       $1, $2, $3, $4, 'active',
       $5, $6::NUMERIC(14,2), $7, $8,
       $9, $10,
       $11::timestamptz, $12::timestamptz, $13, FALSE, $14::jsonb
     )
     ON CONFLICT (company_id, source_invoice_id, addon_id) WHERE source_invoice_id IS NOT NULL
     DO NOTHING
     RETURNING *`,
    [
      params.companyId,
      params.subscriptionId,
      addon.id,
      quantity,
      billingCycle,
      unitPrice,
      currency,
      meta.priceVersionId ? Number(meta.priceVersionId) : params.invoice.price_version_id ?? null,
      Number(params.invoice.id),
      params.paymentSubmissionId,
      now.toISOString(),
      expiresAtIso,
      params.actor.userId,
      JSON.stringify({
        invoiceNumber: params.invoice.invoice_number,
        proration: meta.proration ?? null,
      }),
    ]
  );

  let row = insertRes.rows[0];
  if (!row) {
    const existingRes = await tx.query<any>(
      `SELECT * FROM company_subscription_addons
        WHERE company_id = $1 AND source_invoice_id = $2 AND addon_id = $3
        LIMIT 1`,
      [params.companyId, Number(params.invoice.id), addon.id]
    );
    row = existingRes.rows[0];
  } else {
    await writeSubscriptionAuditEvent(tx, {
      companyId: params.companyId,
      actorUserId: params.actor.userId,
      actorUsername: params.actor.username,
      actorScope: 'platform_admin',
      eventType: 'ADDON_ACTIVATED',
      entityType: 'company_subscription_addons',
      entityId: Number(row.id),
      newState: {
        addonId: addon.id,
        addonSlug: addon.slug,
        quantity,
        billingCycle,
        expiresAt: expiresAtIso,
        sourceInvoiceId: Number(params.invoice.id),
        sourcePaymentSubmissionId: params.paymentSubmissionId,
        grantedEntitlements: addon.grantedEntitlements,
      },
    });
  }

  return row
    ? mapCompanyAddonRow({
        ...row,
        addon_slug: addon.slug,
        addon_display_name: addon.displayName,
        addon_type: addon.addonType,
        addon_is_active: addon.isActive,
        addon_retired_at: addon.retiredAt,
        is_recurring: addon.isRecurring,
        granted_entitlements: addon.grantedEntitlements,
        allowance_delta: addon.allowanceDelta,
      })
    : null;
}

export async function extendAddonsFromPaidRenewalInvoice(
  tx: Queryable,
  params: {
    companyId: number;
    invoice: any;
    newPeriodEndIso: string | null;
    actor: { userId: number; username: string };
  }
): Promise<number> {
  if (!params.newPeriodEndIso) return 0;
  const lines = Array.isArray(params.invoice.metadata?.addonLines)
    ? (params.invoice.metadata.addonLines as Array<Record<string, unknown>>)
    : [];
  if (lines.length === 0) return 0;

  let extended = 0;
  for (const line of lines) {
    const companyAddonId = Number(line.companyAddonId || 0);
    if (!Number.isInteger(companyAddonId) || companyAddonId <= 0) continue;
    const upd = await tx.query<any>(
      `UPDATE company_subscription_addons
          SET expires_at = $3::timestamptz,
              unit_price = COALESCE($4::NUMERIC(14,2), unit_price),
              price_version_id = COALESCE($5, price_version_id),
              updated_at = NOW()
        WHERE company_id = $1
          AND id = $2
          AND status = 'active'
          AND cancel_at_period_end = FALSE
        RETURNING id, expires_at`,
      [
        params.companyId,
        companyAddonId,
        params.newPeriodEndIso,
        line.unitPrice ? formatExactMoneyCents(parseMoneyCents(line.unitPrice as any)) : null,
        line.priceVersionId ? Number(line.priceVersionId) : null,
      ]
    );
    if (upd.rows.length > 0) {
      extended += 1;
      await writeSubscriptionAuditEvent(tx, {
        companyId: params.companyId,
        actorUserId: params.actor.userId,
        actorUsername: params.actor.username,
        actorScope: 'platform_admin',
        eventType: 'ADDON_RENEWED',
        entityType: 'company_subscription_addons',
        entityId: companyAddonId,
        previousState: { expiresAt: line.previousExpiresAt ?? null },
        newState: {
          expiresAt: params.newPeriodEndIso,
          invoiceId: Number(params.invoice.id),
          invoiceNumber: params.invoice.invoice_number,
        },
      });
    }
  }
  return extended;
}

/**
 * Flags active add-ons whose status is affected by a plan upgrade or downgrade
 * (became included in the new plan, or ineligible/missing prerequisites on it).
 * Never silently refunds, credits, or terminates mid-period (Decision #5).
 */
export async function flagAddonsAffectedByPlanChange(
  tx: Queryable,
  params: {
    companyId: number;
    newPlanSlug: string;
    newPlanFeatures: Record<string, boolean>;
    actor: { userId: number | null; username: string; scope: ActorScope };
    now?: Date;
  }
): Promise<Array<{ companyAddonId: number; addonSlug: string; status: AddonPlanChangeStatus; note: string }>> {
  const now = params.now ?? new Date();
  const res = await tx.query<any>(
    `SELECT csa.id, csa.plan_change_status, csa.plan_change_note,
            sa.slug, sa.compatible_tiers, sa.required_entitlements, sa.granted_entitlements
       FROM company_subscription_addons csa
       JOIN subscription_addons sa ON sa.id = csa.addon_id
      WHERE csa.company_id = $1
        AND csa.status = 'active'
        AND (csa.expires_at IS NULL OR csa.expires_at > $2::timestamptz)
      FOR UPDATE OF csa`,
    [params.companyId, now.toISOString()]
  );

  const flagged: Array<{ companyAddonId: number; addonSlug: string; status: AddonPlanChangeStatus; note: string }> = [];
  for (const row of res.rows) {
    const classification = classifyAddonForPlanChange({
      compatibleTiers: toStringArray(row.compatible_tiers),
      requiredEntitlements: toStringArray(row.required_entitlements),
      grantedEntitlements: toStringArray(row.granted_entitlements),
      newPlanSlug: params.newPlanSlug,
      newPlanFeatures: params.newPlanFeatures,
    });

    if (classification.status !== row.plan_change_status || classification.note !== row.plan_change_note) {
      await tx.query(
        `UPDATE company_subscription_addons
            SET plan_change_status = $3,
                plan_change_note = $4,
                updated_at = NOW()
          WHERE company_id = $1 AND id = $2`,
        [params.companyId, Number(row.id), classification.status, classification.note]
      );

      if (classification.status) {
        await writeSubscriptionAuditEvent(tx, {
          companyId: params.companyId,
          actorUserId: params.actor.userId,
          actorUsername: params.actor.username,
          actorScope: params.actor.scope,
          eventType: 'ADDON_PLAN_CHANGE_REVIEW_FLAGGED',
          entityType: 'company_subscription_addons',
          entityId: Number(row.id),
          previousState: { planChangeStatus: row.plan_change_status ?? null },
          newState: {
            addonSlug: String(row.slug),
            newPlanSlug: params.newPlanSlug,
            planChangeStatus: classification.status,
            note: classification.note,
          },
        });
      }
    }

    if (classification.status && classification.note) {
      flagged.push({
        companyAddonId: Number(row.id),
        addonSlug: String(row.slug),
        status: classification.status,
        note: classification.note,
      });
    }
  }
  return flagged;
}

/**
 * Revokes add-on(s) linked to a reversed or fully refunded payment/invoice.
 * For renewal invoices carrying `addonLines`, restores each add-on's previous `expires_at`.
 */
export async function revokeAddonsForReversedPayment(
  tx: Queryable,
  params: {
    companyId: number;
    invoice: any;
    paymentSubmissionId: number;
    mode: 'reversed' | 'refunded';
    actor: { userId: number; username: string };
    reason?: string | null;
    now?: Date;
  }
): Promise<number> {
  const now = params.now ?? new Date();
  const invType = String(params.invoice?.invoice_type || '');
  const nowIso = now.toISOString();

  if (invType === 'addon') {
    const colTime = params.mode === 'reversed' ? 'reversed_at' : 'refunded_at';
    const upd = await tx.query<any>(
      `UPDATE company_subscription_addons
          SET status = $3,
              ${colTime} = $4::timestamptz,
              expires_at = $4::timestamptz,
              updated_at = NOW()
        WHERE company_id = $1
          AND (source_invoice_id = $2 OR source_payment_submission_id = $5)
          AND status = 'active'
        RETURNING id, addon_id`,
      [
        params.companyId,
        Number(params.invoice.id),
        params.mode,
        nowIso,
        params.paymentSubmissionId,
      ]
    );
    for (const row of upd.rows) {
      await writeSubscriptionAuditEvent(tx, {
        companyId: params.companyId,
        actorUserId: params.actor.userId,
        actorUsername: params.actor.username,
        actorScope: 'platform_admin',
        eventType: params.mode === 'reversed' ? 'ADDON_REVERSED' : 'ADDON_REFUNDED',
        entityType: 'company_subscription_addons',
        entityId: Number(row.id),
        previousState: { status: 'active' },
        newState: {
          status: params.mode,
          invoiceId: Number(params.invoice.id),
          paymentSubmissionId: params.paymentSubmissionId,
          expiresAt: nowIso,
        },
        reason: params.reason ?? null,
      });
    }
    return upd.rows.length;
  }

  if (invType === 'renewal') {
    const lines = Array.isArray(params.invoice?.metadata?.addonLines)
      ? (params.invoice.metadata.addonLines as Array<Record<string, unknown>>)
      : [];
    let restored = 0;
    for (const line of lines) {
      const companyAddonId = Number(line.companyAddonId || 0);
      if (!Number.isInteger(companyAddonId) || companyAddonId <= 0) continue;
      const prevExpiresAt = typeof line.previousExpiresAt === 'string' ? line.previousExpiresAt : nowIso;
      const upd = await tx.query<any>(
        `UPDATE company_subscription_addons
            SET expires_at = $3::timestamptz,
                updated_at = NOW()
          WHERE company_id = $1 AND id = $2 AND status = 'active'
          RETURNING id`,
        [params.companyId, companyAddonId, prevExpiresAt]
      );
      if (upd.rows.length > 0) {
        restored += 1;
        await writeSubscriptionAuditEvent(tx, {
          companyId: params.companyId,
          actorUserId: params.actor.userId,
          actorUsername: params.actor.username,
          actorScope: 'platform_admin',
          eventType: params.mode === 'reversed' ? 'ADDON_RENEWAL_REVERSED' : 'ADDON_RENEWAL_REFUNDED',
          entityType: 'company_subscription_addons',
          entityId: companyAddonId,
          newState: {
            restoredExpiresAt: prevExpiresAt,
            invoiceId: Number(params.invoice.id),
            paymentSubmissionId: params.paymentSubmissionId,
          },
          reason: params.reason ?? null,
        });
      }
    }
    return restored;
  }

  return 0;
}

/**
 * Helper used by scheduled renewal invoicing to collect active recurring add-ons
 * for a company's upcoming renewal invoice, classifying included/ineligible/unpriced cases.
 */
export async function resolveAddonsForRenewal(
  tx: Queryable,
  params: {
    companyId: number;
    targetPlanSlug: string;
    targetPlanFeatures: Record<string, boolean>;
    billingCycle: 'monthly' | 'annual';
    targetPeriodStart: Date;
    now: Date;
  }
): Promise<{
  includedLines: Array<{
    companyAddonId: number;
    addonId: number;
    addonSlug: string;
    displayName: string;
    quantity: number;
    unitPrice: string;
    lineTotal: string;
    currency: string;
    priceVersionId: number | null;
    priceVersionNumber: number | null;
    priceSource: string;
    previousExpiresAt: string | null;
  }>;
  flags: Array<{
    flagReason: 'addon_unpriced' | 'addon_ineligible_on_plan' | 'addon_included_in_plan';
    details: Record<string, unknown>;
  }>;
  totalAddonCents: bigint;
}> {
  const res = await tx.query<any>(
    `SELECT csa.*,
            sa.slug, sa.display_name, sa.is_recurring, sa.is_active AS addon_is_active,
            sa.retired_at AS addon_retired_at, sa.compatible_tiers,
            sa.required_entitlements, sa.granted_entitlements
       FROM company_subscription_addons csa
       JOIN subscription_addons sa ON sa.id = csa.addon_id
      WHERE csa.company_id = $1
        AND csa.status = 'active'
      ORDER BY csa.id ASC`,
    [params.companyId]
  );

  const includedLines: Array<{
    companyAddonId: number;
    addonId: number;
    addonSlug: string;
    displayName: string;
    quantity: number;
    unitPrice: string;
    lineTotal: string;
    currency: string;
    priceVersionId: number | null;
    priceVersionNumber: number | null;
    priceSource: string;
    previousExpiresAt: string | null;
  }> = [];
  const flags: Array<{
    flagReason: 'addon_unpriced' | 'addon_ineligible_on_plan' | 'addon_included_in_plan';
    details: Record<string, unknown>;
  }> = [];
  let totalAddonCents = 0n;

  for (const row of res.rows) {
    const disposition = classifyAddonForRenewal({
      isRecurring: row.is_recurring !== false,
      billingCycle: row.billing_cycle ? String(row.billing_cycle) : null,
      cancelAtPeriodEnd: Boolean(row.cancel_at_period_end),
      isActiveCatalogueItem: Boolean(row.addon_is_active),
      retiredAt: toIso(row.addon_retired_at),
      compatibleTiers: toStringArray(row.compatible_tiers),
      requiredEntitlements: toStringArray(row.required_entitlements),
      grantedEntitlements: toStringArray(row.granted_entitlements),
      targetPlanSlug: params.targetPlanSlug,
      targetPlanFeatures: params.targetPlanFeatures,
    });

    if (disposition === 'skip_cancelled' || disposition === 'skip_one_time' || disposition === 'skip_retired') {
      continue;
    }
    if (disposition === 'flag_included_in_plan') {
      flags.push({
        flagReason: 'addon_included_in_plan',
        details: {
          companyAddonId: Number(row.id),
          addonSlug: String(row.slug),
          displayName: String(row.display_name),
          targetPlanSlug: params.targetPlanSlug,
        },
      });
      continue;
    }
    if (disposition === 'flag_ineligible_on_plan') {
      flags.push({
        flagReason: 'addon_ineligible_on_plan',
        details: {
          companyAddonId: Number(row.id),
          addonSlug: String(row.slug),
          displayName: String(row.display_name),
          targetPlanSlug: params.targetPlanSlug,
        },
      });
      continue;
    }

    const resolvedPrice = await resolveEffectivePrice(tx, {
      companyId: params.companyId,
      itemType: 'addon',
      itemKey: String(row.slug),
      billingCycle: params.billingCycle,
      asOf: params.targetPeriodStart,
      isRenewal: true,
    });
    const unitCents = parseMoneyCents(resolvedPrice.unitPrice);
    if (unitCents <= 0n) {
      flags.push({
        flagReason: 'addon_unpriced',
        details: {
          companyAddonId: Number(row.id),
          addonSlug: String(row.slug),
          displayName: String(row.display_name),
          billingCycle: params.billingCycle,
        },
      });
      continue;
    }
    const qty = Math.max(1, Number(row.quantity || 1));
    const lineTotalCents = unitCents * BigInt(qty);
    totalAddonCents += lineTotalCents;
    includedLines.push({
      companyAddonId: Number(row.id),
      addonId: Number(row.addon_id),
      addonSlug: String(row.slug),
      displayName: String(row.display_name),
      quantity: qty,
      unitPrice: formatExactMoneyCents(unitCents),
      lineTotal: formatExactMoneyCents(lineTotalCents),
      currency: resolvedPrice.currency,
      priceVersionId: resolvedPrice.priceVersionId,
      priceVersionNumber: resolvedPrice.versionNumber,
      priceSource: resolvedPrice.source,
      previousExpiresAt: toIso(row.expires_at),
    });
  }

  return { includedLines, flags, totalAddonCents };
}
