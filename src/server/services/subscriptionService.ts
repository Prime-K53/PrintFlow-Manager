/**
 * Prime ERP — Subscription Domain Service (Phase 1B)
 *
 * Implements:
 *   - Exact-decimal MWK money math via BigInt minor units (NUMERIC(14,2), zero float)
 *   - Platform Super Administrator bootstrap & RBAC (separate from company Admin)
 *   - Company account classification ('test_demo' | 'production')
 *   - Atomic 14-day Gold trial creation with anti-abuse claims registry
 *   - Trial package preview switching without resetting trial_ends_at
 *   - Derived lifecycle status sync (trial -> grace -> read_only; active -> grace -> read_only)
 *   - Exact HALF_UP upgrade proration, scheduled downgrade, end-of-period cancellation
 *   - Subscription invoices, manual payment submission (normalized unique ref),
 *     Super Admin verification (mandatory rejection reason, atomic activation)
 *   - Delegated Billing Administrator management
 *   - Append-only subscription_audit_events logging
 */
import crypto from 'node:crypto';
import type { Transaction } from '@electric-sql/pglite';
import { AccountingError } from './accountingEngine.ts';
import {
  SUBSCRIPTION_DEFAULT_CURRENCY,
  SUBSCRIPTION_INVOICE_DUE_DAYS,
  SUBSCRIPTION_INVOICE_NUMBER_FORMAT,
  buildInvoiceLineDescription,
  getInvoiceConfigurationSummary,
  getPlatformSellerProfileSummary,
  loadCustomerSnapshot,
  requireCompleteSellerProfileForInvoicing,
} from './platformSellerProfileService.ts';
import type { StorageHealthReport } from './fileVault.ts';
import { enqueueSubscriptionNotification, getSmtpProviderStatus } from './subscriptionNotificationService.ts';
import { issuePaymentReceipt, serializeSubSnapshot } from './subscriptionReceiptCore.ts';
import {
  PRICE_INCREASE_MIN_NOTICE_DAYS,
  assertNoticePeriodForIncrease,
  classifyPriceChange,
  recordPriceVersion,
  resolveEffectivePrice,
  syncEffectivePriceVersions,
  type PriceGrandfatherRule,
  type PriceVersionRecord,
} from './subscriptionPricingService.ts';
import {
  SEAT_PRICE_ITEM_KEY,
  applySeatPurchaseActivation,
  assertSeatPurchaseInvoiceStillValid,
  isSeatPurchaseInvoice,
} from './subscriptionSeatsService.ts';

export type AccountClassification = 'test_demo' | 'production';
export type BillingCycle = 'monthly' | 'annual' | 'custom';
export type PlanPricingStatus = 'configured' | 'unconfigured' | 'quote_only';
export type SubscriptionStatus =
  | 'trial'
  | 'active'
  | 'grace'
  | 'read_only'
  | 'suspended'
  | 'cancelled'
  | 'pending_payment';
export type ActorScope = 'platform_admin' | 'owner' | 'billing_admin' | 'company' | 'system';
export type ActivationSource = 'trial' | 'manual_payment' | 'platform_admin' | 'platform_override';

export interface PlanAllowances {
  maxCompanies?: number | null;
  maxUsers?: number | null;
  maxPresses?: number | null;
  maxOpenPosShifts?: number | null;
  maxVehicles?: number | null;
  maxWarehouses?: number | null;
  maxStorageBytes?: number | null;
  monthlyPrimeAiTokens?: number | null;
}

export interface SubscriptionPlan {
  id: number;
  name: string;
  slug: string;
  displayName: string;
  description: string | null;
  currency: string;
  monthlyPrice: string;
  annualPrice: string;
  maxUsers: number;
  isQuoteOnly: boolean;
  isPublic: boolean;
  isActive: boolean;
  sortOrder: number;
  allowances: PlanAllowances;
  features: Record<string, boolean>;
  pricingStatus: PlanPricingStatus;
  /** Always false until explicit free-tier policy exists; prevents 0.00 placeholders from looking free. */
  isFreePlan: boolean;
  supportedBillingCycles: BillingCycle[];
  createdAt: string;
  updatedAt: string;
}

export interface CompanySubscriptionRecord {
  id: number;
  companyId: number;
  planId: number;
  planSlug: string;
  planDisplayName: string;
  ownerUserId: number | null;
  status: SubscriptionStatus;
  billingCycle: BillingCycle;
  trialStartedAt: string | null;
  trialEndsAt: string | null;
  trialPreviewPlanId: number | null;
  trialPreviewPlanSlug: string | null;
  currentPeriodStart: string | null;
  currentPeriodEnd: string | null;
  graceEndsAt: string | null;
  cancelAtPeriodEnd: boolean;
  cancelledAt: string | null;
  pendingPlanId: number | null;
  pendingBillingCycle: BillingCycle | null;
  pendingChangeEffectiveAt: string | null;
  extraSeats: number;
  purchasedExtraSeats: number;
  pendingPurchasedExtraSeats: number | null;
  pendingSeatsEffectiveAt: string | null;
  customAllowances: PlanAllowances;
  suspendedAt: string | null;
  suspendedReason: string | null;
  adminOverrideActive: boolean;
  adminOverrideReason: string | null;
  adminOverrideExpiresAt: string | null;
  adminOverrideBy: number | null;
  adminOverrideAt: string | null;
  lastActivationSource: ActivationSource | null;
  startedAt: string;
  endsAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export type Queryable = Pick<Transaction, 'query'>;

export const TRIAL_DURATION_DAYS = 14;
export const GRACE_PERIOD_DAYS = 7;

// ─── Exact-Decimal MWK Helpers (NUMERIC(14,2) via BigInt minor units) ────────
export const MAX_MONEY_CENTS = 99999999999999n; // 999,999,999,999.99 (NUMERIC(14,2) max)

export function parseMoneyCents(value: string | number | bigint | null | undefined): bigint {
  if (value === null || value === undefined || value === '') return 0n;
  if (typeof value === 'bigint') {
    const abs = value < 0n ? -value : value;
    if (abs > MAX_MONEY_CENTS) {
      throw new AccountingError(400, 'Monetary amount exceeds supported limit', 'INVALID_MONEY_AMOUNT');
    }
    return value;
  }
  if (typeof value === 'number' && !Number.isFinite(value)) {
    throw new AccountingError(400, 'Invalid monetary amount', 'INVALID_MONEY_AMOUNT');
  }
  const s = String(value).trim();
  if (!/^-?\d+(\.\d{1,2})?$/.test(s)) {
    throw new AccountingError(400, 'Invalid monetary amount format (max 2 decimal places)', 'INVALID_MONEY_AMOUNT');
  }
  const neg = s.startsWith('-');
  const unsigned = neg ? s.slice(1) : s;
  const [whole, frac = ''] = unsigned.split('.');
  const cents = BigInt(whole) * 100n + BigInt(frac.padEnd(2, '0'));
  if (cents > MAX_MONEY_CENTS) {
    throw new AccountingError(400, 'Monetary amount exceeds supported limit', 'INVALID_MONEY_AMOUNT');
  }
  return neg ? -cents : cents;
}

export function parsePositivePaymentAmountCents(value: string | number | bigint | null | undefined): bigint {
  if (value === null || value === undefined || String(value).trim() === '') {
    throw new AccountingError(400, 'Payment amount is required', 'INVALID_PAYMENT_AMOUNT');
  }
  let cents: bigint;
  try {
    cents = parseMoneyCents(value);
  } catch {
    throw new AccountingError(400, 'Payment amount must be a valid decimal with up to 2 decimal places and within supported limits', 'INVALID_PAYMENT_AMOUNT');
  }
  if (cents <= 0n) {
    throw new AccountingError(400, 'Payment amount must be greater than zero', 'INVALID_PAYMENT_AMOUNT');
  }
  return cents;
}

export function formatMoneyCents(cents: bigint): string {
  const neg = cents < 0n;
  const abs = neg ? -cents : cents;
  const whole = abs / 100n;
  const frac = (abs % 100n).toString().padStart(2, '0');
  return `${neg ? '-' : ''}${whole}.${frac}`;
}

function divRoundHalfUp(numerator: bigint, denominator: bigint): bigint {
  if (denominator <= 0n) return 0n;
  if (numerator <= 0n) return 0n;
  const q = numerator / denominator;
  const r = numerator % denominator;
  return r * 2n >= denominator ? q + 1n : q;
}

export function normalizePaymentReference(raw: string): string {
  return String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
}

export function normalizeCompanyNameKey(raw: string): string {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/\b(ltd|limited|inc|plc|company|co|print|printers|printing|press)\b/g, '')
    .replace(/[^a-z0-9]/g, '');
}

function addDays(base: Date, days: number): Date {
  return new Date(base.getTime() + days * 24 * 60 * 60 * 1000);
}

function toIsoOrNull(val: unknown): string | null {
  if (!val) return null;
  if (val instanceof Date) return val.toISOString();
  const d = new Date(String(val));
  return Number.isNaN(d.getTime()) ? String(val) : d.toISOString();
}

export function derivePlanPricingStatus(plan: {
  isQuoteOnly: boolean;
  monthlyPrice: string | number;
  annualPrice: string | number;
}): PlanPricingStatus {
  if (plan.isQuoteOnly) return 'quote_only';
  const monthlyCents = parseMoneyCents(plan.monthlyPrice);
  const annualCents = parseMoneyCents(plan.annualPrice);
  return monthlyCents > 0n && annualCents > 0n ? 'configured' : 'unconfigured';
}

export function deriveSupportedBillingCycles(isQuoteOnly: boolean): BillingCycle[] {
  return isQuoteOnly ? ['custom'] : ['monthly', 'annual'];
}

function mapPlan(r: any): SubscriptionPlan {
  const isQuoteOnly = Boolean(r.is_quote_only);
  const monthlyPrice = formatMoneyCents(parseMoneyCents(r.monthly_price));
  const annualPrice = formatMoneyCents(parseMoneyCents(r.annual_price));
  return {
    id: Number(r.id),
    name: String(r.name),
    slug: String(r.slug),
    displayName: String(r.display_name || r.name),
    description: r.description ?? null,
    currency: String(r.currency || SUBSCRIPTION_DEFAULT_CURRENCY),
    monthlyPrice,
    annualPrice,
    maxUsers: Number(r.max_users ?? 0),
    isQuoteOnly,
    isPublic: Boolean(r.is_public),
    isActive: Boolean(r.is_active),
    sortOrder: Number(r.sort_order ?? 0),
    allowances: (r.allowances && typeof r.allowances === 'object' ? r.allowances : {}) as PlanAllowances,
    features: (r.features && typeof r.features === 'object' ? r.features : {}) as Record<string, boolean>,
    pricingStatus: derivePlanPricingStatus({ isQuoteOnly, monthlyPrice, annualPrice }),
    isFreePlan: false,
    supportedBillingCycles: deriveSupportedBillingCycles(isQuoteOnly),
    createdAt: toIsoOrNull(r.created_at) || new Date().toISOString(),
    updatedAt: toIsoOrNull(r.updated_at) || new Date().toISOString(),
  };
}

function mapSubscription(r: any): CompanySubscriptionRecord {
  return {
    id: Number(r.id),
    companyId: Number(r.company_id),
    planId: Number(r.plan_id),
    planSlug: String(r.plan_slug || ''),
    planDisplayName: String(r.plan_display_name || r.plan_name || ''),
    ownerUserId: r.owner_user_id ? Number(r.owner_user_id) : null,
    status: String(r.status) as SubscriptionStatus,
    billingCycle: String(r.billing_cycle || 'monthly') as BillingCycle,
    trialStartedAt: toIsoOrNull(r.trial_started_at),
    trialEndsAt: toIsoOrNull(r.trial_ends_at),
    trialPreviewPlanId: r.trial_preview_plan_id ? Number(r.trial_preview_plan_id) : null,
    trialPreviewPlanSlug: r.trial_preview_plan_slug ? String(r.trial_preview_plan_slug) : null,
    currentPeriodStart: toIsoOrNull(r.current_period_start),
    currentPeriodEnd: toIsoOrNull(r.current_period_end),
    graceEndsAt: toIsoOrNull(r.grace_ends_at),
    cancelAtPeriodEnd: Boolean(r.cancel_at_period_end),
    cancelledAt: toIsoOrNull(r.cancelled_at),
    pendingPlanId: r.pending_plan_id ? Number(r.pending_plan_id) : null,
    pendingBillingCycle: r.pending_billing_cycle ? (String(r.pending_billing_cycle) as BillingCycle) : null,
    pendingChangeEffectiveAt: toIsoOrNull(r.pending_change_effective_at),
    extraSeats: Number(r.extra_seats ?? 0),
    purchasedExtraSeats: Number(r.purchased_extra_seats ?? 0),
    pendingPurchasedExtraSeats:
      r.pending_purchased_extra_seats !== null && r.pending_purchased_extra_seats !== undefined
        ? Number(r.pending_purchased_extra_seats)
        : null,
    pendingSeatsEffectiveAt: toIsoOrNull(r.pending_seats_effective_at),
    customAllowances: (r.custom_allowances && typeof r.custom_allowances === 'object'
      ? r.custom_allowances
      : {}) as PlanAllowances,
    suspendedAt: toIsoOrNull(r.suspended_at),
    suspendedReason: r.suspended_reason ? String(r.suspended_reason) : null,
    adminOverrideActive: Boolean(r.admin_override_active),
    adminOverrideReason: r.admin_override_reason ? String(r.admin_override_reason) : null,
    adminOverrideExpiresAt: toIsoOrNull(r.admin_override_expires_at),
    adminOverrideBy: r.admin_override_by ? Number(r.admin_override_by) : null,
    adminOverrideAt: toIsoOrNull(r.admin_override_at),
    lastActivationSource: r.last_activation_source ? (String(r.last_activation_source) as ActivationSource) : null,
    startedAt: toIsoOrNull(r.started_at) || new Date().toISOString(),
    endsAt: toIsoOrNull(r.ends_at),
    createdAt: toIsoOrNull(r.created_at) || new Date().toISOString(),
    updatedAt: toIsoOrNull(r.updated_at) || new Date().toISOString(),
  };
}

// ─── Append-Only Audit Events ────────────────────────────────────────────────
export async function writeSubscriptionAuditEvent(
  tx: Queryable,
  event: {
    companyId: number | null;
    actorUserId: number | null;
    actorUsername: string | null;
    actorScope: ActorScope;
    eventType: string;
    entityType: string;
    entityId?: number | null;
    previousState?: unknown;
    newState?: unknown;
    reason?: string | null;
  }
): Promise<void> {
  await tx.query(
    `INSERT INTO subscription_audit_events (
       company_id, actor_user_id, actor_username, actor_scope,
       event_type, entity_type, entity_id, previous_state, new_state, reason
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9::jsonb, $10)`,
    [
      event.companyId,
      event.actorUserId,
      event.actorUsername,
      event.actorScope,
      event.eventType,
      event.entityType,
      event.entityId ?? null,
      event.previousState !== undefined ? JSON.stringify(event.previousState) : null,
      event.newState !== undefined ? JSON.stringify(event.newState) : null,
      event.reason ?? null,
    ]
  );
}

// ─── Plan Catalogue ──────────────────────────────────────────────────────────
export async function listPlans(
  tx: Queryable,
  opts: { publicOnly?: boolean; activeOnly?: boolean } = {}
): Promise<SubscriptionPlan[]> {
  const conds: string[] = [];
  if (opts.publicOnly) conds.push(`is_public = TRUE`);
  if (opts.activeOnly !== false) conds.push(`is_active = TRUE`);
  const where = conds.length > 0 ? `WHERE ${conds.join(' AND ')}` : '';
  const res = await tx.query<any>(
    `SELECT * FROM subscription_plans ${where} ORDER BY sort_order ASC, id ASC`
  );
  return res.rows.map(mapPlan);
}

export async function getPlanBySlug(tx: Queryable, slug: string): Promise<SubscriptionPlan | null> {
  const res = await tx.query<any>(
    `SELECT * FROM subscription_plans WHERE LOWER(slug) = LOWER($1) LIMIT 1`,
    [slug.trim()]
  );
  return res.rows.length > 0 ? mapPlan(res.rows[0]) : null;
}

export async function getPlanById(tx: Queryable, id: number): Promise<SubscriptionPlan | null> {
  const res = await tx.query<any>(`SELECT * FROM subscription_plans WHERE id = $1 LIMIT 1`, [id]);
  return res.rows.length > 0 ? mapPlan(res.rows[0]) : null;
}

export type PlanTransitionAction =
  | 'new'
  | 'renewal'
  | 'upgrade_proration'
  | 'downgrade'
  | 'scheduled_downgrade_apply'
  | 'trial_preview'
  | 'payment_activation';

export type PlanEligibilityStage = 'quote' | 'invoice' | 'submit' | 'approve' | 'schedule' | 'apply';

export type PlanEligibilitySnapshot = Pick<
  SubscriptionPlan,
  'id' | 'slug' | 'sortOrder' | 'monthlyPrice' | 'annualPrice' | 'isActive' | 'isQuoteOnly'
> & {
  features?: Record<string, unknown>;
};

export interface PlanEligibilityResult {
  allowed: boolean;
  statusCode?: number;
  code?: string;
  message?: string;
}

export interface PlanTransitionOptionDTO {
  planId: number;
  planSlug: string;
  billingCycle: 'monthly' | 'annual';
  action: 'new' | 'renewal' | 'upgrade_proration' | 'downgrade' | 'none';
  label: string;
  allowed: boolean;
  requiresPayment: boolean;
  effectiveTiming: string;
  code?: string;
  reason?: string;
}

export const ANNUAL_TO_MONTHLY_MIDTERM_DISABLED_MESSAGE =
  'Switching from annual to monthly billing is not allowed mid-term. Your annual plan remains active until the end of the current paid period.';

function planGrantsAdditionalEntitlements(
  currentFeatures: Record<string, unknown> | undefined,
  targetFeatures: Record<string, unknown> | undefined
): boolean {
  if (!targetFeatures || typeof targetFeatures !== 'object') return false;
  const cur = currentFeatures && typeof currentFeatures === 'object' ? currentFeatures : {};
  for (const [key, val] of Object.entries(targetFeatures)) {
    if (val === true && cur[key] !== true) {
      return true;
    }
  }
  return false;
}

export function isAnnualToMonthlyMidTermSwitch(params: {
  effectiveStatus: SubscriptionStatus;
  currentBillingCycle: string | null | undefined;
  targetBillingCycle: string | null | undefined;
}): boolean {
  return (
    (params.effectiveStatus === 'active' || params.effectiveStatus === 'grace') &&
    String(params.currentBillingCycle || '').trim().toLowerCase() === 'annual' &&
    String(params.targetBillingCycle || '').trim().toLowerCase() === 'monthly'
  );
}

/**
 * Single authoritative plan transition eligibility evaluator.
 * Shared across upgrade quotes, invoice creation, manual payment submission,
 * manual payment approval/activation, downgrade scheduling, scheduled downgrade
 * application (both read-time resolver and persisted sync), trial preview
 * switching, and UI transition previews.
 */
export function evaluatePlanTransitionEligibility(params: {
  action: PlanTransitionAction;
  stage?: PlanEligibilityStage;
  effectiveStatus?: SubscriptionStatus;
  currentPlan?: PlanEligibilitySnapshot | null;
  targetPlan: PlanEligibilitySnapshot | null;
  currentBillingCycle?: BillingCycle;
  targetBillingCycle?: BillingCycle;
  currentPeriodStart?: Date | string | null;
  currentPeriodEnd?: Date | string | null;
  expectedPeriodEnd?: Date | string | null;
  isPlatformAdmin?: boolean;
  isManualPayment?: boolean;
  invoiceType?: 'new' | 'renewal' | 'upgrade_proration' | 'addon' | 'top_up';
  requireNonZeroPrice?: boolean;
  allowPrepaidStackedUpgrade?: boolean;
  allowCustomQuoteActivation?: boolean;
  now?: Date;
}): PlanEligibilityResult {
  const target = params.targetPlan;
  if (!target) {
    return { allowed: false, statusCode: 404, code: 'PLAN_NOT_FOUND', message: 'Target subscription plan not found.' };
  }
  if (!target.isActive) {
    return {
      allowed: false,
      statusCode: 409,
      code: 'PLAN_INACTIVE',
      message: 'Target subscription plan is inactive and not eligible for this action.',
    };
  }

  const now = params.now ?? new Date();
  const isPlatform = Boolean(params.isPlatformAdmin);
  const isManual = params.isManualPayment ?? (params.stage === 'submit' || params.stage === 'approve');
  const effectiveStatus = params.effectiveStatus;
  const current = params.currentPlan ?? null;
  const currentCycle = (String(params.currentBillingCycle || 'monthly').trim().toLowerCase() || 'monthly') as BillingCycle;
  const targetCycle = (String(params.targetBillingCycle || currentCycle).trim().toLowerCase() || currentCycle) as BillingCycle;

  // Trial preview switching explicitly allows previewing any active tier without resetting the trial clock.
  if (params.action === 'trial_preview') {
    if (effectiveStatus && effectiveStatus !== 'trial') {
      return {
        allowed: false,
        statusCode: 409,
        code: 'TRIAL_REQUIRED',
        message: 'Preview plan switching is only available during an active trial.',
      };
    }
    return { allowed: true };
  }

  // Suspended workspaces cannot perform commercial transitions or manual payments.
  if (
    effectiveStatus === 'suspended' &&
    (isManual || !isPlatform || params.action !== 'payment_activation')
  ) {
    const suspendedMessages: Partial<Record<PlanEligibilityStage, string>> = {
      quote: 'Upgrade quotes are unavailable while the workspace is suspended.',
      submit: 'Manual payments cannot be submitted while the subscription is suspended.',
      approve: 'Suspended subscriptions cannot bypass suspension via payment approval; reactivate the subscription or reject this payment.',
      schedule: "Scheduled plan changes cannot be created while subscription is 'suspended'.",
    };
    return {
      allowed: false,
      statusCode: 409,
      code: 'SUBSCRIPTION_SUSPENDED',
      message:
        (params.stage ? suspendedMessages[params.stage] : undefined) ||
        'Subscription actions are blocked while the workspace is suspended.',
    };
  }

  // Normalize payment_activation into its concrete invoice transition when provided.
  const effectiveAction: PlanTransitionAction =
    params.action === 'payment_activation'
      ? params.invoiceType === 'new' ||
        params.invoiceType === 'renewal' ||
        params.invoiceType === 'upgrade_proration'
        ? params.invoiceType
        : 'payment_activation'
      : params.action;

  // Direct non-invoice payment_activation (e.g. platform admin override / addon / top_up).
  if (effectiveAction === 'payment_activation') {
    return { allowed: true };
  }

  // Direct platform admin activation/renewal bypasses self-service cycle/quote restrictions,
  // but upgrade_proration must still protect prepaid future periods from being shortened/overwritten.
  if (
    params.action === 'payment_activation' &&
    isPlatform &&
    !isManual &&
    effectiveAction !== 'upgrade_proration'
  ) {
    return { allowed: true };
  }

  // Invoices backed by a DB-verified accepted custom quote authorize custom plans/cycles/terms.
  if (
    params.allowCustomQuoteActivation &&
    params.action === 'payment_activation' &&
    (params.stage === 'submit' || params.stage === 'approve')
  ) {
    return { allowed: true };
  }

  // Quote-only plans cannot be self-selected, though platform-approved pre-issued invoices may activate.
  const isPaymentActivationFlow = params.action === 'payment_activation';
  if (target.isQuoteOnly && !isPlatform && !(isPaymentActivationFlow && params.stage === 'submit')) {
    return {
      allowed: false,
      statusCode: 409,
      code: 'QUOTE_ONLY_PLAN',
      message: 'This plan requires a custom quotation and cannot be selected through self-service.',
    };
  }

  // Scheduled downgrades must NEVER activate a quote-only plan automatically.
  if (effectiveAction === 'scheduled_downgrade_apply' && target.isQuoteOnly) {
    return {
      allowed: false,
      statusCode: 409,
      code: 'QUOTE_ONLY_PLAN',
      message: 'Quote-only plans cannot be activated through a scheduled downgrade.',
    };
  }

  const targetMonthlyCents = parseMoneyCents(target.monthlyPrice);
  const targetAnnualCents = parseMoneyCents(target.annualPrice);
  const targetCycleCents = targetCycle === 'annual' ? targetAnnualCents : targetMonthlyCents;

  // ── 'new' subscription flow ────────────────────────────────────────────────
  if (effectiveAction === 'new') {
    if (effectiveStatus === 'active' || effectiveStatus === 'grace') {
      return {
        allowed: false,
        statusCode: 409,
        code: 'SUBSCRIPTION_ALREADY_ACTIVE',
        message:
          isManual
            ? "A 'new' subscription invoice cannot be applied while the subscription is active or in grace. Review this payment manually."
            : "A 'new' subscription invoice cannot be created while the subscription is active or in grace. Use renewal, upgrade proration, or scheduled downgrade instead.",
      };
    }
    if (params.requireNonZeroPrice && !isPlatform && targetCycleCents <= 0n) {
      return {
        allowed: false,
        statusCode: 409,
        code: 'PLAN_PRICE_NOT_CONFIGURED',
        message: 'Self-service checkout requires a configured non-zero plan price.',
      };
    }
    // Cancelled, read_only, pending_payment, and trial customers MAY start a new annual or monthly subscription.
    return { allowed: true };
  }

  // ── 'renewal' flow ─────────────────────────────────────────────────────────
  if (effectiveAction === 'renewal') {
    if (
      effectiveStatus &&
      isAnnualToMonthlyMidTermSwitch({
        effectiveStatus,
        currentBillingCycle: currentCycle,
        targetBillingCycle: targetCycle,
      })
    ) {
      return {
        allowed: false,
        statusCode: 409,
        code: isManual && params.stage === 'approve' ? 'RENEWAL_PLAN_MISMATCH' : 'BILLING_CYCLE_SWITCH_DISABLED',
        message: ANNUAL_TO_MONTHLY_MIDTERM_DISABLED_MESSAGE,
      };
    }
    if (
      effectiveStatus &&
      isMonthlyToAnnualSwitchForExistingSubscriber({
        effectiveStatus,
        currentBillingCycle: currentCycle,
        targetBillingCycle: targetCycle,
        invoiceType: 'renewal',
      })
    ) {
      return {
        allowed: false,
        statusCode: 409,
        code: isManual && params.stage === 'approve' ? 'RENEWAL_PLAN_MISMATCH' : 'BILLING_CYCLE_SWITCH_DISABLED',
        message: MONTHLY_TO_ANNUAL_SWITCH_DISABLED_MESSAGE,
      };
    }
    if (isManual && current && (Number(current.id) !== Number(target.id) || currentCycle !== targetCycle)) {
      return {
        allowed: false,
        statusCode: 409,
        code: 'RENEWAL_PLAN_MISMATCH',
        message: 'This renewal invoice does not match the current subscription plan or billing cycle. Please review before applying.',
      };
    }
    if (params.requireNonZeroPrice && !isPlatform && targetCycleCents <= 0n) {
      return {
        allowed: false,
        statusCode: 409,
        code: 'PLAN_PRICE_NOT_CONFIGURED',
        message: 'Self-service checkout requires a configured non-zero plan price.',
      };
    }
    return { allowed: true };
  }

  // ── 'upgrade_proration' flow ───────────────────────────────────────────────
  if (effectiveAction === 'upgrade_proration') {
    if (!current) {
      return { allowed: false, statusCode: 404, code: 'PLAN_NOT_FOUND', message: 'Current subscription plan not found.' };
    }
    if (params.requireNonZeroPrice && !isPlatform && targetCycleCents <= 0n) {
      return {
        allowed: false,
        statusCode: 409,
        code: 'PLAN_PRICE_NOT_CONFIGURED',
        message: 'Self-service checkout requires a configured non-zero plan price.',
      };
    }
    // Check prepaid future period before pricing/activation checks so callers always get the clear prepaid review error
    // unless Option 3 prepaid stacked upgrade has verified every underlying paid receipt.
    if (
      !params.allowPrepaidStackedUpgrade &&
      effectiveStatus === 'active' &&
      hasPrepaidFuturePeriod(
        { currentPeriodStart: params.currentPeriodStart, currentPeriodEnd: params.currentPeriodEnd },
        now
      )
    ) {
      const paidThrough = new Date(params.currentPeriodEnd!).toISOString();
      return {
        allowed: false,
        statusCode: 409,
        code: 'PREPAID_RENEWAL_UPGRADE_REQUIRES_REVIEW',
        message:
          params.stage === 'approve'
            ? `Upgrade cannot be applied automatically while prepaid renewal time is active (paid through ${paidThrough}). Contact a Platform Super Administrator so your prepaid balance is preserved.`
            : `Self-service prorated upgrades are paused while prepaid renewal time is active (paid through ${paidThrough}). Contact a Platform Super Administrator so your prepaid balance is preserved.`,
      };
    }
    // Block mid-term annual -> monthly billing cycle switches across quote, invoice, submit, and approve.
    if (
      effectiveStatus &&
      isAnnualToMonthlyMidTermSwitch({
        effectiveStatus,
        currentBillingCycle: currentCycle,
        targetBillingCycle: targetCycle,
      })
    ) {
      return {
        allowed: false,
        statusCode: 409,
        code: params.stage === 'approve' ? 'UPGRADE_CYCLE_MISMATCH' : 'BILLING_CYCLE_SWITCH_DISABLED',
        message: ANNUAL_TO_MONTHLY_MIDTERM_DISABLED_MESSAGE,
      };
    }
    // Block monthly -> annual switch on existing subscribers for upgrade_proration.
    if (
      effectiveStatus &&
      isMonthlyToAnnualSwitchForExistingSubscriber({
        effectiveStatus,
        currentBillingCycle: currentCycle,
        targetBillingCycle: targetCycle,
        invoiceType: 'upgrade_proration',
      })
    ) {
      return {
        allowed: false,
        statusCode: 409,
        code: params.stage === 'approve' ? 'UPGRADE_CYCLE_MISMATCH' : 'BILLING_CYCLE_SWITCH_DISABLED',
        message: MONTHLY_TO_ANNUAL_SWITCH_DISABLED_MESSAGE,
      };
    }
    // Require strictly higher sortOrder for upgrades across ALL stages.
    const currentCycleCents = parseMoneyCents(
      currentCycle === 'annual' ? current.annualPrice : current.monthlyPrice
    );
    if (Number(target.sortOrder) <= Number(current.sortOrder)) {
      if (params.stage === 'approve' || (isManual && params.action === 'payment_activation')) {
        return {
          allowed: false,
          statusCode: 409,
          code: 'UPGRADE_PLAN_NOT_HIGHER',
          message: 'This upgrade invoice would not move the subscription to a higher plan than the current plan. Please review before applying.',
        };
      }
      return {
        allowed: false,
        statusCode: 409,
        code: targetCycleCents <= currentCycleCents ? 'DOWNGRADE_PRORATION_FORBIDDEN' : 'UPGRADE_PLAN_NOT_HIGHER',
        message:
          targetCycleCents <= currentCycleCents
            ? 'Downgrades cannot use upgrade proration.'
            : 'Upgrades require a higher-tier plan than your current subscription.',
      };
    }
    if (!isManual && !isPlatform && targetCycleCents <= currentCycleCents) {
      return {
        allowed: false,
        statusCode: 409,
        code: 'DOWNGRADE_PRORATION_FORBIDDEN',
        message: 'Downgrades cannot use upgrade proration.',
      };
    }
    if (isManual && currentCycle !== targetCycle) {
      return {
        allowed: false,
        statusCode: 409,
        code: 'UPGRADE_CYCLE_MISMATCH',
        message: 'This upgrade invoice would change the subscription billing cycle unexpectedly. Please review before applying.',
      };
    }
    if (params.stage === 'approve' && effectiveStatus === 'active' && params.currentPeriodEnd) {
      const curEndMs = new Date(params.currentPeriodEnd).getTime();
      if (params.allowPrepaidStackedUpgrade) {
        if (params.expectedPeriodEnd) {
          const expectedMs = new Date(params.expectedPeriodEnd).getTime();
          if (Number.isFinite(expectedMs) && Number.isFinite(curEndMs) && curEndMs !== expectedMs) {
            return {
              allowed: false,
              statusCode: 409,
              code: 'SUBSCRIPTION_PERIOD_CHANGED',
              message: 'Your subscription paid-through date changed after this prepaid upgrade invoice was issued. Please request a fresh upgrade quote.',
            };
          }
        }
      } else {
        const monthsToAdd = targetCycle === 'annual' ? 12 : 1;
        const newPeriodEnd = addCalendarMonths(now, monthsToAdd);
        if (Number.isFinite(curEndMs) && curEndMs > newPeriodEnd.getTime()) {
          return {
            allowed: false,
            statusCode: 409,
            code: 'UPGRADE_WOULD_SHORTEN_PAID_PERIOD',
            message: `Upgrade cannot shorten an existing paid-through period (${new Date(params.currentPeriodEnd).toISOString()}).`,
          };
        }
        if (params.expectedPeriodEnd) {
          const expectedMs = new Date(params.expectedPeriodEnd).getTime();
          if (Number.isFinite(expectedMs) && Number.isFinite(curEndMs) && curEndMs > expectedMs) {
            return {
              allowed: false,
              statusCode: 409,
              code: 'SUBSCRIPTION_PERIOD_CHANGED',
              message: 'Your subscription paid-through date changed after this upgrade invoice was issued. Please request a fresh review so prepaid time is preserved.',
            };
          }
        }
      }
    }
    return { allowed: true };
  }

  // ── 'downgrade' | 'scheduled_downgrade_apply' flow ─────────────────────────
  if (effectiveStatus === 'cancelled') {
    return {
      allowed: false,
      statusCode: 409,
      code: 'SUBSCRIPTION_CANCELLED',
      message: "Scheduled plan changes cannot be created while subscription is 'cancelled'.",
    };
  }
  if (effectiveStatus === 'read_only') {
    return {
      allowed: false,
      statusCode: 409,
      code: 'SUBSCRIPTION_READ_ONLY',
      message: 'Downgrades cannot be scheduled or applied while your subscription is expired (read-only). Renew or start a new subscription instead.',
    };
  }
  if (effectiveStatus === 'pending_payment') {
    return {
      allowed: false,
      statusCode: 409,
      code: 'SUBSCRIPTION_PENDING_PAYMENT',
      message: 'Downgrades cannot be scheduled or applied while your subscription is awaiting payment verification.',
    };
  }

  if (!current) {
    return { allowed: false, statusCode: 404, code: 'PLAN_NOT_FOUND', message: 'Current subscription plan not found.' };
  }

  if (target.id === current.id && targetCycle === currentCycle) {
    return {
      allowed: false,
      statusCode: 409,
      code: 'DOWNGRADE_SAME_PLAN',
      message: 'Target plan and billing cycle match your current subscription.',
    };
  }

  if (target.sortOrder > current.sortOrder) {
    return {
      allowed: false,
      statusCode: 409,
      code: 'DOWNGRADE_TO_HIGHER_TIER_FORBIDDEN',
      message: 'Cannot use downgrade to move to a higher-tier subscription plan.',
    };
  }

  const currentMonthlyCents = parseMoneyCents(current.monthlyPrice);
  const currentAnnualCents = parseMoneyCents(current.annualPrice);
  const higherMonthly =
    currentMonthlyCents > 0n && targetMonthlyCents > 0n && targetMonthlyCents > currentMonthlyCents;
  const higherAnnual =
    currentAnnualCents > 0n && targetAnnualCents > 0n && targetAnnualCents > currentAnnualCents;
  if (higherMonthly || higherAnnual) {
    return {
      allowed: false,
      statusCode: 409,
      code: 'DOWNGRADE_TO_HIGHER_TIER_FORBIDDEN',
      message: 'Cannot use downgrade to move to a higher-priced subscription plan.',
    };
  }

  if (planGrantsAdditionalEntitlements(current.features, target.features)) {
    return {
      allowed: false,
      statusCode: 409,
      code: 'DOWNGRADE_ENTITLEMENT_ELEVATION_FORBIDDEN',
      message: 'Downgrade target cannot grant entitlements beyond your current plan.',
    };
  }

  return { allowed: true };
}

export function assertPlanTransitionEligibility(
  params: Parameters<typeof evaluatePlanTransitionEligibility>[0]
): void {
  const result = evaluatePlanTransitionEligibility(params);
  if (!result.allowed) {
    throw new AccountingError(
      result.statusCode || 409,
      result.message || 'Requested plan transition is not eligible.',
      result.code || 'PLAN_TRANSITION_NOT_ELIGIBLE'
    );
  }
}

/**
 * Computes authoritative UI plan transition options directly from
 * evaluatePlanTransitionEligibility so the client never re-implements billing rules.
 */
export function buildTenantPlanTransitions(params: {
  effectiveStatus: SubscriptionStatus | 'missing';
  isTestDemo: boolean;
  hasSubscription: boolean;
  currentPlan: PlanEligibilitySnapshot | null;
  currentBillingCycle: BillingCycle;
  currentPeriodStart?: Date | string | null;
  currentPeriodEnd?: Date | string | null;
  trialEndsAt?: Date | string | null;
  plans: SubscriptionPlan[];
  isPlatformAdmin?: boolean;
  now?: Date;
}): PlanTransitionOptionDTO[] {
  const out: PlanTransitionOptionDTO[] = [];
  const now = params.now ?? new Date();
  const effectiveEnd = params.currentPeriodEnd ?? params.trialEndsAt ?? null;
  const effectiveEndLabel = effectiveEnd ? new Date(effectiveEnd).toISOString().slice(0, 10) : 'period end';

  for (const target of params.plans) {
    for (const targetCycle of ['monthly', 'annual'] as const) {
      if (params.isTestDemo) {
        out.push({
          planId: target.id,
          planSlug: target.slug,
          billingCycle: targetCycle,
          action: 'none',
          label: 'Test / Demo exempt',
          allowed: false,
          requiresPayment: false,
          effectiveTiming: 'No billing action required',
          code: 'TEST_DEMO_EXEMPT',
          reason: 'Test / Demo workspaces are exempt from commercial billing.',
        });
        continue;
      }
      if (!params.hasSubscription || params.effectiveStatus === 'missing') {
        out.push({
          planId: target.id,
          planSlug: target.slug,
          billingCycle: targetCycle,
          action: 'none',
          label: 'Contact support',
          allowed: false,
          requiresPayment: true,
          effectiveTiming: 'Platform provisioning required',
          code: 'SUBSCRIPTION_NOT_FOUND',
          reason: 'No subscription record exists for this company yet.',
        });
        continue;
      }

      const isSamePlanAndCycle =
        params.currentPlan !== null &&
        Number(params.currentPlan.id) === Number(target.id) &&
        params.currentBillingCycle === targetCycle;

      let action: 'new' | 'renewal' | 'upgrade_proration' | 'downgrade';
      if (params.effectiveStatus === 'trial') {
        action = 'new';
      } else if (params.effectiveStatus === 'cancelled' || params.effectiveStatus === 'read_only') {
        if (isSamePlanAndCycle) {
          action = 'renewal';
        } else {
          action = 'new';
        }
      } else if (isSamePlanAndCycle) {
        action = 'renewal';
      } else if (params.currentPlan && Number(target.sortOrder) > Number(params.currentPlan.sortOrder)) {
        action = 'upgrade_proration';
      } else if (
        params.currentPlan &&
        Number(target.sortOrder) === Number(params.currentPlan.sortOrder) &&
        params.currentBillingCycle === 'monthly' &&
        targetCycle === 'annual'
      ) {
        action = 'upgrade_proration';
      } else if (
        params.currentPlan &&
        Number(target.sortOrder) === Number(params.currentPlan.sortOrder) &&
        params.currentBillingCycle === 'annual' &&
        targetCycle === 'monthly'
      ) {
        action = 'upgrade_proration';
      } else {
        action = 'downgrade';
      }

      const evalRes = evaluatePlanTransitionEligibility({
        action,
        stage: action === 'upgrade_proration' ? 'quote' : action === 'downgrade' ? 'schedule' : 'invoice',
        effectiveStatus: params.effectiveStatus,
        currentPlan: params.currentPlan,
        targetPlan: target,
        currentBillingCycle: params.currentBillingCycle,
        targetBillingCycle: targetCycle,
        currentPeriodStart: params.currentPeriodStart,
        currentPeriodEnd: params.currentPeriodEnd,
        isPlatformAdmin: Boolean(params.isPlatformAdmin),
        requireNonZeroPrice: action !== 'downgrade',
        now,
      });

      if (!evalRes.allowed) {
        const label =
          evalRes.code === 'PLAN_INACTIVE'
            ? 'Unavailable'
            : evalRes.code === 'QUOTE_ONLY_PLAN'
              ? 'Custom quote required'
              : evalRes.code === 'PLAN_PRICE_NOT_CONFIGURED'
                ? 'Pricing pending'
                : evalRes.code === 'SUBSCRIPTION_SUSPENDED'
                  ? 'Suspended'
                  : evalRes.code === 'SUBSCRIPTION_CANCELLED'
                    ? 'Cancelled'
                    : 'Not eligible';
        out.push({
          planId: target.id,
          planSlug: target.slug,
          billingCycle: targetCycle,
          action: 'none',
          label,
          allowed: false,
          requiresPayment: evalRes.code === 'QUOTE_ONLY_PLAN' || evalRes.code === 'PLAN_PRICE_NOT_CONFIGURED',
          effectiveTiming: 'Not eligible',
          code: evalRes.code,
          reason: evalRes.message,
        });
        continue;
      }

      if (action === 'new') {
        out.push({
          planId: target.id,
          planSlug: target.slug,
          billingCycle: targetCycle,
          action: 'new',
          label:
            params.effectiveStatus === 'cancelled' || params.effectiveStatus === 'read_only'
              ? targetCycle === 'annual'
                ? 'Start annual subscription'
                : 'Request subscription'
              : 'Subscribe & pay',
          allowed: true,
          requiresPayment: true,
          effectiveTiming: 'Activates after payment is submitted and verified',
        });
      } else if (action === 'renewal') {
        out.push({
          planId: target.id,
          planSlug: target.slug,
          billingCycle: targetCycle,
          action: 'renewal',
          label: 'Renew plan',
          allowed: true,
          requiresPayment: true,
          effectiveTiming: 'Extends subscription after payment verification',
        });
      } else if (action === 'upgrade_proration') {
        out.push({
          planId: target.id,
          planSlug: target.slug,
          billingCycle: targetCycle,
          action: 'upgrade_proration',
          label: 'Upgrade (prorated)',
          allowed: true,
          requiresPayment: true,
          effectiveTiming: 'Issues prorated invoice; upgrades only after payment verification',
        });
      } else {
        out.push({
          planId: target.id,
          planSlug: target.slug,
          billingCycle: targetCycle,
          action: 'downgrade',
          label: 'Schedule downgrade',
          allowed: true,
          requiresPayment: false,
          effectiveTiming: `Takes effect at end of current period (${effectiveEndLabel})`,
        });
      }
    }
  }
  return out;
}

const VALID_SUBSCRIPTION_STATUSES = new Set<SubscriptionStatus>([
  'trial',
  'active',
  'grace',
  'read_only',
  'pending_payment',
  'suspended',
  'cancelled',
]);

// ─── Subscription Fetch & Lifecycle Derivation ───────────────────────────────
export function deriveEffectiveSubscriptionStatus(
  sub: Pick<
    CompanySubscriptionRecord,
    'status' | 'trialEndsAt' | 'currentPeriodEnd' | 'graceEndsAt' | 'cancelAtPeriodEnd'
  >,
  now: Date = new Date()
): { status: SubscriptionStatus; isWritable: boolean; isReadOnly: boolean; graceEndsAt: Date | null } {
  const nowMs = now.getTime();

  // Fail closed when status is missing, malformed, or unrecognized.
  if (!sub || !sub.status || !VALID_SUBSCRIPTION_STATUSES.has(sub.status)) {
    return { status: 'read_only', isWritable: false, isReadOnly: true, graceEndsAt: null };
  }

  if (sub.status === 'suspended' || sub.status === 'cancelled') {
    return { status: sub.status, isWritable: false, isReadOnly: true, graceEndsAt: null };
  }
  if (sub.status === 'read_only') {
    return {
      status: 'read_only',
      isWritable: false,
      isReadOnly: true,
      graceEndsAt: sub.graceEndsAt ? new Date(sub.graceEndsAt) : null,
    };
  }
  if (sub.status === 'pending_payment') {
    return { status: 'pending_payment', isWritable: false, isReadOnly: true, graceEndsAt: null };
  }

  const endRaw =
    sub.status === 'trial'
      ? sub.trialEndsAt
      : sub.status === 'grace'
      ? (sub.currentPeriodEnd ?? sub.trialEndsAt)
      : sub.currentPeriodEnd;
  if (!endRaw) {
    return { status: sub.status, isWritable: true, isReadOnly: false, graceEndsAt: null };
  }

  const endDate = new Date(endRaw);
  if (Number.isNaN(endDate.getTime())) {
    return { status: 'read_only', isWritable: false, isReadOnly: true, graceEndsAt: null };
  }
  if (nowMs <= endDate.getTime()) {
    return { status: sub.status, isWritable: true, isReadOnly: false, graceEndsAt: null };
  }

  if (sub.cancelAtPeriodEnd) {
    return { status: 'cancelled', isWritable: false, isReadOnly: true, graceEndsAt: null };
  }

  const graceEnd = sub.graceEndsAt ? new Date(sub.graceEndsAt) : addDays(endDate, GRACE_PERIOD_DAYS);
  if (Number.isNaN(graceEnd.getTime())) {
    return { status: 'read_only', isWritable: false, isReadOnly: true, graceEndsAt: null };
  }
  if (nowMs <= graceEnd.getTime()) {
    return { status: 'grace', isWritable: true, isReadOnly: false, graceEndsAt: graceEnd };
  }

  return { status: 'read_only', isWritable: false, isReadOnly: true, graceEndsAt: graceEnd };
}

export const ACTIVE_SUBSCRIBER_EFFECTIVE_STATUSES = new Set<SubscriptionStatus>([
  'trial',
  'active',
  'grace',
  'pending_payment',
]);

/**
 * Shared DB-row adapter for deriveEffectiveSubscriptionStatus so lifecycle actions,
 * overview KPIs, and subscriber counts always use one authoritative evaluation path.
 */
export function deriveEffectiveStatusFromRow(
  row: {
    status: string | null | undefined;
    trial_ends_at?: string | Date | null;
    current_period_end?: string | Date | null;
    grace_ends_at?: string | Date | null;
    cancel_at_period_end?: boolean | null;
  },
  now: Date = new Date()
): { status: SubscriptionStatus; isWritable: boolean; isReadOnly: boolean; graceEndsAt: Date | null } {
  return deriveEffectiveSubscriptionStatus(
    {
      status: String(row.status || '') as SubscriptionStatus,
      trialEndsAt: toIsoOrNull(row.trial_ends_at),
      currentPeriodEnd: toIsoOrNull(row.current_period_end),
      graceEndsAt: toIsoOrNull(row.grace_ends_at),
      cancelAtPeriodEnd: Boolean(row.cancel_at_period_end),
    },
    now
  );
}

/**
 * PostgreSQL mirror of deriveEffectiveSubscriptionStatus for paginated SQL WHERE/ORDER BY
 * clauses (e.g. GET /api/platform/companies). Returns NULL when there is no subscription row.
 */
export function deriveEffectiveStatusSql(alias: string, nowParam: string): string {
  const endExpr = `(CASE WHEN ${alias}.status = 'trial' THEN ${alias}.trial_ends_at WHEN ${alias}.status = 'grace' THEN COALESCE(${alias}.current_period_end, ${alias}.trial_ends_at) ELSE ${alias}.current_period_end END)`;
  const graceExpr = `COALESCE(${alias}.grace_ends_at, ${endExpr} + INTERVAL '${GRACE_PERIOD_DAYS} days')`;
  return `(CASE
    WHEN ${alias}.id IS NULL OR ${alias}.status IS NULL THEN NULL
    WHEN ${alias}.status IN ('suspended', 'cancelled', 'read_only', 'pending_payment') THEN ${alias}.status
    WHEN ${alias}.status IN ('trial', 'active', 'grace') THEN
      CASE
        WHEN ${endExpr} IS NULL THEN ${alias}.status
        WHEN ${nowParam}::timestamptz <= ${endExpr} THEN ${alias}.status
        WHEN COALESCE(${alias}.cancel_at_period_end, FALSE) = TRUE THEN 'cancelled'
        WHEN ${nowParam}::timestamptz <= ${graceExpr} THEN 'grace'
        ELSE 'read_only'
      END
    ELSE 'read_only'
  END)`;
}

/**
 * Consistent override expiration evaluation (expiresAt <= now means expired).
 * Malformed non-empty timestamps fail closed (treated as expired).
 */
export function isAdminOverrideExpired(
  expiresAt: string | Date | null | undefined,
  now: Date = new Date()
): boolean {
  if (expiresAt === null || expiresAt === undefined || expiresAt === '') return false;
  const ms = new Date(expiresAt).getTime();
  if (!Number.isFinite(ms)) return true;
  return ms <= now.getTime();
}

export function isAdminOverrideEffective(
  active: boolean | null | undefined,
  expiresAt: string | Date | null | undefined,
  now: Date = new Date()
): boolean {
  return Boolean(active) && !isAdminOverrideExpired(expiresAt, now);
}

export async function getCompanySubscription(
  tx: Queryable,
  companyId: number
): Promise<CompanySubscriptionRecord | null> {
  const res = await tx.query<any>(
    `SELECT s.*,
            sp.slug AS plan_slug,
            sp.display_name AS plan_display_name,
            sp.name AS plan_name,
            tp.slug AS trial_preview_plan_slug
       FROM subscriptions s
       JOIN subscription_plans sp ON sp.id = s.plan_id
       LEFT JOIN subscription_plans tp ON tp.id = s.trial_preview_plan_id
      WHERE s.company_id = $1
      LIMIT 1`,
    [companyId]
  );
  return res.rows.length > 0 ? mapSubscription(res.rows[0]) : null;
}

export async function syncSubscriptionLifecycleStatus(
  tx: Queryable,
  companyId: number,
  now: Date = new Date()
): Promise<CompanySubscriptionRecord | null> {
  const lockRes = await tx.query<{ id: number }>(
    `SELECT id FROM subscriptions WHERE company_id = $1 FOR UPDATE`,
    [companyId]
  );
  if (lockRes.rows.length === 0) return null;

  let sub = await getCompanySubscription(tx, companyId);
  if (!sub) return null;

  // Apply a scheduled downgrade once its effective timestamp has arrived — revalidating eligibility first.
  // Never apply scheduled changes to suspended, cancelled, read_only, or pending_payment subscriptions.
  const derivedBeforeDowngrade = deriveEffectiveSubscriptionStatus(sub, now);
  if (
    derivedBeforeDowngrade.status !== 'suspended' &&
    derivedBeforeDowngrade.status !== 'cancelled' &&
    derivedBeforeDowngrade.status !== 'read_only' &&
    derivedBeforeDowngrade.status !== 'pending_payment' &&
    sub.pendingPlanId &&
    sub.pendingChangeEffectiveAt
  ) {
    const effDate = new Date(sub.pendingChangeEffectiveAt);
    if (!Number.isNaN(effDate.getTime()) && now.getTime() >= effDate.getTime()) {
      const prevPlanId = sub.planId;
      const prevBillingCycle = sub.billingCycle;
      const nextBillingCycle = sub.pendingBillingCycle || sub.billingCycle;
      const [currentPlan, pendingPlan] = await Promise.all([
        getPlanById(tx, sub.planId),
        getPlanById(tx, sub.pendingPlanId),
      ]);
      const eligibility = evaluatePlanTransitionEligibility({
        action: 'scheduled_downgrade_apply',
        stage: 'apply',
        effectiveStatus: derivedBeforeDowngrade.status,
        currentPlan,
        targetPlan: pendingPlan,
        currentBillingCycle: sub.billingCycle,
        targetBillingCycle: nextBillingCycle,
        isPlatformAdmin: false,
        now,
      });

      if (!eligibility.allowed) {
        await tx.query(
          `UPDATE subscriptions
              SET pending_plan_id = NULL,
                  pending_billing_cycle = NULL,
                  pending_change_effective_at = NULL
            WHERE id = $1`,
          [sub.id]
        );
        await writeSubscriptionAuditEvent(tx, {
          companyId,
          actorUserId: null,
          actorUsername: 'system',
          actorScope: 'system',
          eventType: 'SUBSCRIPTION_DOWNGRADE_REJECTED',
          entityType: 'subscriptions',
          entityId: sub.id,
          previousState: {
            planId: prevPlanId,
            billingCycle: prevBillingCycle,
            pendingPlanId: sub.pendingPlanId,
            pendingBillingCycle: nextBillingCycle,
          },
          newState: {
            planId: prevPlanId,
            billingCycle: prevBillingCycle,
            pendingPlanId: null,
            code: eligibility.code,
          },
          reason: eligibility.message || 'Scheduled downgrade failed revalidation.',
        });
        sub = (await getCompanySubscription(tx, companyId))!;
      } else {
        await tx.query(
          `UPDATE subscriptions
              SET plan_id = $2,
                  billing_cycle = $3,
                  pending_plan_id = NULL,
                  pending_billing_cycle = NULL,
                  pending_change_effective_at = NULL
            WHERE id = $1`,
          [sub.id, sub.pendingPlanId, nextBillingCycle]
        );
        await writeSubscriptionAuditEvent(tx, {
          companyId,
          actorUserId: null,
          actorUsername: 'system',
          actorScope: 'system',
          eventType: 'SUBSCRIPTION_DOWNGRADE_APPLIED',
          entityType: 'subscriptions',
          entityId: sub.id,
          previousState: { planId: prevPlanId, billingCycle: prevBillingCycle },
          newState: {
            planId: sub.pendingPlanId,
            billingCycle: nextBillingCycle,
            effectiveAt: sub.pendingChangeEffectiveAt,
          },
        });
        sub = (await getCompanySubscription(tx, companyId))!;
      }
    }
  }

  const derived = deriveEffectiveSubscriptionStatus(sub, now);
  if (derived.status === sub.status) {
    return sub;
  }

  await tx.query(
    `UPDATE subscriptions
        SET status = $2,
            grace_ends_at = COALESCE(grace_ends_at, $3),
            cancelled_at = CASE WHEN $2 = 'cancelled' THEN COALESCE(cancelled_at, NOW()) ELSE cancelled_at END
      WHERE id = $1`,
    [sub.id, derived.status, derived.graceEndsAt ? derived.graceEndsAt.toISOString() : null]
  );

  await writeSubscriptionAuditEvent(tx, {
    companyId,
    actorUserId: null,
    actorUsername: 'system',
    actorScope: 'system',
    eventType: 'SUBSCRIPTION_STATUS_SYNCED',
    entityType: 'subscriptions',
    entityId: sub.id,
    previousState: { status: sub.status },
    newState: { status: derived.status, graceEndsAt: derived.graceEndsAt?.toISOString() ?? null },
  });

  const graceEndsIso = derived.graceEndsAt?.toISOString() ?? sub.graceEndsAt ?? null;
  const syncKeyBase = `sub:${sub.id}:sync:${sub.status}->${derived.status}:${graceEndsIso || sub.currentPeriodEnd || sub.trialEndsAt || 'na'}`;
  const syncData = {
    planName: sub.planDisplayName || sub.planSlug || null,
    billingCycle: sub.billingCycle,
    trialEndsAt: sub.trialEndsAt,
    periodEnd: sub.currentPeriodEnd,
    graceEndsAt: graceEndsIso,
  };
  if (sub.status === 'trial' && derived.status === 'grace') {
    await enqueueSubscriptionNotification(tx, {
      companyId,
      subscriptionId: sub.id,
      eventType: 'trial_expired',
      eventRef: `SUB-${sub.id}`,
      eventIdempotencyKey: `${syncKeyBase}:trial_expired`,
      data: syncData,
    });
    await enqueueSubscriptionNotification(tx, {
      companyId,
      subscriptionId: sub.id,
      eventType: 'grace_period_started',
      eventRef: `SUB-${sub.id}`,
      eventIdempotencyKey: `${syncKeyBase}:grace_started`,
      data: syncData,
    });
  } else if (sub.status === 'active' && derived.status === 'grace') {
    await enqueueSubscriptionNotification(tx, {
      companyId,
      subscriptionId: sub.id,
      eventType: 'grace_period_started',
      eventRef: `SUB-${sub.id}`,
      eventIdempotencyKey: syncKeyBase,
      data: syncData,
    });
  } else if (derived.status === 'read_only' && ['trial', 'active', 'grace'].includes(sub.status)) {
    await enqueueSubscriptionNotification(tx, {
      companyId,
      subscriptionId: sub.id,
      eventType: 'subscription_expired',
      eventRef: `SUB-${sub.id}`,
      eventIdempotencyKey: syncKeyBase,
      data: syncData,
    });
  } else if (derived.status === 'cancelled') {
    await enqueueSubscriptionNotification(tx, {
      companyId,
      subscriptionId: sub.id,
      eventType: 'subscription_cancelled',
      eventRef: `SUB-${sub.id}`,
      eventIdempotencyKey: syncKeyBase,
      data: syncData,
    });
  }

  return getCompanySubscription(tx, companyId);
}

// ─── Platform Super Administrator RBAC ───────────────────────────────────────
export async function isPlatformAdmin(tx: Queryable, userId: number): Promise<boolean> {
  if (!Number.isInteger(userId) || userId <= 0) return false;
  const res = await tx.query<{ id: number }>(
    `SELECT pa.id
       FROM platform_admins pa
       JOIN users u ON u.id = pa.user_id
      WHERE pa.user_id = $1
        AND pa.is_active = TRUE
        AND pa.revoked_at IS NULL
        AND u.is_active = TRUE
      LIMIT 1`,
    [userId]
  );
  return res.rows.length > 0;
}

export async function bootstrapPlatformSuperAdmin(
  tx: Queryable,
  configuredEmailOverride?: string
): Promise<{
  bootstrapped: boolean;
  userId?: number;
  reason?: 'env_not_configured' | 'already_bootstrapped' | 'configured_user_not_found';
}> {
  const rawEmail =
    configuredEmailOverride !== undefined
      ? configuredEmailOverride
      : process.env.PLATFORM_SUPER_ADMIN_EMAIL || '';
  const email = rawEmail.trim().toLowerCase();
  if (!email) {
    return { bootstrapped: false, reason: 'env_not_configured' };
  }

  const existing = await tx.query<{ cnt: string }>(
    `SELECT COUNT(*)::text AS cnt FROM platform_admins WHERE is_active = TRUE`
  );
  if (Number(existing.rows[0]?.cnt ?? 0) > 0) {
    return { bootstrapped: false, reason: 'already_bootstrapped' };
  }

  const userRes = await tx.query<{ id: number; username: string; email: string }>(
    `SELECT id, username, email
       FROM users
      WHERE LOWER(email) = LOWER($1) AND is_active = TRUE
      LIMIT 1`,
    [email]
  );
  if (userRes.rows.length === 0) {
    return { bootstrapped: false, reason: 'configured_user_not_found' };
  }

  const u = userRes.rows[0];
  const userId = Number(u.id);
  const ins = await tx.query<{ id: number }>(
    `INSERT INTO platform_admins (user_id, email, is_active, granted_via, notes)
     VALUES ($1, $2, TRUE, 'env_bootstrap', 'One-time bootstrap via PLATFORM_SUPER_ADMIN_EMAIL')
     ON CONFLICT (user_id) DO NOTHING
     RETURNING id`,
    [userId, u.email]
  );
  if (ins.rows.length === 0) {
    return { bootstrapped: false, reason: 'already_bootstrapped' };
  }

  await writeSubscriptionAuditEvent(tx, {
    companyId: null,
    actorUserId: userId,
    actorUsername: u.username,
    actorScope: 'system',
    eventType: 'PLATFORM_ADMIN_BOOTSTRAPPED',
    entityType: 'platform_admins',
    entityId: Number(ins.rows[0].id),
    newState: { userId, email: u.email, grantedVia: 'env_bootstrap' },
  });

  return { bootstrapped: true, userId };
}

export async function grantPlatformAdmin(
  tx: Queryable,
  actor: { userId: number; username: string },
  targetUserId: number,
  notes?: string
) {
  const userRes = await tx.query<{ id: number; email: string; is_active: boolean }>(
    `SELECT id, email, is_active FROM users WHERE id = $1 LIMIT 1`,
    [targetUserId]
  );
  if (userRes.rows.length === 0 || !userRes.rows[0].is_active) {
    throw new AccountingError(404, 'Active target user not found', 'USER_NOT_FOUND');
  }
  const u = userRes.rows[0];
  const res = await tx.query<any>(
    `INSERT INTO platform_admins (user_id, email, is_active, granted_via, granted_by, notes)
     VALUES ($1, $2, TRUE, 'platform_admin', $3, $4)
     ON CONFLICT (user_id) DO UPDATE
       SET is_active = TRUE,
           revoked_at = NULL,
           revoked_by = NULL,
           revoke_reason = NULL,
           notes = COALESCE(EXCLUDED.notes, platform_admins.notes)
     RETURNING *`,
    [targetUserId, u.email, actor.userId, notes ?? null]
  );
  await writeSubscriptionAuditEvent(tx, {
    companyId: null,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    actorScope: 'platform_admin',
    eventType: 'PLATFORM_ADMIN_GRANTED',
    entityType: 'platform_admins',
    entityId: Number(res.rows[0].id),
    newState: { targetUserId, email: u.email },
  });
  return res.rows[0];
}

export async function revokePlatformAdmin(
  tx: Queryable,
  actor: { userId: number; username: string },
  targetUserId: number,
  reason: string
) {
  if (!reason || !reason.trim()) {
    throw new AccountingError(400, 'A reason is required to revoke a platform administrator', 'REASON_REQUIRED');
  }
  const activeCnt = await tx.query<{ cnt: string }>(
    `SELECT COUNT(*)::text AS cnt FROM platform_admins WHERE is_active = TRUE AND revoked_at IS NULL`
  );
  if (Number(activeCnt.rows[0]?.cnt ?? 0) <= 1) {
    throw new AccountingError(409, 'Cannot revoke the last active Platform Super Administrator', 'LAST_PLATFORM_ADMIN');
  }
  const res = await tx.query<any>(
    `UPDATE platform_admins
        SET is_active = FALSE,
            revoked_at = NOW(),
            revoked_by = $2,
            revoke_reason = $3
      WHERE user_id = $1 AND is_active = TRUE
      RETURNING *`,
    [targetUserId, actor.userId, reason.trim()]
  );
  if (res.rows.length === 0) {
    throw new AccountingError(404, 'Active platform administrator not found', 'PLATFORM_ADMIN_NOT_FOUND');
  }
  await writeSubscriptionAuditEvent(tx, {
    companyId: null,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    actorScope: 'platform_admin',
    eventType: 'PLATFORM_ADMIN_REVOKED',
    entityType: 'platform_admins',
    entityId: Number(res.rows[0].id),
    newState: { targetUserId, isActive: false },
    reason: reason.trim(),
  });
  return res.rows[0];
}

// ─── Company Classification ('test_demo' | 'production') ─────────────────────
export async function getCompanyClassification(
  tx: Queryable,
  companyId: number
): Promise<AccountClassification> {
  const res = await tx.query<{ account_classification: AccountClassification }>(
    `SELECT account_classification FROM companies WHERE id = $1 LIMIT 1`,
    [companyId]
  );
  return res.rows[0]?.account_classification === 'test_demo' ? 'test_demo' : 'production';
}

export async function setCompanyClassification(
  tx: Queryable,
  actor: { userId: number; username: string },
  companyId: number,
  classification: AccountClassification,
  reason: string
) {
  if (!['test_demo', 'production'].includes(classification)) {
    throw new AccountingError(400, 'Invalid account classification', 'INVALID_CLASSIFICATION');
  }
  if (!reason || !reason.trim()) {
    throw new AccountingError(400, 'A reason is required to change company classification', 'REASON_REQUIRED');
  }
  const prevRes = await tx.query<{ account_classification: AccountClassification }>(
    `SELECT account_classification FROM companies WHERE id = $1 FOR UPDATE`,
    [companyId]
  );
  if (prevRes.rows.length === 0) {
    throw new AccountingError(404, 'Company not found', 'COMPANY_NOT_FOUND');
  }
  const previous = prevRes.rows[0].account_classification;

  await tx.query(`SELECT set_config('app.platform_admin_op', 'on', true)`);
  await tx.query(
    `UPDATE companies
        SET account_classification = $2,
            classification_updated_at = NOW(),
            classification_updated_by = $3,
            classification_reason = $4
      WHERE id = $1`,
    [companyId, classification, actor.userId, reason.trim()]
  );
  await tx.query(`SELECT set_config('app.platform_admin_op', 'off', true)`);

  await writeSubscriptionAuditEvent(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    actorScope: 'platform_admin',
    eventType: 'COMPANY_CLASSIFICATION_CHANGED',
    entityType: 'companies',
    entityId: companyId,
    previousState: { accountClassification: previous },
    newState: { accountClassification: classification },
    reason: reason.trim(),
  });

  return { companyId, previous, current: classification };
}

// ─── Atomic 14-Day Gold Trial Provisioning & Anti-Abuse ──────────────────────
export async function assertTrialEligibility(
  tx: Queryable,
  params: { companyName: string; ownerEmail: string }
): Promise<{ normalizedEmail: string; emailDomain: string | null; companyNameKey: string }> {
  const normalizedEmail = params.ownerEmail.trim().toLowerCase();
  const emailDomain = normalizedEmail.includes('@') ? normalizedEmail.split('@')[1] : null;
  const companyNameKey = normalizeCompanyNameKey(params.companyName);

  const dupEmail = await tx.query<{ id: number }>(
    `SELECT id FROM trial_claims WHERE normalized_email = $1 LIMIT 1`,
    [normalizedEmail]
  );
  if (dupEmail.rows.length > 0) {
    throw new AccountingError(
      409,
      'A free trial has already been claimed for this email address.',
      'TRIAL_DUPLICATE_EMAIL'
    );
  }

  if (companyNameKey.length >= 3) {
    const dupBiz = await tx.query<{ id: number }>(
      `SELECT id FROM trial_claims WHERE company_name_key = $1 LIMIT 1`,
      [companyNameKey]
    );
    if (dupBiz.rows.length > 0) {
      throw new AccountingError(
        409,
        'A free trial has already been claimed for this business.',
        'TRIAL_DUPLICATE_BUSINESS'
      );
    }
  }

  return { normalizedEmail, emailDomain, companyNameKey };
}

export async function createTrialSubscriptionForNewCompany(
  tx: Queryable,
  params: {
    companyId: number;
    companyName: string;
    ownerUserId: number;
    ownerUsername: string;
    ownerEmail: string;
    now?: Date;
  }
): Promise<CompanySubscriptionRecord> {
  const now = params.now ?? new Date();
  const { normalizedEmail, emailDomain, companyNameKey } = await assertTrialEligibility(tx, {
    companyName: params.companyName,
    ownerEmail: params.ownerEmail,
  });

  const gold = await getPlanBySlug(tx, 'gold');
  if (!gold) {
    throw new AccountingError(500, 'Default Gold subscription plan is missing', 'PLAN_NOT_CONFIGURED');
  }

  const trialEndsAt = addDays(now, TRIAL_DURATION_DAYS);
  const subRes = await tx.query<{ id: number }>(
    `INSERT INTO subscriptions (
       company_id, plan_id, owner_user_id, status, billing_cycle,
       trial_started_at, trial_ends_at, trial_preview_plan_id,
       started_at, ends_at, last_activation_source
     ) VALUES ($1, $2, $3, 'trial', 'monthly', $4, $5, $2, $4, $5, 'trial')
     RETURNING id`,
    [params.companyId, gold.id, params.ownerUserId, now.toISOString(), trialEndsAt.toISOString()]
  );
  const subId = Number(subRes.rows[0].id);

  await tx.query(
    `INSERT INTO trial_claims (normalized_email, email_domain, company_name_key, user_id, company_id, trial_ends_at)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [
      normalizedEmail,
      emailDomain,
      companyNameKey.length >= 3 ? companyNameKey : null,
      params.ownerUserId,
      params.companyId,
      trialEndsAt.toISOString(),
    ]
  );

  await writeSubscriptionAuditEvent(tx, {
    companyId: params.companyId,
    actorUserId: params.ownerUserId,
    actorUsername: params.ownerUsername,
    actorScope: 'owner',
    eventType: 'TRIAL_CREATED',
    entityType: 'subscriptions',
    entityId: subId,
    newState: {
      planSlug: 'gold',
      status: 'trial',
      trialStartedAt: now.toISOString(),
      trialEndsAt: trialEndsAt.toISOString(),
    },
  });

  await enqueueSubscriptionNotification(tx, {
    companyId: params.companyId,
    subscriptionId: subId,
    eventType: 'trial_started',
    eventRef: `SUB-${subId}`,
    eventIdempotencyKey: `sub:${subId}:trial_started`,
    data: {
      companyName: params.companyName,
      planName: gold.displayName || gold.name,
      billingCycle: 'monthly',
      trialEndsAt: trialEndsAt.toISOString(),
    },
  });

  return (await getCompanySubscription(tx, params.companyId))!;
}

export async function switchTrialPreviewPlan(
  tx: Queryable,
  companyId: number,
  actor: { userId: number; username: string; scope: ActorScope },
  targetPlanSlug: string
): Promise<CompanySubscriptionRecord> {
  const curRes = await tx.query<any>(
    `SELECT * FROM subscriptions WHERE company_id = $1 FOR UPDATE`,
    [companyId]
  );
  if (curRes.rows.length === 0) {
    throw new AccountingError(404, 'Subscription not found', 'SUBSCRIPTION_NOT_FOUND');
  }
  const cur = curRes.rows[0];
  const effective = deriveEffectiveSubscriptionStatus({
    status: cur.status,
    trialEndsAt: toIsoOrNull(cur.trial_ends_at),
    currentPeriodEnd: toIsoOrNull(cur.current_period_end),
    graceEndsAt: toIsoOrNull(cur.grace_ends_at),
    cancelAtPeriodEnd: Boolean(cur.cancel_at_period_end),
  });
  if (effective.status !== 'trial') {
    throw new AccountingError(409, 'Preview plan switching is only allowed during an active trial', 'NOT_IN_TRIAL');
  }
  const target = await getPlanBySlug(tx, targetPlanSlug);
  if (!target) {
    throw new AccountingError(404, 'Subscription plan not found', 'PLAN_NOT_FOUND');
  }
  assertPlanTransitionEligibility({
    action: 'trial_preview',
    targetPlan: target,
    isPlatformAdmin: actor.scope === 'platform_admin',
  });

  // Strictly preserve trial_started_at and trial_ends_at (never reset trial clock)
  await tx.query(
    `UPDATE subscriptions SET trial_preview_plan_id = $2 WHERE id = $1`,
    [cur.id, target.id]
  );

  await writeSubscriptionAuditEvent(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    actorScope: actor.scope,
    eventType: 'TRIAL_PREVIEW_SWITCHED',
    entityType: 'subscriptions',
    entityId: Number(cur.id),
    previousState: { trialPreviewPlanId: cur.trial_preview_plan_id ? Number(cur.trial_preview_plan_id) : null },
    newState: { trialPreviewPlanId: target.id, planSlug: target.slug, trialEndsAt: toIsoOrNull(cur.trial_ends_at) },
  });

  return (await getCompanySubscription(tx, companyId))!;
}

// ─── Exact-Decimal Proration & Lifecycle Actions ─────────────────────────────
export function calculateUpgradeProration(params: {
  currentPeriodAmount: string | number;
  targetPeriodAmount: string | number;
  currentPeriodStart: Date;
  currentPeriodEnd: Date;
  now?: Date;
}): {
  totalDays: number;
  remainingDays: number;
  unusedCredit: string;
  targetCharge: string;
  amountDue: string;
} {
  const now = params.now ?? new Date();
  const msPerDay = 24 * 60 * 60 * 1000;
  const totalDays = Math.max(1, Math.round((params.currentPeriodEnd.getTime() - params.currentPeriodStart.getTime()) / msPerDay));
  const rawRemaining = Math.ceil((params.currentPeriodEnd.getTime() - now.getTime()) / msPerDay);
  const remainingDays = Math.max(0, Math.min(totalDays, rawRemaining));

  const currentCents = parseMoneyCents(params.currentPeriodAmount);
  const targetCents = parseMoneyCents(params.targetPeriodAmount);
  const unusedCreditCents = divRoundHalfUp(currentCents * BigInt(remainingDays), BigInt(totalDays));
  const amountDueCents = targetCents > unusedCreditCents ? targetCents - unusedCreditCents : 0n;

  return {
    totalDays,
    remainingDays,
    unusedCredit: formatMoneyCents(unusedCreditCents),
    targetCharge: formatMoneyCents(targetCents),
    amountDue: formatMoneyCents(amountDueCents),
  };
}

/**
 * Returns true when a subscription's stored billing window begins in the future,
 * indicating one or more prepaid renewal cycles are stacked beyond the current
 * running period. Because `subscriptions` stores only a single period window,
 * single-period proration cannot safely reprice multi-period upgrades without
 * losing prepaid time or inventing a multi-period pricing rule.
 */
export function hasPrepaidFuturePeriod(
  sub: {
    currentPeriodStart: Date | string | null | undefined;
    currentPeriodEnd: Date | string | null | undefined;
  },
  now: Date = new Date()
): boolean {
  if (!sub.currentPeriodStart || !sub.currentPeriodEnd) return false;
  const startMs = new Date(sub.currentPeriodStart).getTime();
  const endMs = new Date(sub.currentPeriodEnd).getTime();
  return (
    Number.isFinite(startMs) &&
    Number.isFinite(endMs) &&
    startMs > now.getTime() &&
    endMs > startMs
  );
}

export interface PrepaidUpgradePeriodBreakdown {
  index: number;
  kind: 'current' | 'prepaid_future';
  invoiceId: number;
  invoiceNumber: string;
  paymentSubmissionId: number;
  periodStart: string;
  periodEnd: string;
  totalDays: number;
  remainingDays: number;
  actualPaidAmount: string;
  paidCreditAmount: string;
  targetRate: string;
  targetChargeAmount: string;
  amountDue: string;
}

export interface PrepaidUpgradeQuoteResult {
  upgradeMode: 'prepaid_stacked';
  pricingRule: 'option_3_locked_current_target_rate';
  currency: string;
  currentPlanSlug: string;
  targetPlanSlug: string;
  billingCycle: BillingCycle;
  quotedAt: string;
  basePeriodStart: string;
  basePeriodEnd: string;
  activePeriodStart: string;
  activePeriodEnd: string;
  priceVersionId: number | null;
  priceSource: string;
  targetUnitPrice: string;
  scheduledNextPrice: {
    unitPrice: string;
    effectiveFrom: string;
    note: string;
  } | null;
  periodChainInvoiceIds: number[];
  periodChainPaymentSubmissionIds: number[];
  periods: PrepaidUpgradePeriodBreakdown[];
  totalDays: number;
  remainingDays: number;
  unusedCredit: string;
  targetCharge: string;
  amountDue: string;
}

export function isPrepaidStackedUpgradeMetadata(meta: unknown): meta is {
  upgradeMode: 'prepaid_stacked';
  pricingRule: string;
  basePeriodStart: string;
  basePeriodEnd: string;
  activePeriodStart: string;
  activePeriodEnd: string;
  periodChainInvoiceIds: number[];
  periodChainPaymentSubmissionIds: number[];
} {
  if (!meta || typeof meta !== 'object') return false;
  const m = meta as Record<string, unknown>;
  return (
    m.upgradeMode === 'prepaid_stacked' &&
    typeof m.basePeriodEnd === 'string' &&
    typeof m.activePeriodEnd === 'string' &&
    Array.isArray(m.periodChainInvoiceIds) &&
    Array.isArray(m.periodChainPaymentSubmissionIds)
  );
}

/**
 * Option 3 prepaid stacked-period upgrade quote:
 * - Walks backward from the subscription's stored future billing window across contiguous,
 *   unreversed paid `new`/`renewal` receipts until reaching the currently running period.
 * - Prices every period (current prorated + each prepaid future period in full) at TODAY's
 *   target plan rate (`asOf = now`), leaving scheduled future increases for the next unbilled renewal.
 * - Subtracts what was ACTUALLY PAID (`receipt.amount_received`) for each specific period.
 * - Fails closed with 409 PREPAID_RENEWAL_UPGRADE_REQUIRES_REVIEW for any case not covered.
 */
export async function resolvePrepaidUpgradeQuote(
  tx: Queryable,
  params: {
    companyId: number;
    subscription: {
      id: number;
      planId: number;
      billingCycle: BillingCycle;
      currentPeriodStart: Date | string | null;
      currentPeriodEnd: Date | string | null;
    };
    currentPlan: SubscriptionPlan;
    targetPlan: SubscriptionPlan;
    billingCycle: BillingCycle;
    isPlatformAdmin?: boolean;
    now?: Date;
  }
): Promise<PrepaidUpgradeQuoteResult> {
  const now = params.now ?? new Date();
  const nowMs = now.getTime();
  const sub = params.subscription;
  if (sub.billingCycle !== 'monthly' && sub.billingCycle !== 'annual') {
    throw new AccountingError(
      409,
      'Custom billing cycles across stacked prepaid periods require manual review.',
      'PREPAID_RENEWAL_UPGRADE_REQUIRES_REVIEW'
    );
  }
  if (params.billingCycle !== 'monthly' && params.billingCycle !== 'annual') {
    throw new AccountingError(
      409,
      'Custom billing cycles across stacked prepaid periods require manual review.',
      'PREPAID_RENEWAL_UPGRADE_REQUIRES_REVIEW'
    );
  }
  const curCycle: 'monthly' | 'annual' = sub.billingCycle === 'annual' ? 'annual' : 'monthly';
  const tgtCycle: 'monthly' | 'annual' = params.billingCycle === 'annual' ? 'annual' : 'monthly';

  if (!sub.currentPeriodStart || !sub.currentPeriodEnd) {
    throw new AccountingError(
      409,
      'Prepaid period window is incomplete and requires manual review.',
      'PREPAID_RENEWAL_UPGRADE_REQUIRES_REVIEW'
    );
  }
  if (curCycle !== tgtCycle) {
    throw new AccountingError(
      409,
      'Switching billing cycles across stacked prepaid periods requires manual review.',
      'PREPAID_RENEWAL_UPGRADE_REQUIRES_REVIEW'
    );
  }

  await syncEffectivePriceVersions(tx, now);
  const resolvedTarget = await resolveEffectivePrice(tx, {
    companyId: params.companyId,
    itemType: 'plan',
    itemKey: params.targetPlan.slug,
    billingCycle: tgtCycle,
    asOf: now,
    isRenewal: false,
  });
  const targetRateCents = parseMoneyCents(resolvedTarget.unitPrice);
  if (!params.isPlatformAdmin && targetRateCents <= 0n) {
    throw new AccountingError(
      409,
      'Self-service checkout requires a configured non-zero plan price.',
      'PLAN_PRICE_NOT_CONFIGURED'
    );
  }

  const schedRes = await tx.query<{ unit_price: string; effective_from: unknown }>(
    `SELECT unit_price::text, effective_from
       FROM subscription_price_versions
      WHERE item_type = 'plan'
        AND LOWER(item_key) = LOWER($1)
        AND billing_cycle = $2
        AND status = 'scheduled'
        AND effective_from > $3::timestamptz
      ORDER BY effective_from ASC
      LIMIT 1`,
    [params.targetPlan.slug, tgtCycle, now.toISOString()]
  );
  const scheduledNextPrice = schedRes.rows[0]
    ? {
        unitPrice: formatMoneyCents(parseMoneyCents(schedRes.rows[0].unit_price)),
        effectiveFrom: new Date(String(schedRes.rows[0].effective_from)).toISOString(),
        note: `Scheduled rate of ${resolvedTarget.currency || 'MWK'} ${formatMoneyCents(parseMoneyCents(schedRes.rows[0].unit_price))} applies to your next unbilled renewal, not to already-prepaid periods.`,
      }
    : null;

  const rcpRes = await tx.query<{
    receipt_id: number;
    invoice_id: number;
    payment_submission_id: number;
    amount_received: string;
    currency: string;
    pre_approval_sub_snapshot: Record<string, unknown> | null;
    post_approval_sub_snapshot: Record<string, unknown> | null;
    invoice_number: string;
    invoice_type: string;
    invoice_status: string;
    invoice_plan_id: number | null;
    invoice_billing_cycle: string | null;
    submission_status: string;
    has_approved_reversal: boolean;
    has_pending_reversal: boolean;
  }>(
    `SELECT r.id AS receipt_id,
            r.invoice_id,
            r.payment_submission_id,
            r.amount_received::text,
            r.currency,
            r.pre_approval_sub_snapshot,
            r.post_approval_sub_snapshot,
            i.invoice_number,
            i.invoice_type,
            i.status AS invoice_status,
            i.plan_id AS invoice_plan_id,
            i.billing_cycle AS invoice_billing_cycle,
            p.status AS submission_status,
            EXISTS (
              SELECT 1 FROM subscription_payment_reversals rv
               WHERE rv.payment_submission_id = r.payment_submission_id
                 AND rv.status = 'approved'
            ) AS has_approved_reversal,
            EXISTS (
              SELECT 1 FROM subscription_payment_reversals rv
               WHERE rv.payment_submission_id = r.payment_submission_id
                 AND rv.status = 'pending_approval'
            ) AS has_pending_reversal
       FROM subscription_payment_receipts r
       JOIN subscription_invoices i ON i.id = r.invoice_id
       JOIN subscription_payment_submissions p ON p.id = r.payment_submission_id
      WHERE r.company_id = $1
        AND r.subscription_id = $2
        AND r.receipt_type = 'payment'
      ORDER BY r.id DESC`,
    [params.companyId, sub.id]
  );

  const manualReview = (reason: string): never => {
    throw new AccountingError(
      409,
      `Self-service upgrade across stacked prepaid periods requires manual review: ${reason}`,
      'PREPAID_RENEWAL_UPGRADE_REQUIRES_REVIEW'
    );
  };

  type RawChainItem = {
    receiptRow: (typeof rcpRes.rows)[number];
    startMs: number;
    endMs: number;
    startIso: string;
    endIso: string;
  };
  const chainRev: RawChainItem[] = [];
  let expectedStartMs = new Date(sub.currentPeriodStart).getTime();
  let expectedEndMs = new Date(sub.currentPeriodEnd).getTime();
  const seenReceiptIds = new Set<number>();

  for (let step = 0; step < 24; step++) {
    const match = rcpRes.rows.find(row => {
      if (seenReceiptIds.has(Number(row.receipt_id))) return false;
      const post = row.post_approval_sub_snapshot;
      if (!post || typeof post !== 'object') return false;
      const ps = typeof post.current_period_start === 'string' ? new Date(post.current_period_start).getTime() : NaN;
      const pe = typeof post.current_period_end === 'string' ? new Date(post.current_period_end).getTime() : NaN;
      return ps === expectedStartMs && pe === expectedEndMs;
    });

    if (!match) {
      manualReview('paid receipt history does not cover every stacked prepaid period.');
    }
    const row = match!;
    seenReceiptIds.add(Number(row.receipt_id));

    if (row.invoice_status !== 'paid' || row.submission_status !== 'approved' || row.has_approved_reversal) {
      manualReview('an underlying prepaid payment is reversed or no longer settled.');
    }
    if (row.has_pending_reversal) {
      manualReview('a payment reversal is pending approval for an underlying prepaid period.');
    }
    if (row.invoice_type !== 'new' && row.invoice_type !== 'renewal') {
      manualReview('the prepaid period chain contains a prior upgrade or adjustment invoice.');
    }
    if (Number(row.invoice_plan_id) !== Number(sub.planId) || String(row.invoice_billing_cycle || '') !== curCycle) {
      manualReview('prepaid periods span multiple plans or billing cycles.');
    }
    const paidCents = parseMoneyCents(row.amount_received);
    if (paidCents <= 0n) {
      manualReview('a prepaid period has zero or invalid paid amount.');
    }
    if (targetRateCents > 0n && paidCents > targetRateCents) {
      manualReview('amount paid for a prepaid period exceeds today\'s target plan rate.');
    }

    const post = row.post_approval_sub_snapshot!;
    const segStartIso = new Date(String(post.current_period_start)).toISOString();
    const segEndIso = new Date(String(post.current_period_end)).toISOString();
    const segStartMs = new Date(segStartIso).getTime();
    const segEndMs = new Date(segEndIso).getTime();
    if (!Number.isFinite(segStartMs) || !Number.isFinite(segEndMs) || segEndMs <= segStartMs) {
      manualReview('a prepaid period has invalid start/end dates.');
    }
    chainRev.push({ receiptRow: row, startMs: segStartMs, endMs: segEndMs, startIso: segStartIso, endIso: segEndIso });

    if (segStartMs <= nowMs && nowMs < segEndMs) {
      break;
    }

    const pre = row.pre_approval_sub_snapshot;
    if (!pre || typeof pre !== 'object' || typeof pre.current_period_start !== 'string' || typeof pre.current_period_end !== 'string') {
      manualReview('could not trace back to the currently active billing period.');
    }
    const prevStartMs = new Date(String(pre!.current_period_start)).getTime();
    const prevEndMs = new Date(String(pre!.current_period_end)).getTime();
    if (!Number.isFinite(prevStartMs) || !Number.isFinite(prevEndMs) || prevEndMs <= prevStartMs) {
      manualReview('preceding prepaid period has invalid dates.');
    }
    if (prevEndMs !== segStartMs) {
      manualReview('prepaid periods are not contiguous (gap or overlap detected).');
    }
    expectedStartMs = prevStartMs;
    expectedEndMs = prevEndMs;
  }

  const chain = chainRev.reverse();
  if (chain.length < 2) {
    manualReview('could not verify at least one current period and one future prepaid period.');
  }
  if (!(chain[0].startMs <= nowMs && nowMs < chain[0].endMs)) {
    manualReview('could not locate the currently running billing period in the prepaid receipt chain.');
  }

  const msPerDay = 24 * 60 * 60 * 1000;
  const periods: PrepaidUpgradePeriodBreakdown[] = [];
  let totalTargetChargeCents = 0n;
  let totalPaidCreditCents = 0n;
  let totalAmountDueCents = 0n;
  let totalDaysSum = 0;
  let remainingDaysSum = 0;

  for (let i = 0; i < chain.length; i++) {
    const item = chain[i];
    const row = item.receiptRow;
    const isCurrent = i === 0;
    const actualPaidCents = parseMoneyCents(row.amount_received);
    const totalDays = Math.max(1, Math.round((item.endMs - item.startMs) / msPerDay));
    let remainingDays = totalDays;
    let targetChargeCents = targetRateCents;
    let paidCreditCents = actualPaidCents;

    if (isCurrent) {
      const proration = calculateUpgradeProration({
        currentPeriodAmount: formatMoneyCents(actualPaidCents),
        targetPeriodAmount: formatMoneyCents(targetRateCents),
        currentPeriodStart: new Date(item.startMs),
        currentPeriodEnd: new Date(item.endMs),
        now,
      });
      remainingDays = proration.remainingDays;
      targetChargeCents = divRoundHalfUp(targetRateCents * BigInt(remainingDays), BigInt(totalDays));
      paidCreditCents = parseMoneyCents(proration.unusedCredit);
    }

    if (paidCreditCents > targetChargeCents) {
      manualReview('calculated credit exceeds target charge for a prepaid period.');
    }
    const diffCents = targetChargeCents - paidCreditCents;
    totalTargetChargeCents += targetChargeCents;
    totalPaidCreditCents += paidCreditCents;
    totalAmountDueCents += diffCents;
    totalDaysSum += totalDays;
    remainingDaysSum += remainingDays;

    periods.push({
      index: i + 1,
      kind: isCurrent ? 'current' : 'prepaid_future',
      invoiceId: Number(row.invoice_id),
      invoiceNumber: String(row.invoice_number),
      paymentSubmissionId: Number(row.payment_submission_id),
      periodStart: item.startIso,
      periodEnd: item.endIso,
      totalDays,
      remainingDays,
      actualPaidAmount: formatMoneyCents(actualPaidCents),
      paidCreditAmount: formatMoneyCents(paidCreditCents),
      targetRate: formatMoneyCents(targetRateCents),
      targetChargeAmount: formatMoneyCents(targetChargeCents),
      amountDue: formatMoneyCents(diffCents),
    });
  }

  if (totalAmountDueCents <= 0n) {
    manualReview('total upgrade amount due is zero across the prepaid periods.');
  }

  return {
    upgradeMode: 'prepaid_stacked',
    pricingRule: 'option_3_locked_current_target_rate',
    currency: resolvedTarget.currency || 'MWK',
    currentPlanSlug: params.currentPlan.slug,
    targetPlanSlug: params.targetPlan.slug,
    billingCycle: tgtCycle,
    quotedAt: now.toISOString(),
    basePeriodStart: new Date(sub.currentPeriodStart).toISOString(),
    basePeriodEnd: new Date(sub.currentPeriodEnd).toISOString(),
    activePeriodStart: chain[0].startIso,
    activePeriodEnd: chain[0].endIso,
    priceVersionId: resolvedTarget.priceVersionId,
    priceSource: resolvedTarget.source,
    targetUnitPrice: formatMoneyCents(targetRateCents),
    scheduledNextPrice,
    periodChainInvoiceIds: periods.map(p => p.invoiceId),
    periodChainPaymentSubmissionIds: periods.map(p => p.paymentSubmissionId),
    periods,
    totalDays: totalDaysSum,
    remainingDays: remainingDaysSum,
    unusedCredit: formatMoneyCents(totalPaidCreditCents),
    targetCharge: formatMoneyCents(totalTargetChargeCents),
    amountDue: formatMoneyCents(totalAmountDueCents),
  };
}

/**
 * Validates that an unpaid Option 3 prepaid upgrade invoice has not gone stale
 * due to a billing period rollover, a changed paid-through date, or a reversal
 * (pending or approved) of any underlying prepaid payment.
 */
export async function checkPrepaidUpgradeMetadataValid(
  tx: Queryable,
  params: {
    companyId: number;
    metadata: unknown;
    currentPeriodStart: Date | string | null;
    currentPeriodEnd: Date | string | null;
    now?: Date;
  }
): Promise<{ allowed: boolean; statusCode?: number; code?: string; message?: string }> {
  if (!isPrepaidStackedUpgradeMetadata(params.metadata)) {
    return { allowed: true };
  }
  const meta = params.metadata;
  const now = params.now ?? new Date();
  const activeEndMs = new Date(meta.activePeriodEnd).getTime();
  if (!Number.isFinite(activeEndMs) || now.getTime() >= activeEndMs) {
    return {
      allowed: false,
      statusCode: 409,
      code: 'UPGRADE_PERIOD_ROLLED_OVER',
      message: 'The current billing period rolled over while this prepaid upgrade invoice was unpaid. Please void or reject this stale invoice and request a fresh upgrade quote.',
    };
  }
  const curStartMs = params.currentPeriodStart ? new Date(params.currentPeriodStart).getTime() : NaN;
  const curEndMs = params.currentPeriodEnd ? new Date(params.currentPeriodEnd).getTime() : NaN;
  const baseStartMs = new Date(meta.basePeriodStart).getTime();
  const baseEndMs = new Date(meta.basePeriodEnd).getTime();
  if (curStartMs !== baseStartMs || curEndMs !== baseEndMs) {
    return {
      allowed: false,
      statusCode: 409,
      code: 'SUBSCRIPTION_PERIOD_CHANGED',
      message: 'Your subscription prepaid window changed after this upgrade invoice was issued. Please request a fresh upgrade quote.',
    };
  }

  const invIds = meta.periodChainInvoiceIds.map(Number).filter(n => Number.isInteger(n) && n > 0);
  const payIds = meta.periodChainPaymentSubmissionIds.map(Number).filter(n => Number.isInteger(n) && n > 0);
  if (invIds.length === 0 || payIds.length === 0 || invIds.length !== payIds.length) {
    return {
      allowed: false,
      statusCode: 409,
      code: 'PREPAID_RENEWAL_UPGRADE_REQUIRES_REVIEW',
      message: 'Prepaid upgrade invoice metadata is incomplete and requires manual review.',
    };
  }

  const stateRes = await tx.query<{
    invoice_id: number;
    invoice_status: string;
    submission_status: string;
    has_approved_reversal: boolean;
    has_pending_reversal: boolean;
  }>(
    `SELECT i.id AS invoice_id,
            i.status AS invoice_status,
            p.status AS submission_status,
            EXISTS (
              SELECT 1 FROM subscription_payment_reversals rv
               WHERE rv.payment_submission_id = p.id AND rv.status = 'approved'
            ) AS has_approved_reversal,
            EXISTS (
              SELECT 1 FROM subscription_payment_reversals rv
               WHERE rv.payment_submission_id = p.id AND rv.status = 'pending_approval'
            ) AS has_pending_reversal
       FROM subscription_payment_submissions p
       JOIN subscription_invoices i ON i.id = p.invoice_id
      WHERE i.company_id = $1
        AND p.id = ANY($2::int[])`,
    [params.companyId, payIds]
  );

  if (stateRes.rows.length !== payIds.length) {
    return {
      allowed: false,
      statusCode: 409,
      code: 'PREPAID_UNDERLYING_PAYMENT_REVERSED',
      message: 'One or more underlying prepaid payments could not be verified. This upgrade invoice cannot be applied.',
    };
  }
  for (const row of stateRes.rows) {
    if (!invIds.includes(Number(row.invoice_id)) || row.invoice_status !== 'paid' || row.submission_status !== 'approved' || row.has_approved_reversal) {
      return {
        allowed: false,
        statusCode: 409,
        code: 'PREPAID_UNDERLYING_PAYMENT_REVERSED',
        message: 'An underlying prepaid payment for this upgrade invoice has been reversed. Please void or reject this invoice and request a fresh quote.',
      };
    }
    if (row.has_pending_reversal) {
      return {
        allowed: false,
        statusCode: 409,
        code: 'PREPAID_UNDERLYING_REVERSAL_PENDING',
        message: 'A payment reversal is pending approval for an underlying prepaid period. Resolve the reversal before proceeding with this upgrade.',
      };
    }
  }

  return { allowed: true };
}

/**
 * Calendar-correct month addition in UTC (avoids fixed 30/365-day drift).
 * Clamps end-of-month dates cleanly (e.g., Jan 31 + 1 month -> Feb 28/29).
 */
export function addCalendarMonths(base: Date, months: number): Date {
  const year = base.getUTCFullYear();
  const month = base.getUTCMonth();
  const day = base.getUTCDate();
  const targetMonthIndex = month + months;
  const targetYear = year + Math.floor(targetMonthIndex / 12);
  const targetMonth = ((targetMonthIndex % 12) + 12) % 12;
  const lastDayOfTargetMonth = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate();
  const clampedDay = Math.min(day, lastDayOfTargetMonth);
  return new Date(
    Date.UTC(
      targetYear,
      targetMonth,
      clampedDay,
      base.getUTCHours(),
      base.getUTCMinutes(),
      base.getUTCSeconds(),
      base.getUTCMilliseconds()
    )
  );
}

export const MONTHLY_TO_ANNUAL_SWITCH_DISABLED_MESSAGE =
  'Switching from monthly to annual billing is not currently available for existing subscriptions. Contact support if you need to change your billing cycle.';

export function isMonthlyToAnnualSwitchForExistingSubscriber(params: {
  effectiveStatus: SubscriptionStatus;
  currentBillingCycle: string | null | undefined;
  targetBillingCycle: string | null | undefined;
  invoiceType?: 'new' | 'renewal' | 'upgrade_proration' | 'addon' | 'top_up';
}): boolean {
  // Trial users may choose annual freely. Cancelled and read_only customers may start a NEW annual subscription.
  if (params.effectiveStatus === 'trial') return false;
  if (
    params.invoiceType === 'new' &&
    (params.effectiveStatus === 'cancelled' || params.effectiveStatus === 'read_only')
  ) {
    return false;
  }
  return (
    String(params.currentBillingCycle || '').trim().toLowerCase() === 'monthly' &&
    String(params.targetBillingCycle || '').trim().toLowerCase() === 'annual'
  );
}

export async function activateOrRenewSubscription(
  tx: Queryable,
  params: {
    companyId: number;
    planId: number;
    billingCycle: BillingCycle;
    invoiceType?: 'new' | 'renewal' | 'upgrade_proration' | 'addon' | 'top_up';
    activationSource?: ActivationSource;
    reason?: string | null;
    expectedPeriodEnd?: string | null;
    preservePrepaidPeriod?: boolean;
    applyPendingSeatReduction?: boolean;
    renewalPurchasedSeats?: number | null;
    allowCustomQuoteActivation?: boolean;
    customPeriodMonths?: number | null;
    customPeriodStart?: string | null;
    customPeriodEnd?: string | null;
    customExtraSeats?: number | null;
    actor: { userId: number | null; username: string; scope: ActorScope };
    now?: Date;
  }
): Promise<CompanySubscriptionRecord> {
  const now = params.now ?? new Date();
  const curRes = await tx.query<any>(
    `SELECT * FROM subscriptions WHERE company_id = $1 FOR UPDATE`,
    [params.companyId]
  );
  if (curRes.rows.length === 0) {
    throw new AccountingError(404, 'Subscription not found', 'SUBSCRIPTION_NOT_FOUND');
  }
  const cur = curRes.rows[0];
  if (cur.status === 'suspended') {
    throw new AccountingError(
      409,
      'Suspended subscriptions cannot be activated or renewed directly; reactivate the subscription first.',
      'SUBSCRIPTION_SUSPENDED'
    );
  }
  const targetPlan = await getPlanById(tx, params.planId);
  const currentPlan = await getPlanById(tx, Number(cur.plan_id));
  const source: ActivationSource =
    params.activationSource ??
    (params.actor.scope === 'platform_admin' ? 'platform_admin' : 'manual_payment');
  const effectiveCur = deriveEffectiveSubscriptionStatus(
    {
      status: cur.status,
      trialEndsAt: toIsoOrNull(cur.trial_ends_at),
      currentPeriodEnd: toIsoOrNull(cur.current_period_end),
      graceEndsAt: toIsoOrNull(cur.grace_ends_at),
      cancelAtPeriodEnd: Boolean(cur.cancel_at_period_end),
    },
    now
  );
  const allowPrepaidStackedUpgrade = Boolean(params.preservePrepaidPeriod && params.invoiceType === 'upgrade_proration');
  assertPlanTransitionEligibility({
    action: 'payment_activation',
    stage: 'approve',
    effectiveStatus: effectiveCur.status,
    currentPlan,
    targetPlan,
    currentBillingCycle: (cur.billing_cycle as BillingCycle) || 'monthly',
    targetBillingCycle: params.billingCycle,
    currentPeriodStart: cur.current_period_start,
    currentPeriodEnd: cur.current_period_end,
    expectedPeriodEnd: params.expectedPeriodEnd ?? null,
    invoiceType: params.invoiceType,
    isPlatformAdmin: params.actor.scope === 'platform_admin' || params.actor.scope === 'system',
    isManualPayment: source === 'manual_payment',
    allowPrepaidStackedUpgrade,
    allowCustomQuoteActivation: Boolean(params.allowCustomQuoteActivation),
    now,
  });
  // Standard upgrades start immediately at `now` so credited remaining days are never double-stacked.
  // Option 3 prepaid stacked upgrades preserve the full existing prepaid period window untouched.
  const isUpgrade = params.invoiceType === 'upgrade_proration';
  const hasExplicitCustomBounds = Boolean(
    params.allowCustomQuoteActivation && params.customPeriodStart && params.customPeriodEnd
  );
  const periodStart = hasExplicitCustomBounds
    ? new Date(params.customPeriodStart!)
    : allowPrepaidStackedUpgrade && cur.current_period_start
      ? new Date(cur.current_period_start)
      : !isUpgrade &&
          cur.status === 'active' &&
          cur.current_period_end &&
          new Date(cur.current_period_end).getTime() > now.getTime()
        ? new Date(cur.current_period_end)
        : now;
  const monthsToAdd =
    params.allowCustomQuoteActivation &&
    params.customPeriodMonths &&
    Number.isInteger(params.customPeriodMonths) &&
    params.customPeriodMonths >= 1
      ? params.customPeriodMonths
      : params.billingCycle === 'annual'
        ? 12
        : 1;
  const periodEnd = hasExplicitCustomBounds
    ? new Date(params.customPeriodEnd!)
    : allowPrepaidStackedUpgrade && cur.current_period_end
      ? new Date(cur.current_period_end)
      : addCalendarMonths(periodStart, monthsToAdd);
  const graceEnd = addDays(periodEnd, GRACE_PERIOD_DAYS);

  const isRenewalApply = params.invoiceType === 'renewal';
  const nextPurchasedExtraSeats =
    params.allowCustomQuoteActivation &&
    params.customExtraSeats !== undefined &&
    params.customExtraSeats !== null &&
    Number.isInteger(params.customExtraSeats) &&
    params.customExtraSeats >= 0
      ? Number(params.customExtraSeats)
      : isRenewalApply && params.renewalPurchasedSeats !== undefined && params.renewalPurchasedSeats !== null
        ? Math.max(0, Number(params.renewalPurchasedSeats))
        : isRenewalApply &&
            params.applyPendingSeatReduction !== false &&
            cur.pending_purchased_extra_seats !== null &&
            cur.pending_purchased_extra_seats !== undefined
          ? Number(cur.pending_purchased_extra_seats)
          : Number(cur.purchased_extra_seats ?? 0);
  const clearPendingSeats =
    (Boolean(params.allowCustomQuoteActivation) &&
      params.customExtraSeats !== undefined &&
      params.customExtraSeats !== null) ||
    (isRenewalApply &&
      (params.applyPendingSeatReduction === true ||
        (cur.pending_purchased_extra_seats !== null && cur.pending_purchased_extra_seats !== undefined)));

  await tx.query(
    `UPDATE subscriptions
        SET plan_id = $2,
            status = 'active',
            billing_cycle = $3,
            current_period_start = $4,
            current_period_end = $5,
            grace_ends_at = $6,
            ends_at = $5,
            cancel_at_period_end = FALSE,
            cancelled_at = NULL,
            pending_plan_id = NULL,
            pending_billing_cycle = NULL,
            pending_change_effective_at = NULL,
            last_activation_source = $7,
            purchased_extra_seats = $8,
            pending_purchased_extra_seats = CASE WHEN $9 THEN NULL ELSE pending_purchased_extra_seats END,
            pending_seats_effective_at = CASE WHEN $9 THEN NULL ELSE pending_seats_effective_at END
      WHERE id = $1`,
    [
      cur.id,
      params.planId,
      params.billingCycle,
      periodStart.toISOString(),
      periodEnd.toISOString(),
      graceEnd.toISOString(),
      source,
      nextPurchasedExtraSeats,
      clearPendingSeats,
    ]
  );

  await writeSubscriptionAuditEvent(tx, {
    companyId: params.companyId,
    actorUserId: params.actor.userId,
    actorUsername: params.actor.username,
    actorScope: params.actor.scope,
    eventType: 'SUBSCRIPTION_ACTIVATED',
    entityType: 'subscriptions',
    entityId: Number(cur.id),
    previousState: { status: cur.status, planId: Number(cur.plan_id), lastActivationSource: cur.last_activation_source ?? null },
    newState: {
      status: 'active',
      planId: params.planId,
      billingCycle: params.billingCycle,
      periodStart: periodStart.toISOString(),
      periodEnd: periodEnd.toISOString(),
      activationSource: source,
    },
    reason: params.reason ?? null,
  });

  if (Number(params.planId) !== Number(cur.plan_id) && targetPlan) {
    const { flagAddonsAffectedByPlanChange } = await import('./subscriptionAddonService.ts');
    await flagAddonsAffectedByPlanChange(tx, {
      companyId: params.companyId,
      newPlanSlug: targetPlan.slug,
      newPlanFeatures: (targetPlan.features ?? {}) as Record<string, boolean>,
      actor: params.actor,
      now,
    });
  }

  return (await getCompanySubscription(tx, params.companyId))!;
}

export async function scheduleDowngrade(
  tx: Queryable,
  params: {
    companyId: number;
    targetPlanSlug: string;
    billingCycle?: BillingCycle;
    actor: { userId: number; username: string; scope: ActorScope };
  }
): Promise<CompanySubscriptionRecord> {
  const curRes = await tx.query<any>(
    `SELECT * FROM subscriptions WHERE company_id = $1 FOR UPDATE`,
    [params.companyId]
  );
  if (curRes.rows.length === 0) {
    throw new AccountingError(404, 'Subscription not found', 'SUBSCRIPTION_NOT_FOUND');
  }
  const cur = curRes.rows[0];
  const effective = deriveEffectiveSubscriptionStatus({
    status: cur.status,
    trialEndsAt: toIsoOrNull(cur.trial_ends_at),
    currentPeriodEnd: toIsoOrNull(cur.current_period_end),
    graceEndsAt: toIsoOrNull(cur.grace_ends_at),
    cancelAtPeriodEnd: Boolean(cur.cancel_at_period_end),
  });
  const [currentPlan, target] = await Promise.all([
    getPlanById(tx, Number(cur.plan_id)),
    getPlanBySlug(tx, params.targetPlanSlug),
  ]);
  const nextCycle = params.billingCycle || (cur.billing_cycle as BillingCycle) || 'monthly';
  assertPlanTransitionEligibility({
    action: 'downgrade',
    stage: 'schedule',
    effectiveStatus: effective.status,
    currentPlan,
    targetPlan: target,
    currentBillingCycle: (cur.billing_cycle as BillingCycle) || 'monthly',
    targetBillingCycle: nextCycle,
    isPlatformAdmin: params.actor.scope === 'platform_admin',
  });
  const effectiveAt = cur.current_period_end || cur.trial_ends_at || new Date().toISOString();

  await tx.query(
    `UPDATE subscriptions
        SET pending_plan_id = $2,
            pending_billing_cycle = $3,
            pending_change_effective_at = $4
      WHERE id = $1`,
    [cur.id, target!.id, nextCycle, effectiveAt]
  );

  await writeSubscriptionAuditEvent(tx, {
    companyId: params.companyId,
    actorUserId: params.actor.userId,
    actorUsername: params.actor.username,
    actorScope: params.actor.scope,
    eventType: 'DOWNGRADE_SCHEDULED',
    entityType: 'subscriptions',
    entityId: Number(cur.id),
    previousState: { planId: Number(cur.plan_id), billingCycle: cur.billing_cycle },
    newState: { pendingPlanId: target!.id, pendingPlanSlug: target!.slug, pendingBillingCycle: nextCycle, effectiveAt },
  });

  return (await getCompanySubscription(tx, params.companyId))!;
}

export async function requestCancellationAtPeriodEnd(
  tx: Queryable,
  params: {
    companyId: number;
    reason?: string | null;
    actor: { userId: number; username: string; scope: ActorScope };
  }
): Promise<CompanySubscriptionRecord> {
  const curRes = await tx.query<any>(
    `SELECT * FROM subscriptions WHERE company_id = $1 FOR UPDATE`,
    [params.companyId]
  );
  if (curRes.rows.length === 0) {
    throw new AccountingError(404, 'Subscription not found', 'SUBSCRIPTION_NOT_FOUND');
  }
  const cur = curRes.rows[0];
  const effective = deriveEffectiveSubscriptionStatus({
    status: cur.status,
    trialEndsAt: toIsoOrNull(cur.trial_ends_at),
    currentPeriodEnd: toIsoOrNull(cur.current_period_end),
    graceEndsAt: toIsoOrNull(cur.grace_ends_at),
    cancelAtPeriodEnd: Boolean(cur.cancel_at_period_end),
  });
  if (effective.status === 'suspended' || effective.status === 'cancelled') {
    throw new AccountingError(
      409,
      `Cancellation cannot be scheduled while subscription is '${effective.status}'.`,
      effective.status === 'suspended' ? 'SUBSCRIPTION_SUSPENDED' : 'SUBSCRIPTION_CANCELLED'
    );
  }
  await tx.query(
    `UPDATE subscriptions SET cancel_at_period_end = TRUE WHERE id = $1`,
    [cur.id]
  );
  await writeSubscriptionAuditEvent(tx, {
    companyId: params.companyId,
    actorUserId: params.actor.userId,
    actorUsername: params.actor.username,
    actorScope: params.actor.scope,
    eventType: 'CANCELLATION_SCHEDULED',
    entityType: 'subscriptions',
    entityId: Number(cur.id),
    previousState: { cancelAtPeriodEnd: Boolean(cur.cancel_at_period_end) },
    newState: { cancelAtPeriodEnd: true },
    reason: params.reason ?? null,
  });
  return (await getCompanySubscription(tx, params.companyId))!;
}

export async function resumeCancelledSubscription(
  tx: Queryable,
  params: {
    companyId: number;
    reason?: string | null;
    idempotencyKey?: string | null;
    actor: { userId: number; username: string; scope: ActorScope };
    now?: Date;
  }
): Promise<{
  subscription: CompanySubscriptionRecord;
  idempotentReplay: boolean;
  renewalInvoicingEnabled: boolean;
  chargedAmount: '0.00';
}> {
  const now = params.now ?? new Date();
  const normalizedReason =
    params.reason !== undefined && params.reason !== null && String(params.reason).trim()
      ? String(params.reason).trim().slice(0, 500)
      : null;
  const rawKey =
    params.idempotencyKey !== undefined && params.idempotencyKey !== null
      ? String(params.idempotencyKey).trim()
      : '';
  const idempotencyKey = rawKey ? rawKey.slice(0, 128) : null;
  const requestHash = idempotencyKey
    ? crypto
        .createHash('sha256')
        .update(JSON.stringify({ v: 1, action: 'resume_cancelled', reason: normalizedReason }))
        .digest('hex')
    : null;

  // Lock order #0: advisory lock for request idempotency serialization.
  if (idempotencyKey) {
    await tx.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [
      `sub-resume:${params.companyId}:${idempotencyKey}`,
    ]);
  }

  // Lock order #4: lock subscription row.
  const curRes = await tx.query<any>(
    `SELECT * FROM subscriptions WHERE company_id = $1 FOR UPDATE`,
    [params.companyId]
  );
  if (curRes.rows.length === 0) {
    throw new AccountingError(404, 'Subscription not found', 'SUBSCRIPTION_NOT_FOUND');
  }
  const cur = curRes.rows[0];
  const subId = Number(cur.id);

  // Check idempotent replay / key reuse against prior CANCELLATION_WITHDRAWN audit event.
  if (idempotencyKey) {
    const priorRes = await tx.query<{ new_state: any }>(
      `SELECT new_state
         FROM subscription_audit_events
        WHERE company_id = $1
          AND entity_type = 'subscriptions'
          AND entity_id = $2
          AND event_type = 'CANCELLATION_WITHDRAWN'
          AND new_state->>'idempotencyKey' = $3
        ORDER BY id DESC
        LIMIT 1`,
      [params.companyId, subId, idempotencyKey]
    );
    if (priorRes.rows.length > 0) {
      const priorState = priorRes.rows[0].new_state || {};
      if (priorState.idempotencyRequestHash && priorState.idempotencyRequestHash !== requestHash) {
        throw new AccountingError(
          409,
          'Idempotency key has already been used with a different resume request payload.',
          'IDEMPOTENCY_KEY_REUSED'
        );
      }
      if (Boolean(cur.cancel_at_period_end) || cur.status === 'cancelled') {
        throw new AccountingError(
          409,
          'This idempotency key was used for a previous resume action. Supply a new key to resume the current cancellation.',
          'IDEMPOTENCY_KEY_REUSED'
        );
      }
      const existingSub = (await getCompanySubscription(tx, params.companyId))!;
      return {
        subscription: existingSub,
        idempotentReplay: true,
        renewalInvoicingEnabled: cur.status === 'active',
        chargedAmount: '0.00',
      };
    }
  }

  const effective = deriveEffectiveStatusFromRow(cur, now);
  if (cur.status === 'suspended' || effective.status === 'suspended') {
    throw new AccountingError(
      409,
      'Suspended subscriptions cannot be resumed self-service. Please contact support.',
      'SUBSCRIPTION_SUSPENDED'
    );
  }
  if (cur.status === 'read_only' || effective.status === 'read_only') {
    throw new AccountingError(
      409,
      'Your subscription period has ended. Start a new subscription purchase to restore access.',
      'PERIOD_ENDED_NEW_PURCHASE_REQUIRED'
    );
  }
  if (cur.status === 'pending_payment' || effective.status === 'pending_payment') {
    throw new AccountingError(
      409,
      'Subscriptions awaiting initial payment cannot be resumed.',
      'INVALID_STATUS_TRANSITION'
    );
  }

  const endRaw = cur.status === 'trial' ? cur.trial_ends_at : cur.current_period_end;
  const endDate = endRaw ? new Date(endRaw) : null;
  const endMs = endDate && Number.isFinite(endDate.getTime()) ? endDate.getTime() : null;
  const periodEnded = endMs !== null && now.getTime() > endMs;

  if (cur.status === 'cancelled') {
    if (endMs !== null && !periodEnded) {
      throw new AccountingError(
        409,
        'This subscription was cancelled immediately by platform administration and cannot be resumed self-service. Contact support or start a new subscription.',
        'ADMIN_CANCELLED_REQUIRES_REVIEW'
      );
    }
    throw new AccountingError(
      409,
      'Your subscription period has ended. Please start a new subscription purchase to restore access.',
      'PERIOD_ENDED_NEW_PURCHASE_REQUIRED'
    );
  }

  if (effective.status === 'cancelled' || periodEnded) {
    throw new AccountingError(
      409,
      'Your subscription period has ended. Please start a new subscription purchase to restore access.',
      'PERIOD_ENDED_NEW_PURCHASE_REQUIRED'
    );
  }

  if (cur.status === 'grace' && Boolean(cur.cancel_at_period_end)) {
    throw new AccountingError(
      409,
      'Your subscription period has ended. Please start a new subscription purchase to restore access.',
      'PERIOD_ENDED_NEW_PURCHASE_REQUIRED'
    );
  }

  if (!Boolean(cur.cancel_at_period_end)) {
    throw new AccountingError(
      409,
      'This subscription is not scheduled for cancellation.',
      'NOT_SCHEDULED_FOR_CANCELLATION'
    );
  }

  // Strictly clear cancellation flags only — never alter plan, billing cycle, or period dates (no charge, no extension).
  await tx.query(
    `UPDATE subscriptions
        SET cancel_at_period_end = FALSE,
            cancelled_at = NULL
      WHERE id = $1`,
    [subId]
  );

  const renewalInvoicingEnabled = cur.status === 'active';
  const periodEndIso = toIsoOrNull(cur.current_period_end);
  const trialEndsIso = toIsoOrNull(cur.trial_ends_at);

  await writeSubscriptionAuditEvent(tx, {
    companyId: params.companyId,
    actorUserId: params.actor.userId,
    actorUsername: params.actor.username,
    actorScope: params.actor.scope,
    eventType: 'CANCELLATION_WITHDRAWN',
    entityType: 'subscriptions',
    entityId: subId,
    previousState: {
      status: cur.status,
      cancelAtPeriodEnd: true,
      cancelledAt: toIsoOrNull(cur.cancelled_at),
      currentPeriodEnd: periodEndIso,
      trialEndsAt: trialEndsIso,
    },
    newState: {
      status: cur.status,
      cancelAtPeriodEnd: false,
      cancelledAt: null,
      currentPeriodEnd: periodEndIso,
      trialEndsAt: trialEndsIso,
      renewalInvoicingEnabled,
      chargedAmount: '0.00',
      ...(idempotencyKey ? { idempotencyKey, idempotencyRequestHash: requestHash } : {}),
    },
    reason: normalizedReason,
  });

  const restored = (await getCompanySubscription(tx, params.companyId))!;
  const eventKeySuffix = idempotencyKey || `${periodEndIso || trialEndsIso || 'open'}:${now.toISOString()}`;
  await enqueueSubscriptionNotification(tx, {
    companyId: params.companyId,
    subscriptionId: subId,
    eventType: 'subscription_resumed',
    eventRef: `SUB-${subId}`,
    eventIdempotencyKey: `sub:${subId}:resumed:${eventKeySuffix}`,
    now,
    data: {
      planName: restored.planDisplayName || restored.planSlug,
      billingCycle: restored.billingCycle,
      periodEnd: periodEndIso || trialEndsIso,
      renewalInvoicingEnabled,
      chargedAmount: '0.00',
    },
  });

  return {
    subscription: restored,
    idempotentReplay: false,
    renewalInvoicingEnabled,
    chargedAmount: '0.00',
  };
}

const MAX_INVOICE_NUMBER_ATTEMPTS = 8;

function isInvoiceNumberUniqueViolation(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { code?: unknown; constraint?: unknown; detail?: unknown; message?: unknown };
  if (e.code !== '23505') return false;
  const constraint = String(e.constraint ?? '');
  if (constraint === 'subscription_invoices_invoice_number_key') return true;
  if (constraint) return false;
  const detail = String(e.detail ?? '');
  const message = String(e.message ?? '');
  return (
    /subscription_invoices_invoice_number_key/i.test(message) ||
    /\(invoice_number\)=/i.test(detail)
  );
}

// ─── Invoices & Manual Payment Submissions / Verification ────────────────────
function generateInvoiceNumber(): string {
  const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const rand = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `SUB-${stamp}-${rand}`;
}

export async function createSubscriptionInvoice(
  tx: Queryable,
  params: {
    companyId: number;
    subscriptionId: number;
    invoiceType: 'new' | 'renewal' | 'upgrade_proration' | 'addon' | 'top_up';
    planId?: number | null;
    billingCycle: BillingCycle | 'one_time';
    subtotal: string | number;
    prorationCredit?: string | number;
    notes?: string | null;
    metadata?: Record<string, unknown>;
    createdBy?: number | null;
    actorScope?: ActorScope;
    priceVersionId?: number | null;
    priceSource?: string | null;
    dueAt?: Date | string | null;
    now?: Date;
    renewalPeriodStart?: Date | string | null;
    renewalPeriodEnd?: Date | string | null;
  }
) {
  const { sellerSnapshot, paymentInstructionsSnapshot } =
    await requireCompleteSellerProfileForInvoicing(tx);
  const customerSnapshot = await loadCustomerSnapshot(tx, params.companyId);

  let planSlug: string | null = null;
  let planDisplayName: string | null = null;
  let invoiceCurrency = SUBSCRIPTION_DEFAULT_CURRENCY;
  if (params.planId) {
    const planLabelRes = await tx.query<{ slug: string; display_name: string; currency: string }>(
      `SELECT slug, display_name, currency FROM subscription_plans WHERE id = $1 LIMIT 1`,
      [params.planId]
    );
    if (planLabelRes.rows.length > 0) {
      planSlug = planLabelRes.rows[0].slug;
      planDisplayName = planLabelRes.rows[0].display_name;
      invoiceCurrency =
        String(planLabelRes.rows[0].currency || SUBSCRIPTION_DEFAULT_CURRENCY)
          .trim()
          .toUpperCase() || SUBSCRIPTION_DEFAULT_CURRENCY;
    }
  }
  const lineDescriptionSnapshot = buildInvoiceLineDescription({
    invoiceType: params.invoiceType,
    planDisplayName,
    planSlug,
    metadata: params.metadata ?? null,
    billingCycle: params.billingCycle,
  });

  const subtotalCents = parseMoneyCents(params.subtotal);
  const creditCents = parseMoneyCents(params.prorationCredit ?? '0.00');
  if (subtotalCents < 0n || creditCents < 0n) {
    throw new AccountingError(400, 'Invoice amounts cannot be negative', 'INVALID_INVOICE_AMOUNT');
  }
  const totalCents = subtotalCents > creditCents ? subtotalCents - creditCents : 0n;
  const effectiveNow = params.now ?? new Date();
  const dueAtIso = params.dueAt
    ? new Date(params.dueAt).toISOString()
    : new Date(
        effectiveNow.getTime() + SUBSCRIPTION_INVOICE_DUE_DAYS * 24 * 60 * 60 * 1000
      ).toISOString();
  const renewalStartIso = params.renewalPeriodStart
    ? new Date(params.renewalPeriodStart).toISOString()
    : null;
  const renewalEndIso = params.renewalPeriodEnd
    ? new Date(params.renewalPeriodEnd).toISOString()
    : null;

  let invoice: any = null;
  let invNumber = '';
  for (let attempt = 0; attempt < MAX_INVOICE_NUMBER_ATTEMPTS; attempt++) {
    invNumber = generateInvoiceNumber();
    await tx.query('SAVEPOINT sub_inv_num_retry');
    try {
      const res = await tx.query<any>(
        `INSERT INTO subscription_invoices (
           company_id, subscription_id, invoice_number, invoice_type, plan_id,
           billing_cycle, currency, subtotal, proration_credit, total_amount,
           status, due_at, notes, metadata, created_by,
           seller_snapshot, customer_snapshot, payment_instructions_snapshot,
           line_description_snapshot, snapshot_version, snapshotted_at,
           price_version_id, price_source,
           renewal_period_start, renewal_period_end
         ) VALUES (
           $1, $2, $3, $4, $5,
           $6, $7, $8::NUMERIC(14,2), $9::NUMERIC(14,2), $10::NUMERIC(14,2),
           'open', $11::timestamptz, $12, $13::jsonb, $14,
           $15::jsonb, $16::jsonb, $17::jsonb,
           $18, 1, $21::timestamptz,
           $19, $20,
           $22::timestamptz, $23::timestamptz
         )
         RETURNING *`,
        [
          params.companyId,
          params.subscriptionId,
          invNumber,
          params.invoiceType,
          params.planId ?? null,
          params.billingCycle,
          invoiceCurrency,
          formatMoneyCents(subtotalCents),
          formatMoneyCents(creditCents),
          formatMoneyCents(totalCents),
          dueAtIso,
          params.notes ?? null,
          params.metadata ? JSON.stringify(params.metadata) : JSON.stringify({}),
          params.createdBy ?? null,
          JSON.stringify(sellerSnapshot),
          JSON.stringify(customerSnapshot),
          JSON.stringify(paymentInstructionsSnapshot),
          lineDescriptionSnapshot,
          params.priceVersionId ?? null,
          params.priceSource ?? null,
          effectiveNow.toISOString(),
          renewalStartIso,
          renewalEndIso,
        ]
      );
      await tx.query('RELEASE SAVEPOINT sub_inv_num_retry');
      invoice = res.rows[0];
      break;
    } catch (err) {
      await tx.query('ROLLBACK TO SAVEPOINT sub_inv_num_retry');
      await tx.query('RELEASE SAVEPOINT sub_inv_num_retry');
      if (isInvoiceNumberUniqueViolation(err) && attempt < MAX_INVOICE_NUMBER_ATTEMPTS - 1) {
        continue;
      }
      if (isInvoiceNumberUniqueViolation(err)) {
        throw new AccountingError(
          503,
          'Unable to allocate a unique subscription invoice number. Please retry.',
          'INVOICE_NUMBER_COLLISION'
        );
      }
      throw err;
    }
  }
  await writeSubscriptionAuditEvent(tx, {
    companyId: params.companyId,
    actorUserId: params.createdBy ?? null,
    actorUsername: params.createdBy ? `user:${params.createdBy}` : 'system',
    actorScope: params.actorScope ?? (params.createdBy ? 'owner' : 'system'),
    eventType: 'INVOICE_CREATED',
    entityType: 'subscription_invoices',
    entityId: Number(invoice.id),
    newState: {
      invoiceNumber: invNumber,
      invoiceType: params.invoiceType,
      planId: params.planId ?? null,
      billingCycle: params.billingCycle,
      currency: invoiceCurrency,
      subtotal: formatMoneyCents(subtotalCents),
      prorationCredit: formatMoneyCents(creditCents),
      totalAmount: formatMoneyCents(totalCents),
      renewalPeriodStart: renewalStartIso,
      renewalPeriodEnd: renewalEndIso,
    },
  });
  await enqueueSubscriptionNotification(tx, {
    companyId: params.companyId,
    subscriptionId: params.subscriptionId,
    invoiceId: Number(invoice.id),
    eventType: 'invoice_issued',
    eventRef: invNumber,
    eventIdempotencyKey: `inv:${invoice.id}:issued`,
    now: effectiveNow,
    data: {
      planName: planDisplayName,
      billingCycle: params.billingCycle,
      invoiceNumber: invNumber,
      invoiceType: params.invoiceType,
      amount: formatMoneyCents(totalCents),
      currency: invoiceCurrency,
      dueAt: dueAtIso,
      periodStart: renewalStartIso,
      periodEnd: renewalEndIso,
    },
  });
  return invoice;
}

/** Creates a server-priced 'new' or 'renewal' invoice with locking and optional idempotency. */
export async function createStandardSubscriptionInvoice(
  tx: Queryable,
  params: {
    companyId: number;
    invoiceType: 'new' | 'renewal';
    planSlug?: string | null;
    billingCycle: BillingCycle;
    createdBy: number;
    idempotencyKey?: string | null;
    isPlatformAdmin?: boolean;
    actorScope?: ActorScope;
  }
): Promise<{ invoice: any; idempotentReplay: boolean }> {
  const key = normalizeIdempotencyKey(params.idempotencyKey);
  const locked = await tx.query<any>(
    `SELECT * FROM subscriptions WHERE company_id = $1 FOR UPDATE`,
    [params.companyId]
  );
  if (!locked.rows.length) {
    throw new AccountingError(404, 'Subscription not found', 'SUBSCRIPTION_NOT_FOUND');
  }
  const sub = locked.rows[0];
  const current = await getPlanById(tx, Number(sub.plan_id));
  const resolvedSlug = String(params.planSlug || current?.slug || '').trim();
  const normalizedSlug = resolvedSlug.toLowerCase();
  const hash = key
    ? crypto
        .createHash('sha256')
        .update(
          JSON.stringify({
            v: 1,
            invoiceType: params.invoiceType,
            planSlug: normalizedSlug,
            billingCycle: params.billingCycle,
          })
        )
        .digest('hex')
    : null;

  if (key && hash) {
    const digest = crypto
      .createHash('sha256')
      .update(`sub_std_inv_idem_v1:${params.companyId}:${key}`)
      .digest();
    await tx.query(`SELECT pg_advisory_xact_lock($1::integer, $2::integer)`, [
      digest.readInt32BE(0),
      digest.readInt32BE(4),
    ]);
    const replay = await tx.query<any>(
      `SELECT * FROM subscription_invoices
        WHERE company_id = $1
          AND invoice_type IN ('new', 'renewal')
          AND idempotency_key = $2
        LIMIT 1`,
      [params.companyId, key]
    );
    if (replay.rows.length > 0) {
      const storedHash = String(replay.rows[0].idempotency_request_hash || '').trim().toLowerCase();
      const bufA = Buffer.from(storedHash, 'hex');
      const bufB = Buffer.from(hash, 'hex');
      if (bufA.length !== bufB.length || !crypto.timingSafeEqual(bufA, bufB)) {
        throw new AccountingError(
          409,
          'Idempotency key was already used with a different invoice request.',
          'IDEMPOTENCY_KEY_REUSED'
        );
      }
      return { invoice: replay.rows[0], idempotentReplay: true };
    }
  }

  const effectiveSub = deriveEffectiveSubscriptionStatus({
    status: sub.status,
    trialEndsAt: toIsoOrNull(sub.trial_ends_at),
    currentPeriodEnd: toIsoOrNull(sub.current_period_end),
    graceEndsAt: toIsoOrNull(sub.grace_ends_at),
    cancelAtPeriodEnd: Boolean(sub.cancel_at_period_end),
  });
  await syncEffectivePriceVersions(tx);
  const [target, platformFlag] = await Promise.all([
    getPlanBySlug(tx, resolvedSlug),
    params.isPlatformAdmin !== undefined
      ? Promise.resolve(params.isPlatformAdmin)
      : isPlatformAdmin(tx, params.createdBy),
  ]);

  assertPlanTransitionEligibility({
    action: params.invoiceType,
    stage: 'invoice',
    effectiveStatus: effectiveSub.status,
    currentPlan: current,
    targetPlan: target,
    currentBillingCycle: (sub.billing_cycle as BillingCycle) || 'monthly',
    targetBillingCycle: params.billingCycle,
    currentPeriodStart: sub.current_period_start,
    currentPeriodEnd: sub.current_period_end,
    isPlatformAdmin: platformFlag,
    requireNonZeroPrice: true,
  });

  const resolvedCycle =
    params.billingCycle === 'annual' ? 'annual' : 'monthly';
  const resolvedPrice = await resolveEffectivePrice(tx, {
    companyId: params.companyId,
    itemType: 'plan',
    itemKey: target!.slug,
    billingCycle: resolvedCycle,
    isRenewal: params.invoiceType === 'renewal',
  });
  const targetPrice = resolvedPrice.unitPrice;
  const planSubtotalCents = parseMoneyCents(targetPrice);
  let totalSubtotalCents = planSubtotalCents;
  const seatMeta: Record<string, unknown> = {};

  // Renewals include tenant-purchased extra seats (or scheduled reduced count).
  // Admin-granted seats (`extra_seats`) are NEVER billed.
  if (params.invoiceType === 'renewal') {
    const honoringPendingSeatReduction =
      sub.pending_purchased_extra_seats !== null && sub.pending_purchased_extra_seats !== undefined;
    const renewalSeats = honoringPendingSeatReduction
      ? Number(sub.pending_purchased_extra_seats)
      : Number(sub.purchased_extra_seats ?? 0);
    seatMeta.adminGrantSeatsUnbilled = Number(sub.extra_seats ?? 0);
    seatMeta.honoringPendingSeatReduction = honoringPendingSeatReduction;
    seatMeta.purchasedSeatsBilled = renewalSeats;

    if (renewalSeats > 0) {
      const seatPrice = await resolveEffectivePrice(tx, {
        companyId: params.companyId,
        itemType: 'seat',
        itemKey: SEAT_PRICE_ITEM_KEY,
        billingCycle: resolvedCycle,
        isRenewal: true,
      });
      const seatUnitCents = parseMoneyCents(seatPrice.unitPrice);
      if (seatPrice.priceVersionId === null || seatUnitCents <= 0n) {
        throw new AccountingError(
          409,
          `Extra seat price for ${resolvedCycle} billing is not configured; renewal invoice cannot be generated until pricing is set.`,
          'SEAT_PRICE_NOT_CONFIGURED'
        );
      }
      const seatSubtotalCents = seatUnitCents * BigInt(renewalSeats);
      totalSubtotalCents += seatSubtotalCents;
      seatMeta.seatUnitPrice = formatMoneyCents(seatUnitCents);
      seatMeta.seatSubtotal = formatMoneyCents(seatSubtotalCents);
      seatMeta.seatPriceVersionId = seatPrice.priceVersionId;
      seatMeta.seatPriceVersionNumber = seatPrice.versionNumber;
      seatMeta.seatPriceSource = seatPrice.source;
      seatMeta.planSubtotal = formatMoneyCents(planSubtotalCents);
    }
  }

  const invoice = await createSubscriptionInvoice(tx, {
    companyId: params.companyId,
    subscriptionId: Number(sub.id),
    invoiceType: params.invoiceType,
    planId: target!.id,
    billingCycle: params.billingCycle,
    subtotal: formatMoneyCents(totalSubtotalCents),
    prorationCredit: '0.00',
    priceVersionId: resolvedPrice.priceVersionId,
    priceSource: resolvedPrice.source,
    metadata: {
      pricingSource: 'server',
      targetPlanSlug: target!.slug,
      priceVersionId: resolvedPrice.priceVersionId,
      priceVersionNumber: resolvedPrice.versionNumber,
      priceResolutionSource: resolvedPrice.source,
      grandfatherUntil: resolvedPrice.grandfatherUntil,
      ...seatMeta,
    },
    createdBy: params.createdBy,
    actorScope: params.actorScope ?? (platformFlag ? 'platform_admin' : 'owner'),
  });

  if (key && hash) {
    await tx.query(
      `UPDATE subscription_invoices
          SET idempotency_key = $2,
              idempotency_request_hash = $3
        WHERE company_id = $1 AND id = $4`,
      [params.companyId, key, hash, invoice.id]
    );
    return {
      invoice: { ...invoice, idempotency_key: key, idempotency_request_hash: hash },
      idempotentReplay: false,
    };
  }

  return { invoice, idempotentReplay: false };
}

/** Locks subscription state and derives all upgrade financials server-side. */
export async function createUpgradeProrationInvoice(
  tx: Queryable,
  params: {
    companyId: number;
    targetPlanSlug: string;
    billingCycle: BillingCycle;
    createdBy: number;
    idempotencyKey: string;
    isPlatformAdmin?: boolean;
    actorScope?: ActorScope;
  }
): Promise<{ invoice: any; idempotentReplay: boolean }> {
  const key = normalizeIdempotencyKey(params.idempotencyKey);
  if (!key) throw new AccountingError(400, 'idempotency-key header is required for upgrade proration.', 'IDEMPOTENCY_KEY_REQUIRED');
  const hash = crypto.createHash('sha256').update(JSON.stringify({ v: 1, planSlug: params.targetPlanSlug.trim().toLowerCase(), billingCycle: params.billingCycle })).digest('hex');
  const digest = crypto.createHash('sha256').update(`sub_upgrade_idem_v1:${params.companyId}:${key}`).digest();
  await tx.query(`SELECT pg_advisory_xact_lock($1::integer, $2::integer)`, [digest.readInt32BE(0), digest.readInt32BE(4)]);
  const replay = await tx.query<any>(`SELECT * FROM subscription_invoices WHERE company_id = $1 AND invoice_type = 'upgrade_proration' AND idempotency_key = $2`, [params.companyId, key]);
  if (replay.rows.length) {
    if (replay.rows[0].idempotency_request_hash !== hash) throw new AccountingError(409, 'Idempotency key was used with a different upgrade request.', 'IDEMPOTENCY_KEY_REUSED');
    return { invoice: replay.rows[0], idempotentReplay: true };
  }
  const locked = await tx.query<any>(`SELECT * FROM subscriptions WHERE company_id = $1 FOR UPDATE`, [params.companyId]);
  if (!locked.rows.length) throw new AccountingError(404, 'Subscription not found', 'SUBSCRIPTION_NOT_FOUND');
  const sub = locked.rows[0];
  const now = new Date();
  const effective = deriveEffectiveSubscriptionStatus({
    status: sub.status,
    trialEndsAt: toIsoOrNull(sub.trial_ends_at),
    currentPeriodEnd: toIsoOrNull(sub.current_period_end),
    graceEndsAt: toIsoOrNull(sub.grace_ends_at),
    cancelAtPeriodEnd: Boolean(sub.cancel_at_period_end),
  }, now);
  const pending = await tx.query<{ id: number }>(`SELECT id FROM subscription_invoices WHERE company_id = $1 AND subscription_id = $2 AND invoice_type = 'upgrade_proration' AND status IN ('open','pending_verification') FOR UPDATE`, [params.companyId, Number(sub.id)]);
  if (pending.rows.length) throw new AccountingError(409, 'An upgrade-proration invoice is already awaiting payment.', 'UPGRADE_PRORATION_ALREADY_OPEN');
  const [current, target, platformFlag] = await Promise.all([
    getPlanById(tx, Number(sub.plan_id)),
    getPlanBySlug(tx, params.targetPlanSlug),
    params.isPlatformAdmin !== undefined ? Promise.resolve(params.isPlatformAdmin) : isPlatformAdmin(tx, params.createdBy),
  ]);
  const isPrepaidStacked =
    effective.status === 'active' &&
    hasPrepaidFuturePeriod(
      { currentPeriodStart: sub.current_period_start, currentPeriodEnd: sub.current_period_end },
      now
    );
  const currentCycle = sub.billing_cycle === 'annual' ? 'annual' : 'monthly';
  const targetCycle = params.billingCycle === 'annual' ? 'annual' : 'monthly';

  if (isPrepaidStacked) {
    assertPlanTransitionEligibility({
      action: 'upgrade_proration',
      stage: 'invoice',
      effectiveStatus: effective.status,
      currentPlan: current,
      targetPlan: target,
      currentBillingCycle: currentCycle,
      targetBillingCycle: targetCycle,
      currentPeriodStart: sub.current_period_start,
      currentPeriodEnd: sub.current_period_end,
      isPlatformAdmin: platformFlag,
      requireNonZeroPrice: true,
      allowPrepaidStackedUpgrade: true,
      now,
    });
    const prepaidQuote = await resolvePrepaidUpgradeQuote(tx, {
      companyId: params.companyId,
      subscription: {
        id: Number(sub.id),
        planId: Number(sub.plan_id),
        billingCycle: currentCycle,
        currentPeriodStart: sub.current_period_start,
        currentPeriodEnd: sub.current_period_end,
      },
      currentPlan: current!,
      targetPlan: target!,
      billingCycle: targetCycle,
      isPlatformAdmin: platformFlag,
      now,
    });
    const invoice = await createSubscriptionInvoice(tx, {
      companyId: params.companyId,
      subscriptionId: Number(sub.id),
      invoiceType: 'upgrade_proration',
      planId: target!.id,
      billingCycle: targetCycle,
      subtotal: prepaidQuote.targetCharge,
      prorationCredit: prepaidQuote.unusedCredit,
      priceVersionId: prepaidQuote.priceVersionId,
      priceSource: prepaidQuote.priceSource,
      metadata: {
        pricingSource: 'server',
        upgradeMode: prepaidQuote.upgradeMode,
        pricingRule: prepaidQuote.pricingRule,
        targetPlanSlug: target!.slug,
        quotedAt: prepaidQuote.quotedAt,
        basePeriodStart: prepaidQuote.basePeriodStart,
        basePeriodEnd: prepaidQuote.basePeriodEnd,
        activePeriodStart: prepaidQuote.activePeriodStart,
        activePeriodEnd: prepaidQuote.activePeriodEnd,
        targetPriceVersionId: prepaidQuote.priceVersionId,
        targetUnitPrice: prepaidQuote.targetUnitPrice,
        priceResolutionSource: prepaidQuote.priceSource,
        scheduledNextPrice: prepaidQuote.scheduledNextPrice,
        periodChainInvoiceIds: prepaidQuote.periodChainInvoiceIds,
        periodChainPaymentSubmissionIds: prepaidQuote.periodChainPaymentSubmissionIds,
        periods: prepaidQuote.periods,
      },
      createdBy: params.createdBy,
      actorScope: params.actorScope ?? (platformFlag ? 'platform_admin' : 'owner'),
    });
    await tx.query(`UPDATE subscription_invoices SET idempotency_key = $2, idempotency_request_hash = $3 WHERE company_id = $1 AND id = $4`, [params.companyId, key, hash, invoice.id]);
    return { invoice: { ...invoice, idempotency_key: key, idempotency_request_hash: hash }, idempotentReplay: false };
  }

  assertPlanTransitionEligibility({
    action: 'upgrade_proration',
    stage: 'invoice',
    effectiveStatus: effective.status,
    currentPlan: current,
    targetPlan: target,
    currentBillingCycle: currentCycle,
    targetBillingCycle: targetCycle,
    currentPeriodStart: sub.current_period_start,
    currentPeriodEnd: sub.current_period_end,
    isPlatformAdmin: platformFlag,
    requireNonZeroPrice: true,
    now,
  });
  await syncEffectivePriceVersions(tx, now);
  const [resolvedCurrent, resolvedTarget] = await Promise.all([
    resolveEffectivePrice(tx, {
      companyId: params.companyId,
      itemType: 'plan',
      itemKey: current!.slug,
      billingCycle: currentCycle,
      asOf: now,
      isRenewal: false,
    }),
    resolveEffectivePrice(tx, {
      companyId: params.companyId,
      itemType: 'plan',
      itemKey: target!.slug,
      billingCycle: targetCycle,
      asOf: now,
      isRenewal: false,
    }),
  ]);
  const currentPrice = resolvedCurrent.unitPrice;
  const targetPrice = resolvedTarget.unitPrice;
  const proration =
    effective.status === 'active' && sub.current_period_start && sub.current_period_end
      ? calculateUpgradeProration({
          currentPeriodAmount: currentPrice,
          targetPeriodAmount: targetPrice,
          currentPeriodStart: new Date(sub.current_period_start),
          currentPeriodEnd: new Date(sub.current_period_end),
          now,
        })
      : { unusedCredit: '0.00', targetCharge: targetPrice };
  const invoice = await createSubscriptionInvoice(tx, {
    companyId: params.companyId,
    subscriptionId: Number(sub.id),
    invoiceType: 'upgrade_proration',
    planId: target!.id,
    billingCycle: params.billingCycle,
    subtotal: proration.targetCharge,
    prorationCredit: proration.unusedCredit,
    priceVersionId: resolvedTarget.priceVersionId,
    priceSource: resolvedTarget.source,
    metadata: {
      pricingSource: 'server',
      targetPlanSlug: target!.slug,
      quotedAt: now.toISOString(),
      basePeriodStart: toIsoOrNull(sub.current_period_start),
      basePeriodEnd: toIsoOrNull(sub.current_period_end),
      currentPriceVersionId: resolvedCurrent.priceVersionId,
      targetPriceVersionId: resolvedTarget.priceVersionId,
      priceResolutionSource: resolvedTarget.source,
    },
    createdBy: params.createdBy,
    actorScope: params.actorScope ?? (platformFlag ? 'platform_admin' : 'owner'),
  });
  await tx.query(`UPDATE subscription_invoices SET idempotency_key = $2, idempotency_request_hash = $3 WHERE company_id = $1 AND id = $4`, [params.companyId, key, hash, invoice.id]);
  return { invoice: { ...invoice, idempotency_key: key, idempotency_request_hash: hash }, idempotentReplay: false };
}

function mapPgPaymentError(err: unknown): AccountingError | null {
  const pgErr = err as { code?: string; constraint?: string; message?: string } | null;
  const pgCode = pgErr?.code;
  if (!pgCode) return null;
  const constraint = String(pgErr?.constraint || '').toLowerCase();
  const msg = String(pgErr?.message || '').toLowerCase();

  if (pgCode === '23505') {
    if (constraint === 'uq_sub_pay_normalized_ref' || msg.includes('uq_sub_pay_normalized_ref')) {
      return new AccountingError(
        409,
        'This payment reference has already been submitted.',
        'DUPLICATE_PAYMENT_REFERENCE'
      );
    }
    if (constraint === 'uq_sub_pay_one_pending_per_invoice' || msg.includes('uq_sub_pay_one_pending_per_invoice')) {
      return new AccountingError(
        409,
        'A payment submission is already pending verification for this invoice.',
        'PAYMENT_ALREADY_PENDING'
      );
    }
    if (constraint === 'uq_sub_pay_one_approved_per_invoice' || msg.includes('uq_sub_pay_one_approved_per_invoice')) {
      return new AccountingError(
        409,
        'This invoice has already been settled by an approved payment.',
        'INVOICE_ALREADY_PAID'
      );
    }
    if (constraint === 'uq_sub_pay_company_idempotency' || msg.includes('uq_sub_pay_company_idempotency')) {
      return new AccountingError(
        409,
        'This idempotency key has already been used for a different payment submission.',
        'IDEMPOTENCY_KEY_CONFLICT'
      );
    }
    return new AccountingError(409, 'Duplicate payment submission conflict.', 'DUPLICATE_PAYMENT_SUBMISSION');
  }
  if (pgCode === '23503') {
    return new AccountingError(400, 'Referenced subscription, invoice, or evidence record is invalid.', 'INVALID_PAYMENT_REFERENCE_DATA');
  }
  if (pgCode === '22003') {
    return new AccountingError(400, 'Payment amount exceeds supported monetary precision.', 'INVALID_PAYMENT_AMOUNT');
  }
  if (pgCode === '22P02') {
    return new AccountingError(400, 'Invalid payment field format.', 'INVALID_PAYMENT_INPUT');
  }
  return null;
}

export function normalizeIdempotencyKey(raw?: string | null): string | null {
  if (raw === null || raw === undefined) return null;
  const trimmed = String(raw).trim();
  if (!trimmed) return null;
  if (trimmed.length > 128 || /[\u0000-\u001f\u007f]/.test(trimmed)) {
    throw new AccountingError(400, 'Invalid idempotency-key header (max 128 printable characters).', 'INVALID_IDEMPOTENCY_KEY');
  }
  return trimmed;
}

/**
 * Canonical notes normalization policy for payment submissions and idempotency:
 *   - null/undefined -> null
 *   - CRLF normalized to LF, leading/trailing whitespace trimmed
 *   - empty string after trim -> null
 */
export function normalizePaymentNotes(raw?: string | null): string | null {
  if (raw === null || raw === undefined) return null;
  const normalized = String(raw).replace(/\r\n/g, '\n').trim();
  return normalized.length > 0 ? normalized : null;
}

function normalizeOptionalEvidenceId(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === '') return null;
  const fileId = Number(raw);
  if (!Number.isInteger(fileId) || fileId <= 0) {
    throw new AccountingError(400, 'Invalid evidence file identifier.', 'INVALID_EVIDENCE_FILE');
  }
  return fileId;
}

function normalizeDbDateText(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null;
  if (raw instanceof Date) {
    if (Number.isNaN(raw.getTime())) return null;
    return raw.toISOString().slice(0, 10);
  }
  const s = String(raw).trim();
  return s ? s.slice(0, 10) : null;
}

export function computePaymentRequestFingerprint(input: {
  companyId: number;
  invoiceId: number;
  paymentMethod: string;
  normalizedReference: string;
  amountPaid: string;
  paidOn: string | null;
  evidenceStoredFileId: number | null;
  notes: string | null;
}): string {
  const canonical = JSON.stringify({
    v: 1,
    companyId: input.companyId,
    invoiceId: input.invoiceId,
    paymentMethod: input.paymentMethod.trim().toLowerCase(),
    normalizedReference: input.normalizedReference,
    amountPaid: input.amountPaid,
    paidOn: input.paidOn ?? null,
    evidenceStoredFileId: input.evidenceStoredFileId ?? null,
    notes: input.notes ?? null,
  });
  return crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
}

function deriveIdempotencyAdvisoryKeys(companyId: number, idempotencyKey: string): [number, number] {
  const digest = crypto
    .createHash('sha256')
    .update(`sub_pay_idem_v1:${companyId}:${idempotencyKey}`, 'utf8')
    .digest();
  // Two signed 32-bit integers for pg_advisory_xact_lock(int4, int4)
  return [digest.readInt32BE(0), digest.readInt32BE(4)];
}

function validatePaidOnDate(raw?: string | null): string | null {
  if (raw === null || raw === undefined) return null;
  const s = String(raw).trim();
  if (!s) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    throw new AccountingError(400, 'paidOn must be a valid YYYY-MM-DD date.', 'INVALID_PAID_ON_DATE');
  }
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) {
    throw new AccountingError(400, 'paidOn must be a valid calendar date.', 'INVALID_PAID_ON_DATE');
  }
  return s;
}

async function validateEvidenceFileOwnership(
  tx: Queryable,
  params: {
    companyId: number;
    evidenceStoredFileId: unknown;
    actor: { userId: number; scope: ActorScope };
  }
): Promise<number | null> {
  const fileId = normalizeOptionalEvidenceId(params.evidenceStoredFileId);
  if (fileId === null) {
    return null;
  }
  const fileRes = await tx.query<{ id: number; company_id: number; created_by: number | null }>(
    `SELECT id, company_id, created_by FROM stored_files WHERE id = $1 LIMIT 1`,
    [fileId]
  );
  if (fileRes.rows.length === 0) {
    throw new AccountingError(400, 'Evidence file not found.', 'EVIDENCE_FILE_NOT_FOUND');
  }
  const file = fileRes.rows[0];
  if (Number(file.company_id) !== params.companyId) {
    throw new AccountingError(403, 'Evidence file is not accessible for this company.', 'EVIDENCE_FILE_UNAUTHORIZED');
  }
  if (params.actor.scope !== 'platform_admin' && params.actor.scope !== 'system') {
    const isCreator = file.created_by !== null && Number(file.created_by) === params.actor.userId;
    if (!isCreator) {
      const [ownerOk, billingOk, membershipRes] = await Promise.all([
        isSubscriptionOwner(tx, params.companyId, params.actor.userId),
        isBillingAdmin(tx, params.companyId, params.actor.userId),
        tx.query<{ role: string }>(
          `SELECT role FROM company_memberships
            WHERE company_id = $1 AND user_id = $2 AND is_active = TRUE AND revoked_at IS NULL
            LIMIT 1`,
          [params.companyId, params.actor.userId]
        ),
      ]);
      const isCompanyAdmin = membershipRes.rows[0]?.role === 'Administrator';
      if (!ownerOk && !billingOk && !isCompanyAdmin) {
        throw new AccountingError(403, 'You are not authorized to attach this evidence file.', 'EVIDENCE_FILE_UNAUTHORIZED');
      }
    }
  }
  return fileId;
}

export async function submitManualPayment(
  tx: Queryable,
  params: {
    companyId: number;
    invoiceId: number;
    paymentMethod: string;
    paymentReference: string;
    amountPaid: string | number;
    paidOn?: string | null;
    evidenceStoredFileId?: number | null;
    notes?: string | null;
    idempotencyKey?: string | null;
    actor: { userId: number; username: string; scope: ActorScope };
  }
) {
  const paymentMethod = String(params.paymentMethod || '').trim();
  if (!paymentMethod || paymentMethod.length > 40) {
    throw new AccountingError(400, 'A valid payment method is required (max 40 characters).', 'INVALID_PAYMENT_METHOD');
  }
  const rawReference = String(params.paymentReference || '').trim();
  if (!rawReference || rawReference.length > 120) {
    throw new AccountingError(400, 'A valid payment reference is required (max 120 characters).', 'INVALID_PAYMENT_REFERENCE');
  }
  const normalizedRef = normalizePaymentReference(rawReference);
  if (normalizedRef.length < 4) {
    throw new AccountingError(400, 'A valid payment reference is required', 'INVALID_PAYMENT_REFERENCE');
  }
  const amountCents = parsePositivePaymentAmountCents(params.amountPaid);
  const formattedAmount = formatMoneyCents(amountCents);
  const paidOn = validatePaidOnDate(params.paidOn);
  const normalizedEvidenceFileId = normalizeOptionalEvidenceId(params.evidenceStoredFileId);
  const normalizedNotes = normalizePaymentNotes(params.notes);
  const idempotencyKey = normalizeIdempotencyKey(params.idempotencyKey);
  const requestFingerprint = idempotencyKey
    ? computePaymentRequestFingerprint({
        companyId: params.companyId,
        invoiceId: params.invoiceId,
        paymentMethod,
        normalizedReference: normalizedRef,
        amountPaid: formattedAmount,
        paidOn,
        evidenceStoredFileId: normalizedEvidenceFileId,
        notes: normalizedNotes,
      })
    : null;

  // Global lock order #0 (submitManualPayment only): transaction-scoped advisory lock
  // on (company_id, idempotency_key). Strictly precedes table row locks (#1 invoice ->
  // #2 submission -> #3 subscription), preventing deadlocks with verifyManualPayment and
  // ensuring concurrent same-key requests serialize cleanly with zero false 409 conflicts.
  if (idempotencyKey && requestFingerprint) {
    const [lockK1, lockK2] = deriveIdempotencyAdvisoryKeys(params.companyId, idempotencyKey);
    await tx.query(`SELECT pg_advisory_xact_lock($1::integer, $2::integer)`, [lockK1, lockK2]);

    const existingByKey = await tx.query<any>(
      `SELECT *, paid_on::text AS paid_on_text
         FROM subscription_payment_submissions
        WHERE company_id = $1 AND idempotency_key = $2
        LIMIT 1`,
      [params.companyId, idempotencyKey]
    );
    if (existingByKey.rows.length > 0) {
      const prev = existingByKey.rows[0];
      const storedHash =
        typeof prev.idempotency_request_hash === 'string' && prev.idempotency_request_hash.trim().length === 64
          ? prev.idempotency_request_hash.trim().toLowerCase()
          : computePaymentRequestFingerprint({
              companyId: Number(prev.company_id),
              invoiceId: Number(prev.invoice_id),
              paymentMethod: String(prev.payment_method || ''),
              normalizedReference: String(prev.normalized_reference || ''),
              amountPaid: formatMoneyCents(parseMoneyCents(prev.amount_paid)),
              paidOn: normalizeDbDateText(prev.paid_on_text ?? prev.paid_on),
              evidenceStoredFileId:
                prev.evidence_stored_file_id === null || prev.evidence_stored_file_id === undefined
                  ? null
                  : Number(prev.evidence_stored_file_id),
              notes: normalizePaymentNotes(prev.notes),
            });

      const hashA = Buffer.from(storedHash, 'hex');
      const hashB = Buffer.from(requestFingerprint, 'hex');
      if (hashA.length === hashB.length && crypto.timingSafeEqual(hashA, hashB)) {
        const { paid_on_text: _ignored, ...safePrev } = prev;
        return { ...safePrev, idempotentReplay: true };
      }
      throw new AccountingError(
        409,
        'This idempotency key has already been used for a different payment submission.',
        'IDEMPOTENCY_KEY_CONFLICT'
      );
    }
  }

  // Global lock order #1: lock subscription_invoices row FOR UPDATE.
  const invRes = await tx.query<any>(
    `SELECT * FROM subscription_invoices WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [params.companyId, params.invoiceId]
  );
  if (invRes.rows.length === 0) {
    throw new AccountingError(404, 'Subscription invoice not found', 'INVOICE_NOT_FOUND');
  }
  const inv = invRes.rows[0];

  // Re-evaluate invoice terminal status after acquiring lock.
  if (inv.status === 'paid') {
    throw new AccountingError(409, 'This invoice has already been paid.', 'INVOICE_ALREADY_PAID');
  }
  if (inv.status === 'void' || inv.status === 'cancelled') {
    throw new AccountingError(409, `Invoice is not payable (${inv.status}).`, 'INVOICE_NOT_PAYABLE');
  }

  // Respect global lock order (#1 invoice -> #3 subscription): validate transition eligibility
  // via the single shared server-side evaluator before accepting manual payment submission.
  if (['new', 'renewal', 'upgrade_proration'].includes(inv.invoice_type)) {
    const subRes = await tx.query<{
      plan_id: number;
      status: string;
      billing_cycle: string | null;
      trial_ends_at: unknown;
      current_period_start: unknown;
      current_period_end: unknown;
      grace_ends_at: unknown;
      cancel_at_period_end: boolean | null;
    }>(
      `SELECT plan_id, status, billing_cycle, trial_ends_at, current_period_start,
              current_period_end, grace_ends_at, cancel_at_period_end
         FROM subscriptions
        WHERE company_id = $1 AND id = $2
        FOR UPDATE`,
      [params.companyId, Number(inv.subscription_id)]
    );
    const subRow = subRes.rows[0];
    if (subRow) {
      const effectiveSub = deriveEffectiveSubscriptionStatus({
        status: subRow.status as SubscriptionStatus,
        trialEndsAt: toIsoOrNull(subRow.trial_ends_at),
        currentPeriodEnd: toIsoOrNull(subRow.current_period_end),
        graceEndsAt: toIsoOrNull(subRow.grace_ends_at),
        cancelAtPeriodEnd: Boolean(subRow.cancel_at_period_end),
      });
      if (effectiveSub.status === 'suspended') {
        throw new AccountingError(
          409,
          'Manual payments cannot be submitted while the subscription is suspended.',
          'SUBSCRIPTION_SUSPENDED'
        );
      }
      const [currentPlan, targetPlan] = await Promise.all([
        getPlanById(tx, Number(subRow.plan_id)),
        inv.plan_id ? getPlanById(tx, Number(inv.plan_id)) : Promise.resolve(null),
      ]);
      const expectedPeriodEnd =
        inv.invoice_type === 'upgrade_proration' &&
        inv.metadata &&
        typeof inv.metadata === 'object' &&
        typeof inv.metadata.basePeriodEnd === 'string'
          ? inv.metadata.basePeriodEnd
          : null;
      const isPrepaidStackedInv =
        inv.invoice_type === 'upgrade_proration' && isPrepaidStackedUpgradeMetadata(inv.metadata);
      const submitNow = new Date();
      if (isPrepaidStackedInv) {
        const check = await checkPrepaidUpgradeMetadataValid(tx, {
          companyId: params.companyId,
          metadata: inv.metadata,
          currentPeriodStart: toIsoOrNull(subRow.current_period_start),
          currentPeriodEnd: toIsoOrNull(subRow.current_period_end),
          now: submitNow,
        });
        if (!check.allowed) {
          throw new AccountingError(check.statusCode || 409, check.message || 'Prepaid upgrade invoice is stale.', check.code || 'UPGRADE_PERIOD_ROLLED_OVER');
        }
      }
      let isAcceptedQuoteInv = false;
      const metaQuoteId =
        inv.metadata && typeof inv.metadata === 'object' ? Number((inv.metadata as any).quoteId ?? 0) : 0;
      if (Number.isInteger(metaQuoteId) && metaQuoteId > 0) {
        const qCheck = await tx.query<{ id: number }>(
          `SELECT id FROM subscription_quotes
            WHERE id = $1 AND company_id = $2 AND status = 'accepted' AND converted_invoice_id = $3
            LIMIT 1`,
          [metaQuoteId, params.companyId, Number(inv.id)]
        );
        isAcceptedQuoteInv = qCheck.rows.length > 0;
      }
      assertPlanTransitionEligibility({
        action: 'payment_activation',
        stage: 'submit',
        effectiveStatus: effectiveSub.status,
        currentPlan,
        targetPlan,
        currentBillingCycle: (subRow.billing_cycle as BillingCycle) || 'monthly',
        targetBillingCycle: (inv.billing_cycle as BillingCycle) || 'monthly',
        currentPeriodStart: toIsoOrNull(subRow.current_period_start),
        currentPeriodEnd: toIsoOrNull(subRow.current_period_end),
        expectedPeriodEnd,
        invoiceType: inv.invoice_type as 'new' | 'renewal' | 'upgrade_proration',
        isPlatformAdmin: params.actor.scope === 'platform_admin',
        isManualPayment: true,
        allowPrepaidStackedUpgrade: isPrepaidStackedInv,
        allowCustomQuoteActivation: isAcceptedQuoteInv,
        now: submitNow,
      });
    }
  }

  // Pre-check existing duplicate reference (DB unique index uq_sub_pay_normalized_ref guards races).
  // Checking reference before pending_verification surfaces the more specific DUPLICATE_PAYMENT_REFERENCE error.
  const dup = await tx.query<{ id: number }>(
    `SELECT id FROM subscription_payment_submissions WHERE normalized_reference = $1 LIMIT 1`,
    [normalizedRef]
  );
  if (dup.rows.length > 0) {
    throw new AccountingError(
      409,
      'This payment reference has already been submitted.',
      'DUPLICATE_PAYMENT_REFERENCE'
    );
  }

  if (inv.status === 'pending_verification') {
    throw new AccountingError(
      409,
      'A payment submission is already pending verification for this invoice.',
      'PAYMENT_ALREADY_PENDING'
    );
  }
  if (inv.status !== 'open' && inv.status !== 'rejected') {
    throw new AccountingError(409, `Invoice is not payable (${inv.status}).`, 'INVOICE_NOT_PAYABLE');
  }

  // Exact minor-unit comparison (BigInt cents, zero float): reject underpayment and overpayment.
  const invoiceTotalCents = parseMoneyCents(inv.total_amount);
  if (invoiceTotalCents <= 0n) {
    throw new AccountingError(
      409,
      'Invoice total must be greater than zero before manual payment can be submitted.',
      'INVOICE_NOT_PAYABLE'
    );
  }
  if (amountCents < invoiceTotalCents) {
    throw new AccountingError(
      400,
      `Submitted amount (${formattedAmount} ${inv.currency || 'MWK'}) is less than the exact invoice amount (${formatMoneyCents(invoiceTotalCents)} ${inv.currency || 'MWK'}). Partial payments are not supported.`,
      'PAYMENT_AMOUNT_UNDERPAID'
    );
  }
  if (amountCents > invoiceTotalCents) {
    throw new AccountingError(
      400,
      `Submitted amount (${formattedAmount} ${inv.currency || 'MWK'}) exceeds the exact invoice amount (${formatMoneyCents(invoiceTotalCents)} ${inv.currency || 'MWK'}).`,
      'PAYMENT_AMOUNT_OVERPAID'
    );
  }

  // Verify evidence file existence, company ownership, and submitting user authorization.
  const verifiedEvidenceFileId = await validateEvidenceFileOwnership(tx, {
    companyId: params.companyId,
    evidenceStoredFileId: normalizedEvidenceFileId,
    actor: params.actor,
  });

  // Pre-check existing pending or approved submissions for this invoice (DB partial unique indexes guard races).
  const existingForInv = await tx.query<{ status: string }>(
    `SELECT status FROM subscription_payment_submissions
      WHERE invoice_id = $1 AND status IN ('pending_verification', 'approved')
      LIMIT 1`,
    [params.invoiceId]
  );
  if (existingForInv.rows.length > 0) {
    if (existingForInv.rows[0].status === 'approved') {
      throw new AccountingError(409, 'This invoice has already been settled.', 'INVOICE_ALREADY_PAID');
    }
    throw new AccountingError(
      409,
      'A payment submission is already pending verification for this invoice.',
      'PAYMENT_ALREADY_PENDING'
    );
  }

  let inserted: any;
  try {
    const res = await tx.query<any>(
      `INSERT INTO subscription_payment_submissions (
         company_id, subscription_id, invoice_id, payment_method, payment_reference,
         normalized_reference, amount_paid, currency, paid_on, evidence_stored_file_id,
         status, submitted_by, notes, idempotency_key, idempotency_request_hash
       ) VALUES ($1, $2, $3, $4, $5, $6, $7::NUMERIC(14,2), $8, $9::date, $10, 'pending_verification', $11, $12, $13, $14)
       RETURNING *`,
      [
        params.companyId,
        Number(inv.subscription_id),
        params.invoiceId,
        paymentMethod,
        rawReference,
        normalizedRef,
        formattedAmount,
        String(inv.currency || 'MWK'),
        paidOn,
        verifiedEvidenceFileId,
        params.actor.userId,
        normalizedNotes,
        idempotencyKey,
        requestFingerprint,
      ]
    );
    inserted = res.rows[0];
  } catch (err) {
    const mapped = mapPgPaymentError(err);
    if (mapped) throw mapped;
    throw err;
  }

  const invUpd = await tx.query(
    `UPDATE subscription_invoices
        SET status = 'pending_verification'
      WHERE company_id = $1 AND id = $2 AND status IN ('open', 'rejected')`,
    [params.companyId, params.invoiceId]
  );
  if (invUpd.rowCount !== 1) {
    throw new AccountingError(409, 'Invoice state changed concurrently; payment submission rolled back.', 'INVOICE_STATE_CONFLICT');
  }

  await writeSubscriptionAuditEvent(tx, {
    companyId: params.companyId,
    actorUserId: params.actor.userId,
    actorUsername: params.actor.username,
    actorScope: params.actor.scope,
    eventType: 'PAYMENT_SUBMITTED',
    entityType: 'subscription_payment_submissions',
    entityId: Number(inserted.id),
    newState: {
      invoiceId: params.invoiceId,
      subscriptionId: Number(inv.subscription_id),
      amountPaid: formattedAmount,
      invoiceTotal: formatMoneyCents(invoiceTotalCents),
      currency: String(inv.currency || 'MWK'),
      paymentMethod,
      normalizedReference: normalizedRef,
      evidenceStoredFileId: verifiedEvidenceFileId,
      status: 'pending_verification',
    },
  });

  await enqueueSubscriptionNotification(tx, {
    companyId: params.companyId,
    subscriptionId: Number(inv.subscription_id),
    invoiceId: params.invoiceId,
    paymentSubmissionId: Number(inserted.id),
    eventType: 'payment_evidence_submitted',
    eventRef: String(inv.invoice_number || `PAY-${inserted.id}`),
    eventIdempotencyKey: `pay:${inserted.id}:submitted`,
    data: {
      invoiceNumber: inv.invoice_number ? String(inv.invoice_number) : null,
      invoiceType: inv.invoice_type ? String(inv.invoice_type) : null,
      billingCycle: inv.billing_cycle ? String(inv.billing_cycle) : null,
      amount: formattedAmount,
      currency: String(inv.currency || 'MWK'),
      paymentMethod,
      paymentReference: rawReference,
    },
  });

  return { ...inserted, idempotentReplay: false };
}

export async function verifyManualPayment(
  tx: Queryable,
  params: {
    submissionId: number;
    decision: 'approve' | 'reject';
    rejectionReason?: string | null;
    actor: { userId: number; username: string };
  }
) {
  // Non-locking lookup of immutable association keys so locks are always acquired
  // in strict global order: subscription_invoices -> subscription_payment_submissions -> subscriptions.
  const lookupRes = await tx.query<{ company_id: number; invoice_id: number }>(
    `SELECT company_id, invoice_id FROM subscription_payment_submissions WHERE id = $1 LIMIT 1`,
    [params.submissionId]
  );
  if (lookupRes.rows.length === 0) {
    throw new AccountingError(404, 'Payment submission not found', 'PAYMENT_SUBMISSION_NOT_FOUND');
  }
  const lookupCompanyId = Number(lookupRes.rows[0].company_id);
  const lookupInvoiceId = Number(lookupRes.rows[0].invoice_id);

  // Lock #1: invoice row FOR UPDATE.
  const invRes = await tx.query<any>(
    `SELECT * FROM subscription_invoices WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [lookupCompanyId, lookupInvoiceId]
  );
  if (invRes.rows.length === 0) {
    throw new AccountingError(404, 'Linked subscription invoice not found', 'INVOICE_NOT_FOUND');
  }
  const inv = invRes.rows[0];

  // Lock #2: payment submission row FOR UPDATE.
  const subRes = await tx.query<any>(
    `SELECT * FROM subscription_payment_submissions
      WHERE id = $1 AND company_id = $2 AND invoice_id = $3
      FOR UPDATE`,
    [params.submissionId, lookupCompanyId, lookupInvoiceId]
  );
  if (subRes.rows.length === 0) {
    throw new AccountingError(404, 'Payment submission not found', 'PAYMENT_SUBMISSION_NOT_FOUND');
  }
  const submission = subRes.rows[0];
  const companyId = Number(submission.company_id);
  const invoiceId = Number(submission.invoice_id);

  // Re-check submission status after acquiring locks (with safe idempotent replays).
  if (submission.status === 'approved' && params.decision === 'approve') {
    const subscription = await getCompanySubscription(tx, companyId);
    return {
      submissionId: params.submissionId,
      status: 'approved' as const,
      companyId,
      subscription,
      idempotentReplay: true,
    };
  }
  if (submission.status === 'rejected' && params.decision === 'reject') {
    return {
      submissionId: params.submissionId,
      status: 'rejected' as const,
      companyId,
      subscription: null,
      idempotentReplay: true,
    };
  }
  if (submission.status !== 'pending_verification') {
    throw new AccountingError(
      409,
      `Payment submission is already ${submission.status}`,
      'PAYMENT_ALREADY_DECIDED'
    );
  }

  if (params.decision === 'reject') {
    const reason = String(params.rejectionReason || '').trim();
    if (!reason) {
      throw new AccountingError(400, 'A rejection reason is required', 'REJECTION_REASON_REQUIRED');
    }
    if (inv.status === 'paid') {
      throw new AccountingError(409, 'Cannot reject a submission against an already-paid invoice.', 'INVOICE_ALREADY_PAID');
    }
    if (inv.status === 'void' || inv.status === 'cancelled') {
      throw new AccountingError(
        409,
        `Cannot reject a payment against a ${inv.status} invoice.`,
        'INVOICE_NOT_PAYABLE'
      );
    }
    const updSub = await tx.query(
      `UPDATE subscription_payment_submissions
          SET status = 'rejected',
              verified_by = $2,
              verified_at = NOW(),
              rejection_reason = $3
        WHERE id = $1 AND status = 'pending_verification'`,
      [params.submissionId, params.actor.userId, reason]
    );
    if (updSub.rowCount !== 1) {
      throw new AccountingError(409, 'Payment submission state changed concurrently.', 'PAYMENT_ALREADY_DECIDED');
    }
    const updInv = await tx.query(
      `UPDATE subscription_invoices
          SET status = 'rejected'
        WHERE company_id = $1 AND id = $2 AND status = 'pending_verification'`,
      [companyId, invoiceId]
    );
    if (updInv.rowCount !== 1) {
      throw new AccountingError(409, 'Invoice state changed concurrently; rejection rolled back.', 'INVOICE_STATE_CONFLICT');
    }
    await writeSubscriptionAuditEvent(tx, {
      companyId,
      actorUserId: params.actor.userId,
      actorUsername: params.actor.username,
      actorScope: 'platform_admin',
      eventType: 'PAYMENT_REJECTED',
      entityType: 'subscription_payment_submissions',
      entityId: params.submissionId,
      previousState: { status: 'pending_verification', invoiceStatus: inv.status },
      newState: {
        status: 'rejected',
        invoiceStatus: 'rejected',
        invoiceId,
        normalizedReference: submission.normalized_reference,
      },
      reason,
    });
    await enqueueSubscriptionNotification(tx, {
      companyId,
      subscriptionId: Number(inv.subscription_id),
      invoiceId,
      paymentSubmissionId: params.submissionId,
      eventType: 'payment_rejected',
      eventRef: String(inv.invoice_number || `PAY-${params.submissionId}`),
      eventIdempotencyKey: `pay:${params.submissionId}:rejected`,
      data: {
        invoiceNumber: inv.invoice_number ? String(inv.invoice_number) : null,
        amount: formatMoneyCents(parsePositivePaymentAmountCents(submission.amount_paid)),
        currency: String(submission.currency || inv.currency || 'MWK'),
        paymentMethod: submission.payment_method ? String(submission.payment_method) : null,
        paymentReference: submission.payment_reference ? String(submission.payment_reference) : null,
        rejectionReason: reason,
      },
    });
    return {
      submissionId: params.submissionId,
      status: 'rejected' as const,
      companyId,
      subscription: null,
      idempotentReplay: false,
    };
  }

  // Approval path: re-validate invoice status strictly after locking invoice row.
  if (inv.status === 'paid') {
    throw new AccountingError(409, 'This invoice has already been paid.', 'INVOICE_ALREADY_PAID');
  }
  if (inv.status === 'void' || inv.status === 'cancelled') {
    throw new AccountingError(
      409,
      `Cannot approve payment against a ${inv.status} invoice.`,
      'INVOICE_NOT_PAYABLE'
    );
  }
  if (inv.status !== 'pending_verification' && inv.status !== 'open') {
    throw new AccountingError(
      409,
      `Invoice cannot be settled from status '${inv.status}'.`,
      'INVOICE_NOT_PAYABLE'
    );
  }
  if (Number(inv.subscription_id) !== Number(submission.subscription_id)) {
    throw new AccountingError(409, 'Payment submission does not match the invoice subscription.', 'SUBSCRIPTION_MISMATCH');
  }

  // Belt-and-suspenders check alongside uq_sub_pay_one_approved_per_invoice.
  const otherApproved = await tx.query<{ id: number }>(
    `SELECT id FROM subscription_payment_submissions
      WHERE invoice_id = $1 AND status = 'approved' AND id <> $2
      LIMIT 1`,
    [invoiceId, params.submissionId]
  );
  if (otherApproved.rows.length > 0) {
    throw new AccountingError(409, 'This invoice has already been settled by another payment.', 'INVOICE_ALREADY_PAID');
  }

  // Independent exact amount & currency validation inside approval transaction (zero float).
  const paidCents = parsePositivePaymentAmountCents(submission.amount_paid);
  const invoiceTotalCents = parseMoneyCents(inv.total_amount);
  if (invoiceTotalCents <= 0n) {
    throw new AccountingError(409, 'Invoice total must be greater than zero to approve payment.', 'INVOICE_NOT_PAYABLE');
  }
  if (paidCents < invoiceTotalCents) {
    throw new AccountingError(
      400,
      `Submitted amount (${formatMoneyCents(paidCents)} ${submission.currency}) is less than invoice total (${formatMoneyCents(invoiceTotalCents)} ${inv.currency}).`,
      'PAYMENT_AMOUNT_UNDERPAID'
    );
  }
  if (paidCents > invoiceTotalCents) {
    throw new AccountingError(
      400,
      `Submitted amount (${formatMoneyCents(paidCents)} ${submission.currency}) exceeds invoice total (${formatMoneyCents(invoiceTotalCents)} ${inv.currency}).`,
      'PAYMENT_AMOUNT_OVERPAID'
    );
  }
  if (String(submission.currency || 'MWK').toUpperCase() !== String(inv.currency || 'MWK').toUpperCase()) {
    throw new AccountingError(400, 'Payment currency does not match invoice currency.', 'PAYMENT_CURRENCY_MISMATCH');
  }

  // Re-verify evidence file ownership if attached.
  if (submission.evidence_stored_file_id !== null && submission.evidence_stored_file_id !== undefined) {
    await validateEvidenceFileOwnership(tx, {
      companyId,
      evidenceStoredFileId: submission.evidence_stored_file_id,
      actor: { userId: params.actor.userId, scope: 'platform_admin' },
    });
  }

  // Lock #3: lock target subscription row FOR UPDATE before mutating payment/invoice.
  const targetSubRes = await tx.query<any>(
    `SELECT * FROM subscriptions WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, Number(inv.subscription_id)]
  );
  if (targetSubRes.rows.length === 0) {
    throw new AccountingError(404, 'Linked subscription not found', 'SUBSCRIPTION_NOT_FOUND');
  }
  const lockedSubRow = targetSubRes.rows[0];
  const expectedPeriodEnd =
    inv.invoice_type === 'upgrade_proration' &&
    inv.metadata &&
    typeof inv.metadata === 'object' &&
    typeof inv.metadata.basePeriodEnd === 'string'
      ? inv.metadata.basePeriodEnd
      : null;

  const isPrepaidStackedInv =
    inv.invoice_type === 'upgrade_proration' && isPrepaidStackedUpgradeMetadata(inv.metadata);
  const approvalNow = new Date();
  const isSeatAddonInv = isSeatPurchaseInvoice(inv);
  let validatedSeatMeta: Awaited<ReturnType<typeof assertSeatPurchaseInvoiceStillValid>> | null = null;
  if (isSeatAddonInv) {
    validatedSeatMeta = await assertSeatPurchaseInvoiceStillValid(tx, {
      lockedSubRow,
      invoiceRow: inv,
      now: approvalNow,
    });
  }
  const isPlanInvoice = Boolean(inv.plan_id && ['new', 'renewal', 'upgrade_proration'].includes(inv.invoice_type));
  if (['new', 'renewal', 'upgrade_proration'].includes(inv.invoice_type)) {
    const effectiveLocked = deriveEffectiveSubscriptionStatus(
      {
        status: lockedSubRow.status as SubscriptionStatus,
        trialEndsAt: toIsoOrNull(lockedSubRow.trial_ends_at),
        currentPeriodEnd: toIsoOrNull(lockedSubRow.current_period_end),
        graceEndsAt: toIsoOrNull(lockedSubRow.grace_ends_at),
        cancelAtPeriodEnd: Boolean(lockedSubRow.cancel_at_period_end),
      },
      approvalNow
    );
    if (effectiveLocked.status === 'suspended') {
      throw new AccountingError(
        409,
        'Suspended subscriptions cannot bypass suspension via payment approval; reactivate the subscription or reject this payment.',
        'SUBSCRIPTION_SUSPENDED'
      );
    }
    if (isPrepaidStackedInv) {
      const check = await checkPrepaidUpgradeMetadataValid(tx, {
        companyId,
        metadata: inv.metadata,
        currentPeriodStart: toIsoOrNull(lockedSubRow.current_period_start),
        currentPeriodEnd: toIsoOrNull(lockedSubRow.current_period_end),
        now: approvalNow,
      });
      if (!check.allowed) {
        throw new AccountingError(check.statusCode || 409, check.message || 'Prepaid upgrade invoice is stale.', check.code || 'UPGRADE_PERIOD_ROLLED_OVER');
      }
    }
    let verifiedQuoteRow: any = null;
    const invQuoteId =
      inv.metadata && typeof inv.metadata === 'object' ? Number((inv.metadata as any).quoteId ?? 0) : 0;
    if (Number.isInteger(invQuoteId) && invQuoteId > 0) {
      const qCheck = await tx.query<any>(
        `SELECT id, period_months, period_start, period_end, extra_seats, addons_json
           FROM subscription_quotes
          WHERE id = $1 AND company_id = $2 AND status = 'accepted' AND converted_invoice_id = $3
          LIMIT 1`,
        [invQuoteId, companyId, invoiceId]
      );
      if (qCheck.rows.length > 0) {
        verifiedQuoteRow = qCheck.rows[0];
      }
    }
    if (isPlanInvoice) {
      const [currentPlan, targetPlan] = await Promise.all([
        getPlanById(tx, Number(lockedSubRow.plan_id)),
        getPlanById(tx, Number(inv.plan_id)),
      ]);
      assertPlanTransitionEligibility({
        action: 'payment_activation',
        stage: 'approve',
        effectiveStatus: effectiveLocked.status,
        currentPlan,
        targetPlan,
        currentBillingCycle: (lockedSubRow.billing_cycle as BillingCycle) || 'monthly',
        targetBillingCycle: (inv.billing_cycle || 'monthly') as BillingCycle,
        currentPeriodStart: toIsoOrNull(lockedSubRow.current_period_start),
        currentPeriodEnd: toIsoOrNull(lockedSubRow.current_period_end),
        expectedPeriodEnd,
        invoiceType: inv.invoice_type as 'new' | 'renewal' | 'upgrade_proration',
        isPlatformAdmin: true,
        isManualPayment: true,
        allowPrepaidStackedUpgrade: isPrepaidStackedInv,
        allowCustomQuoteActivation: Boolean(verifiedQuoteRow),
        now: approvalNow,
      });
    }
    (inv as any).__verifiedQuoteRow = verifiedQuoteRow;
  }

  try {
    const updSub = await tx.query(
      `UPDATE subscription_payment_submissions
          SET status = 'approved', verified_by = $2, verified_at = NOW()
        WHERE id = $1 AND status = 'pending_verification'`,
      [params.submissionId, params.actor.userId]
    );
    if (updSub.rowCount !== 1) {
      throw new AccountingError(409, 'Payment submission state changed concurrently.', 'PAYMENT_ALREADY_DECIDED');
    }
  } catch (err) {
    const mapped = mapPgPaymentError(err);
    if (mapped) throw mapped;
    throw err;
  }

  const updInv = await tx.query(
    `UPDATE subscription_invoices
        SET status = 'paid', paid_at = NOW()
      WHERE company_id = $1 AND id = $2 AND status IN ('open', 'pending_verification')`,
    [companyId, invoiceId]
  );
  if (updInv.rowCount !== 1) {
    throw new AccountingError(409, 'Invoice state changed concurrently; approval rolled back.', 'INVOICE_STATE_CONFLICT');
  }

  const preApprovalSubSnapshot = serializeSubSnapshot(lockedSubRow);

  let subscription: CompanySubscriptionRecord | null = null;
  let activatedAddon: import('./subscriptionAddonService.ts').CompanySubscriptionAddonRecord | null = null;
  if (isPlanInvoice) {
    const verifiedQuote = (inv as any).__verifiedQuoteRow as any;
    const renewalMeta =
      inv.invoice_type === 'renewal' && inv.metadata && typeof inv.metadata === 'object'
        ? (inv.metadata as Record<string, unknown>)
        : null;
    const renewalPurchasedSeats =
      renewalMeta && renewalMeta.purchasedSeatsBilled !== undefined && renewalMeta.purchasedSeatsBilled !== null
        ? Number(renewalMeta.purchasedSeatsBilled)
        : null;
    subscription = await activateOrRenewSubscription(tx, {
      companyId,
      planId: Number(inv.plan_id),
      billingCycle: (inv.billing_cycle || 'monthly') as BillingCycle,
      invoiceType: inv.invoice_type as 'new' | 'renewal' | 'upgrade_proration',
      activationSource: 'manual_payment',
      expectedPeriodEnd,
      preservePrepaidPeriod: isPrepaidStackedInv,
      applyPendingSeatReduction: Boolean(renewalMeta?.honoringPendingSeatReduction),
      renewalPurchasedSeats:
        renewalPurchasedSeats !== null && Number.isInteger(renewalPurchasedSeats) && renewalPurchasedSeats >= 0
          ? renewalPurchasedSeats
          : null,
      allowCustomQuoteActivation: Boolean(verifiedQuote),
      customPeriodMonths: verifiedQuote ? Number(verifiedQuote.period_months) : null,
      customPeriodStart: verifiedQuote ? toIsoOrNull(verifiedQuote.period_start) : null,
      customPeriodEnd: verifiedQuote ? toIsoOrNull(verifiedQuote.period_end) : null,
      customExtraSeats: verifiedQuote ? Number(verifiedQuote.extra_seats ?? 0) : null,
      actor: { userId: params.actor.userId, username: params.actor.username, scope: 'platform_admin' },
      now: approvalNow,
    });
    if (inv.invoice_type === 'renewal' && subscription?.currentPeriodEnd) {
      const { extendAddonsFromPaidRenewalInvoice } = await import('./subscriptionAddonService.ts');
      await extendAddonsFromPaidRenewalInvoice(tx, {
        companyId,
        invoice: inv,
        newPeriodEndIso: subscription.currentPeriodEnd,
        actor: { userId: params.actor.userId, username: params.actor.username },
      });
    }
    // Activate any add-ons bundled inside an accepted custom quote atomically.
    if (verifiedQuote && Array.isArray(verifiedQuote.addons_json) && verifiedQuote.addons_json.length > 0) {
      for (const spec of verifiedQuote.addons_json) {
        const slug = String(spec?.addonSlug ?? spec?.slug ?? '').trim();
        const qty = Number(spec?.quantity ?? 1);
        if (!slug || !Number.isInteger(qty) || qty <= 0) continue;
        const addonLookup = await tx.query<{ id: number }>(
          `SELECT id FROM subscription_addons WHERE slug = $1 AND is_active = TRUE LIMIT 1`,
          [slug]
        );
        if (addonLookup.rows.length > 0) {
          await tx.query(
            `INSERT INTO company_subscription_addons (
               company_id, subscription_id, addon_id, quantity, status,
               activated_at, expires_at, activated_by
             ) VALUES ($1, $2, $3, $4, 'active', $5, $6, $7)`,
            [
              companyId,
              Number(inv.subscription_id),
              Number(addonLookup.rows[0].id),
              qty,
              approvalNow.toISOString(),
              subscription?.currentPeriodEnd ?? null,
              params.actor.userId,
            ]
          );
        }
      }
    }
  } else if (isSeatAddonInv && validatedSeatMeta) {
    await applySeatPurchaseActivation(tx, {
      companyId,
      subscriptionId: Number(inv.subscription_id),
      invoiceId,
      invoiceNumber: String(inv.invoice_number || `INV-${invoiceId}`),
      paymentSubmissionId: params.submissionId,
      lockedSubRow,
      meta: validatedSeatMeta,
      actor: { userId: params.actor.userId, username: params.actor.username },
    });
    subscription = await getCompanySubscription(tx, companyId);
  } else if (inv.invoice_type === 'addon') {
    subscription = await getCompanySubscription(tx, companyId);
    const { activateAddonFromPaidInvoice } = await import('./subscriptionAddonService.ts');
    activatedAddon = await activateAddonFromPaidInvoice(tx, {
      companyId,
      subscriptionId: Number(inv.subscription_id),
      invoice: inv,
      paymentSubmissionId: params.submissionId,
      subscriptionCurrentPeriodEnd: subscription?.currentPeriodEnd ?? null,
      actor: { userId: params.actor.userId, username: params.actor.username },
      now: approvalNow,
    });
  } else {
    subscription = await getCompanySubscription(tx, companyId);
  }
  const postApprovalSubSnapshot = serializeSubSnapshot(subscription);

  const receipt = await issuePaymentReceipt(tx, {
    companyId,
    subscriptionId: Number(inv.subscription_id),
    invoiceId,
    paymentSubmissionId: params.submissionId,
    receiptType: 'payment',
    amountReceived: formatMoneyCents(paidCents),
    currency: String(submission.currency || inv.currency || 'MWK'),
    paymentMethod: String(submission.payment_method || 'bank_transfer'),
    paymentReference: submission.payment_reference ? String(submission.payment_reference) : null,
    issuedBy: params.actor.userId,
    invoiceNumber: String(inv.invoice_number || `INV-${invoiceId}`),
    invoiceRow: inv,
    preApprovalSubSnapshot,
    postApprovalSubSnapshot,
  });

  await writeSubscriptionAuditEvent(tx, {
    companyId,
    actorUserId: params.actor.userId,
    actorUsername: params.actor.username,
    actorScope: 'platform_admin',
    eventType: 'PAYMENT_APPROVED',
    entityType: 'subscription_payment_submissions',
    entityId: params.submissionId,
    previousState: { status: 'pending_verification', invoiceStatus: inv.status },
    newState: {
      status: 'approved',
      invoiceId,
      subscriptionId: Number(inv.subscription_id),
      receiptId: Number(receipt.id),
      receiptNumber: String(receipt.receipt_number),
      amountPaid: formatMoneyCents(paidCents),
      invoiceTotal: formatMoneyCents(invoiceTotalCents),
      currency: String(submission.currency || 'MWK'),
      normalizedReference: submission.normalized_reference,
      planId: inv.plan_id ? Number(inv.plan_id) : null,
    },
  });

  const invRef = String(inv.invoice_number || `PAY-${params.submissionId}`);
  const paidAtIso = new Date().toISOString();
  const basePayData = {
    planName: subscription?.planDisplayName || subscription?.planSlug || null,
    billingCycle: subscription?.billingCycle || String(inv.billing_cycle || 'monthly'),
    invoiceNumber: inv.invoice_number ? String(inv.invoice_number) : null,
    invoiceType: inv.invoice_type ? String(inv.invoice_type) : null,
    amount: formatMoneyCents(paidCents),
    currency: String(submission.currency || inv.currency || 'MWK'),
    paymentMethod: submission.payment_method ? String(submission.payment_method) : null,
    paymentReference: submission.payment_reference ? String(submission.payment_reference) : null,
    paidAt: paidAtIso,
    periodEnd: subscription?.currentPeriodEnd ?? null,
    activationSource: 'manual_payment',
  };

  await enqueueSubscriptionNotification(tx, {
    companyId,
    subscriptionId: Number(inv.subscription_id),
    invoiceId,
    paymentSubmissionId: params.submissionId,
    eventType: 'payment_approved',
    eventRef: invRef,
    eventIdempotencyKey: `pay:${params.submissionId}:approved`,
    data: basePayData,
  });
  await enqueueSubscriptionNotification(tx, {
    companyId,
    subscriptionId: Number(inv.subscription_id),
    invoiceId,
    paymentSubmissionId: params.submissionId,
    eventType: 'invoice_paid',
    eventRef: invRef,
    eventIdempotencyKey: `inv:${invoiceId}:paid:${params.submissionId}`,
    data: basePayData,
  });
  if (isPlanInvoice && subscription) {
    await enqueueSubscriptionNotification(tx, {
      companyId,
      subscriptionId: Number(inv.subscription_id),
      invoiceId,
      paymentSubmissionId: params.submissionId,
      eventType: 'payment_allocated',
      eventRef: invRef,
      eventIdempotencyKey: `pay:${params.submissionId}:allocated`,
      data: basePayData,
    });
    if (inv.invoice_type === 'upgrade_proration') {
      const prevPlan = await getPlanById(tx, Number(lockedSubRow.plan_id)).catch(() => null);
      await enqueueSubscriptionNotification(tx, {
        companyId,
        subscriptionId: Number(inv.subscription_id),
        invoiceId,
        paymentSubmissionId: params.submissionId,
        eventType: 'subscription_plan_upgraded',
        eventRef: invRef,
        eventIdempotencyKey: `sub:${inv.subscription_id}:upgraded:${params.submissionId}`,
        data: {
          ...basePayData,
          previousPlanName: prevPlan?.displayName || prevPlan?.name || null,
        },
      });
    } else if (lockedSubRow.status !== 'active' || inv.invoice_type === 'new') {
      await enqueueSubscriptionNotification(tx, {
        companyId,
        subscriptionId: Number(inv.subscription_id),
        invoiceId,
        paymentSubmissionId: params.submissionId,
        eventType: 'subscription_activated',
        eventRef: invRef,
        eventIdempotencyKey: `sub:${inv.subscription_id}:activated:${params.submissionId}`,
        data: basePayData,
      });
    }
  }

  return {
    submissionId: params.submissionId,
    status: 'approved' as const,
    companyId,
    subscription,
    activatedAddon,
    receipt,
    idempotentReplay: false,
  };
}

export interface PlatformInvoiceEligibility {
  allowed: boolean;
  code?: string;
  reason?: string;
}

export async function voidPlatformInvoice(
  tx: Queryable,
  params: {
    invoiceId: number;
    reason: string;
    actor: { userId: number; username: string };
  }
) {
  const reason = String(params.reason || '').trim();
  if (reason.length < 3) {
    throw new AccountingError(
      400,
      'A reason of at least 3 characters is required to void an invoice.',
      'REASON_REQUIRED'
    );
  }
  const invRes = await tx.query<any>(
    `SELECT * FROM subscription_invoices WHERE id = $1 FOR UPDATE`,
    [params.invoiceId]
  );
  if (invRes.rows.length === 0) {
    throw new AccountingError(404, 'Subscription invoice not found.', 'INVOICE_NOT_FOUND');
  }
  const inv = invRes.rows[0];
  const prevStatus = String(inv.status || '');
  if (prevStatus === 'paid') {
    throw new AccountingError(409, 'Paid invoices cannot be voided.', 'INVOICE_ALREADY_PAID');
  }
  if (prevStatus === 'void' || prevStatus === 'cancelled') {
    return {
      invoice: inv,
      idempotentReplay: true,
    };
  }
  const pendingRes = await tx.query<{ cnt: string }>(
    `SELECT COUNT(*)::text AS cnt
       FROM subscription_payment_submissions
      WHERE invoice_id = $1 AND status = 'pending_verification'`,
    [params.invoiceId]
  );
  if (Number(pendingRes.rows[0]?.cnt ?? 0) > 0) {
    throw new AccountingError(
      409,
      'This invoice has a payment awaiting verification. Reject the pending payment before voiding the invoice.',
      'PENDING_PAYMENT_EXISTS'
    );
  }
  const updatedRes = await tx.query<any>(
    `UPDATE subscription_invoices
        SET status = 'void',
            notes = CASE
              WHEN COALESCE(notes, '') = '' THEN $2
              ELSE notes || E'\n[VOIDED] ' || $2
            END,
            updated_at = NOW()
      WHERE id = $1
      RETURNING *`,
    [params.invoiceId, reason]
  );
  const updated = updatedRes.rows[0];
  await writeSubscriptionAuditEvent(tx, {
    companyId: Number(inv.company_id),
    actorUserId: params.actor.userId,
    actorUsername: params.actor.username,
    actorScope: 'platform_admin',
    eventType: 'INVOICE_VOIDED',
    entityType: 'subscription_invoices',
    entityId: params.invoiceId,
    previousState: { status: prevStatus, invoiceNumber: inv.invoice_number, totalAmount: inv.total_amount },
    newState: { status: 'void', invoiceNumber: inv.invoice_number },
    reason,
  });
  return {
    invoice: updated,
    idempotentReplay: false,
  };
}

export function evaluatePlatformInvoiceEligibility(params: {
  invoice: any;
  sub: {
    status: SubscriptionStatus;
    plan_id: number;
    billing_cycle: BillingCycle;
    trial_ends_at: string | null;
    current_period_start: string | null;
    current_period_end: string | null;
    grace_ends_at: string | null;
    cancel_at_period_end: boolean;
  } | null;
  planById: Map<number, SubscriptionPlan>;
  now?: Date;
}): PlatformInvoiceEligibility {
  const inv = params.invoice;
  if (inv.status === 'paid' || inv.status === 'void' || inv.status === 'cancelled') {
    return { allowed: false, code: 'INVOICE_CLOSED', reason: `Invoice is already ${inv.status}.` };
  }
  if (!['new', 'renewal', 'upgrade_proration'].includes(inv.invoice_type)) {
    return { allowed: true };
  }
  if (!params.sub) {
    return { allowed: false, code: 'SUBSCRIPTION_NOT_FOUND', reason: 'No subscription record exists for this company.' };
  }
  const now = params.now ?? new Date();
  const effectiveSub = deriveEffectiveSubscriptionStatus(
    {
      status: params.sub.status,
      trialEndsAt: toIsoOrNull(params.sub.trial_ends_at),
      currentPeriodEnd: toIsoOrNull(params.sub.current_period_end),
      graceEndsAt: toIsoOrNull(params.sub.grace_ends_at),
      cancelAtPeriodEnd: Boolean(params.sub.cancel_at_period_end),
    },
    now
  );
  const currentPlan = params.planById.get(Number(params.sub.plan_id)) ?? null;
  const targetPlan = inv.plan_id ? params.planById.get(Number(inv.plan_id)) ?? null : null;
  const expectedPeriodEnd =
    inv.invoice_type === 'upgrade_proration' &&
    inv.metadata &&
    typeof inv.metadata === 'object' &&
    typeof inv.metadata.basePeriodEnd === 'string'
      ? inv.metadata.basePeriodEnd
      : null;

  const isPrepaidStackedInv =
    inv.invoice_type === 'upgrade_proration' && isPrepaidStackedUpgradeMetadata(inv.metadata);
  if (isPrepaidStackedInv && isPrepaidStackedUpgradeMetadata(inv.metadata)) {
    const activeEndMs = new Date(inv.metadata.activePeriodEnd).getTime();
    if (!Number.isFinite(activeEndMs) || now.getTime() >= activeEndMs) {
      return {
        allowed: false,
        code: 'UPGRADE_PERIOD_ROLLED_OVER',
        reason: 'The current billing period rolled over while this prepaid upgrade invoice was unpaid. Void or reject it and request a fresh quote.',
      };
    }
    const curStartMs = params.sub.current_period_start ? new Date(params.sub.current_period_start).getTime() : NaN;
    const curEndMs = params.sub.current_period_end ? new Date(params.sub.current_period_end).getTime() : NaN;
    if (
      curStartMs !== new Date(inv.metadata.basePeriodStart).getTime() ||
      curEndMs !== new Date(inv.metadata.basePeriodEnd).getTime()
    ) {
      return {
        allowed: false,
        code: 'SUBSCRIPTION_PERIOD_CHANGED',
        reason: 'The subscription prepaid window changed after this upgrade invoice was issued. Request a fresh upgrade quote.',
      };
    }
  }
  const evalRes = evaluatePlanTransitionEligibility({
    action: 'payment_activation',
    stage: 'approve',
    effectiveStatus: effectiveSub.status,
    currentPlan,
    targetPlan,
    currentBillingCycle: params.sub.billing_cycle || 'monthly',
    targetBillingCycle: (inv.billing_cycle || 'monthly') as BillingCycle,
    currentPeriodStart: params.sub.current_period_start,
    currentPeriodEnd: params.sub.current_period_end,
    expectedPeriodEnd,
    invoiceType: inv.invoice_type as 'new' | 'renewal' | 'upgrade_proration',
    isPlatformAdmin: true,
    isManualPayment: true,
    allowPrepaidStackedUpgrade: isPrepaidStackedInv,
    now,
  });
  return {
    allowed: evalRes.allowed,
    code: evalRes.code,
    reason: evalRes.message,
  };
}

// ─── Delegated Billing Administrator Authority ───────────────────────────────
export async function isBillingAdmin(tx: Queryable, companyId: number, userId: number): Promise<boolean> {
  if (!Number.isInteger(companyId) || companyId <= 0 || !Number.isInteger(userId) || userId <= 0) {
    return false;
  }
  const res = await tx.query<{ id: number }>(
    `SELECT cba.id
       FROM company_billing_admins cba
       JOIN company_memberships cm
         ON cm.company_id = cba.company_id
        AND cm.user_id = cba.user_id
       JOIN users u
         ON u.id = cba.user_id
      WHERE cba.company_id = $1
        AND cba.user_id = $2
        AND cba.is_active = TRUE
        AND cba.revoked_at IS NULL
        AND cm.is_active = TRUE
        AND cm.revoked_at IS NULL
        AND (cm.expires_on IS NULL OR cm.expires_on >= CURRENT_DATE)
        AND u.is_active = TRUE
      LIMIT 1`,
    [companyId, userId]
  );
  return res.rows.length > 0;
}

export async function isSubscriptionOwner(tx: Queryable, companyId: number, userId: number): Promise<boolean> {
  const sub = await tx.query<{ owner_user_id: number | null }>(
    `SELECT owner_user_id FROM subscriptions WHERE company_id = $1 LIMIT 1`,
    [companyId]
  );
  return Boolean(sub.rows[0]?.owner_user_id && Number(sub.rows[0].owner_user_id) === userId);
}

export async function setBillingAdmin(
  tx: Queryable,
  params: {
    companyId: number;
    targetUserId: number;
    active: boolean;
    actor: { userId: number; username: string; scope: 'owner' | 'platform_admin' };
  }
) {
  if (params.active) {
    // Prevent cross-tenant delegation: target user must hold an active membership in this company.
    const memberRes = await tx.query<{ id: number }>(
      `SELECT id FROM company_memberships
        WHERE company_id = $1 AND user_id = $2
          AND is_active = TRUE AND revoked_at IS NULL
          AND (expires_on IS NULL OR expires_on >= CURRENT_DATE)
        LIMIT 1`,
      [params.companyId, params.targetUserId]
    );
    if (memberRes.rows.length === 0) {
      throw new AccountingError(
        400,
        'Target user must be an active member of this company before granting billing authority.',
        'TARGET_USER_NOT_MEMBER'
      );
    }
  }
  const prevRes = await tx.query<{
    id: number;
    is_active: boolean;
    granted_by: number;
    revoked_by: number | null;
  }>(
    `SELECT id, is_active, granted_by, revoked_by
       FROM company_billing_admins
      WHERE company_id = $1 AND user_id = $2
      FOR UPDATE`,
    [params.companyId, params.targetUserId]
  );
  const prev = prevRes.rows[0] ?? null;

  const res = await tx.query<any>(
    `INSERT INTO company_billing_admins (company_id, user_id, granted_by, is_active, revoked_at, revoked_by)
     VALUES ($1, $2, $3::BIGINT, $4::BOOLEAN, CASE WHEN $4::BOOLEAN = FALSE THEN NOW() ELSE NULL END, CASE WHEN $4::BOOLEAN = FALSE THEN $3::BIGINT ELSE NULL END)
     ON CONFLICT (company_id, user_id) DO UPDATE
       SET is_active = EXCLUDED.is_active,
           granted_by = CASE WHEN EXCLUDED.is_active = TRUE THEN EXCLUDED.granted_by ELSE company_billing_admins.granted_by END,
           granted_at = CASE WHEN EXCLUDED.is_active = TRUE THEN NOW() ELSE company_billing_admins.granted_at END,
           revoked_at = CASE WHEN EXCLUDED.is_active = FALSE THEN NOW() ELSE NULL END,
           revoked_by = CASE WHEN EXCLUDED.is_active = FALSE THEN EXCLUDED.granted_by ELSE NULL END
     RETURNING *`,
    [params.companyId, params.targetUserId, params.actor.userId, params.active]
  );
  const updated = res.rows[0];
  await writeSubscriptionAuditEvent(tx, {
    companyId: params.companyId,
    actorUserId: params.actor.userId,
    actorUsername: params.actor.username,
    actorScope: params.actor.scope,
    eventType: params.active ? 'BILLING_ADMIN_GRANTED' : 'BILLING_ADMIN_REVOKED',
    entityType: 'company_billing_admins',
    entityId: Number(updated.id),
    previousState: prev
      ? {
          targetUserId: params.targetUserId,
          isActive: Boolean(prev.is_active),
          grantedBy: Number(prev.granted_by),
          revokedBy: prev.revoked_by ? Number(prev.revoked_by) : null,
        }
      : null,
    newState: {
      targetUserId: params.targetUserId,
      isActive: params.active,
      grantedBy: Number(updated.granted_by),
      revokedBy: updated.revoked_by ? Number(updated.revoked_by) : null,
      isRegrant: Boolean(params.active && prev && !prev.is_active),
    },
  });
  return updated;
}

// ─── Phase 2: Platform Subscription Administration Services ──────────────────
const MAX_LEGACY_PRICE_CENTS = 999999999999n; // NUMERIC(12,2) max: 9,999,999,999.99

export const ALLOWED_ALLOWANCE_KEYS = new Set<keyof PlanAllowances>([
  'maxCompanies',
  'maxUsers',
  'maxPresses',
  'maxOpenPosShifts',
  'maxVehicles',
  'maxWarehouses',
  'maxStorageBytes',
  'monthlyPrimeAiTokens',
]);

export function requireAdminReason(raw: unknown, fieldLabel = 'reason'): string {
  const reason = String(raw ?? '').trim();
  if (reason.length < 3) {
    throw new AccountingError(
      400,
      `A valid administrative ${fieldLabel} (at least 3 characters) is required.`,
      'REASON_REQUIRED'
    );
  }
  if (reason.length > 1000) {
    throw new AccountingError(
      400,
      `Administrative ${fieldLabel} must not exceed 1000 characters.`,
      'REASON_TOO_LONG'
    );
  }
  return reason;
}

function stableHash(payload: unknown): string {
  const normalize = (val: unknown): unknown => {
    if (Array.isArray(val)) return val.map(normalize);
    if (val && typeof val === 'object') {
      const sorted: Record<string, unknown> = {};
      for (const k of Object.keys(val as Record<string, unknown>).sort()) {
        const v = (val as Record<string, unknown>)[k];
        if (v !== undefined) sorted[k] = normalize(v);
      }
      return sorted;
    }
    return val;
  };
  return crypto.createHash('sha256').update(JSON.stringify(normalize(payload))).digest('hex');
}

function cleanIdempotencyKey(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null;
  const key = String(raw).trim();
  if (!key) return null;
  if (key.length > 128 || !/^[A-Za-z0-9_.:-]+$/.test(key)) {
    throw new AccountingError(
      400,
      'Idempotency-Key must be 1-128 characters using letters, digits, _, ., :, or -.',
      'INVALID_IDEMPOTENCY_KEY'
    );
  }
  return key;
}

/**
 * Executes a platform-admin state-changing operation with optional duplicate-execution
 * safety via public.platform_admin_idempotency and a transactional advisory lock.
 */
export async function withPlatformAdminIdempotency<T extends Record<string, unknown>>(
  tx: Queryable,
  params: {
    operation: string;
    companyId: number | null;
    idempotencyKey?: string | null;
    requestPayload: unknown;
    actorUserId: number;
  },
  fn: () => Promise<T>
): Promise<T & { idempotentReplay: boolean }> {
  const key = cleanIdempotencyKey(params.idempotencyKey);
  if (!key) {
    const res = await fn();
    return { ...res, idempotentReplay: false };
  }

  const requestHash = stableHash(params.requestPayload);
  await tx.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [
    `plat_idem:${params.operation}:${key}`,
  ]);

  const existing = await tx.query<{ request_hash: string; response_json: T }>(
    `SELECT request_hash, response_json
       FROM platform_admin_idempotency
      WHERE operation = $1 AND idempotency_key = $2
      LIMIT 1`,
    [params.operation, key]
  );
  if (existing.rows.length > 0) {
    const row = existing.rows[0];
    if (String(row.request_hash).trim() !== requestHash) {
      throw new AccountingError(
        409,
        'This Idempotency-Key was already used with a different request payload.',
        'IDEMPOTENCY_KEY_CONFLICT'
      );
    }
    return { ...(row.response_json as T), idempotentReplay: true };
  }

  const result = await fn();
  await tx.query(
    `INSERT INTO platform_admin_idempotency
       (operation, company_id, idempotency_key, request_hash, response_json, actor_user_id)
     VALUES ($1, $2, $3, $4, $5::jsonb, $6)`,
    [
      params.operation,
      params.companyId,
      key,
      requestHash,
      JSON.stringify(result),
      params.actorUserId,
    ]
  );
  return { ...result, idempotentReplay: false };
}

export type CommercialReadinessCheckStatus = 'ready' | 'blocked' | 'pending_verification';

export interface CommercialReadinessCheck {
  id: string;
  category: 'pricing' | 'seller' | 'invoicing' | 'payments' | 'notifications' | 'verification';
  label: string;
  status: CommercialReadinessCheckStatus;
  blocking: boolean;
  detail: string;
  actionTab?: 'platform-plans' | 'platform-seller-profile' | 'platform-payments' | 'platform-notifications';
}

export interface CommercialReadinessReport {
  evaluatedAt: string;
  commercialActivationReady: boolean;
  /** Always false until external PG16, durable storage, tax, and owner launch sign-offs are complete. */
  operationalLaunchReady: boolean;
  status: 'blocked' | 'configuration_ready_pending_verification';
  summary: {
    totalChecks: number;
    readyCount: number;
    blockedCount: number;
    pendingVerificationCount: number;
  };
  blockingReasons: string[];
  pendingPrerequisites: string[];
  checks: CommercialReadinessCheck[];
  metrics: {
    currency: string;
    invoiceNumberFormat: string;
    unpricedActivePlansCount: number;
    ineligibleOpenInvoicesCount: number;
    sellerProfileComplete: boolean;
    legacyInvoicesWithoutSnapshotCount: number;
    diamondQuoteOnly: boolean | null;
  };
}

export async function evaluateCommercialReadiness(
  tx: Queryable,
  opts: {
    storageHealth?: StorageHealthReport;
    now?: Date;
    preloadedPlans?: SubscriptionPlan[];
    preloadedIneligibleOpenInvoicesCount?: number;
  } = {}
): Promise<CommercialReadinessReport> {
  const now = opts.now ?? new Date();
  const [plans, sellerSummary] = await Promise.all([
    opts.preloadedPlans ? Promise.resolve(opts.preloadedPlans) : listPlans(tx, { activeOnly: false }),
    getPlatformSellerProfileSummary(tx),
  ]);

  let ineligibleOpenInvoicesCount = opts.preloadedIneligibleOpenInvoicesCount;
  if (ineligibleOpenInvoicesCount === undefined) {
    const actionableInvRes = await tx.query<any>(
      `SELECT i.id, i.company_id, i.invoice_type, i.plan_id, i.billing_cycle, i.status, i.metadata,
              s.status AS sub_status, s.plan_id AS sub_plan_id, s.billing_cycle AS sub_billing_cycle,
              s.trial_ends_at AS sub_trial_ends_at, s.current_period_start AS sub_period_start,
              s.current_period_end AS sub_period_end, s.grace_ends_at AS sub_grace_ends_at,
              s.cancel_at_period_end AS sub_cancel_at_period_end
         FROM subscription_invoices i
         LEFT JOIN subscriptions s ON s.company_id = i.company_id
        WHERE i.status IN ('open', 'pending_verification', 'rejected')`
    );
    const planMap = new Map(plans.map(p => [p.id, p]));
    ineligibleOpenInvoicesCount = 0;
    for (const row of actionableInvRes.rows) {
      const elig = evaluatePlatformInvoiceEligibility({
        invoice: row,
        sub: row.sub_status
          ? {
              status: row.sub_status as SubscriptionStatus,
              plan_id: Number(row.sub_plan_id),
              billing_cycle: (row.sub_billing_cycle || 'monthly') as BillingCycle,
              trial_ends_at: row.sub_trial_ends_at,
              current_period_start: row.sub_period_start,
              current_period_end: row.sub_period_end,
              grace_ends_at: row.sub_grace_ends_at,
              cancel_at_period_end: Boolean(row.sub_cancel_at_period_end),
            }
          : null,
        planById: planMap,
        now,
      });
      if (!elig.allowed) ineligibleOpenInvoicesCount += 1;
    }
  }

  const bySlug = new Map(plans.map(p => [p.slug.toLowerCase(), p]));
  const silver = bySlug.get('silver') ?? null;
  const gold = bySlug.get('gold') ?? null;
  const diamond = bySlug.get('diamond') ?? null;

  const activeStandardPlans = plans.filter(p => p.isActive && !p.isQuoteOnly);
  const unpricedActivePlans = activeStandardPlans.filter(p => p.pricingStatus !== 'configured');
  const nonMwkActivePlans = activeStandardPlans.filter(
    p => p.currency.toUpperCase() !== SUBSCRIPTION_DEFAULT_CURRENCY
  );

  const checks: CommercialReadinessCheck[] = [];

  // 1. Silver MWK pricing
  if (!silver || !silver.isActive) {
    checks.push({
      id: 'silver_pricing',
      category: 'pricing',
      label: 'Silver plan commercial pricing (MWK)',
      status: 'blocked',
      blocking: true,
      detail: 'Silver plan is missing or inactive.',
      actionTab: 'platform-plans',
    });
  } else if (silver.isQuoteOnly) {
    checks.push({
      id: 'silver_pricing',
      category: 'pricing',
      label: 'Silver plan commercial pricing (MWK)',
      status: 'blocked',
      blocking: true,
      detail: 'Silver plan is marked quote-only instead of having standard MWK pricing.',
      actionTab: 'platform-plans',
    });
  } else if (silver.pricingStatus !== 'configured') {
    checks.push({
      id: 'silver_pricing',
      category: 'pricing',
      label: 'Silver plan commercial pricing (MWK)',
      status: 'blocked',
      blocking: true,
      detail: 'Silver monthly and annual prices are still unconfigured (0.00 placeholder).',
      actionTab: 'platform-plans',
    });
  } else if (silver.currency.toUpperCase() !== SUBSCRIPTION_DEFAULT_CURRENCY) {
    checks.push({
      id: 'silver_pricing',
      category: 'pricing',
      label: 'Silver plan commercial pricing (MWK)',
      status: 'blocked',
      blocking: true,
      detail: `Silver currency is ${silver.currency}; expected ${SUBSCRIPTION_DEFAULT_CURRENCY}.`,
      actionTab: 'platform-plans',
    });
  } else {
    checks.push({
      id: 'silver_pricing',
      category: 'pricing',
      label: 'Silver plan commercial pricing (MWK)',
      status: 'ready',
      blocking: true,
      detail: `Configured at ${silver.currency} ${silver.monthlyPrice}/mo · ${silver.annualPrice}/yr.`,
      actionTab: 'platform-plans',
    });
  }

  // 2. Gold MWK pricing
  if (!gold || !gold.isActive) {
    checks.push({
      id: 'gold_pricing',
      category: 'pricing',
      label: 'Gold plan commercial pricing (MWK)',
      status: 'blocked',
      blocking: true,
      detail: 'Gold plan is missing or inactive.',
      actionTab: 'platform-plans',
    });
  } else if (gold.isQuoteOnly) {
    checks.push({
      id: 'gold_pricing',
      category: 'pricing',
      label: 'Gold plan commercial pricing (MWK)',
      status: 'blocked',
      blocking: true,
      detail: 'Gold plan is marked quote-only instead of having standard MWK pricing.',
      actionTab: 'platform-plans',
    });
  } else if (gold.pricingStatus !== 'configured') {
    checks.push({
      id: 'gold_pricing',
      category: 'pricing',
      label: 'Gold plan commercial pricing (MWK)',
      status: 'blocked',
      blocking: true,
      detail: 'Gold monthly and annual prices are still unconfigured (0.00 placeholder).',
      actionTab: 'platform-plans',
    });
  } else if (gold.currency.toUpperCase() !== SUBSCRIPTION_DEFAULT_CURRENCY) {
    checks.push({
      id: 'gold_pricing',
      category: 'pricing',
      label: 'Gold plan commercial pricing (MWK)',
      status: 'blocked',
      blocking: true,
      detail: `Gold currency is ${gold.currency}; expected ${SUBSCRIPTION_DEFAULT_CURRENCY}.`,
      actionTab: 'platform-plans',
    });
  } else {
    checks.push({
      id: 'gold_pricing',
      category: 'pricing',
      label: 'Gold plan commercial pricing (MWK)',
      status: 'ready',
      blocking: true,
      detail: `Configured at ${gold.currency} ${gold.monthlyPrice}/mo · ${gold.annualPrice}/yr.`,
      actionTab: 'platform-plans',
    });
  }

  // 3. Diamond quotation-only status
  if (!diamond) {
    checks.push({
      id: 'diamond_model',
      category: 'pricing',
      label: 'Diamond plan quotation-only status',
      status: 'pending_verification',
      blocking: false,
      detail: 'Diamond plan is not present in the catalogue.',
      actionTab: 'platform-plans',
    });
  } else if (diamond.isQuoteOnly) {
    checks.push({
      id: 'diamond_model',
      category: 'pricing',
      label: 'Diamond plan quotation-only status',
      status: 'ready',
      blocking: true,
      detail: 'Diamond remains quotation-only until an approved commercial rate is configured.',
      actionTab: 'platform-plans',
    });
  } else if (diamond.pricingStatus === 'configured') {
    checks.push({
      id: 'diamond_model',
      category: 'pricing',
      label: 'Diamond plan quotation-only status',
      status: 'ready',
      blocking: true,
      detail: `Diamond converted to standard pricing (${diamond.currency} ${diamond.monthlyPrice}/mo · ${diamond.annualPrice}/yr).`,
      actionTab: 'platform-plans',
    });
  } else {
    checks.push({
      id: 'diamond_model',
      category: 'pricing',
      label: 'Diamond plan quotation-only status',
      status: 'blocked',
      blocking: true,
      detail: 'Diamond is no longer quote-only but lacks positive monthly and annual prices.',
      actionTab: 'platform-plans',
    });
  }

  // 4. All active standard plans priced & currency consistent
  checks.push({
    id: 'standard_plan_pricing',
    category: 'pricing',
    label: 'All active standard plans priced',
    status: unpricedActivePlans.length === 0 && activeStandardPlans.length > 0 ? 'ready' : 'blocked',
    blocking: true,
    detail:
      activeStandardPlans.length === 0
        ? 'No active non-quote-only plans are configured.'
        : unpricedActivePlans.length === 0
          ? `${activeStandardPlans.length} active standard plan(s) have explicit non-zero prices.`
          : `${unpricedActivePlans.length} active standard plan(s) lack positive pricing: ${unpricedActivePlans.map(p => p.displayName).join(', ')}.`,
    actionTab: 'platform-plans',
  });

  checks.push({
    id: 'currency_consistency',
    category: 'pricing',
    label: `Catalogue currency consistency (${SUBSCRIPTION_DEFAULT_CURRENCY})`,
    status: nonMwkActivePlans.length === 0 ? 'ready' : 'blocked',
    blocking: true,
    detail:
      nonMwkActivePlans.length === 0
        ? `All active standard plans use ${SUBSCRIPTION_DEFAULT_CURRENCY}.`
        : `Non-${SUBSCRIPTION_DEFAULT_CURRENCY} active standard plans found: ${nonMwkActivePlans.map(p => `${p.displayName} (${p.currency})`).join(', ')}.`,
    actionTab: 'platform-plans',
  });

  // 5. Seller profile completeness
  const sellerComp = sellerSummary.completeness;
  const sellerProblems = [
    ...(sellerComp.missingLabels.length > 0 ? [`Missing: ${sellerComp.missingLabels.join(', ')}`] : []),
    ...(sellerComp.invalidLabels && sellerComp.invalidLabels.length > 0
      ? [`Invalid: ${sellerComp.invalidLabels.join(', ')}`]
      : []),
  ];
  checks.push({
    id: 'seller_profile',
    category: 'seller',
    label: 'Platform seller identity & payment instructions',
    status: sellerComp.isComplete ? 'ready' : 'blocked',
    blocking: true,
    detail: sellerComp.isComplete
      ? 'Seller profile complete; new subscription invoices freeze an immutable snapshot.'
      : `New invoice issuance blocked. ${sellerProblems.join('. ')}.`,
    actionTab: 'platform-seller-profile',
  });

  // 6. Invoice numbering & tax confirmation
  const invCfg = getInvoiceConfigurationSummary();
  const invFormatValid = invCfg.invoiceNumberFormat === SUBSCRIPTION_INVOICE_NUMBER_FORMAT;
  checks.push({
    id: 'invoice_configuration',
    category: 'invoicing',
    label: 'Invoice numbering & currency configuration',
    status: invFormatValid ? 'ready' : 'blocked',
    blocking: true,
    detail: `Format ${invCfg.invoiceNumberFormat}, currency ${invCfg.currency}, due in ${invCfg.dueDaysDefault} days, immutable snapshots enabled.`,
    actionTab: 'platform-seller-profile',
  });

  checks.push({
    id: 'tax_compliance_confirmation',
    category: 'invoicing',
    label: 'Tax registration & Malawi tax treatment confirmation',
    status: 'pending_verification',
    blocking: false,
    detail: sellerSummary.profile.tpin
      ? 'TPIN recorded on seller profile; status is pending_business_confirmation. Confirm VAT/withholding rules and MRA terminology (Decision 4) before commercial launch.'
      : 'TPIN not entered and no tax rate is assumed (pending_business_confirmation). Confirm Malawi tax registration, MRA terminology (Decision 4), and withholding rules before commercial launch.',
    actionTab: 'platform-seller-profile',
  });

  // 7. Ineligible open/pending/rejected invoices
  checks.push({
    id: 'ineligible_invoices',
    category: 'invoicing',
    label: 'No ineligible open subscription invoices',
    status: ineligibleOpenInvoicesCount === 0 ? 'ready' : 'blocked',
    blocking: true,
    detail:
      ineligibleOpenInvoicesCount === 0
        ? 'No ineligible open, pending, or rejected invoices require cleanup.'
        : `${ineligibleOpenInvoicesCount} open/pending/rejected invoice(s) are ineligible for activation and should be reviewed or voided.`,
    actionTab: 'platform-payments',
  });

  // 8. Payment evidence storage readiness (Phase 7B.2 verifies staging durability)
  if (opts.storageHealth) {
    const sh = opts.storageHealth;
    const isExplicitlyBad =
      sh.status === 'error' ||
      sh.readinessState === 'private_access_invalid' ||
      sh.readinessState === 'credentials_invalid' ||
      sh.readinessState === 'credentials_missing' ||
      sh.readinessState === 'provider_unavailable';
    const isVerifiedDurable = sh.readinessState === 'verified_operational' && sh.durable === true;
    const storageStatus: CommercialReadinessCheckStatus = isVerifiedDurable
      ? 'ready'
      : isExplicitlyBad || sh.status === 'not_configured'
        ? 'blocked'
        : 'pending_verification';
    checks.push({
      id: 'evidence_storage',
      category: 'payments',
      label: 'Payment evidence storage durability',
      status: storageStatus,
      blocking: isExplicitlyBad,
      detail: sh.detail,
    });
  } else {
    checks.push({
      id: 'evidence_storage',
      category: 'payments',
      label: 'Payment evidence storage durability',
      status: 'pending_verification',
      blocking: false,
      detail: 'Durable private object storage requires live staging verification before launch.',
    });
  }

  // 9. Operational notification SMTP readiness (Phase 7B.3)
  const smtpStatus = getSmtpProviderStatus();
  const smtpMisconfigured = smtpStatus.partialAuth || !smtpStatus.portValid;
  checks.push({
    id: 'notifications_smtp',
    category: 'notifications',
    label: 'Operational notification email delivery (SMTP)',
    status: smtpMisconfigured ? 'blocked' : 'pending_verification',
    blocking: smtpMisconfigured,
    detail: smtpMisconfigured
      ? `SMTP configuration is incomplete or invalid (missing/invalid: ${smtpStatus.missingEnv.join(', ')}).`
      : smtpStatus.configured
        ? 'SMTP variables are configured, but live external email delivery has not been externally verified.'
        : `SMTP is not configured (missing: ${smtpStatus.missingEnv.join(', ') || 'SMTP_HOST, SMTP_FROM'}). Outbox notifications record skipped_unconfigured safely.`,
    actionTab: 'platform-notifications',
  });

  // 10. Deferred PG16 & browser E2E gates
  checks.push({
    id: 'pg16_acceptance',
    category: 'verification',
    label: 'PostgreSQL 16 concurrency & migration acceptance',
    status: 'pending_verification',
    blocking: false,
    detail: 'Deferred to final real PostgreSQL 16 acceptance phase (migrations 0172–0180, concurrency, RLS, and workflow suites prepared in Phase 7C.1).',
  });

  const readyCount = checks.filter(c => c.status === 'ready').length;
  const blockedChecks = checks.filter(c => c.status === 'blocked');
  const pendingChecks = checks.filter(c => c.status === 'pending_verification');
  const blockingReasons = blockedChecks.filter(c => c.blocking).map(c => c.detail);
  const commercialActivationReady = blockingReasons.length === 0;

  return {
    evaluatedAt: now.toISOString(),
    commercialActivationReady,
    operationalLaunchReady: false,
    status: commercialActivationReady ? 'configuration_ready_pending_verification' : 'blocked',
    summary: {
      totalChecks: checks.length,
      readyCount,
      blockedCount: blockedChecks.length,
      pendingVerificationCount: pendingChecks.length,
    },
    blockingReasons,
    pendingPrerequisites: pendingChecks.map(c => c.detail),
    checks,
    metrics: {
      currency: SUBSCRIPTION_DEFAULT_CURRENCY,
      invoiceNumberFormat: SUBSCRIPTION_INVOICE_NUMBER_FORMAT,
      unpricedActivePlansCount: unpricedActivePlans.length,
      ineligibleOpenInvoicesCount,
      sellerProfileComplete: sellerComp.isComplete,
      legacyInvoicesWithoutSnapshotCount: sellerSummary.legacyInvoicesWithoutSnapshotCount,
      diamondQuoteOnly: diamond ? diamond.isQuoteOnly : null,
    },
  };
}

export async function getPlatformSubscriptionOverview(
  tx: Queryable,
  opts: { expiringWithinDays?: number; storageHealth?: StorageHealthReport } = {},
  now: Date = new Date()
) {
  const expiringDays = Math.min(90, Math.max(1, Math.floor(opts.expiringWithinDays ?? 14)));
  const expiringCutoff = addDays(now, expiringDays).toISOString();

  const [subsRes, planDistRes, invoicesRes, paymentsRes] = await Promise.all([
    tx.query<{
      company_id: number;
      account_classification: string;
      plan_id: number | null;
      status: string | null;
      trial_ends_at: string | null;
      current_period_end: string | null;
      grace_ends_at: string | null;
      cancel_at_period_end: boolean | null;
      plan_slug: string | null;
      plan_display_name: string | null;
      admin_override_active: boolean | null;
      admin_override_expires_at: string | null;
      last_activation_source: string | null;
    }>(
      `SELECT c.id AS company_id,
              c.account_classification,
              s.plan_id,
              s.status,
              s.trial_ends_at,
              s.current_period_end,
              s.grace_ends_at,
              s.cancel_at_period_end,
              sp.slug AS plan_slug,
              sp.display_name AS plan_display_name,
              s.admin_override_active,
              s.admin_override_expires_at,
              s.last_activation_source
         FROM companies c
         LEFT JOIN subscriptions s ON s.company_id = c.id
         LEFT JOIN subscription_plans sp ON sp.id = s.plan_id`
    ),
    tx.query<{
      plan_id: number;
      slug: string;
      display_name: string;
      is_active: boolean;
      is_quote_only: boolean;
      tenant_count: string;
    }>(
      `SELECT sp.id AS plan_id,
              sp.slug,
              sp.display_name,
              sp.is_active,
              sp.is_quote_only,
              COUNT(s.id)::text AS tenant_count
         FROM subscription_plans sp
         LEFT JOIN subscriptions s ON s.plan_id = sp.id
        GROUP BY sp.id, sp.slug, sp.display_name, sp.is_active, sp.is_quote_only, sp.sort_order
        ORDER BY sp.sort_order ASC, sp.id ASC`
    ),
    tx.query<{
      open_count: string;
      pending_verification_count: string;
      rejected_count: string;
      outstanding_total: string;
      rejected_total: string;
      currency: string;
    }>(
      `SELECT COUNT(*) FILTER (WHERE status = 'open')::text AS open_count,
              COUNT(*) FILTER (WHERE status = 'pending_verification')::text AS pending_verification_count,
              COUNT(*) FILTER (WHERE status = 'rejected')::text AS rejected_count,
              COALESCE(SUM(total_amount) FILTER (WHERE status IN ('open', 'pending_verification', 'rejected')), 0)::text AS outstanding_total,
              COALESCE(SUM(total_amount) FILTER (WHERE status = 'rejected'), 0)::text AS rejected_total,
              'MWK' AS currency
         FROM subscription_invoices`
    ),
    tx.query<{
      pending_count: string;
      approved_count: string;
      rejected_count: string;
      pending_total: string;
    }>(
      `SELECT COUNT(*) FILTER (WHERE status = 'pending_verification')::text AS pending_count,
              COUNT(*) FILTER (WHERE status = 'approved')::text AS approved_count,
              COUNT(*) FILTER (WHERE status = 'rejected')::text AS rejected_count,
              COALESCE(SUM(amount_paid) FILTER (WHERE status = 'pending_verification'), 0)::text AS pending_total
         FROM subscription_payment_submissions`
    ),
  ]);

  let totalCompanies = 0;
  let totalSubscribedTenants = 0;
  let demoCompanies = 0;
  let missingSubscriptions = 0;
  let activeSubscriptions = 0;
  let trialSubscriptions = 0;
  let graceSubscriptions = 0;
  let readOnlySubscriptions = 0;
  let suspendedSubscriptions = 0;
  let cancelledSubscriptions = 0;
  let pendingPaymentSubscriptions = 0;
  let expiringWithinWindow = 0;
  let overrideActiveCount = 0;
  let overrideExpiredCount = 0;
  const planActiveCounts = new Map<number, number>();
  const planTrialCounts = new Map<number, number>();
  const expiringSoon: Array<{
    companyId: number;
    status: SubscriptionStatus;
    planSlug: string | null;
    expiresAt: string;
  }> = [];

  for (const row of subsRes.rows) {
    totalCompanies += 1;
    if (row.account_classification === 'test_demo') demoCompanies += 1;
    if (!row.status) {
      if (row.account_classification !== 'test_demo') missingSubscriptions += 1;
      continue;
    }
    totalSubscribedTenants += 1;
    if (row.admin_override_active) {
      if (isAdminOverrideEffective(row.admin_override_active, row.admin_override_expires_at, now)) {
        overrideActiveCount += 1;
      } else {
        overrideExpiredCount += 1;
      }
    }

    const derived = deriveEffectiveStatusFromRow(row, now);
    const planIdNum = row.plan_id !== null && row.plan_id !== undefined ? Number(row.plan_id) : null;
    switch (derived.status) {
      case 'active':
        activeSubscriptions += 1;
        if (planIdNum !== null) planActiveCounts.set(planIdNum, (planActiveCounts.get(planIdNum) ?? 0) + 1);
        break;
      case 'trial':
        trialSubscriptions += 1;
        if (planIdNum !== null) planTrialCounts.set(planIdNum, (planTrialCounts.get(planIdNum) ?? 0) + 1);
        break;
      case 'grace':
        graceSubscriptions += 1;
        break;
      case 'read_only':
        readOnlySubscriptions += 1;
        break;
      case 'suspended':
        suspendedSubscriptions += 1;
        break;
      case 'cancelled':
        cancelledSubscriptions += 1;
        break;
      case 'pending_payment':
        pendingPaymentSubscriptions += 1;
        break;
    }

    if (derived.status === 'active' || derived.status === 'trial') {
      const endRaw = derived.status === 'trial' ? row.trial_ends_at : row.current_period_end;
      if (endRaw) {
        const endIso = toIsoOrNull(endRaw);
        if (endIso && endIso > now.toISOString() && endIso <= expiringCutoff) {
          expiringWithinWindow += 1;
          expiringSoon.push({
            companyId: Number(row.company_id),
            status: derived.status,
            planSlug: row.plan_slug,
            expiresAt: endIso,
          });
        }
      }
    }
  }

  expiringSoon.sort((a, b) => a.expiresAt.localeCompare(b.expiresAt));

  const invRow = invoicesRes.rows[0];
  const payRow = paymentsRes.rows[0];
  const openInvCount = Number(invRow?.open_count ?? 0);
  const pendingInvCount = Number(invRow?.pending_verification_count ?? 0);
  const rejectedInvCount = Number(invRow?.rejected_count ?? 0);

  // Additive launch-readiness checks: unpriced active non-quote-only plans & ineligible open/rejected/pending invoices
  const [allPlansForReady, actionableInvRes] = await Promise.all([
    listPlans(tx, { activeOnly: false }),
    tx.query<any>(
      `SELECT i.id, i.company_id, i.invoice_type, i.plan_id, i.billing_cycle, i.status, i.metadata,
              s.status AS sub_status, s.plan_id AS sub_plan_id, s.billing_cycle AS sub_billing_cycle,
              s.trial_ends_at AS sub_trial_ends_at, s.current_period_start AS sub_period_start,
              s.current_period_end AS sub_period_end, s.grace_ends_at AS sub_grace_ends_at,
              s.cancel_at_period_end AS sub_cancel_at_period_end
         FROM subscription_invoices i
         LEFT JOIN subscriptions s ON s.company_id = i.company_id
        WHERE i.status IN ('open', 'pending_verification', 'rejected')`
    ),
  ]);
  const planMap = new Map(allPlansForReady.map(p => [p.id, p]));
  const unpricedActivePlansCount = allPlansForReady.filter(
    p =>
      p.isActive &&
      !p.isQuoteOnly &&
      (parseMoneyCents(p.monthlyPrice) <= 0n || parseMoneyCents(p.annualPrice) <= 0n)
  ).length;
  let ineligibleOpenInvoicesCount = 0;
  for (const row of actionableInvRes.rows) {
    const elig = evaluatePlatformInvoiceEligibility({
      invoice: row,
      sub: row.sub_status
        ? {
            status: row.sub_status as SubscriptionStatus,
            plan_id: Number(row.sub_plan_id),
            billing_cycle: (row.sub_billing_cycle || 'monthly') as BillingCycle,
            trial_ends_at: row.sub_trial_ends_at,
            current_period_start: row.sub_period_start,
            current_period_end: row.sub_period_end,
            grace_ends_at: row.sub_grace_ends_at,
            cancel_at_period_end: Boolean(row.sub_cancel_at_period_end),
          }
        : null,
      planById: planMap,
      now,
    });
    if (!elig.allowed) ineligibleOpenInvoicesCount += 1;
  }

  const commercialReadiness = await evaluateCommercialReadiness(tx, {
    storageHealth: opts.storageHealth,
    now,
    preloadedPlans: allPlansForReady,
    preloadedIneligibleOpenInvoicesCount: ineligibleOpenInvoicesCount,
  });

  return {
    generatedAt: now.toISOString(),
    expiringWithinDays: expiringDays,
    totals: {
      totalCompanies,
      demoCompanies,
      totalSubscribedTenants,
      missingSubscriptions,
      activeSubscriptions,
      trialSubscriptions,
      graceSubscriptions,
      readOnlySubscriptions,
      expiredSubscriptions: readOnlySubscriptions + graceSubscriptions,
      suspendedSubscriptions,
      cancelledSubscriptions,
      pendingPaymentSubscriptions,
      overrideActiveCount,
      overrideExpiredCount,
      expiringWithinWindow,
    },
    launchReadiness: {
      unpricedActivePlansCount,
      ineligibleOpenInvoicesCount,
    },
    commercialReadiness,
    planDistribution: planDistRes.rows.map(r => {
      const planId = Number(r.plan_id);
      return {
        planId,
        planSlug: r.slug,
        displayName: r.display_name,
        isActive: Boolean(r.is_active),
        isQuoteOnly: Boolean(r.is_quote_only),
        tenantCount: Number(r.tenant_count),
        activeCount: planActiveCounts.get(planId) ?? 0,
        trialCount: planTrialCounts.get(planId) ?? 0,
      };
    }),
    outstandingInvoices: {
      currency: invRow?.currency || 'MWK',
      openCount: openInvCount,
      pendingVerificationCount: pendingInvCount,
      rejectedCount: rejectedInvCount,
      totalCount: openInvCount + pendingInvCount + rejectedInvCount,
      outstandingAmount: formatMoneyCents(parseMoneyCents(invRow?.outstanding_total ?? '0')),
      rejectedAmount: formatMoneyCents(parseMoneyCents(invRow?.rejected_total ?? '0')),
    },
    payments: {
      pendingVerificationCount: Number(payRow?.pending_count ?? 0),
      approvedCount: Number(payRow?.approved_count ?? 0),
      rejectedCount: Number(payRow?.rejected_count ?? 0),
      pendingAmount: formatMoneyCents(parseMoneyCents(payRow?.pending_total ?? '0')),
    },
    expiringSoon: expiringSoon.slice(0, 50),
  };
}

export async function validatePlanAllowancesAndFeatures(
  tx: Queryable,
  params: { allowances?: unknown; features?: unknown }
): Promise<{ allowances?: PlanAllowances; features?: Record<string, boolean> }> {
  const out: { allowances?: PlanAllowances; features?: Record<string, boolean> } = {};

  if (params.allowances !== undefined) {
    if (!params.allowances || typeof params.allowances !== 'object' || Array.isArray(params.allowances)) {
      throw new AccountingError(400, 'allowances must be a plain object.', 'INVALID_ALLOWANCES');
    }
    const clean: PlanAllowances = {};
    for (const [k, v] of Object.entries(params.allowances as Record<string, unknown>)) {
      if (!ALLOWED_ALLOWANCE_KEYS.has(k as keyof PlanAllowances)) {
        throw new AccountingError(400, `Unsupported allowance key '${k}'.`, 'INVALID_ALLOWANCE_KEY');
      }
      if (v === null) {
        clean[k as keyof PlanAllowances] = null;
      } else if (typeof v === 'number' && Number.isInteger(v) && v >= 0) {
        clean[k as keyof PlanAllowances] = v;
      } else {
        throw new AccountingError(
          400,
          `Allowance '${k}' must be a non-negative integer or null (unlimited).`,
          'INVALID_ALLOWANCE_VALUE'
        );
      }
    }
    out.allowances = clean;
  }

  if (params.features !== undefined) {
    if (!params.features || typeof params.features !== 'object' || Array.isArray(params.features)) {
      throw new AccountingError(400, 'features must be a plain object.', 'INVALID_FEATURES');
    }
    const entries = Object.entries(params.features as Record<string, unknown>);
    if (entries.length > 0) {
      const catRes = await tx.query<{ key: string }>(`SELECT key FROM subscription_entitlements`);
      const validKeys = new Set(catRes.rows.map(r => r.key));
      const cleanFeatures: Record<string, boolean> = {};
      for (const [k, v] of entries) {
        if (!validKeys.has(k)) {
          throw new AccountingError(
            400,
            `Unknown entitlement feature key '${k}'.`,
            'INVALID_FEATURE_KEY'
          );
        }
        if (typeof v !== 'boolean') {
          throw new AccountingError(
            400,
            `Feature flag '${k}' must be a boolean.`,
            'INVALID_FEATURE_VALUE'
          );
        }
        cleanFeatures[k] = v;
      }
      out.features = cleanFeatures;
    } else {
      out.features = {};
    }
  }

  return out;
}

export async function countActiveSubscribersByPlan(
  tx: Queryable,
  now: Date = new Date()
): Promise<Map<number, number>> {
  const res = await tx.query<{
    plan_id: number;
    status: string;
    trial_ends_at: string | null;
    current_period_end: string | null;
    grace_ends_at: string | null;
    cancel_at_period_end: boolean | null;
  }>(
    `SELECT plan_id, status, trial_ends_at, current_period_end, grace_ends_at, cancel_at_period_end
       FROM subscriptions
      WHERE status IN ('trial', 'active', 'grace', 'pending_payment')`
  );
  const counts = new Map<number, number>();
  for (const row of res.rows) {
    const derived = deriveEffectiveStatusFromRow(row, now);
    if (ACTIVE_SUBSCRIBER_EFFECTIVE_STATUSES.has(derived.status)) {
      const planId = Number(row.plan_id);
      counts.set(planId, (counts.get(planId) ?? 0) + 1);
    }
  }
  return counts;
}

export async function countActiveSubscribersForPlan(
  tx: Queryable,
  planId: number,
  now: Date = new Date()
): Promise<number> {
  const res = await tx.query<{
    status: string;
    trial_ends_at: string | null;
    current_period_end: string | null;
    grace_ends_at: string | null;
    cancel_at_period_end: boolean | null;
  }>(
    `SELECT status, trial_ends_at, current_period_end, grace_ends_at, cancel_at_period_end
       FROM subscriptions
      WHERE plan_id = $1
        AND status IN ('trial', 'active', 'grace', 'pending_payment')`,
    [planId]
  );
  let count = 0;
  for (const row of res.rows) {
    const derived = deriveEffectiveStatusFromRow(row, now);
    if (ACTIVE_SUBSCRIBER_EFFECTIVE_STATUSES.has(derived.status)) {
      count += 1;
    }
  }
  return count;
}

export async function createSubscriptionPlan(
  tx: Queryable,
  params: {
    slug: string;
    name?: string;
    displayName: string;
    description?: string | null;
    currency?: string;
    monthlyPrice: string | number;
    annualPrice?: string | number;
    annualPriceOverride?: boolean;
    overrideReason?: string;
    isQuoteOnly?: boolean;
    isPublic?: boolean;
    isActive?: boolean;
    sortOrder?: number;
    allowances?: unknown;
    features?: unknown;
    actor: { userId: number; username: string };
  }
): Promise<SubscriptionPlan> {
  const slug = String(params.slug || '').trim().toLowerCase();
  if (!/^[a-z][a-z0-9_]{1,39}$/.test(slug)) {
    throw new AccountingError(
      400,
      'slug must start with a letter and contain 2-40 lowercase letters, digits, or underscores.',
      'INVALID_PLAN_SLUG'
    );
  }
  const displayName = String(params.displayName || '').trim();
  if (displayName.length < 2 || displayName.length > 120) {
    throw new AccountingError(400, 'displayName must be 2-120 characters.', 'INVALID_PLAN_NAME');
  }
  const name = String(params.name || displayName).trim();
  const currency = String(params.currency || 'MWK').trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) {
    throw new AccountingError(400, 'currency must be a 3-letter ISO code.', 'INVALID_CURRENCY');
  }
  if (params.monthlyPrice === undefined || params.monthlyPrice === null || String(params.monthlyPrice).trim() === '') {
    throw new AccountingError(400, 'monthlyPrice must be explicitly provided (no default prices are invented).', 'INVALID_PLAN_PRICE');
  }
  const monthlyCents = parseMoneyCents(params.monthlyPrice);
  const annualCents =
    params.annualPrice !== undefined && params.annualPrice !== null && String(params.annualPrice).trim() !== ''
      ? parseMoneyCents(params.annualPrice)
      : monthlyCents * 10n;
  if (monthlyCents < 0n || annualCents < 0n) {
    throw new AccountingError(400, 'Plan prices cannot be negative.', 'INVALID_PLAN_PRICE');
  }
  const annualPriceOverride = params.annualPriceOverride === true;
  const overrideReason = String(params.overrideReason || '').trim();
  if (monthlyCents > 0n && annualCents !== monthlyCents * 10n) {
    if (!annualPriceOverride || overrideReason.length < 3) {
      throw new AccountingError(
        400,
        `Annual price must equal 10x monthly price (${formatMoneyCents(monthlyCents * 10n)}) unless annualPriceOverride=true with an overrideReason is supplied.`,
        'ANNUAL_PRICING_RULE_VIOLATION'
      );
    }
  }
  const validated = await validatePlanAllowancesAndFeatures(tx, {
    allowances: params.allowances ?? {},
    features: params.features ?? {},
  });
  const allowances = validated.allowances ?? {};
  const features = validated.features ?? {};
  const maxUsers = allowances.maxUsers !== undefined && allowances.maxUsers !== null ? allowances.maxUsers : 5;
  const monthlyPrice = formatMoneyCents(monthlyCents);
  const annualPrice = formatMoneyCents(annualCents);
  const legacyPrice = monthlyCents <= MAX_LEGACY_PRICE_CENTS ? monthlyPrice : '0.00';
  const sortOrder = Number.isInteger(params.sortOrder) ? Number(params.sortOrder) : 0;

  const dup = await getPlanBySlug(tx, slug);
  if (dup) {
    throw new AccountingError(409, `A plan with slug '${slug}' already exists.`, 'PLAN_SLUG_EXISTS');
  }

  const r = await tx.query<any>(
    `INSERT INTO subscription_plans
       (name, slug, display_name, description, currency, price, monthly_price, annual_price,
        max_users, is_quote_only, is_public, is_active, sort_order, allowances, features)
     VALUES
       ($1, $2, $3, $4, $5, $6::NUMERIC(12,2), $7::NUMERIC(14,2), $8::NUMERIC(14,2),
        $9, $10, $11, $12, $13, $14::jsonb, $15::jsonb)
     RETURNING *`,
    [
      name,
      slug,
      displayName,
      params.description ?? null,
      currency,
      legacyPrice,
      monthlyPrice,
      annualPrice,
      maxUsers,
      params.isQuoteOnly === true,
      params.isPublic !== false,
      params.isActive !== false,
      sortOrder,
      JSON.stringify(allowances),
      JSON.stringify(features),
    ]
  );
  const created = mapPlan(r.rows[0]);
  await recordPriceVersion(tx, {
    itemType: 'plan',
    itemKey: created.slug,
    planId: created.id,
    planDisplayName: created.displayName,
    billingCycle: 'monthly',
    unitPrice: created.monthlyPrice,
    currency: created.currency,
    annualPriceOverride,
    reason: 'Initial plan monthly price',
    actor: params.actor,
  });
  await recordPriceVersion(tx, {
    itemType: 'plan',
    itemKey: created.slug,
    planId: created.id,
    planDisplayName: created.displayName,
    billingCycle: 'annual',
    unitPrice: created.annualPrice,
    currency: created.currency,
    annualPriceOverride,
    reason: 'Initial plan annual price',
    actor: params.actor,
  });
  await writeSubscriptionAuditEvent(tx, {
    companyId: null,
    actorUserId: params.actor.userId,
    actorUsername: params.actor.username,
    actorScope: 'platform_admin',
    eventType: 'PLAN_CREATED',
    entityType: 'subscription_plans',
    entityId: created.id,
    newState: {
      planId: created.id,
      slug: created.slug,
      displayName: created.displayName,
      currency: created.currency,
      monthlyPrice: created.monthlyPrice,
      annualPrice: created.annualPrice,
      isQuoteOnly: created.isQuoteOnly,
      isPublic: created.isPublic,
      isActive: created.isActive,
      sortOrder: created.sortOrder,
      allowances: created.allowances,
      featuresCount: Object.values(created.features).filter(Boolean).length,
      pricingStatus: created.pricingStatus,
      isFreePlan: created.isFreePlan,
      annualPriceOverride,
    },
    reason: annualPriceOverride ? overrideReason : null,
  });
  return created;
}

export async function updateSubscriptionPlan(
  tx: Queryable,
  params: {
    planId: number;
    displayName?: string;
    description?: string | null;
    currency?: string;
    monthlyPrice?: string | number;
    annualPrice?: string | number;
    annualPriceOverride?: boolean;
    overrideReason?: string;
    isQuoteOnly?: boolean;
    isPublic?: boolean;
    sortOrder?: number;
    allowances?: unknown;
    features?: unknown;
    applyToExistingSubscribers?: boolean;
    reason?: string;
    effectiveFrom?: string | null;
    notifyTenants?: boolean;
    defaultGrandfatherRule?: PriceGrandfatherRule;
    actor: { userId: number; username: string };
  }
): Promise<{
  plan: SubscriptionPlan;
  activeSubscriberCount: number;
  appliedToExistingSubscribers: boolean;
  priceVersions?: PriceVersionRecord[];
  scheduledChanges?: PriceVersionRecord[];
  notificationsQueued?: number;
}> {
  const prevRes = await tx.query<any>(
    `SELECT * FROM subscription_plans WHERE id = $1 FOR UPDATE`,
    [params.planId]
  );
  if (prevRes.rows.length === 0) {
    throw new AccountingError(404, 'Plan not found', 'PLAN_NOT_FOUND');
  }
  const prev = mapPlan(prevRes.rows[0]);

  const rawMonthly = params.monthlyPrice !== undefined ? params.monthlyPrice : prev.monthlyPrice;
  const rawAnnual = params.annualPrice !== undefined ? params.annualPrice : prev.annualPrice;
  const monthlyCents = parseMoneyCents(rawMonthly);
  const annualCents = parseMoneyCents(rawAnnual);
  if (monthlyCents < 0n || annualCents < 0n) {
    throw new AccountingError(400, 'Plan prices cannot be negative', 'INVALID_PLAN_PRICE');
  }
  const annualPriceOverride = params.annualPriceOverride === true;
  const overrideReason = String(params.overrideReason || '').trim();
  if (monthlyCents > 0n && annualCents !== monthlyCents * 10n) {
    if (!annualPriceOverride || overrideReason.length < 3) {
      throw new AccountingError(
        400,
        `Annual price must equal 10x monthly price (${formatMoneyCents(monthlyCents * 10n)}) unless annualPriceOverride=true with an overrideReason is supplied.`,
        'ANNUAL_PRICING_RULE_VIOLATION'
      );
    }
  }

  const validated = await validatePlanAllowancesAndFeatures(tx, {
    allowances: params.allowances,
    features: params.features,
  });
  const nextAllowances = validated.allowances ?? prev.allowances;
  const nextFeatures = validated.features ?? prev.features;
  const nextCurrency =
    params.currency !== undefined ? String(params.currency).trim().toUpperCase() : prev.currency;
  if (!/^[A-Z]{3}$/.test(nextCurrency)) {
    throw new AccountingError(400, 'currency must be a 3-letter ISO code.', 'INVALID_CURRENCY');
  }

  // Because subscriptions.plan_id live-joins subscription_plans (no plan_versions table yet),
  // refuse silent entitlement/allowance/currency changes when active subscribers exist.
  const entitlementsChanged =
    params.features !== undefined &&
    JSON.stringify(Object.entries(nextFeatures).sort()) !==
      JSON.stringify(Object.entries(prev.features).sort());
  const allowancesChanged =
    params.allowances !== undefined &&
    JSON.stringify(Object.entries(nextAllowances).sort()) !==
      JSON.stringify(Object.entries(prev.allowances).sort());
  const currencyChanged = nextCurrency !== prev.currency;

  const activeSubscriberCount = await countActiveSubscribersForPlan(tx, params.planId);
  const affectsExisting = entitlementsChanged || allowancesChanged || currencyChanged;
  let explicitReason: string | null = annualPriceOverride ? overrideReason : null;

  if (affectsExisting && activeSubscriberCount > 0) {
    if (params.applyToExistingSubscribers !== true) {
      throw new AccountingError(
        409,
        `Editing features, allowances, or currency on plan '${prev.slug}' would immediately affect ${activeSubscriberCount} existing subscriber(s) because plan versioning is not enabled. Pass applyToExistingSubscribers=true with a reason to proceed intentionally.`,
        'PLAN_HAS_ACTIVE_SUBSCRIBERS'
      );
    }
    explicitReason = requireAdminReason(params.reason ?? params.overrideReason, 'reason');
  } else if (params.reason) {
    explicitReason = requireAdminReason(params.reason, 'reason');
  }

  const nextDisplayName =
    params.displayName !== undefined ? String(params.displayName).trim() : prev.displayName;
  if (nextDisplayName.length < 2 || nextDisplayName.length > 120) {
    throw new AccountingError(400, 'displayName must be 2-120 characters.', 'INVALID_PLAN_NAME');
  }
  const nextDescription =
    params.description !== undefined ? (params.description ? String(params.description).trim() : null) : prev.description;
  const nextIsQuoteOnly = params.isQuoteOnly !== undefined ? Boolean(params.isQuoteOnly) : prev.isQuoteOnly;
  // Prevent disabling quote-only mode unless explicit non-zero prices and a recorded reason are supplied.
  if (prev.isQuoteOnly && !nextIsQuoteOnly) {
    if (monthlyCents <= 0n || annualCents <= 0n) {
      throw new AccountingError(
        409,
        `Plan '${prev.displayName}' cannot leave quotation-only mode without explicit positive monthly and annual prices.`,
        'QUOTE_ONLY_REQUIRES_EXPLICIT_PRICE'
      );
    }
    explicitReason = requireAdminReason(params.reason ?? params.overrideReason, 'reason');
  }
  const nextIsPublic = params.isPublic !== undefined ? Boolean(params.isPublic) : prev.isPublic;
  const nextSortOrder =
    params.sortOrder !== undefined && Number.isInteger(params.sortOrder)
      ? Number(params.sortOrder)
      : prev.sortOrder;
  const maxUsers =
    nextAllowances.maxUsers !== undefined && nextAllowances.maxUsers !== null
      ? Number(nextAllowances.maxUsers)
      : prev.maxUsers;
  const monthlyPrice = formatMoneyCents(monthlyCents);
  const annualPrice = formatMoneyCents(annualCents);
  const now = new Date();
  await syncEffectivePriceVersions(tx, now);

  const prevMonthlyCents = parseMoneyCents(prev.monthlyPrice);
  const prevAnnualCents = parseMoneyCents(prev.annualPrice);
  const monthlyChangeKind = classifyPriceChange(prevMonthlyCents, monthlyCents);
  const annualChangeKind = classifyPriceChange(prevAnnualCents, annualCents);
  const hasPriceIncrease = monthlyChangeKind === 'increase' || annualChangeKind === 'increase';
  const hasMonthlyChange = monthlyChangeKind !== 'unchanged';
  const hasAnnualChange = annualChangeKind !== 'unchanged';

  let parsedEffectiveFrom: Date | null = null;
  if (params.effectiveFrom !== undefined && params.effectiveFrom !== null && String(params.effectiveFrom).trim() !== '') {
    parsedEffectiveFrom = new Date(String(params.effectiveFrom));
    if (Number.isNaN(parsedEffectiveFrom.getTime())) {
      throw new AccountingError(400, 'effectiveFrom must be a valid ISO date or timestamp.', 'INVALID_EFFECTIVE_DATE');
    }
  }

  // Validate 30-day minimum notice before creating ANY version or mutating the plan row.
  if (hasPriceIncrease) {
    if (!parsedEffectiveFrom) {
      const earliest = new Date(now.getTime() + PRICE_INCREASE_MIN_NOTICE_DAYS * 24 * 60 * 60 * 1000).toISOString();
      throw new AccountingError(
        400,
        `Price increases require at least ${PRICE_INCREASE_MIN_NOTICE_DAYS} days advance notice. Supply effectiveFrom on or after ${earliest.slice(0, 10)}.`,
        'PRICE_NOTICE_PERIOD_REQUIRED'
      );
    }
    assertNoticePeriodForIncrease(parsedEffectiveFrom, now, PRICE_INCREASE_MIN_NOTICE_DAYS);
  }

  // Only update cached monthly/annual price columns immediately when the change is immediate
  // (initial setup from 0.00, decrease, or effectiveFrom <= now). Scheduled future increases
  // leave subscription_plans showing the active price until effective_from arrives.
  const applyMonthlyNow =
    !hasMonthlyChange ||
    (monthlyChangeKind !== 'increase' && (!parsedEffectiveFrom || parsedEffectiveFrom.getTime() <= now.getTime()));
  const applyAnnualNow =
    !hasAnnualChange ||
    (annualChangeKind !== 'increase' && (!parsedEffectiveFrom || parsedEffectiveFrom.getTime() <= now.getTime()));

  const cachedMonthlyPrice = applyMonthlyNow ? monthlyPrice : prev.monthlyPrice;
  const cachedAnnualPrice = applyAnnualNow ? annualPrice : prev.annualPrice;
  const cachedMonthlyCents = parseMoneyCents(cachedMonthlyPrice);
  const legacyPrice =
    cachedMonthlyCents <= MAX_LEGACY_PRICE_CENTS
      ? cachedMonthlyPrice
      : formatMoneyCents(parseMoneyCents(prevRes.rows[0].price));

  const r = await tx.query<any>(
    `UPDATE subscription_plans
        SET display_name = $2,
            description = $3,
            currency = $4,
            monthly_price = $5::NUMERIC(14,2),
            annual_price = $6::NUMERIC(14,2),
            price = $7::NUMERIC(12,2),
            max_users = $8,
            is_quote_only = $9,
            is_public = $10,
            sort_order = $11,
            allowances = $12::jsonb,
            features = $13::jsonb
      WHERE id = $1
      RETURNING *`,
    [
      params.planId,
      nextDisplayName,
      nextDescription,
      nextCurrency,
      cachedMonthlyPrice,
      cachedAnnualPrice,
      legacyPrice,
      maxUsers,
      nextIsQuoteOnly,
      nextIsPublic,
      nextSortOrder,
      JSON.stringify(nextAllowances),
      JSON.stringify(nextFeatures),
    ]
  );
  const updated = mapPlan(r.rows[0]);

  const recordedVersions: PriceVersionRecord[] = [];
  const scheduledChanges: PriceVersionRecord[] = [];
  let notificationsQueued = 0;

  if (hasMonthlyChange) {
    const mv = await recordPriceVersion(tx, {
      itemType: 'plan',
      itemKey: updated.slug,
      planId: updated.id,
      planDisplayName: updated.displayName,
      billingCycle: 'monthly',
      unitPrice: monthlyPrice,
      currency: updated.currency,
      effectiveFrom: monthlyChangeKind === 'increase' ? parsedEffectiveFrom : parsedEffectiveFrom ?? now,
      notifyTenants: params.notifyTenants,
      defaultGrandfatherRule: params.defaultGrandfatherRule,
      annualPriceOverride,
      reason: explicitReason ?? params.reason ?? null,
      actor: params.actor,
      now,
    });
    recordedVersions.push(mv.version);
    if (!mv.appliedImmediately) scheduledChanges.push(mv.version);
    notificationsQueued += mv.notificationsQueued;
  }

  if (hasAnnualChange) {
    const av = await recordPriceVersion(tx, {
      itemType: 'plan',
      itemKey: updated.slug,
      planId: updated.id,
      planDisplayName: updated.displayName,
      billingCycle: 'annual',
      unitPrice: annualPrice,
      currency: updated.currency,
      effectiveFrom: annualChangeKind === 'increase' ? parsedEffectiveFrom : parsedEffectiveFrom ?? now,
      notifyTenants: params.notifyTenants,
      defaultGrandfatherRule: params.defaultGrandfatherRule,
      annualPriceOverride,
      reason: explicitReason ?? params.reason ?? null,
      actor: params.actor,
      now,
    });
    recordedVersions.push(av.version);
    if (!av.appliedImmediately) scheduledChanges.push(av.version);
    notificationsQueued += av.notificationsQueued;
  }

  await writeSubscriptionAuditEvent(tx, {
    companyId: null,
    actorUserId: params.actor.userId,
    actorUsername: params.actor.username,
    actorScope: 'platform_admin',
    eventType: 'PLAN_UPDATED',
    entityType: 'subscription_plans',
    entityId: params.planId,
    previousState: {
      planId: params.planId,
      planSlug: prev.slug,
      displayName: prev.displayName,
      currency: prev.currency,
      monthlyPrice: prev.monthlyPrice,
      annualPrice: prev.annualPrice,
      isQuoteOnly: prev.isQuoteOnly,
      isPublic: prev.isPublic,
      sortOrder: prev.sortOrder,
      allowances: prev.allowances,
      features: prev.features,
      pricingStatus: prev.pricingStatus,
    },
    newState: {
      planId: params.planId,
      planSlug: updated.slug,
      displayName: updated.displayName,
      currency: updated.currency,
      monthlyPrice: updated.monthlyPrice,
      annualPrice: updated.annualPrice,
      scheduledMonthlyPrice: !applyMonthlyNow ? monthlyPrice : null,
      scheduledAnnualPrice: !applyAnnualNow ? annualPrice : null,
      effectiveFrom: parsedEffectiveFrom ? parsedEffectiveFrom.toISOString() : null,
      notificationsQueued,
      isQuoteOnly: updated.isQuoteOnly,
      isPublic: updated.isPublic,
      sortOrder: updated.sortOrder,
      allowances: updated.allowances,
      features: updated.features,
      pricingStatus: updated.pricingStatus,
      isFreePlan: updated.isFreePlan,
      annualPriceOverride,
      activeSubscriberCount,
      appliedToExistingSubscribers: affectsExisting && activeSubscriberCount > 0,
    },
    reason: explicitReason,
  });

  return {
    plan: updated,
    activeSubscriberCount,
    appliedToExistingSubscribers: affectsExisting && activeSubscriberCount > 0,
    priceVersions: recordedVersions,
    scheduledChanges,
    notificationsQueued,
  };
}

export async function setSubscriptionPlanActive(
  tx: Queryable,
  params: {
    planId: number;
    isActive: boolean;
    reason: string;
    actor: { userId: number; username: string };
  }
): Promise<{ plan: SubscriptionPlan; activeSubscriberCount: number }> {
  const reason = requireAdminReason(params.reason);
  const prevRes = await tx.query<any>(
    `SELECT * FROM subscription_plans WHERE id = $1 FOR UPDATE`,
    [params.planId]
  );
  if (prevRes.rows.length === 0) {
    throw new AccountingError(404, 'Plan not found', 'PLAN_NOT_FOUND');
  }
  const prev = mapPlan(prevRes.rows[0]);
  const activeSubscriberCount = await countActiveSubscribersForPlan(tx, params.planId);

  const r = await tx.query<any>(
    `UPDATE subscription_plans SET is_active = $2 WHERE id = $1 RETURNING *`,
    [params.planId, params.isActive]
  );
  const updated = mapPlan(r.rows[0]);

  await writeSubscriptionAuditEvent(tx, {
    companyId: null,
    actorUserId: params.actor.userId,
    actorUsername: params.actor.username,
    actorScope: 'platform_admin',
    eventType: params.isActive ? 'PLAN_ACTIVATED' : 'PLAN_DEACTIVATED',
    entityType: 'subscription_plans',
    entityId: params.planId,
    previousState: { planId: params.planId, slug: prev.slug, isActive: prev.isActive },
    newState: {
      planId: params.planId,
      slug: updated.slug,
      isActive: updated.isActive,
      activeSubscriberCount,
    },
    reason,
  });
  return { plan: updated, activeSubscriberCount };
}

async function ensureCompanyExists(tx: Queryable, companyId: number) {
  const res = await tx.query<{ id: number; name: string; account_classification: string }>(
    `SELECT id, name, account_classification FROM companies WHERE id = $1 LIMIT 1`,
    [companyId]
  );
  if (res.rows.length === 0) {
    throw new AccountingError(404, 'Company not found', 'COMPANY_NOT_FOUND');
  }
  return res.rows[0];
}

function assertQuoteOnlyAuthorized(plan: SubscriptionPlan, allowQuoteOnly?: boolean) {
  if (plan.isQuoteOnly && allowQuoteOnly !== true) {
    throw new AccountingError(
      409,
      `Plan '${plan.displayName}' is quote-only. Pass allowQuoteOnly=true with an administrative reason to authorize assignment.`,
      'QUOTE_ONLY_PLAN'
    );
  }
}

export async function platformActivateSubscription(
  tx: Queryable,
  params: {
    companyId: number;
    planSlug: string;
    billingCycle: BillingCycle;
    allowQuoteOnly?: boolean;
    reason: string;
    actor: { userId: number; username: string };
    now?: Date;
  }
): Promise<CompanySubscriptionRecord> {
  const reason = requireAdminReason(params.reason);
  const now = params.now ?? new Date();
  await ensureCompanyExists(tx, params.companyId);

  const plan = await getPlanBySlug(tx, params.planSlug);
  assertPlanTransitionEligibility({
    action: 'payment_activation',
    targetPlan: plan,
    isPlatformAdmin: true,
  });
  assertQuoteOnlyAuthorized(plan!, params.allowQuoteOnly);

  const curRes = await tx.query<any>(
    `SELECT * FROM subscriptions WHERE company_id = $1 FOR UPDATE`,
    [params.companyId]
  );

  if (curRes.rows.length === 0) {
    const periodEnd = addCalendarMonths(now, params.billingCycle === 'annual' ? 12 : 1);
    const graceEnd = addDays(periodEnd, GRACE_PERIOD_DAYS);
    const ins = await tx.query<{ id: number }>(
      `INSERT INTO subscriptions (
         company_id, plan_id, status, billing_cycle,
         current_period_start, current_period_end, grace_ends_at,
         started_at, ends_at, last_activation_source
       ) VALUES ($1, $2, 'active', $3, $4, $5, $6, $4, $5, 'platform_admin')
       RETURNING id`,
      [
        params.companyId,
        plan!.id,
        params.billingCycle,
        now.toISOString(),
        periodEnd.toISOString(),
        graceEnd.toISOString(),
      ]
    );
    await writeSubscriptionAuditEvent(tx, {
      companyId: params.companyId,
      actorUserId: params.actor.userId,
      actorUsername: params.actor.username,
      actorScope: 'platform_admin',
      eventType: 'PLATFORM_SUBSCRIPTION_ACTIVATED',
      entityType: 'subscriptions',
      entityId: Number(ins.rows[0].id),
      previousState: { status: 'missing' },
      newState: {
        status: 'active',
        planId: plan!.id,
        planSlug: plan!.slug,
        billingCycle: params.billingCycle,
        periodStart: now.toISOString(),
        periodEnd: periodEnd.toISOString(),
        activationSource: 'platform_admin',
        allowQuoteOnly: params.allowQuoteOnly === true,
      },
      reason,
    });
    await enqueueSubscriptionNotification(tx, {
      companyId: params.companyId,
      subscriptionId: Number(ins.rows[0].id),
      eventType: 'subscription_activated',
      eventRef: `SUB-${ins.rows[0].id}`,
      eventIdempotencyKey: `sub:${ins.rows[0].id}:platform_activated:${now.toISOString()}`,
      data: {
        planName: plan!.displayName || plan!.name,
        billingCycle: params.billingCycle,
        periodStart: now.toISOString(),
        periodEnd: periodEnd.toISOString(),
        activationSource: 'platform_admin',
      },
    });
    return (await getCompanySubscription(tx, params.companyId))!;
  }

  const cur = curRes.rows[0];
  const effective = deriveEffectiveStatusFromRow(cur, now);
  if (effective.status === 'suspended') {
    throw new AccountingError(
      409,
      'Suspended subscriptions must be reactivated explicitly before activation.',
      'SUBSCRIPTION_SUSPENDED'
    );
  }
  if (effective.status === 'active') {
    throw new AccountingError(
      409,
      'Subscription is already active. Use renew or assign-plan instead.',
      'ALREADY_ACTIVE'
    );
  }

  const updated = await activateOrRenewSubscription(tx, {
    companyId: params.companyId,
    planId: plan!.id,
    billingCycle: params.billingCycle,
    invoiceType: 'new',
    activationSource: 'platform_admin',
    reason,
    actor: { userId: params.actor.userId, username: params.actor.username, scope: 'platform_admin' },
    now,
  });

  await writeSubscriptionAuditEvent(tx, {
    companyId: params.companyId,
    actorUserId: params.actor.userId,
    actorUsername: params.actor.username,
    actorScope: 'platform_admin',
    eventType: 'PLATFORM_SUBSCRIPTION_ACTIVATED',
    entityType: 'subscriptions',
    entityId: updated.id,
    previousState: {
      status: effective.status,
      storedStatus: cur.status,
      planId: Number(cur.plan_id),
      billingCycle: cur.billing_cycle,
    },
    newState: {
      status: updated.status,
      planId: updated.planId,
      planSlug: updated.planSlug,
      billingCycle: updated.billingCycle,
      periodEnd: updated.currentPeriodEnd,
      activationSource: 'platform_admin',
      allowQuoteOnly: params.allowQuoteOnly === true,
    },
    reason,
  });
  await enqueueSubscriptionNotification(tx, {
    companyId: params.companyId,
    subscriptionId: updated.id,
    eventType: 'subscription_activated',
    eventRef: `SUB-${updated.id}`,
    eventIdempotencyKey: `sub:${updated.id}:platform_activated:${now.toISOString()}`,
    data: {
      planName: updated.planDisplayName || updated.planSlug,
      billingCycle: updated.billingCycle,
      periodStart: updated.currentPeriodStart,
      periodEnd: updated.currentPeriodEnd,
      activationSource: 'platform_admin',
    },
  });
  return updated;
}

export async function platformRenewSubscription(
  tx: Queryable,
  params: {
    companyId: number;
    billingCycle?: BillingCycle;
    planSlug?: string;
    allowQuoteOnly?: boolean;
    reason: string;
    actor: { userId: number; username: string };
    now?: Date;
  }
): Promise<CompanySubscriptionRecord> {
  const reason = requireAdminReason(params.reason);
  const now = params.now ?? new Date();
  await ensureCompanyExists(tx, params.companyId);

  const curRes = await tx.query<any>(
    `SELECT * FROM subscriptions WHERE company_id = $1 FOR UPDATE`,
    [params.companyId]
  );
  if (curRes.rows.length === 0) {
    throw new AccountingError(404, 'Subscription not found', 'SUBSCRIPTION_NOT_FOUND');
  }
  const cur = curRes.rows[0];
  const effective = deriveEffectiveStatusFromRow(cur, now);
  if (effective.status === 'suspended') {
    throw new AccountingError(
      409,
      'Suspended subscriptions cannot be renewed; reactivate explicitly first.',
      'SUBSCRIPTION_SUSPENDED'
    );
  }
  if (effective.status === 'cancelled') {
    throw new AccountingError(
      409,
      'Cancelled subscriptions cannot be renewed directly; use activate or reactivate.',
      'SUBSCRIPTION_CANCELLED'
    );
  }
  if (effective.status === 'trial') {
    throw new AccountingError(
      409,
      'Trial subscriptions cannot be renewed; use activate to convert the trial to an active subscription.',
      'TRIAL_USE_ACTIVATE'
    );
  }

  const targetPlan = params.planSlug
    ? await getPlanBySlug(tx, params.planSlug)
    : await getPlanById(tx, Number(cur.plan_id));
  assertPlanTransitionEligibility({
    action: 'payment_activation',
    targetPlan,
    isPlatformAdmin: true,
  });
  assertQuoteOnlyAuthorized(targetPlan!, params.allowQuoteOnly);

  const billingCycle = (params.billingCycle || cur.billing_cycle || 'monthly') as BillingCycle;
  const updated = await activateOrRenewSubscription(tx, {
    companyId: params.companyId,
    planId: targetPlan!.id,
    billingCycle,
    invoiceType: 'renewal',
    activationSource: 'platform_admin',
    reason,
    actor: { userId: params.actor.userId, username: params.actor.username, scope: 'platform_admin' },
    now,
  });

  await writeSubscriptionAuditEvent(tx, {
    companyId: params.companyId,
    actorUserId: params.actor.userId,
    actorUsername: params.actor.username,
    actorScope: 'platform_admin',
    eventType: 'PLATFORM_SUBSCRIPTION_RENEWED',
    entityType: 'subscriptions',
    entityId: updated.id,
    previousState: {
      status: effective.status,
      storedStatus: cur.status,
      planId: Number(cur.plan_id),
      billingCycle: cur.billing_cycle,
      currentPeriodEnd: toIsoOrNull(cur.current_period_end),
    },
    newState: {
      status: updated.status,
      planId: updated.planId,
      planSlug: updated.planSlug,
      billingCycle: updated.billingCycle,
      currentPeriodEnd: updated.currentPeriodEnd,
      activationSource: 'platform_admin',
    },
    reason,
  });
  if (effective.status === 'grace' || effective.status === 'read_only') {
    await enqueueSubscriptionNotification(tx, {
      companyId: params.companyId,
      subscriptionId: updated.id,
      eventType: 'subscription_reactivated',
      eventRef: `SUB-${updated.id}`,
      eventIdempotencyKey: `sub:${updated.id}:platform_renew_reactivated:${now.toISOString()}`,
      data: {
        planName: updated.planDisplayName || updated.planSlug,
        billingCycle: updated.billingCycle,
        periodEnd: updated.currentPeriodEnd,
        activationSource: 'platform_admin',
      },
    });
  }
  if (Number(targetPlan!.id) !== Number(cur.plan_id)) {
    const prevPlan = await getPlanById(tx, Number(cur.plan_id));
    if (prevPlan && targetPlan!.sortOrder > prevPlan.sortOrder) {
      await enqueueSubscriptionNotification(tx, {
        companyId: params.companyId,
        subscriptionId: updated.id,
        eventType: 'subscription_plan_upgraded',
        eventRef: `SUB-${updated.id}`,
        eventIdempotencyKey: `sub:${updated.id}:platform_renew_upgraded:${now.toISOString()}`,
        data: {
          planName: targetPlan!.displayName || targetPlan!.name,
          previousPlanName: prevPlan.displayName || prevPlan.name,
          billingCycle: updated.billingCycle,
          periodEnd: updated.currentPeriodEnd,
          activationSource: 'platform_admin',
        },
      });
    }
  }
  return updated;
}

export async function platformSuspendSubscription(
  tx: Queryable,
  params: {
    companyId: number;
    reason: string;
    actor: { userId: number; username: string };
    now?: Date;
  }
): Promise<CompanySubscriptionRecord> {
  const reason = requireAdminReason(params.reason);
  const now = params.now ?? new Date();
  await ensureCompanyExists(tx, params.companyId);

  const curRes = await tx.query<any>(
    `SELECT * FROM subscriptions WHERE company_id = $1 FOR UPDATE`,
    [params.companyId]
  );
  if (curRes.rows.length === 0) {
    throw new AccountingError(404, 'Subscription not found', 'SUBSCRIPTION_NOT_FOUND');
  }
  const cur = curRes.rows[0];
  const effective = deriveEffectiveStatusFromRow(cur, now);
  if (effective.status === 'suspended') {
    throw new AccountingError(409, 'Subscription is already suspended.', 'ALREADY_SUSPENDED');
  }
  if (effective.status === 'cancelled') {
    throw new AccountingError(409, 'Cancelled subscriptions cannot be suspended.', 'SUBSCRIPTION_CANCELLED');
  }

  await tx.query(
    `UPDATE subscriptions
        SET status = 'suspended',
            suspended_at = NOW(),
            suspended_reason = $2,
            pending_plan_id = NULL,
            pending_billing_cycle = NULL,
            pending_change_effective_at = NULL
      WHERE id = $1`,
    [cur.id, reason]
  );

  await writeSubscriptionAuditEvent(tx, {
    companyId: params.companyId,
    actorUserId: params.actor.userId,
    actorUsername: params.actor.username,
    actorScope: 'platform_admin',
    eventType: 'PLATFORM_SUBSCRIPTION_SUSPENDED',
    entityType: 'subscriptions',
    entityId: Number(cur.id),
    previousState: {
      status: effective.status,
      storedStatus: cur.status,
      planId: Number(cur.plan_id),
      pendingPlanId: cur.pending_plan_id ? Number(cur.pending_plan_id) : null,
    },
    newState: { status: 'suspended', suspendedReason: reason, pendingPlanId: null },
    reason,
  });

  await enqueueSubscriptionNotification(tx, {
    companyId: params.companyId,
    subscriptionId: Number(cur.id),
    eventType: 'subscription_suspended',
    eventRef: `SUB-${cur.id}`,
    eventIdempotencyKey: `sub:${cur.id}:suspended:${now.toISOString()}`,
    data: {
      planName: null,
      billingCycle: cur.billing_cycle || null,
    },
  });
  return (await getCompanySubscription(tx, params.companyId))!;
}

export async function platformReactivateSubscription(
  tx: Queryable,
  params: {
    companyId: number;
    planSlug?: string;
    billingCycle?: BillingCycle;
    allowQuoteOnly?: boolean;
    reason: string;
    actor: { userId: number; username: string };
    now?: Date;
  }
): Promise<CompanySubscriptionRecord> {
  const reason = requireAdminReason(params.reason);
  const now = params.now ?? new Date();
  await ensureCompanyExists(tx, params.companyId);

  const curRes = await tx.query<any>(
    `SELECT * FROM subscriptions WHERE company_id = $1 FOR UPDATE`,
    [params.companyId]
  );
  if (curRes.rows.length === 0) {
    throw new AccountingError(404, 'Subscription not found', 'SUBSCRIPTION_NOT_FOUND');
  }
  const cur = curRes.rows[0];
  const effective = deriveEffectiveStatusFromRow(cur, now);
  if (!['suspended', 'cancelled', 'read_only'].includes(effective.status)) {
    throw new AccountingError(
      409,
      `Cannot reactivate a subscription from status '${effective.status}'.`,
      'INVALID_STATUS_TRANSITION'
    );
  }

  const targetPlan = params.planSlug
    ? await getPlanBySlug(tx, params.planSlug)
    : await getPlanById(tx, Number(cur.plan_id));
  assertPlanTransitionEligibility({
    action: 'payment_activation',
    targetPlan,
    isPlatformAdmin: true,
  });
  assertQuoteOnlyAuthorized(targetPlan!, params.allowQuoteOnly);

  const hasValidExistingPeriod =
    cur.current_period_end && new Date(cur.current_period_end).getTime() > now.getTime();
  const hasValidExistingTrial =
    !cur.current_period_end && cur.trial_ends_at && new Date(cur.trial_ends_at).getTime() > now.getTime();

  // Expired / cancelled / read_only subscriptions must NEVER silently regain paid access
  // without an explicit new billingCycle grant.
  let nextStatus: SubscriptionStatus;
  let periodStartIso: string | null = toIsoOrNull(cur.current_period_start);
  let periodEndIso: string | null = toIsoOrNull(cur.current_period_end);
  let graceEndIso: string | null = toIsoOrNull(cur.grace_ends_at);
  let nextBillingCycle: BillingCycle = (params.billingCycle || cur.billing_cycle || 'monthly') as BillingCycle;
  let nextSource: ActivationSource | null = cur.last_activation_source ?? null;

  if (params.billingCycle) {
    const start = now;
    const end = addCalendarMonths(start, nextBillingCycle === 'annual' ? 12 : 1);
    const grace = addDays(end, GRACE_PERIOD_DAYS);
    nextStatus = 'active';
    periodStartIso = start.toISOString();
    periodEndIso = end.toISOString();
    graceEndIso = grace.toISOString();
    nextSource = 'platform_admin';
  } else if (cur.status === 'suspended' && hasValidExistingPeriod) {
    nextStatus = 'active';
  } else if (cur.status === 'suspended' && hasValidExistingTrial) {
    nextStatus = 'trial';
  } else {
    throw new AccountingError(
      409,
      'This subscription has no remaining active period. Supply billingCycle to explicitly grant a new period upon reactivation.',
      'PERIOD_EXPIRED_CYCLE_REQUIRED'
    );
  }

  await tx.query(
    `UPDATE subscriptions
        SET plan_id = $2,
            status = $3,
            billing_cycle = $4,
            current_period_start = $5,
            current_period_end = $6,
            grace_ends_at = $7,
            ends_at = COALESCE($6, ends_at),
            suspended_at = NULL,
            suspended_reason = NULL,
            cancel_at_period_end = FALSE,
            cancelled_at = NULL,
            last_activation_source = $8
      WHERE id = $1`,
    [
      cur.id,
      targetPlan!.id,
      nextStatus,
      nextBillingCycle,
      periodStartIso,
      periodEndIso,
      graceEndIso,
      nextSource,
    ]
  );

  await writeSubscriptionAuditEvent(tx, {
    companyId: params.companyId,
    actorUserId: params.actor.userId,
    actorUsername: params.actor.username,
    actorScope: 'platform_admin',
    eventType: 'PLATFORM_SUBSCRIPTION_REACTIVATED',
    entityType: 'subscriptions',
    entityId: Number(cur.id),
    previousState: {
      status: effective.status,
      storedStatus: cur.status,
      planId: Number(cur.plan_id),
      suspendedReason: cur.suspended_reason ?? null,
    },
    newState: {
      status: nextStatus,
      planId: targetPlan!.id,
      planSlug: targetPlan!.slug,
      billingCycle: nextBillingCycle,
      currentPeriodEnd: periodEndIso,
      activationSource: nextSource,
      grantedNewPeriod: Boolean(params.billingCycle),
    },
    reason,
  });

  await enqueueSubscriptionNotification(tx, {
    companyId: params.companyId,
    subscriptionId: Number(cur.id),
    eventType: 'subscription_reactivated',
    eventRef: `SUB-${cur.id}`,
    eventIdempotencyKey: `sub:${cur.id}:reactivated:${now.toISOString()}`,
    data: {
      planName: targetPlan!.displayName || targetPlan!.name,
      billingCycle: nextBillingCycle,
      periodEnd: periodEndIso,
    },
  });
  return (await getCompanySubscription(tx, params.companyId))!;
}

export async function platformCancelSubscription(
  tx: Queryable,
  params: {
    companyId: number;
    immediate?: boolean;
    reason: string;
    actor: { userId: number; username: string };
    now?: Date;
  }
): Promise<CompanySubscriptionRecord> {
  const reason = requireAdminReason(params.reason);
  const now = params.now ?? new Date();
  await ensureCompanyExists(tx, params.companyId);

  const curRes = await tx.query<any>(
    `SELECT * FROM subscriptions WHERE company_id = $1 FOR UPDATE`,
    [params.companyId]
  );
  if (curRes.rows.length === 0) {
    throw new AccountingError(404, 'Subscription not found', 'SUBSCRIPTION_NOT_FOUND');
  }
  const cur = curRes.rows[0];
  const effective = deriveEffectiveStatusFromRow(cur, now);
  if (effective.status === 'cancelled') {
    throw new AccountingError(409, 'Subscription is already cancelled.', 'ALREADY_CANCELLED');
  }

  const immediate = params.immediate === true;
  if (immediate) {
    await tx.query(
      `UPDATE subscriptions
          SET status = 'cancelled',
              cancel_at_period_end = TRUE,
              cancelled_at = NOW(),
              pending_plan_id = NULL,
              pending_billing_cycle = NULL,
              pending_change_effective_at = NULL
        WHERE id = $1`,
      [cur.id]
    );
  } else {
    await tx.query(
      `UPDATE subscriptions
          SET cancel_at_period_end = TRUE,
              pending_plan_id = NULL,
              pending_billing_cycle = NULL,
              pending_change_effective_at = NULL
        WHERE id = $1`,
      [cur.id]
    );
  }

  await writeSubscriptionAuditEvent(tx, {
    companyId: params.companyId,
    actorUserId: params.actor.userId,
    actorUsername: params.actor.username,
    actorScope: 'platform_admin',
    eventType: immediate ? 'PLATFORM_SUBSCRIPTION_CANCELLED' : 'PLATFORM_CANCELLATION_SCHEDULED',
    entityType: 'subscriptions',
    entityId: Number(cur.id),
    previousState: {
      status: effective.status,
      storedStatus: cur.status,
      cancelAtPeriodEnd: Boolean(cur.cancel_at_period_end),
    },
    newState: {
      status: immediate ? 'cancelled' : effective.status,
      cancelAtPeriodEnd: true,
      immediate,
    },
    reason,
  });

  if (immediate) {
    await enqueueSubscriptionNotification(tx, {
      companyId: params.companyId,
      subscriptionId: Number(cur.id),
      eventType: 'subscription_cancelled',
      eventRef: `SUB-${cur.id}`,
      eventIdempotencyKey: `sub:${cur.id}:cancelled:${now.toISOString()}`,
      data: {
        billingCycle: cur.billing_cycle || null,
      },
    });
  }
  return (await getCompanySubscription(tx, params.companyId))!;
}

export async function platformAssignSubscriptionPlan(
  tx: Queryable,
  params: {
    companyId: number;
    planSlug: string;
    billingCycle?: BillingCycle;
    allowQuoteOnly?: boolean;
    reason: string;
    actor: { userId: number; username: string };
    now?: Date;
  }
): Promise<CompanySubscriptionRecord> {
  const reason = requireAdminReason(params.reason);
  const now = params.now ?? new Date();
  await ensureCompanyExists(tx, params.companyId);

  const curRes = await tx.query<any>(
    `SELECT * FROM subscriptions WHERE company_id = $1 FOR UPDATE`,
    [params.companyId]
  );
  if (curRes.rows.length === 0) {
    throw new AccountingError(404, 'Subscription not found', 'SUBSCRIPTION_NOT_FOUND');
  }
  const cur = curRes.rows[0];
  const effective = deriveEffectiveStatusFromRow(cur, now);
  if (effective.status === 'suspended') {
    throw new AccountingError(
      409,
      'Suspended subscriptions cannot change plans; reactivate first.',
      'SUBSCRIPTION_SUSPENDED'
    );
  }
  if (effective.status === 'cancelled') {
    throw new AccountingError(
      409,
      'Cancelled subscriptions cannot change plans; activate or reactivate first.',
      'SUBSCRIPTION_CANCELLED'
    );
  }

  const targetPlan = await getPlanBySlug(tx, params.planSlug);
  assertPlanTransitionEligibility({
    action: 'payment_activation',
    targetPlan,
    isPlatformAdmin: true,
  });
  assertQuoteOnlyAuthorized(targetPlan!, params.allowQuoteOnly);

  const nextCycle = (params.billingCycle || cur.billing_cycle || 'monthly') as BillingCycle;
  await tx.query(
    `UPDATE subscriptions
        SET plan_id = $2,
            billing_cycle = $3,
            trial_preview_plan_id = CASE WHEN $4::BOOLEAN THEN $2 ELSE trial_preview_plan_id END,
            pending_plan_id = NULL,
            pending_billing_cycle = NULL,
            pending_change_effective_at = NULL
      WHERE id = $1`,
    [cur.id, targetPlan!.id, nextCycle, effective.status === 'trial']
  );

  await writeSubscriptionAuditEvent(tx, {
    companyId: params.companyId,
    actorUserId: params.actor.userId,
    actorUsername: params.actor.username,
    actorScope: 'platform_admin',
    eventType: 'PLATFORM_PLAN_ASSIGNED',
    entityType: 'subscriptions',
    entityId: Number(cur.id),
    previousState: {
      status: effective.status,
      storedStatus: cur.status,
      planId: Number(cur.plan_id),
      billingCycle: cur.billing_cycle,
    },
    newState: {
      status: effective.status,
      planId: targetPlan!.id,
      planSlug: targetPlan!.slug,
      billingCycle: nextCycle,
      allowQuoteOnly: params.allowQuoteOnly === true,
    },
    reason,
  });

  if (Number(targetPlan!.id) !== Number(cur.plan_id)) {
    const prevPlan = await getPlanById(tx, Number(cur.plan_id));
    if (prevPlan && targetPlan!.sortOrder > prevPlan.sortOrder) {
      await enqueueSubscriptionNotification(tx, {
        companyId: params.companyId,
        subscriptionId: Number(cur.id),
        eventType: 'subscription_plan_upgraded',
        eventRef: `SUB-${cur.id}`,
        eventIdempotencyKey: `sub:${cur.id}:platform_assigned_upgrade:${targetPlan!.id}:${now.toISOString()}`,
        data: {
          planName: targetPlan!.displayName || targetPlan!.name,
          previousPlanName: prevPlan.displayName || prevPlan.name,
          billingCycle: nextCycle,
          periodEnd: toIsoOrNull(cur.current_period_end),
          activationSource: 'platform_admin',
        },
      });
    }
    const { flagAddonsAffectedByPlanChange } = await import('./subscriptionAddonService.ts');
    await flagAddonsAffectedByPlanChange(tx, {
      companyId: params.companyId,
      newPlanSlug: targetPlan!.slug,
      newPlanFeatures: (targetPlan!.features ?? {}) as Record<string, boolean>,
      actor: { userId: params.actor.userId, username: params.actor.username, scope: 'platform_admin' },
      now,
    });
  }
  return (await getCompanySubscription(tx, params.companyId))!;
}

export async function platformApplySubscriptionOverride(
  tx: Queryable,
  params: {
    companyId: number;
    extraSeats?: number;
    customAllowances?: unknown;
    overrideExpiresAt?: string | null;
    extendTrialDays?: number;
    clearOverride?: boolean;
    reason: string;
    actor: { userId: number; username: string };
    now?: Date;
  }
): Promise<CompanySubscriptionRecord> {
  const reason = requireAdminReason(params.reason);
  const now = params.now ?? new Date();
  await ensureCompanyExists(tx, params.companyId);

  const curRes = await tx.query<any>(
    `SELECT * FROM subscriptions WHERE company_id = $1 FOR UPDATE`,
    [params.companyId]
  );
  if (curRes.rows.length === 0) {
    throw new AccountingError(404, 'Subscription not found', 'SUBSCRIPTION_NOT_FOUND');
  }
  const cur = curRes.rows[0];

  if (params.clearOverride === true) {
    await tx.query(
      `UPDATE subscriptions
          SET extra_seats = 0,
              custom_allowances = '{}'::jsonb,
              admin_override_active = FALSE,
              admin_override_reason = NULL,
              admin_override_expires_at = NULL,
              admin_override_by = $2,
              admin_override_at = NOW()
        WHERE id = $1`,
      [cur.id, params.actor.userId]
    );
    await writeSubscriptionAuditEvent(tx, {
      companyId: params.companyId,
      actorUserId: params.actor.userId,
      actorUsername: params.actor.username,
      actorScope: 'platform_admin',
      eventType: 'PLATFORM_OVERRIDE_CLEARED',
      entityType: 'subscriptions',
      entityId: Number(cur.id),
      previousState: {
        extraSeats: Number(cur.extra_seats ?? 0),
        customAllowances: cur.custom_allowances ?? {},
        adminOverrideActive: Boolean(cur.admin_override_active),
      },
      newState: {
        extraSeats: 0,
        customAllowances: {},
        adminOverrideActive: false,
      },
      reason,
    });
    return (await getCompanySubscription(tx, params.companyId))!;
  }

  let nextExtraSeats = Number(cur.extra_seats ?? 0);
  if (params.extraSeats !== undefined) {
    if (!Number.isInteger(params.extraSeats) || params.extraSeats < 0 || params.extraSeats > 10000) {
      throw new AccountingError(400, 'extraSeats must be an integer between 0 and 10000.', 'INVALID_EXTRA_SEATS');
    }
    nextExtraSeats = params.extraSeats;
  }

  let nextCustomAllowances: PlanAllowances =
    cur.custom_allowances && typeof cur.custom_allowances === 'object'
      ? ({ ...cur.custom_allowances } as PlanAllowances)
      : {};
  if (params.customAllowances !== undefined) {
    const validated = await validatePlanAllowancesAndFeatures(tx, {
      allowances: params.customAllowances,
    });
    nextCustomAllowances = validated.allowances ?? {};
  }

  let nextExpiresAt: string | null = toIsoOrNull(cur.admin_override_expires_at);
  if (params.overrideExpiresAt !== undefined) {
    if (params.overrideExpiresAt === null || params.overrideExpiresAt === '') {
      nextExpiresAt = null;
    } else {
      const parsed = new Date(params.overrideExpiresAt);
      if (Number.isNaN(parsed.getTime()) || parsed.getTime() <= now.getTime()) {
        throw new AccountingError(
          400,
          'overrideExpiresAt must be a valid future ISO timestamp or null.',
          'INVALID_OVERRIDE_EXPIRY'
        );
      }
      nextExpiresAt = parsed.toISOString();
    }
  }

  let nextTrialEndsAt = toIsoOrNull(cur.trial_ends_at);
  let nextEndsAt = toIsoOrNull(cur.ends_at);
  let nextStatus = String(cur.status);
  let nextSource = cur.last_activation_source ?? null;

  if (params.extendTrialDays !== undefined) {
    if (!Number.isInteger(params.extendTrialDays) || params.extendTrialDays < 1 || params.extendTrialDays > 365) {
      throw new AccountingError(400, 'extendTrialDays must be an integer between 1 and 365.', 'INVALID_TRIAL_EXTENSION');
    }
    if (cur.status === 'suspended' || cur.status === 'cancelled') {
      throw new AccountingError(
        409,
        `Cannot extend trial while subscription is '${cur.status}'.`,
        'INVALID_STATUS_TRANSITION'
      );
    }
    if (cur.status !== 'trial' && !cur.trial_ends_at) {
      throw new AccountingError(409, 'Only trial subscriptions can receive a trial extension.', 'NOT_IN_TRIAL');
    }
    const base =
      cur.trial_ends_at && new Date(cur.trial_ends_at).getTime() > now.getTime()
        ? new Date(cur.trial_ends_at)
        : now;
    const extended = addDays(base, params.extendTrialDays);
    nextTrialEndsAt = extended.toISOString();
    nextEndsAt = extended.toISOString();
    nextStatus = 'trial';
    nextSource = 'platform_override';
  }

  await tx.query(
    `UPDATE subscriptions
        SET status = $2,
            trial_ends_at = $3,
            ends_at = $4,
            extra_seats = $5,
            custom_allowances = $6::jsonb,
            admin_override_active = TRUE,
            admin_override_reason = $7,
            admin_override_expires_at = $8,
            admin_override_by = $9,
            admin_override_at = NOW(),
            last_activation_source = $10
      WHERE id = $1`,
    [
      cur.id,
      nextStatus,
      nextTrialEndsAt,
      nextEndsAt,
      nextExtraSeats,
      JSON.stringify(nextCustomAllowances),
      reason,
      nextExpiresAt,
      params.actor.userId,
      nextSource,
    ]
  );

  await writeSubscriptionAuditEvent(tx, {
    companyId: params.companyId,
    actorUserId: params.actor.userId,
    actorUsername: params.actor.username,
    actorScope: 'platform_admin',
    eventType: 'PLATFORM_OVERRIDE_APPLIED',
    entityType: 'subscriptions',
    entityId: Number(cur.id),
    previousState: {
      status: cur.status,
      extraSeats: Number(cur.extra_seats ?? 0),
      customAllowances: cur.custom_allowances ?? {},
      trialEndsAt: toIsoOrNull(cur.trial_ends_at),
      adminOverrideExpiresAt: toIsoOrNull(cur.admin_override_expires_at),
    },
    newState: {
      status: nextStatus,
      extraSeats: nextExtraSeats,
      customAllowances: nextCustomAllowances,
      trialEndsAt: nextTrialEndsAt,
      adminOverrideActive: true,
      adminOverrideExpiresAt: nextExpiresAt,
      extendTrialDays: params.extendTrialDays ?? null,
      lastActivationSource: nextSource,
    },
    reason,
  });

  return (await getCompanySubscription(tx, params.companyId))!;
}

