import { ApiError } from '../../services/http';
import type {
  TenantBillingCycle,
  TenantCurrentSubscriptionResponse,
  TenantPlanAllowances,
  TenantPublicPlan,
} from '../../services/tenantSubscriptionsApi';
import type { Tone } from '../common/ui';

export function parseMoneyCentsSafe(raw: string | number | null | undefined): bigint | null {
  if (raw === null || raw === undefined || raw === '') return null;
  const cleaned = String(raw).trim().replace(/,/g, '');
  const match = cleaned.match(/^(-)?(\d+)(?:\.(\d{1,2}))?$/);
  if (!match) return null;
  const neg = Boolean(match[1]);
  const whole = BigInt(match[2]);
  const frac = BigInt(((match[3] || '') + '00').slice(0, 2));
  const total = whole * 100n + frac;
  return neg ? -total : total;
}

export function formatMoneyCentsStrict(cents: bigint, currency = 'MWK'): string {
  const neg = cents < 0n;
  const abs = neg ? -cents : cents;
  const intPart = (abs / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const decPart = (abs % 100n).toString().padStart(2, '0');
  return `${currency} ${neg ? '-' : ''}${intPart}.${decPart}`;
}

export function formatMoneyStrict(
  amount: string | number | null | undefined,
  currency = 'MWK'
): string {
  const cents = parseMoneyCentsSafe(amount);
  if (cents === null) return '—';
  return formatMoneyCentsStrict(cents, currency);
}

export function formatMoneyMWK(amount: string | number | null | undefined): string {
  return formatMoneyStrict(amount, 'MWK');
}

export function moneyEqualStrict(
  a: string | number | null | undefined,
  b: string | number | null | undefined
): boolean {
  const ca = parseMoneyCentsSafe(a);
  const cb = parseMoneyCentsSafe(b);
  return ca !== null && cb !== null && ca === cb;
}

/**
 * Returns true strictly when a numeric price > 0.00 is configured.
 * Zero-priced placeholder seeds must NEVER be presented as free plans.
 */
export function isPriceConfigured(amount: string | number | null | undefined): boolean {
  const cents = parseMoneyCentsSafe(amount);
  return cents !== null && cents > 0n;
}

export function formatPlanPrice(
  plan: Pick<TenantPublicPlan, 'currency' | 'monthlyPrice' | 'annualPrice' | 'isQuoteOnly'>,
  cycle: 'monthly' | 'annual'
): { text: string; configured: boolean; quoteOnly: boolean } {
  if (plan.isQuoteOnly) {
    return { text: 'Custom quote', configured: false, quoteOnly: true };
  }
  const raw = cycle === 'annual' ? plan.annualPrice : plan.monthlyPrice;
  if (!isPriceConfigured(raw)) {
    return { text: 'Pricing not yet configured', configured: false, quoteOnly: false };
  }
  return {
    text: `${formatMoneyStrict(raw, plan.currency)} / ${cycle === 'annual' ? 'year' : 'month'}`,
    configured: true,
    quoteOnly: false,
  };
}

export function formatShortDate(raw: string | null | undefined): string {
  if (!raw) return '—';
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) return String(raw);
  return parsed.toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

export function formatDateTime(raw: string | null | undefined): string {
  if (!raw) return '—';
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) return String(raw);
  return parsed.toLocaleString('en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function formatBytesCompact(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0.0 MB';
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function getRemainingDays(isoDate: string | null | undefined, nowMs = Date.now()): number | null {
  if (!isoDate) return null;
  const target = new Date(isoDate).getTime();
  if (Number.isNaN(target)) return null;
  const diff = target - nowMs;
  if (diff <= 0) return 0;
  return Math.ceil(diff / (24 * 60 * 60 * 1000));
}

export function getUsagePercent(used: number, limit: number | null | undefined): number | null {
  if (limit === null || limit === undefined) return null;
  if (limit <= 0) return used > 0 ? 100 : 0;
  return Math.min(100, Math.round((used / limit) * 100));
}

export function getUsageTone(
  used: number,
  limit: number | null | undefined
): 'normal' | 'warning' | 'critical' | 'unlimited' {
  if (limit === null || limit === undefined) return 'unlimited';
  if (used >= limit) return 'critical';
  if (limit > 0 && used / limit >= 0.8) return 'warning';
  return 'normal';
}

export interface TenantStatusMeta {
  label: string;
  tone: Tone;
  description: string;
}

export const TENANT_STATUS_META: Record<string, TenantStatusMeta> = {
  active: {
    label: 'Active',
    tone: 'success',
    description: 'Your subscription is active with full access to included modules.',
  },
  trial: {
    label: 'Trial',
    tone: 'info',
    description: 'Trial with full access until the trial end date.',
  },
  grace: {
    label: 'Grace period',
    tone: 'warning',
    description: 'Your period has ended. Temporary full access continues during the grace window.',
  },
  read_only: {
    label: 'Expired (Read-only)',
    tone: 'danger',
    description: 'Creating and editing records is paused. Viewing, exports, and renewal remain available.',
  },
  pending_payment: {
    label: 'Pending payment',
    tone: 'warning',
    description: 'Awaiting payment verification. Paid access activates only after verification.',
  },
  suspended: {
    label: 'Suspended',
    tone: 'danger',
    description: 'This workspace is suspended and in read-only mode. Contact support for assistance.',
  },
  cancelled: {
    label: 'Cancelled',
    tone: 'neutral',
    description: 'This subscription has been cancelled. Existing records remain readable.',
  },
  missing: {
    label: 'No active subscription',
    tone: 'warning',
    description: 'No active subscription or trial is attached to this company. Creating and editing records is paused.',
  },
  test_demo: {
    label: 'Test / Demo',
    tone: 'info',
    description: 'Exempt from commercial billing with full access preserved.',
  },
};

export function formatClassificationLabel(classification: string | null | undefined): string {
  const key = String(classification || '').trim().toLowerCase();
  if (!key) return '';
  if (key === 'test_demo') return 'Test / Demo';
  if (key === 'production' || key === 'commercial' || key === 'paid') return 'Standard plan';
  return key.replace(/_/g, ' ').replace(/\b\w/g, ch => ch.toUpperCase());
}

export function getTenantStatusMeta(status: string | null | undefined): TenantStatusMeta {
  if (!status) return TENANT_STATUS_META.missing;
  return (
    TENANT_STATUS_META[status] ?? {
      label: status.replace(/_/g, ' '),
      tone: 'neutral',
      description: '',
    }
  );
}

export function getInvoiceStatusMeta(status: string): { label: string; tone: Tone } {
  switch (status) {
    case 'open':
      return { label: 'Pending payment', tone: 'warning' };
    case 'partially_paid':
      return { label: 'Partially paid', tone: 'warning' };
    case 'pending_verification':
      return { label: 'Submitted for verification', tone: 'info' };
    case 'paid':
      return { label: 'Paid invoice', tone: 'success' };
    case 'reversed':
      return { label: 'Payment reversed', tone: 'danger' };
    case 'rejected':
      return { label: 'Payment rejected', tone: 'danger' };
    case 'void':
      return { label: 'Void', tone: 'neutral' };
    case 'cancelled':
      return { label: 'Cancelled', tone: 'neutral' };
    default:
      return { label: status.replace(/_/g, ' '), tone: 'neutral' };
  }
}

export function formatAddonBillingPeriodLabel(
  period: 'monthly' | 'annual' | 'one_time' | 'both' | string | null | undefined
): string {
  switch (period) {
    case 'monthly':
      return 'Monthly';
    case 'annual':
      return 'Annual';
    case 'one_time':
      return 'One-time';
    case 'both':
      return 'Monthly or annual';
    default:
      return period ? String(period).replace(/_/g, ' ') : '—';
  }
}

export function getAddonStatusMeta(
  status: string,
  cancelAtPeriodEnd = false
): { label: string; tone: Tone } {
  if (status === 'active' && cancelAtPeriodEnd) {
    return { label: 'Cancels at period end', tone: 'warning' };
  }
  switch (status) {
    case 'active':
      return { label: 'Active', tone: 'success' };
    case 'cancelled':
      return { label: 'Cancelled', tone: 'neutral' };
    case 'expired':
      return { label: 'Expired', tone: 'neutral' };
    case 'reversed':
      return { label: 'Reversed', tone: 'danger' };
    case 'refunded':
      return { label: 'Refunded', tone: 'warning' };
    default:
      return { label: status.replace(/_/g, ' '), tone: 'neutral' };
  }
}

export function getPaymentSubmissionStatusMeta(status: string): { label: string; tone: Tone } {
  switch (status) {
    case 'pending_verification':
      return { label: 'Submitted for verification', tone: 'info' };
    case 'approved':
      return { label: 'Verified payment', tone: 'success' };
    case 'rejected':
      return { label: 'Rejected payment', tone: 'danger' };
    default:
      return { label: status.replace(/_/g, ' '), tone: 'neutral' };
  }
}

export function getReversalStatusMeta(status: string): { label: string; tone: Tone } {
  switch (status) {
    case 'pending_approval':
      return { label: 'Pending approval', tone: 'warning' };
    case 'approved':
      return { label: 'Reversed', tone: 'danger' };
    case 'rejected':
      return { label: 'Rejected', tone: 'neutral' };
    default:
      return { label: status.replace(/_/g, ' '), tone: 'neutral' };
  }
}

export function getQuoteStatusMeta(status: string): { label: string; tone: Tone } {
  switch (status) {
    case 'draft':
      return { label: 'Draft', tone: 'neutral' };
    case 'pending_approval':
      return { label: 'Pending approval', tone: 'warning' };
    case 'approved':
      return { label: 'Approved', tone: 'info' };
    case 'sent':
      return { label: 'Ready to review', tone: 'info' };
    case 'accepted':
      return { label: 'Accepted', tone: 'success' };
    case 'declined':
      return { label: 'Declined', tone: 'danger' };
    case 'expired':
      return { label: 'Expired', tone: 'danger' };
    case 'superseded':
      return { label: 'Superseded', tone: 'neutral' };
    case 'cancelled':
      return { label: 'Cancelled', tone: 'neutral' };
    default:
      return { label: status.replace(/_/g, ' '), tone: 'neutral' };
  }
}

export function getQuoteRequestStatusMeta(status: string): { label: string; tone: Tone } {
  switch (status) {
    case 'open':
      return { label: 'Open', tone: 'info' };
    case 'quoted':
      return { label: 'Quoted', tone: 'success' };
    case 'closed':
      return { label: 'Closed', tone: 'neutral' };
    case 'cancelled':
      return { label: 'Cancelled', tone: 'neutral' };
    default:
      return { label: status.replace(/_/g, ' '), tone: 'neutral' };
  }
}

export function getRefundStatusMeta(status: string): { label: string; tone: Tone } {
  switch (status) {
    case 'requested':
      return { label: 'Requested', tone: 'warning' };
    case 'approved':
      return { label: 'Approved (awaiting payout)', tone: 'info' };
    case 'paid':
      return { label: 'Paid', tone: 'success' };
    case 'rejected':
      return { label: 'Rejected', tone: 'neutral' };
    default:
      return { label: status.replace(/_/g, ' '), tone: 'neutral' };
  }
}

export function formatReversalReasonCode(code: string): string {
  switch (code) {
    case 'entered_in_error':
      return 'Entered in error';
    case 'bounced':
      return 'Bounced / dishonoured';
    case 'fraudulent':
      return 'Fraudulent';
    case 'duplicate':
      return 'Duplicate payment';
    case 'other':
    default:
      return code ? code.replace(/_/g, ' ') : 'Other';
  }
}

export function formatCreditEntryTypeLabel(entryType: string): string {
  switch (entryType) {
    case 'overpayment_credit':
      return 'Overpayment credit';
    case 'underpayment_receipt':
      return 'Partial payment received';
    case 'credit_applied':
      return 'Applied to invoice';
    case 'credit_refunded':
      return 'Refunded payout';
    case 'credit_reversed':
      return 'Credit reversed';
    default:
      return entryType.replace(/_/g, ' ');
  }
}

export function formatInvoiceTypeLabel(type: string): string {
  switch (type) {
    case 'new':
      return 'New subscription';
    case 'renewal':
      return 'Renewal';
    case 'upgrade_proration':
      return 'Upgrade proration';
    case 'addon':
      return 'Add-on';
    case 'top_up':
      return 'Top-up';
    default:
      return type.replace(/_/g, ' ');
  }
}

export function formatPaymentMethodLabel(method: string): string {
  switch (method) {
    case 'bank_transfer':
      return 'Bank transfer';
    case 'airtel_money':
      return 'Airtel Money';
    case 'tnm_mpamba':
      return 'TNM Mpamba';
    case 'cash_deposit':
      return 'Cash deposit';
    case 'cheque':
      return 'Cheque';
    default:
      return method.replace(/_/g, ' ');
  }
}

export const TENANT_USAGE_FIELDS: Array<{
  key: keyof TenantPlanAllowances;
  label: string;
  hint: string;
  format?: 'bytes' | 'tokens' | 'count';
}> = [
  { key: 'maxUsers', label: 'Active users & seats', hint: 'Active members only; pending invites excluded', format: 'count' },
  { key: 'maxWarehouses', label: 'Warehouses', hint: 'Active inventory warehouse locations', format: 'count' },
  { key: 'maxPresses', label: 'Printing presses', hint: 'Excludes finishing equipment', format: 'count' },
  { key: 'maxOpenPosShifts', label: 'Open POS shifts', hint: 'Concurrent open cashier tills', format: 'count' },
  { key: 'maxVehicles', label: 'Vehicles', hint: 'Non-retired fleet vehicles', format: 'count' },
  { key: 'maxStorageBytes', label: 'Document storage', hint: 'Vault attachments & payment evidence', format: 'bytes' },
  { key: 'monthlyPrimeAiTokens', label: 'Prime AI tokens (monthly)', hint: 'Managed quota; BYOK usage excluded', format: 'tokens' },
];

export function formatLimitNumber(
  value: number | null | undefined,
  format: 'bytes' | 'tokens' | 'count' = 'count'
): string {
  if (value === null || value === undefined) return 'Unlimited';
  if (format === 'bytes') return formatBytesCompact(value);
  if (format === 'tokens') {
    return value <= 0 ? 'Not included' : `${value.toLocaleString()} tokens`;
  }
  return value.toLocaleString();
}

export function formatEntitlementLabel(key: string): string {
  return key
    .replace(/[._-]+/g, ' ')
    .replace(/\b\w/g, ch => ch.toUpperCase());
}

export type PlanActionKind =
  | 'current'
  | 'new'
  | 'renewal'
  | 'upgrade_proration'
  | 'downgrade'
  | 'trial_preview'
  | 'quote_only'
  | 'inactive'
  | 'price_unconfigured'
  | 'blocked';

export interface PlanTransitionOption {
  kind: PlanActionKind;
  label: string;
  allowed: boolean;
  requiresPayment: boolean;
  effectiveTiming: string;
  reason?: string;
}

function planGrantsMoreFeatures(
  currentFeatures: Record<string, boolean> | undefined,
  targetFeatures: Record<string, boolean> | undefined
): boolean {
  const cur = currentFeatures || {};
  const tgt = targetFeatures || {};
  for (const [k, v] of Object.entries(tgt)) {
    if (v && !cur[k]) return true;
  }
  return false;
}

export const MONTHLY_TO_ANNUAL_DISABLED_REASON =
  'Switching from monthly to annual billing is not currently available for existing subscriptions. Contact support if you need to change your billing cycle.';

export const ANNUAL_TO_MONTHLY_MIDTERM_DISABLED_REASON =
  'Switching from annual to monthly billing is not allowed mid-term. Your annual plan remains active until the end of the current paid period.';

export function isMonthlyToAnnualSwitchDisabled(params: {
  status: string | null | undefined;
  currentBillingCycle: string | null | undefined;
  targetBillingCycle: string | null | undefined;
  invoiceType?: string | null;
}): boolean {
  if (params.status === 'trial') return false;
  if (
    params.invoiceType === 'new' &&
    (params.status === 'cancelled' || params.status === 'read_only')
  ) {
    return false;
  }
  return (
    String(params.currentBillingCycle || '').trim().toLowerCase() === 'monthly' &&
    String(params.targetBillingCycle || '').trim().toLowerCase() === 'annual'
  );
}

export function isAnnualToMonthlyMidTermDisabled(params: {
  status: string | null | undefined;
  currentBillingCycle: string | null | undefined;
  targetBillingCycle: string | null | undefined;
}): boolean {
  return (
    (params.status === 'active' || params.status === 'grace') &&
    String(params.currentBillingCycle || '').trim().toLowerCase() === 'annual' &&
    String(params.targetBillingCycle || '').trim().toLowerCase() === 'monthly'
  );
}

/**
 * Prefers server-computed eligibility (`current.planTransitions`) returned by
 * `/api/subscriptions/current` so UI decisions always match server enforcement.
 * Falls back to `classifyPlanOption` only when server transitions are omitted.
 */
export function resolvePlanOption(params: {
  current: TenantCurrentSubscriptionResponse;
  currentPlan: TenantPublicPlan | null;
  targetPlan: TenantPublicPlan;
  targetCycle: 'monthly' | 'annual';
}): PlanTransitionOption {
  const serverList = params.current.planTransitions;
  if (Array.isArray(serverList) && serverList.length > 0) {
    const matched = serverList.find(
      item =>
        (item.planId === params.targetPlan.id || item.planSlug === params.targetPlan.slug) &&
        item.billingCycle === params.targetCycle
    );
    if (matched) {
      let kind: PlanActionKind;
      if (matched.allowed) {
        kind = matched.action === 'none' ? 'blocked' : matched.action;
      } else if (matched.code === 'PLAN_INACTIVE') {
        kind = 'inactive';
      } else if (matched.code === 'QUOTE_ONLY_PLAN') {
        kind = 'quote_only';
      } else if (matched.code === 'PLAN_PRICE_NOT_CONFIGURED') {
        kind = 'price_unconfigured';
      } else {
        kind = 'blocked';
      }
      return {
        kind,
        label: matched.label,
        allowed: matched.allowed,
        requiresPayment: matched.requiresPayment,
        effectiveTiming: matched.effectiveTiming,
        reason: matched.reason,
      };
    }
  }
  return classifyPlanOption(params);
}

/**
 * Mirrors server-side eligibility checks (`evaluatePlanTransitionEligibility`)
 * strictly as a fallback for UI guidance. Backend enforcement remains authoritative.
 */
export function classifyPlanOption(params: {
  current: TenantCurrentSubscriptionResponse;
  currentPlan: TenantPublicPlan | null;
  targetPlan: TenantPublicPlan;
  targetCycle: 'monthly' | 'annual';
}): PlanTransitionOption {
  const { current, currentPlan, targetPlan, targetCycle } = params;
  const status = current.status;
  const sub = current.subscription;
  const currentCycle: TenantBillingCycle = sub?.billingCycle || 'monthly';

  if (!targetPlan.isActive) {
    return {
      kind: 'inactive',
      label: 'Unavailable',
      allowed: false,
      requiresPayment: false,
      effectiveTiming: 'Not eligible',
      reason: 'This plan is currently inactive.',
    };
  }

  if (targetPlan.isQuoteOnly) {
    return {
      kind: 'quote_only',
      label: 'Custom quote required',
      allowed: false,
      requiresPayment: true,
      effectiveTiming: 'After approved quote & verified payment',
      reason: 'This tier requires a custom quotation and cannot be selected via self-service.',
    };
  }

  if (current.isTestDemo) {
    return {
      kind: 'blocked',
      label: 'Test / Demo exempt',
      allowed: false,
      requiresPayment: false,
      effectiveTiming: 'No billing action required',
      reason: 'Test / Demo workspaces are exempt from commercial billing.',
    };
  }

  if (!sub) {
    return {
      kind: 'blocked',
      label: 'Contact support',
      allowed: false,
      requiresPayment: true,
      effectiveTiming: 'Platform provisioning required',
      reason: 'No subscription record exists for this company yet.',
    };
  }

  if (status === 'suspended') {
    return {
      kind: 'blocked',
      label: 'Suspended',
      allowed: false,
      requiresPayment: false,
      effectiveTiming: 'Blocked while suspended',
      reason: 'Plan changes are blocked while your subscription is suspended.',
    };
  }

  const isCancelledOrReadOnly = status === 'cancelled' || status === 'read_only';
  const targetPrice = targetCycle === 'annual' ? targetPlan.annualPrice : targetPlan.monthlyPrice;
  const targetPriceCents = parseMoneyCentsSafe(targetPrice) ?? 0n;
  const isSamePlanAndCycle =
    currentPlan?.id === targetPlan.id && currentCycle === targetCycle;

  if (
    isAnnualToMonthlyMidTermDisabled({
      status,
      currentBillingCycle: currentCycle,
      targetBillingCycle: targetCycle,
    })
  ) {
    return {
      kind: 'blocked',
      label: 'Unavailable',
      allowed: false,
      requiresPayment: false,
      effectiveTiming: 'Not eligible',
      reason: ANNUAL_TO_MONTHLY_MIDTERM_DISABLED_REASON,
    };
  }

  if (
    !isCancelledOrReadOnly &&
    isMonthlyToAnnualSwitchDisabled({
      status,
      currentBillingCycle: currentCycle,
      targetBillingCycle: targetCycle,
    })
  ) {
    return {
      kind: 'blocked',
      label: 'Unavailable',
      allowed: false,
      requiresPayment: false,
      effectiveTiming: 'Not eligible',
      reason: MONTHLY_TO_ANNUAL_DISABLED_REASON,
    };
  }

  if (status === 'trial') {
    if (isPriceConfigured(targetPrice)) {
      return {
        kind: 'new',
        label: 'Subscribe & pay',
        allowed: true,
        requiresPayment: true,
        effectiveTiming: 'Activates after payment is submitted and verified',
      };
    }
    return {
      kind: 'price_unconfigured',
      label: 'Pricing pending',
      allowed: false,
      requiresPayment: true,
      effectiveTiming: 'Unavailable until commercial pricing is configured',
      reason: 'Self-service checkout requires a configured non-zero plan price.',
    };
  }

  if (isSamePlanAndCycle) {
    if (!isPriceConfigured(targetPrice)) {
      return {
        kind: 'price_unconfigured',
        label: 'Pricing pending',
        allowed: false,
        requiresPayment: true,
        effectiveTiming: 'Unavailable until commercial pricing is configured',
        reason: 'Renewal invoice requires a configured non-zero plan price.',
      };
    }
    return {
      kind: 'renewal',
      label: 'Renew plan',
      allowed: true,
      requiresPayment: true,
      effectiveTiming: 'Extends subscription after payment verification',
    };
  }

  // Cancelled / read_only customers may start a new monthly or annual subscription (never a free downgrade).
  if (isCancelledOrReadOnly) {
    if (!isPriceConfigured(targetPrice)) {
      return {
        kind: 'price_unconfigured',
        label: 'Pricing pending',
        allowed: false,
        requiresPayment: true,
        effectiveTiming: 'Unavailable until commercial pricing is configured',
        reason: 'Self-service checkout requires a configured non-zero plan price.',
      };
    }
    return {
      kind: 'new',
      label: targetCycle === 'annual' ? 'Start annual subscription' : 'Request subscription',
      allowed: true,
      requiresPayment: true,
      effectiveTiming: 'Activates after payment is submitted and verified',
    };
  }

  const currentCycleCents = parseMoneyCentsSafe(
    currentPlan
      ? currentCycle === 'annual'
        ? currentPlan.annualPrice
        : currentPlan.monthlyPrice
      : '0.00'
  ) ?? 0n;

  const isHigherSortOrder = currentPlan
    ? targetPlan.sortOrder > currentPlan.sortOrder
    : true;

  if (isHigherSortOrder) {
    if (!isPriceConfigured(targetPrice)) {
      return {
        kind: 'price_unconfigured',
        label: 'Pricing pending',
        allowed: false,
        requiresPayment: true,
        effectiveTiming: 'Unavailable until commercial pricing is configured',
        reason: 'Self-service upgrade requires a configured non-zero plan price.',
      };
    }
    if (targetPriceCents <= currentCycleCents) {
      return {
        kind: 'blocked',
        label: 'Not eligible',
        allowed: false,
        requiresPayment: false,
        effectiveTiming: 'Blocked',
        reason: 'Upgrade proration requires a strictly higher-priced plan or billing cycle.',
      };
    }
    return {
      kind: 'upgrade_proration',
      label: 'Upgrade (prorated)',
      allowed: true,
      requiresPayment: true,
      effectiveTiming: 'Issues prorated invoice; upgrades only after payment verification',
    };
  }

  // Same or lower sortOrder — check downgrade eligibility rules
  if (
    currentPlan &&
    targetPlan.sortOrder === currentPlan.sortOrder &&
    targetPriceCents > currentCycleCents
  ) {
    return {
      kind: 'blocked',
      label: 'Not eligible',
      allowed: false,
      requiresPayment: false,
      effectiveTiming: 'Blocked',
      reason: 'Upgrades require a higher-tier plan than your current subscription.',
    };
  }
  if (
    currentPlan &&
    planGrantsMoreFeatures(currentPlan.features, targetPlan.features)
  ) {
    return {
      kind: 'blocked',
      label: 'Not eligible',
      allowed: false,
      requiresPayment: false,
      effectiveTiming: 'Blocked',
      reason: 'This plan includes features beyond your current tier and cannot be scheduled as a downgrade.',
    };
  }

  return {
    kind: 'downgrade',
    label: 'Schedule downgrade',
    allowed: true,
    requiresPayment: false,
    effectiveTiming: `Takes effect at end of current period (${formatShortDate(sub.currentPeriodEnd ?? sub.trialEndsAt)})`,
  };
}

export const ALLOWED_EVIDENCE_MIME_TYPES = new Set([
  'application/pdf',
  'image/png',
  'image/jpeg',
  'image/webp',
]);

export const MAX_EVIDENCE_FILE_BYTES = 10 * 1024 * 1024;

export function validateEvidenceFile(file: File): string | null {
  if (!ALLOWED_EVIDENCE_MIME_TYPES.has(file.type.toLowerCase())) {
    return 'Payment proof must be a PDF, PNG, JPEG, or WebP file.';
  }
  if (file.size <= 0) {
    return 'Selected file is empty.';
  }
  if (file.size > MAX_EVIDENCE_FILE_BYTES) {
    return 'Payment proof exceeds the 10 MB maximum file size.';
  }
  return null;
}

export function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      const commaIdx = result.indexOf(',');
      resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
    };
    reader.onerror = () => reject(new Error('Failed to read selected file.'));
    reader.readAsDataURL(file);
  });
}

export function extractTenantApiError(err: unknown): {
  message: string;
  status?: number;
  code?: string;
} {
  if (err instanceof ApiError) {
    const body = err.body as { code?: string; error?: string } | undefined;
    return {
      message: err.message || body?.error || `Request failed (${err.status})`,
      status: err.status,
      code: err.code ?? body?.code,
    };
  }
  if (err instanceof Error) {
    return { message: err.message };
  }
  return { message: 'An unexpected error occurred. Please retry.' };
}
