/**
 * PrintFlow Manager — Versioned Subscription Pricing Service
 *
 * Single source of truth for:
 *   - Immutable versioned prices (supports 'plan', 'addon', and 'seat').
 *   - Answering "what does this tenant pay for this item on this date?" via
 *     `resolveEffectivePrice(...)`.
 *   - Minimum 30-day advance notice for price increases with durable email
 *     notification via `subscription_notification_outbox`.
 *   - Immediate application for price decreases (with optional email) and
 *     initial configuration from placeholder MWK 0.00.
 *   - Default grandfathering: existing active subscribers stay on their old
 *     price until their next renewal (`current_period_end`).
 *   - Explicit admin grandfathering: lock a tenant on a version until a set
 *     date or indefinitely (`grandfather_until = NULL`).
 */
import { AccountingError } from './accountingEngine.ts';
import {
  formatMoneyCents,
  parseMoneyCents,
  writeSubscriptionAuditEvent,
  type Queryable,
} from './subscriptionService.ts';
import { enqueueSubscriptionNotification } from './subscriptionNotificationService.ts';

export const PRICE_INCREASE_MIN_NOTICE_DAYS = 30;
export const DEFAULT_GRANDFATHER_RULE: PriceGrandfatherRule = 'until_next_renewal';

const MS_PER_DAY = 24 * 60 * 60 * 1000;
const MAX_LEGACY_PRICE_CENTS = 999_999_999_99n;

export type PriceItemType = 'plan' | 'addon' | 'seat';
export type PriceBillingCycle = 'monthly' | 'annual' | 'one_time';
export type PriceChangeKind = 'initial' | 'increase' | 'decrease' | 'unchanged' | 'migration';
export type PriceVersionStatus = 'active' | 'scheduled' | 'cancelled';
export type PriceGrandfatherRule = 'until_next_renewal' | 'none' | 'indefinite';
export type GrandfatherSource = 'auto_next_renewal' | 'admin_fixed_date' | 'admin_indefinite';

export interface PriceVersionRecord {
  id: number;
  itemType: PriceItemType;
  itemKey: string;
  planId: number | null;
  billingCycle: PriceBillingCycle;
  versionNumber: number;
  unitPrice: string;
  currency: string;
  effectiveFrom: string;
  noticeSentAt: string | null;
  changeKind: PriceChangeKind;
  status: PriceVersionStatus;
  defaultGrandfatherRule: PriceGrandfatherRule;
  annualPriceOverride: boolean;
  reason: string | null;
  createdBy: number | null;
  createdAt: string;
  cancelledBy: number | null;
  cancelledAt: string | null;
  cancelReason: string | null;
}

export interface TenantGrandfatheringRecord {
  id: number;
  companyId: number;
  companyName?: string | null;
  itemType: PriceItemType;
  itemKey: string;
  billingCycle: PriceBillingCycle;
  lockedPriceVersionId: number;
  lockedVersionNumber?: number | null;
  lockedUnitPrice: string;
  currency: string;
  grandfatherUntil: string | null;
  source: GrandfatherSource;
  reason: string;
  status: 'active' | 'revoked' | 'expired';
  createdBy: number | null;
  createdAt: string;
  revokedBy: number | null;
  revokedAt: string | null;
  revokeReason: string | null;
}

export type ResolvedPriceSource =
  | 'published'
  | 'grandfathered'
  | 'auto_next_renewal'
  | 'published_decrease'
  | 'legacy_fallback';

export interface ResolvedPrice {
  itemType: PriceItemType;
  itemKey: string;
  billingCycle: PriceBillingCycle;
  unitPrice: string;
  currency: string;
  priceVersionId: number | null;
  versionNumber: number | null;
  effectiveFrom: string | null;
  source: ResolvedPriceSource;
  publishedUnitPrice: string;
  publishedPriceVersionId: number | null;
  publishedVersionNumber: number | null;
  grandfatheringId: number | null;
  grandfatherUntil: string | null;
  isIndefiniteGrandfather: boolean;
  scheduledNext: PriceVersionRecord | null;
}

function toIso(v: unknown): string | null {
  if (!v) return null;
  if (v instanceof Date) return v.toISOString();
  const d = new Date(String(v));
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

export function mapPriceVersion(r: any): PriceVersionRecord {
  return {
    id: Number(r.id),
    itemType: String(r.item_type) as PriceItemType,
    itemKey: String(r.item_key),
    planId: r.plan_id !== null && r.plan_id !== undefined ? Number(r.plan_id) : null,
    billingCycle: String(r.billing_cycle) as PriceBillingCycle,
    versionNumber: Number(r.version_number),
    unitPrice: formatMoneyCents(parseMoneyCents(r.unit_price ?? '0.00')),
    currency: String(r.currency || 'MWK'),
    effectiveFrom: toIso(r.effective_from) || new Date().toISOString(),
    noticeSentAt: toIso(r.notice_sent_at),
    changeKind: String(r.change_kind) as PriceChangeKind,
    status: String(r.status) as PriceVersionStatus,
    defaultGrandfatherRule: String(r.default_grandfather_rule || 'until_next_renewal') as PriceGrandfatherRule,
    annualPriceOverride: Boolean(r.annual_price_override),
    reason: r.reason ? String(r.reason) : null,
    createdBy: r.created_by ? Number(r.created_by) : null,
    createdAt: toIso(r.created_at) || new Date().toISOString(),
    cancelledBy: r.cancelled_by ? Number(r.cancelled_by) : null,
    cancelledAt: toIso(r.cancelled_at),
    cancelReason: r.cancel_reason ? String(r.cancel_reason) : null,
  };
}

export function mapGrandfathering(r: any): TenantGrandfatheringRecord {
  return {
    id: Number(r.id),
    companyId: Number(r.company_id),
    companyName: r.company_name ? String(r.company_name) : null,
    itemType: String(r.item_type) as PriceItemType,
    itemKey: String(r.item_key),
    billingCycle: String(r.billing_cycle) as PriceBillingCycle,
    lockedPriceVersionId: Number(r.locked_price_version_id),
    lockedVersionNumber: r.locked_version_number !== undefined && r.locked_version_number !== null
      ? Number(r.locked_version_number)
      : null,
    lockedUnitPrice: formatMoneyCents(parseMoneyCents(r.locked_unit_price ?? '0.00')),
    currency: String(r.currency || 'MWK'),
    grandfatherUntil: toIso(r.grandfather_until),
    source: String(r.source) as GrandfatherSource,
    reason: String(r.reason || ''),
    status: String(r.status) as 'active' | 'revoked' | 'expired',
    createdBy: r.created_by ? Number(r.created_by) : null,
    createdAt: toIso(r.created_at) || new Date().toISOString(),
    revokedBy: r.revoked_by ? Number(r.revoked_by) : null,
    revokedAt: toIso(r.revoked_at),
    revokeReason: r.revoke_reason ? String(r.revoke_reason) : null,
  };
}

/**
 * Classifies a price transition relative to the latest active/published version.
 */
export function classifyPriceChange(
  previousPriceCents: bigint | null,
  nextPriceCents: bigint
): PriceChangeKind {
  if (previousPriceCents === null || previousPriceCents === 0n) {
    return nextPriceCents === 0n ? 'unchanged' : 'initial';
  }
  if (nextPriceCents > previousPriceCents) return 'increase';
  if (nextPriceCents < previousPriceCents) return 'decrease';
  return 'unchanged';
}

/**
 * Validates that a scheduled price increase honors the minimum 30-day notice period.
 */
export function assertNoticePeriodForIncrease(
  effectiveFrom: Date,
  now: Date = new Date(),
  minNoticeDays: number = PRICE_INCREASE_MIN_NOTICE_DAYS
): void {
  const minMs = now.getTime() + minNoticeDays * MS_PER_DAY - 60_000; // 1-minute clock skew allowance
  if (effectiveFrom.getTime() < minMs) {
    const earliest = new Date(now.getTime() + minNoticeDays * MS_PER_DAY).toISOString();
    throw new AccountingError(
      400,
      `Price increases require at least ${minNoticeDays} days advance notice. Earliest allowed effective date is ${earliest.slice(0, 10)}.`,
      'PRICE_NOTICE_PERIOD_REQUIRED'
    );
  }
}

/**
 * Promotes any scheduled price versions whose effective_from has arrived to 'active'
 * and mirrors the newly effective plan price onto subscription_plans cached columns.
 */
export async function syncEffectivePriceVersions(
  tx: Queryable,
  asOf: Date = new Date()
): Promise<number> {
  const dueRes = await tx.query<any>(
    `SELECT * FROM subscription_price_versions
      WHERE status = 'scheduled'
        AND effective_from <= $1::timestamptz
      ORDER BY effective_from ASC, version_number ASC, id ASC
      FOR UPDATE`,
    [asOf.toISOString()]
  );
  if (dueRes.rows.length === 0) return 0;

  let promoted = 0;
  for (const row of dueRes.rows) {
    await tx.query(
      `UPDATE subscription_price_versions
          SET status = 'active'
        WHERE id = $1 AND status = 'scheduled'`,
      [Number(row.id)]
    );
    if (row.item_type === 'plan' && row.plan_id && (row.billing_cycle === 'monthly' || row.billing_cycle === 'annual')) {
      const unitCents = parseMoneyCents(row.unit_price);
      const formatted = formatMoneyCents(unitCents);
      if (row.billing_cycle === 'monthly') {
        const legacyPrice = unitCents <= MAX_LEGACY_PRICE_CENTS ? formatted : null;
        if (legacyPrice !== null) {
          await tx.query(
            `UPDATE subscription_plans
                SET monthly_price = $2::NUMERIC(14,2),
                    price = $3::NUMERIC(12,2),
                    currency = $4
              WHERE id = $1`,
            [Number(row.plan_id), formatted, legacyPrice, String(row.currency || 'MWK')]
          );
        } else {
          await tx.query(
            `UPDATE subscription_plans
                SET monthly_price = $2::NUMERIC(14,2),
                    currency = $3
              WHERE id = $1`,
            [Number(row.plan_id), formatted, String(row.currency || 'MWK')]
          );
        }
      } else {
        await tx.query(
          `UPDATE subscription_plans
              SET annual_price = $2::NUMERIC(14,2),
                  currency = $3
            WHERE id = $1`,
          [Number(row.plan_id), formatted, String(row.currency || 'MWK')]
        );
      }
    }
    promoted += 1;
  }
  return promoted;
}

/**
 * SINGLE AUTHORITATIVE PRICE RESOLVER
 *
 * Answers: "What does this tenant pay for this item on this date?"
 * Works identically for 'plan', 'addon', and 'seat'.
 *
 * Precedence on `asOf`:
 *   1. Latest published non-cancelled version with `effective_from <= asOf`.
 *   2. Explicit active tenant grandfathering (`subscription_price_grandfathering`)
 *      valid on `asOf` (`grandfather_until IS NULL` or `asOf < grandfather_until`).
 *      If the published price has decreased BELOW the locked price, the lower
 *      published price wins immediately (`published_decrease`).
 *   3. Default automatic grandfathering ("stay on old price until next renewal"):
 *      When `!isRenewal`, if the tenant has an active subscription on this exact
 *      plan & billing cycle whose `current_period_end > asOf`, and the latest
 *      published price took effect AFTER `current_period_start`, return the price
 *      version that was active at `current_period_start` (with `auto_next_renewal`).
 *   4. Fallback to `subscription_plans` cached columns only if no version row exists yet.
 */
export async function resolveEffectivePrice(
  tx: Queryable,
  params: {
    companyId?: number | null;
    itemType: PriceItemType;
    itemKey: string;
    billingCycle: PriceBillingCycle;
    asOf?: Date;
    isRenewal?: boolean;
  }
): Promise<ResolvedPrice> {
  const asOf = params.asOf ?? new Date();
  const normalizedKey = String(params.itemKey || '').trim().toLowerCase();
  if (!normalizedKey) {
    throw new AccountingError(400, 'itemKey is required for price resolution.', 'INVALID_ITEM_KEY');
  }

  // Query latest effective non-cancelled version and next future scheduled version
  const [effRes, nextRes] = await Promise.all([
    tx.query<any>(
      `SELECT * FROM subscription_price_versions
        WHERE item_type = $1
          AND LOWER(item_key) = $2
          AND billing_cycle = $3
          AND status IN ('active', 'scheduled')
          AND effective_from <= $4::timestamptz
        ORDER BY effective_from DESC, version_number DESC, id DESC
        LIMIT 1`,
      [params.itemType, normalizedKey, params.billingCycle, asOf.toISOString()]
    ),
    tx.query<any>(
      `SELECT * FROM subscription_price_versions
        WHERE item_type = $1
          AND LOWER(item_key) = $2
          AND billing_cycle = $3
          AND status = 'scheduled'
          AND effective_from > $4::timestamptz
        ORDER BY effective_from ASC, version_number ASC, id ASC
        LIMIT 1`,
      [params.itemType, normalizedKey, params.billingCycle, asOf.toISOString()]
    ),
  ]);

  const scheduledNext = nextRes.rows.length > 0 ? mapPriceVersion(nextRes.rows[0]) : null;

  let published: PriceVersionRecord | null = effRes.rows.length > 0 ? mapPriceVersion(effRes.rows[0]) : null;
  let fallbackPrice = '0.00';
  let fallbackCurrency = 'MWK';

  if (!published && params.itemType === 'plan' && (params.billingCycle === 'monthly' || params.billingCycle === 'annual')) {
    const planRes = await tx.query<any>(
      `SELECT id, currency, monthly_price, annual_price FROM subscription_plans WHERE LOWER(slug) = $1 LIMIT 1`,
      [normalizedKey]
    );
    if (planRes.rows.length > 0) {
      const p = planRes.rows[0];
      fallbackCurrency = String(p.currency || 'MWK');
      fallbackPrice = formatMoneyCents(
        parseMoneyCents(params.billingCycle === 'annual' ? p.annual_price : p.monthly_price)
      );
    }
  }

  const publishedUnitPrice = published ? published.unitPrice : fallbackPrice;
  const publishedCents = parseMoneyCents(publishedUnitPrice);
  const currency = published ? published.currency : fallbackCurrency;

  // No tenant scope requested -> return published list price
  if (!params.companyId) {
    return {
      itemType: params.itemType,
      itemKey: normalizedKey,
      billingCycle: params.billingCycle,
      unitPrice: publishedUnitPrice,
      currency,
      priceVersionId: published?.id ?? null,
      versionNumber: published?.versionNumber ?? null,
      effectiveFrom: published?.effectiveFrom ?? null,
      source: published ? 'published' : 'legacy_fallback',
      publishedUnitPrice,
      publishedPriceVersionId: published?.id ?? null,
      publishedVersionNumber: published?.versionNumber ?? null,
      grandfatheringId: null,
      grandfatherUntil: null,
      isIndefiniteGrandfather: false,
      scheduledNext,
    };
  }

  // 2. Explicit tenant grandfathering check
  const gfRes = await tx.query<any>(
    `SELECT g.*, v.version_number AS locked_version_number
       FROM subscription_price_grandfathering g
       LEFT JOIN subscription_price_versions v ON v.id = g.locked_price_version_id
      WHERE g.company_id = $1
        AND g.item_type = $2
        AND LOWER(g.item_key) = $3
        AND g.billing_cycle = $4
        AND g.status = 'active'
        AND (g.grandfather_until IS NULL OR g.grandfather_until > $5::timestamptz)
      LIMIT 1`,
    [params.companyId, params.itemType, normalizedKey, params.billingCycle, asOf.toISOString()]
  );

  if (gfRes.rows.length > 0) {
    const gf = mapGrandfathering(gfRes.rows[0]);
    const lockedCents = parseMoneyCents(gf.lockedUnitPrice);
    // Price decreases always pass through immediately even for grandfathered tenants
    if (published && publishedCents < lockedCents) {
      return {
        itemType: params.itemType,
        itemKey: normalizedKey,
        billingCycle: params.billingCycle,
        unitPrice: published.unitPrice,
        currency: published.currency,
        priceVersionId: published.id,
        versionNumber: published.versionNumber,
        effectiveFrom: published.effectiveFrom,
        source: 'published_decrease',
        publishedUnitPrice,
        publishedPriceVersionId: published.id,
        publishedVersionNumber: published.versionNumber,
        grandfatheringId: gf.id,
        grandfatherUntil: gf.grandfatherUntil,
        isIndefiniteGrandfather: gf.grandfatherUntil === null,
        scheduledNext,
      };
    }
    return {
      itemType: params.itemType,
      itemKey: normalizedKey,
      billingCycle: params.billingCycle,
      unitPrice: gf.lockedUnitPrice,
      currency: gf.currency,
      priceVersionId: gf.lockedPriceVersionId,
      versionNumber: gf.lockedVersionNumber ?? null,
      effectiveFrom: published?.effectiveFrom ?? null,
      source: 'grandfathered',
      publishedUnitPrice,
      publishedPriceVersionId: published?.id ?? null,
      publishedVersionNumber: published?.versionNumber ?? null,
      grandfatheringId: gf.id,
      grandfatherUntil: gf.grandfatherUntil,
      isIndefiniteGrandfather: gf.grandfatherUntil === null,
      scheduledNext,
    };
  }

  // 3. Default rule: existing active subscriber stays on old price until next renewal
  if (
    published &&
    !params.isRenewal &&
    params.itemType === 'plan' &&
    published.defaultGrandfatherRule === 'until_next_renewal' &&
    (params.billingCycle === 'monthly' || params.billingCycle === 'annual')
  ) {
    const subRes = await tx.query<any>(
      `SELECT s.status, s.billing_cycle, s.current_period_start, s.current_period_end, sp.slug AS plan_slug
         FROM subscriptions s
         JOIN subscription_plans sp ON sp.id = s.plan_id
        WHERE s.company_id = $1
        LIMIT 1`,
      [params.companyId]
    );
    if (subRes.rows.length > 0) {
      const sub = subRes.rows[0];
      const periodStart = sub.current_period_start ? new Date(sub.current_period_start) : null;
      const periodEnd = sub.current_period_end ? new Date(sub.current_period_end) : null;
      const sameActivePlan =
        sub.status === 'active' &&
        String(sub.plan_slug || '').toLowerCase() === normalizedKey &&
        String(sub.billing_cycle || '') === params.billingCycle &&
        periodStart !== null &&
        periodEnd !== null &&
        periodEnd.getTime() > asOf.getTime();

      if (sameActivePlan && new Date(published.effectiveFrom).getTime() > periodStart!.getTime()) {
        const oldVerRes = await tx.query<any>(
          `SELECT * FROM subscription_price_versions
            WHERE item_type = 'plan'
              AND LOWER(item_key) = $1
              AND billing_cycle = $2
              AND status IN ('active', 'scheduled')
              AND effective_from <= $3::timestamptz
            ORDER BY effective_from DESC, version_number DESC, id DESC
            LIMIT 1`,
          [normalizedKey, params.billingCycle, periodStart!.toISOString()]
        );
        if (oldVerRes.rows.length > 0) {
          const oldVer = mapPriceVersion(oldVerRes.rows[0]);
          const oldCents = parseMoneyCents(oldVer.unitPrice);
          // Only grandfather if old price is positive and lower than new price (decreases pass through!)
          if (oldCents > 0n && oldCents < publishedCents) {
            return {
              itemType: params.itemType,
              itemKey: normalizedKey,
              billingCycle: params.billingCycle,
              unitPrice: oldVer.unitPrice,
              currency: oldVer.currency,
              priceVersionId: oldVer.id,
              versionNumber: oldVer.versionNumber,
              effectiveFrom: oldVer.effectiveFrom,
              source: 'auto_next_renewal',
              publishedUnitPrice,
              publishedPriceVersionId: published.id,
              publishedVersionNumber: published.versionNumber,
              grandfatheringId: null,
              grandfatherUntil: periodEnd!.toISOString(),
              isIndefiniteGrandfather: false,
              scheduledNext,
            };
          }
        }
      }
    }
  }

  return {
    itemType: params.itemType,
    itemKey: normalizedKey,
    billingCycle: params.billingCycle,
    unitPrice: publishedUnitPrice,
    currency,
    priceVersionId: published?.id ?? null,
    versionNumber: published?.versionNumber ?? null,
    effectiveFrom: published?.effectiveFrom ?? null,
    source: published ? 'published' : 'legacy_fallback',
    publishedUnitPrice,
    publishedPriceVersionId: published?.id ?? null,
    publishedVersionNumber: published?.versionNumber ?? null,
    grandfatheringId: null,
    grandfatherUntil: null,
    isIndefiniteGrandfather: false,
    scheduledNext,
  };
}

/**
 * Returns the latest active/published version (ignoring future scheduled rows).
 */
async function getCurrentVersionForItem(
  tx: Queryable,
  itemType: PriceItemType,
  itemKey: string,
  billingCycle: PriceBillingCycle,
  asOf: Date
): Promise<PriceVersionRecord | null> {
  const res = await tx.query<any>(
    `SELECT * FROM subscription_price_versions
      WHERE item_type = $1
        AND LOWER(item_key) = LOWER($2)
        AND billing_cycle = $3
        AND status IN ('active', 'scheduled')
        AND effective_from <= $4::timestamptz
      ORDER BY effective_from DESC, version_number DESC, id DESC
      LIMIT 1`,
    [itemType, itemKey, billingCycle, asOf.toISOString()]
  );
  return res.rows.length > 0 ? mapPriceVersion(res.rows[0]) : null;
}

async function getNextVersionNumber(
  tx: Queryable,
  itemType: PriceItemType,
  itemKey: string,
  billingCycle: PriceBillingCycle
): Promise<number> {
  const res = await tx.query<{ max_ver: number }>(
    `SELECT COALESCE(MAX(version_number), 0)::int AS max_ver
       FROM subscription_price_versions
      WHERE item_type = $1
        AND LOWER(item_key) = LOWER($2)
        AND billing_cycle = $3`,
    [itemType, itemKey, billingCycle]
  );
  return Number(res.rows[0]?.max_ver ?? 0) + 1;
}

async function enqueuePriceNoticeEmails(
  tx: Queryable,
  params: {
    version: PriceVersionRecord;
    previousUnitPrice: string | null;
    planDisplayName: string;
    isDecrease: boolean;
  }
): Promise<number> {
  if (params.version.itemType !== 'plan' || !params.version.planId) return 0;
  const subsRes = await tx.query<{ company_id: number; subscription_id: number; company_name: string }>(
    `SELECT s.company_id, s.id AS subscription_id, c.name AS company_name
       FROM subscriptions s
       JOIN companies c ON c.id = s.company_id
      WHERE s.plan_id = $1
        AND s.billing_cycle = $2
        AND s.status IN ('active', 'grace', 'trial', 'pending_payment')
        AND COALESCE(c.account_classification, 'production') <> 'test_demo'`,
    [params.version.planId, params.version.billingCycle]
  );

  let enqueued = 0;
  const eventType = params.isDecrease ? 'price_decrease_effective' : 'price_change_scheduled';
  const grandfatherNote = params.isDecrease
    ? 'The lower price applies immediately to new invoices and upcoming renewals.'
    : params.version.defaultGrandfatherRule === 'indefinite'
      ? 'Existing subscribers remain on their previous price indefinitely unless changed.'
      : params.version.defaultGrandfatherRule === 'none'
        ? 'The new price applies to all invoices issued on or after the effective date.'
        : 'Existing active subscribers remain on their current price until their next renewal on or after the effective date.';

  for (const row of subsRes.rows) {
    const res = await enqueueSubscriptionNotification(tx, {
      companyId: Number(row.company_id),
      subscriptionId: Number(row.subscription_id),
      eventType,
      eventRef: `price_ver:${params.version.id}`,
      eventIdempotencyKey: `price_ver:${params.version.id}:co:${row.company_id}`,
      data: {
        companyName: row.company_name,
        planName: params.planDisplayName,
        billingCycle: params.version.billingCycle,
        currency: params.version.currency,
        previousAmount: params.previousUnitPrice,
        amount: params.version.unitPrice,
        effectiveFrom: params.version.effectiveFrom,
        grandfatherNote,
      },
      isEssential: !params.isDecrease,
    });
    enqueued += res.enqueued;
  }

  await tx.query(
    `UPDATE subscription_price_versions
        SET notice_sent_at = COALESCE(notice_sent_at, NOW())
      WHERE id = $1`,
    [params.version.id]
  );

  return enqueued;
}

/**
 * Records a new immutable price version for a plan/addon/seat.
 * - Increases (from non-zero price) require >= 30 days notice and email affected tenants.
 * - Decreases apply immediately (unless a future effectiveFrom is given) with optional email.
 * - Initial configuration from 0.00 applies immediately.
 */
export async function recordPriceVersion(
  tx: Queryable,
  params: {
    itemType: PriceItemType;
    itemKey: string;
    planId?: number | null;
    planDisplayName?: string;
    billingCycle: PriceBillingCycle;
    unitPrice: string | number;
    currency: string;
    effectiveFrom?: Date | string | null;
    notifyTenants?: boolean;
    defaultGrandfatherRule?: PriceGrandfatherRule;
    annualPriceOverride?: boolean;
    reason?: string | null;
    actor: { userId: number; username: string };
    now?: Date;
  }
): Promise<{
  version: PriceVersionRecord;
  appliedImmediately: boolean;
  notificationsQueued: number;
  changeKind: PriceChangeKind;
}> {
  const now = params.now ?? new Date();
  const normalizedKey = String(params.itemKey || '').trim().toLowerCase();
  const currency = String(params.currency || 'MWK').trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) {
    throw new AccountingError(400, 'currency must be a 3-letter ISO code.', 'INVALID_CURRENCY');
  }

  const nextCents = parseMoneyCents(params.unitPrice);
  if (nextCents < 0n) {
    throw new AccountingError(400, 'Price cannot be negative.', 'INVALID_PLAN_PRICE');
  }
  const formattedPrice = formatMoneyCents(nextCents);

  const current = await getCurrentVersionForItem(tx, params.itemType, normalizedKey, params.billingCycle, now);
  const prevCents = current ? parseMoneyCents(current.unitPrice) : null;
  const changeKind = classifyPriceChange(prevCents, nextCents);

  let effectiveDate: Date;
  if (params.effectiveFrom !== undefined && params.effectiveFrom !== null && String(params.effectiveFrom).trim() !== '') {
    effectiveDate = params.effectiveFrom instanceof Date ? params.effectiveFrom : new Date(String(params.effectiveFrom));
    if (Number.isNaN(effectiveDate.getTime())) {
      throw new AccountingError(400, 'effectiveFrom must be a valid ISO date or timestamp.', 'INVALID_EFFECTIVE_DATE');
    }
  } else {
    effectiveDate = now;
  }

  // Enforce minimum 30-day notice on price increases above an existing positive price
  if (changeKind === 'increase') {
    assertNoticePeriodForIncrease(effectiveDate, now, PRICE_INCREASE_MIN_NOTICE_DAYS);
  }

  const appliedImmediately = effectiveDate.getTime() <= now.getTime();
  const status: PriceVersionStatus = appliedImmediately ? 'active' : 'scheduled';
  const versionNumber = await getNextVersionNumber(tx, params.itemType, normalizedKey, params.billingCycle);
  const gfRule = params.defaultGrandfatherRule ?? DEFAULT_GRANDFATHER_RULE;

  const insertRes = await tx.query<any>(
    `INSERT INTO subscription_price_versions (
       item_type, item_key, plan_id, billing_cycle, version_number,
       unit_price, currency, effective_from, change_kind, status,
       default_grandfather_rule, annual_price_override, reason, created_by
     ) VALUES (
       $1, $2, $3, $4, $5,
       $6::NUMERIC(14,2), $7, $8::timestamptz, $9, $10,
       $11, $12, $13, $14
     )
     RETURNING *`,
    [
      params.itemType,
      normalizedKey,
      params.planId ?? null,
      params.billingCycle,
      versionNumber,
      formattedPrice,
      currency,
      effectiveDate.toISOString(),
      changeKind,
      status,
      gfRule,
      Boolean(params.annualPriceOverride),
      params.reason ? String(params.reason).trim() : null,
      params.actor.userId,
    ]
  );
  const version = mapPriceVersion(insertRes.rows[0]);

  let notificationsQueued = 0;
  const shouldNotify =
    changeKind === 'increase' || (changeKind === 'decrease' && params.notifyTenants === true);

  if (shouldNotify && params.itemType === 'plan' && params.planId) {
    notificationsQueued = await enqueuePriceNoticeEmails(tx, {
      version,
      previousUnitPrice: current?.unitPrice ?? null,
      planDisplayName: params.planDisplayName || normalizedKey,
      isDecrease: changeKind === 'decrease',
    });
  }

  await writeSubscriptionAuditEvent(tx, {
    companyId: null,
    actorUserId: params.actor.userId,
    actorUsername: params.actor.username,
    actorScope: 'platform_admin',
    eventType: appliedImmediately ? 'PRICE_VERSION_ACTIVATED' : 'PRICE_CHANGE_SCHEDULED',
    entityType: 'subscription_price_versions',
    entityId: version.id,
    previousState: current
      ? {
          versionId: current.id,
          versionNumber: current.versionNumber,
          unitPrice: current.unitPrice,
          currency: current.currency,
        }
      : null,
    newState: {
      versionId: version.id,
      itemType: version.itemType,
      itemKey: version.itemKey,
      billingCycle: version.billingCycle,
      versionNumber: version.versionNumber,
      unitPrice: version.unitPrice,
      currency: version.currency,
      effectiveFrom: version.effectiveFrom,
      changeKind: version.changeKind,
      status: version.status,
      defaultGrandfatherRule: version.defaultGrandfatherRule,
      notificationsQueued,
    },
    reason: params.reason ?? null,
  });

  return { version, appliedImmediately, notificationsQueued, changeKind };
}

export async function cancelScheduledPriceVersion(
  tx: Queryable,
  params: {
    versionId: number;
    reason: string;
    actor: { userId: number; username: string };
  }
): Promise<PriceVersionRecord> {
  const reason = String(params.reason || '').trim();
  if (reason.length < 3) {
    throw new AccountingError(400, 'A cancellation reason of at least 3 characters is required.', 'REASON_REQUIRED');
  }
  const locked = await tx.query<any>(
    `SELECT * FROM subscription_price_versions WHERE id = $1 FOR UPDATE`,
    [params.versionId]
  );
  if (locked.rows.length === 0) {
    throw new AccountingError(404, 'Price version not found.', 'PRICE_VERSION_NOT_FOUND');
  }
  const existing = mapPriceVersion(locked.rows[0]);
  if (existing.status !== 'scheduled') {
    throw new AccountingError(
      409,
      'Only scheduled future price versions can be cancelled; active and past versions are read-only.',
      'PRICE_VERSION_IMMUTABLE'
    );
  }
  const updatedRes = await tx.query<any>(
    `UPDATE subscription_price_versions
        SET status = 'cancelled',
            cancelled_by = $2,
            cancelled_at = NOW(),
            cancel_reason = $3
      WHERE id = $1
      RETURNING *`,
    [params.versionId, params.actor.userId, reason]
  );
  const cancelled = mapPriceVersion(updatedRes.rows[0]);
  await writeSubscriptionAuditEvent(tx, {
    companyId: null,
    actorUserId: params.actor.userId,
    actorUsername: params.actor.username,
    actorScope: 'platform_admin',
    eventType: 'PRICE_CHANGE_CANCELLED',
    entityType: 'subscription_price_versions',
    entityId: cancelled.id,
    previousState: { status: existing.status, unitPrice: existing.unitPrice, effectiveFrom: existing.effectiveFrom },
    newState: { status: cancelled.status, cancelReason: reason },
    reason,
  });
  return cancelled;
}

export async function listPriceVersions(
  tx: Queryable,
  filter: {
    itemType?: PriceItemType;
    itemKey?: string;
    billingCycle?: PriceBillingCycle;
    limit?: number;
  } = {}
): Promise<PriceVersionRecord[]> {
  const conds: string[] = [];
  const vals: unknown[] = [];
  if (filter.itemType) {
    vals.push(filter.itemType);
    conds.push(`item_type = $${vals.length}`);
  }
  if (filter.itemKey) {
    vals.push(filter.itemKey.trim().toLowerCase());
    conds.push(`LOWER(item_key) = $${vals.length}`);
  }
  if (filter.billingCycle) {
    vals.push(filter.billingCycle);
    conds.push(`billing_cycle = $${vals.length}`);
  }
  const limit = Math.min(200, Math.max(1, Number(filter.limit ?? 100)));
  vals.push(limit);
  const where = conds.length > 0 ? `WHERE ${conds.join(' AND ')}` : '';
  const res = await tx.query<any>(
    `SELECT * FROM subscription_price_versions
      ${where}
      ORDER BY item_type ASC, item_key ASC, billing_cycle ASC, version_number DESC
      LIMIT $${vals.length}`,
    vals
  );
  return res.rows.map(mapPriceVersion);
}

/**
 * Sets or replaces explicit price grandfathering for a tenant.
 * `grandfatherUntil: null` = indefinite lock.
 */
export async function upsertTenantGrandfathering(
  tx: Queryable,
  params: {
    companyId: number;
    itemType: PriceItemType;
    itemKey: string;
    billingCycle: PriceBillingCycle;
    lockedPriceVersionId: number;
    grandfatherUntil: string | null;
    reason: string;
    actor: { userId: number; username: string };
  }
): Promise<TenantGrandfatheringRecord> {
  const reason = String(params.reason || '').trim();
  if (reason.length < 3) {
    throw new AccountingError(400, 'A reason of at least 3 characters is required for grandfathering.', 'REASON_REQUIRED');
  }
  const normalizedKey = String(params.itemKey || '').trim().toLowerCase();

  const verRes = await tx.query<any>(
    `SELECT * FROM subscription_price_versions
      WHERE id = $1 AND item_type = $2 AND LOWER(item_key) = $3 AND billing_cycle = $4
      LIMIT 1`,
    [params.lockedPriceVersionId, params.itemType, normalizedKey, params.billingCycle]
  );
  if (verRes.rows.length === 0) {
    throw new AccountingError(404, 'Referenced price version not found for this item and cycle.', 'PRICE_VERSION_NOT_FOUND');
  }
  const ver = mapPriceVersion(verRes.rows[0]);

  let untilDate: Date | null = null;
  if (params.grandfatherUntil !== null && params.grandfatherUntil !== undefined && String(params.grandfatherUntil).trim() !== '') {
    untilDate = new Date(String(params.grandfatherUntil));
    if (Number.isNaN(untilDate.getTime()) || untilDate.getTime() <= Date.now()) {
      throw new AccountingError(400, 'grandfatherUntil must be a future date or omitted/null for indefinite.', 'INVALID_GRANDFATHER_DATE');
    }
  }
  const source: GrandfatherSource = untilDate === null ? 'admin_indefinite' : 'admin_fixed_date';

  // Revoke any existing active grandfathering row for this tenant + item + cycle
  await tx.query(
    `UPDATE subscription_price_grandfathering
        SET status = 'revoked',
            revoked_by = $5,
            revoked_at = NOW(),
            revoke_reason = 'Superseded by updated grandfathering rule'
      WHERE company_id = $1
        AND item_type = $2
        AND LOWER(item_key) = $3
        AND billing_cycle = $4
        AND status = 'active'`,
    [params.companyId, params.itemType, normalizedKey, params.billingCycle, params.actor.userId]
  );

  const ins = await tx.query<any>(
    `INSERT INTO subscription_price_grandfathering (
       company_id, item_type, item_key, billing_cycle,
       locked_price_version_id, locked_unit_price, currency,
       grandfather_until, source, reason, status, created_by
     ) VALUES (
       $1, $2, $3, $4,
       $5, $6::NUMERIC(14,2), $7,
       $8::timestamptz, $9, $10, 'active', $11
     )
     RETURNING *`,
    [
      params.companyId,
      params.itemType,
      normalizedKey,
      params.billingCycle,
      ver.id,
      ver.unitPrice,
      ver.currency,
      untilDate ? untilDate.toISOString() : null,
      source,
      reason,
      params.actor.userId,
    ]
  );
  const created = { ...mapGrandfathering(ins.rows[0]), lockedVersionNumber: ver.versionNumber };

  await writeSubscriptionAuditEvent(tx, {
    companyId: params.companyId,
    actorUserId: params.actor.userId,
    actorUsername: params.actor.username,
    actorScope: 'platform_admin',
    eventType: 'PRICE_GRANDFATHERING_SET',
    entityType: 'subscription_price_grandfathering',
    entityId: created.id,
    newState: {
      itemType: created.itemType,
      itemKey: created.itemKey,
      billingCycle: created.billingCycle,
      lockedPriceVersionId: created.lockedPriceVersionId,
      lockedUnitPrice: created.lockedUnitPrice,
      grandfatherUntil: created.grandfatherUntil,
      source: created.source,
    },
    reason,
  });

  return created;
}

export async function revokeTenantGrandfathering(
  tx: Queryable,
  params: {
    grandfatheringId: number;
    reason: string;
    actor: { userId: number; username: string };
  }
): Promise<TenantGrandfatheringRecord> {
  const reason = String(params.reason || '').trim();
  if (reason.length < 3) {
    throw new AccountingError(400, 'A reason of at least 3 characters is required.', 'REASON_REQUIRED');
  }
  const res = await tx.query<any>(
    `UPDATE subscription_price_grandfathering
        SET status = 'revoked',
            revoked_by = $2,
            revoked_at = NOW(),
            revoke_reason = $3
      WHERE id = $1 AND status = 'active'
      RETURNING *`,
    [params.grandfatheringId, params.actor.userId, reason]
  );
  if (res.rows.length === 0) {
    throw new AccountingError(404, 'Active grandfathering record not found.', 'GRANDFATHERING_NOT_FOUND');
  }
  const revoked = mapGrandfathering(res.rows[0]);
  await writeSubscriptionAuditEvent(tx, {
    companyId: revoked.companyId,
    actorUserId: params.actor.userId,
    actorUsername: params.actor.username,
    actorScope: 'platform_admin',
    eventType: 'PRICE_GRANDFATHERING_REVOKED',
    entityType: 'subscription_price_grandfathering',
    entityId: revoked.id,
    newState: { status: 'revoked', revokeReason: reason },
    reason,
  });
  return revoked;
}

export async function listTenantGrandfathering(
  tx: Queryable,
  filter: { companyId?: number; itemKey?: string; activeOnly?: boolean; includeVersionMetadata?: boolean } = {}
): Promise<TenantGrandfatheringRecord[]> {
  const conds: string[] = [];
  const vals: unknown[] = [];
  if (filter.companyId !== undefined) {
    vals.push(filter.companyId);
    conds.push(`g.company_id = $${vals.length}`);
  }
  if (filter.itemKey) {
    vals.push(filter.itemKey.trim().toLowerCase());
    conds.push(`LOWER(g.item_key) = $${vals.length}`);
  }
  if (filter.activeOnly !== false) {
    conds.push(`g.status = 'active'`);
  }
  const where = conds.length > 0 ? `WHERE ${conds.join(' AND ')}` : '';
  const includeVersion = filter.includeVersionMetadata !== false;
  const sql = includeVersion
    ? `SELECT g.*, c.name AS company_name, v.version_number AS locked_version_number
         FROM subscription_price_grandfathering g
         LEFT JOIN companies c ON c.id = g.company_id
         LEFT JOIN subscription_price_versions v ON v.id = g.locked_price_version_id
         ${where}
        ORDER BY g.created_at DESC, g.id DESC`
    : `SELECT g.*, c.name AS company_name
         FROM subscription_price_grandfathering g
         LEFT JOIN companies c ON c.id = g.company_id
         ${where}
        ORDER BY g.created_at DESC, g.id DESC`;
  const res = await tx.query<any>(sql, vals);
  return res.rows.map(mapGrandfathering);
}
