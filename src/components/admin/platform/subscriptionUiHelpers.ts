import type {
  ActivationSource,
  PlanAllowances,
  SubscriptionStatus,
} from '../../../services/platformSubscriptionsApi';
import { ApiError } from '../../../services/http';
import type { Tone } from '../../common/ui';

export type LifecycleAction =
  | 'activate'
  | 'renew'
  | 'suspend'
  | 'reactivate'
  | 'cancel'
  | 'assign_plan'
  | 'override';

export const SUBSCRIPTION_STATUS_META: Record<
  SubscriptionStatus | 'missing' | 'test_demo',
  { label: string; tone: Tone; description: string }
> = {
  active: { label: 'Active', tone: 'success', description: 'Writable subscription within current period.' },
  trial: { label: 'Trial', tone: 'info', description: 'Time-limited evaluation trial.' },
  grace: { label: 'Grace period', tone: 'warning', description: 'Period elapsed; temporary writable grace window.' },
  read_only: { label: 'Expired (Read-only)', tone: 'danger', description: 'Period and grace elapsed; read-only access.' },
  pending_payment: { label: 'Pending payment', tone: 'warning', description: 'Awaiting payment verification.' },
  suspended: { label: 'Suspended', tone: 'danger', description: 'Administratively suspended; immediately read-only.' },
  cancelled: { label: 'Cancelled', tone: 'neutral', description: 'Terminated subscription; read-only.' },
  missing: { label: 'No subscription', tone: 'warning', description: 'No subscription record exists for this company.' },
  test_demo: { label: 'Test / Demo', tone: 'neutral', description: 'Exempt from commercial billing.' },
};

export function getStatusMeta(status: string | null | undefined) {
  if (!status) return SUBSCRIPTION_STATUS_META.missing;
  return (
    SUBSCRIPTION_STATUS_META[status as keyof typeof SUBSCRIPTION_STATUS_META] ?? {
      label: status,
      tone: 'neutral' as Tone,
      description: '',
    }
  );
}

export const ACTIVATION_SOURCE_LABEL: Record<ActivationSource, { label: string; isPaid: boolean }> = {
  manual_payment: { label: 'Paid (Manual)', isPaid: true },
  trial: { label: 'Trial', isPaid: false },
  platform_admin: { label: 'Admin grant (Unpaid)', isPaid: false },
  platform_override: { label: 'Admin override (Unpaid)', isPaid: false },
};

export function formatActivationSource(source: ActivationSource | null | undefined): string {
  if (!source) return '—';
  return ACTIVATION_SOURCE_LABEL[source]?.label ?? source;
}

/**
 * Permitted lifecycle actions matching PHASE2_LIFECYCLE_TRANSITION_MATRIX.md.
 * Server-side validation remains authoritative on every mutation.
 */
export function getPermittedLifecycleActions(
  status: SubscriptionStatus | string | null | undefined,
  hasSubscription: boolean
): LifecycleAction[] {
  if (!hasSubscription || !status || status === 'missing') {
    return ['activate'];
  }
  switch (status) {
    case 'trial':
      return ['activate', 'assign_plan', 'override', 'suspend', 'cancel'];
    case 'active':
      return ['renew', 'assign_plan', 'override', 'suspend', 'cancel'];
    case 'grace':
    case 'pending_payment':
      return ['activate', 'renew', 'assign_plan', 'override', 'suspend', 'cancel'];
    case 'read_only':
      return ['reactivate', 'activate', 'renew', 'assign_plan', 'override', 'suspend', 'cancel'];
    case 'suspended':
      return ['reactivate', 'override', 'cancel'];
    case 'cancelled':
      return ['reactivate', 'activate', 'override'];
    default:
      return ['override'];
  }
}

export const LIFECYCLE_ACTION_META: Record<
  LifecycleAction,
  {
    label: string;
    title: string;
    confirmLabel: string;
    destructive: boolean;
    consequence: string;
  }
> = {
  activate: {
    label: 'Activate',
    title: 'Activate subscription',
    confirmLabel: 'Confirm activation',
    destructive: false,
    consequence:
      'Immediately sets this tenant to Active with a new billing period and writable access. No invoice or payment record is created; it will be marked as an administrative (non-payment) activation.',
  },
  renew: {
    label: 'Renew',
    title: 'Renew subscription',
    confirmLabel: 'Confirm renewal',
    destructive: false,
    consequence:
      'Extends the subscription period from the current period end (if still future) or from today. No invoice or payment record is fabricated; it will be logged as a platform admin grant.',
  },
  assign_plan: {
    label: 'Assign plan',
    title: 'Assign subscription plan',
    confirmLabel: 'Assign plan',
    destructive: false,
    consequence:
      'Immediately switches the tenant entitlements and resource limits to the selected plan and clears any pending scheduled downgrade. Does not extend expired periods.',
  },
  override: {
    label: 'Override',
    title: 'Administrative override',
    confirmLabel: 'Apply override',
    destructive: false,
    consequence:
      'Applies non-payment overrides (extra seats, custom limits, or trial extension). Overrides are visibly flagged as separate from paid subscriptions and expire automatically when the expiry date passes.',
  },
  suspend: {
    label: 'Suspend',
    title: 'Suspend subscription',
    confirmLabel: 'Suspend tenant',
    destructive: true,
    consequence:
      'Immediately puts this tenant into read-only mode, clears any pending scheduled change, and blocks renewals, upgrades, downgrades, and manual payment approvals until explicitly reactivated.',
  },
  reactivate: {
    label: 'Reactivate',
    title: 'Reactivate subscription',
    confirmLabel: 'Confirm reactivation',
    destructive: false,
    consequence:
      'Clears suspension or cancellation flags. If no unexpired period remains, you must explicitly choose a billing cycle to grant a new period (marked as an administrative non-payment grant).',
  },
  cancel: {
    label: 'Cancel',
    title: 'Cancel subscription',
    confirmLabel: 'Confirm cancellation',
    destructive: true,
    consequence:
      'Schedules cancellation at the end of the current period (clearing any pending downgrade), or immediately moves the tenant into read-only Cancelled status if immediate cancellation is selected.',
  },
};

export function hasRemainingPeriod(sub: {
  currentPeriodEnd?: string | null;
  trialEndsAt?: string | null;
  status?: string | null;
} | null): boolean {
  if (!sub) return false;
  const now = Date.now();
  if (sub.currentPeriodEnd && new Date(sub.currentPeriodEnd).getTime() > now) return true;
  if (!sub.currentPeriodEnd && sub.trialEndsAt && new Date(sub.trialEndsAt).getTime() > now) return true;
  return false;
}

export const ALLOWANCE_FIELD_META: Array<{
  key: keyof PlanAllowances;
  label: string;
  hint: string;
}> = [
  { key: 'maxCompanies', label: 'Max companies', hint: 'Leave blank for unlimited' },
  { key: 'maxUsers', label: 'Max active seats', hint: 'Active users only; pending invites excluded' },
  { key: 'maxPresses', label: 'Max printing presses', hint: 'Excludes finishing equipment' },
  { key: 'maxOpenPosShifts', label: 'Max open POS shifts', hint: 'Concurrent cashier shifts' },
  { key: 'maxVehicles', label: 'Max vehicles', hint: 'Fleet allowance' },
  { key: 'maxWarehouses', label: 'Max warehouses', hint: 'Inventory warehouse locations' },
  { key: 'maxStorageBytes', label: 'Max storage (bytes)', hint: 'Document vault byte cap' },
  { key: 'monthlyPrimeAiTokens', label: 'Monthly Prime AI tokens', hint: 'Excludes BYOK' },
];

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

export function formatMoneyString(amount: string | number | null | undefined, currency = 'MWK'): string {
  if (amount === null || amount === undefined || amount === '') return '—';
  const raw = String(amount).trim();
  const neg = raw.startsWith('-');
  const unsigned = neg ? raw.slice(1) : raw;
  const [intPart = '0', decPart = '00'] = unsigned.split('.');
  const grouped = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const decimals = (decPart + '00').slice(0, 2);
  return `${currency} ${neg ? '-' : ''}${grouped}.${decimals}`;
}

export function formatBytesCompact(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 MB';
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function extractApiErrorInfo(err: unknown): {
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

export function computeExpectedAnnualPrice(monthlyRaw: string): string | null {
  const cleaned = monthlyRaw.trim().replace(/,/g, '');
  if (!/^\d+(\.\d{1,2})?$/.test(cleaned)) return null;
  const [whole, frac = ''] = cleaned.split('.');
  const cents = BigInt(whole) * 100n + BigInt((frac + '00').slice(0, 2));
  const annualCents = cents * 10n;
  const aw = (annualCents / 100n).toString();
  const af = (annualCents % 100n).toString().padStart(2, '0');
  return `${aw}.${af}`;
}

export function moneyEqual(a: string | null | undefined, b: string | null | undefined): boolean {
  if (a == null || b == null) return false;
  const toCents = (val: string): bigint | null => {
    const cleaned = val.trim().replace(/,/g, '');
    const match = cleaned.match(/^(-)?(\d+)(?:\.(\d{1,2}))?$/);
    if (!match) return null;
    const neg = Boolean(match[1]);
    const whole = BigInt(match[2]);
    const frac = BigInt(((match[3] || '') + '00').slice(0, 2));
    const total = whole * 100n + frac;
    return neg ? -total : total;
  };
  const ca = toCents(String(a));
  const cb = toCents(String(b));
  return ca !== null && cb !== null && ca === cb;
}
