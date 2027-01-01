import React from 'react';
import { AlertTriangle, ShieldAlert } from 'lucide-react';
import type {
  TenantCurrentSubscriptionResponse,
  TenantPublicPlan,
} from '../../services/tenantSubscriptionsApi';
import {
  Button,
  EmptyState,
  InlineAlert,
  Panel,
  StatusBadge,
} from '../common/ui';
import {
  formatBytesCompact,
  formatClassificationLabel,
  formatEntitlementLabel,
  formatLimitNumber,
  formatShortDate,
  getRemainingDays,
  getTenantStatusMeta,
  getUsagePercent,
  getUsageTone,
  TENANT_USAGE_FIELDS,
} from './tenantSubscriptionHelpers';
import { TenantSeatsPanel } from './TenantSeatsPanel';

interface TenantSubscriptionOverviewSectionProps {
  current: TenantCurrentSubscriptionResponse;
  plans: TenantPublicPlan[];
  onOpenPlans: () => void;
  onOpenBilling: () => void;
  onOpenCancel: () => void;
  onOpenResume: () => void;
}

export const TenantSubscriptionOverviewSection: React.FC<
  TenantSubscriptionOverviewSectionProps
> = ({ current, plans, onOpenPlans, onOpenBilling, onOpenCancel, onOpenResume }) => {
  const { subscription: sub, authority, usage, allowances } = current;
  const statusMeta = getTenantStatusMeta(current.status);
  const trialDaysLeft =
    current.status === 'trial' ? getRemainingDays(current.trialEndsAt ?? sub?.trialEndsAt) : null;
  const periodDaysLeft =
    current.status === 'active' || current.status === 'grace'
      ? getRemainingDays(current.currentPeriodEnd ?? current.graceEndsAt)
      : null;

  const pendingPlanName = sub?.pendingPlanId
    ? plans.find(p => p.id === sub.pendingPlanId)?.displayName || `Plan #${sub.pendingPlanId}`
    : null;

  const usageValueFor = (key: string): { used: number; label: string } => {
    switch (key) {
      case 'maxUsers':
        return { used: usage.activeSeats, label: usage.activeSeats.toLocaleString() };
      case 'maxWarehouses':
        return { used: usage.warehouses, label: usage.warehouses.toLocaleString() };
      case 'maxPresses':
        return { used: usage.presses, label: usage.presses.toLocaleString() };
      case 'maxOpenPosShifts':
        return { used: usage.openPosShifts, label: usage.openPosShifts.toLocaleString() };
      case 'maxVehicles':
        return { used: usage.vehicles, label: usage.vehicles.toLocaleString() };
      case 'maxStorageBytes':
        return { used: usage.storageBytes, label: formatBytesCompact(usage.storageBytes) };
      case 'monthlyPrimeAiTokens':
        return {
          used: usage.primeAiTotalTokens,
          label:
            allowances?.monthlyPrimeAiTokens === 0 && usage.primeAiTotalTokens === 0
              ? 'Not included'
              : `${usage.primeAiTotalTokens.toLocaleString()} tokens`,
        };
      default:
        return { used: 0, label: '—' };
    }
  };

  const hasLimitWarnings = TENANT_USAGE_FIELDS.some(f => {
    const tone = getUsageTone(usageValueFor(f.key).used, allowances?.[f.key]);
    return tone === 'warning' || tone === 'critical';
  });

  const canCancel =
    Boolean(sub) &&
    authority.canCancelOrDelegate &&
    !current.isTestDemo &&
    !sub?.cancelAtPeriodEnd &&
    current.status !== 'cancelled' &&
    current.status !== 'suspended';

  const resumeEndRaw =
    current.status === 'trial'
      ? (current.trialEndsAt ?? sub?.trialEndsAt)
      : (current.currentPeriodEnd ?? sub?.currentPeriodEnd);
  const resumePeriodStillActive =
    !resumeEndRaw || Number.isNaN(new Date(resumeEndRaw).getTime())
      ? true
      : new Date(resumeEndRaw).getTime() >= Date.now();
  const canResume =
    Boolean(sub) &&
    authority.canCancelOrDelegate &&
    !current.isTestDemo &&
    Boolean(sub?.cancelAtPeriodEnd) &&
    (current.status === 'active' || current.status === 'trial') &&
    resumePeriodStillActive;

  return (
    <div className="space-y-4">
      {/* Lifecycle & Enforcement Alerts */}
      {current.isTestDemo && (
        <InlineAlert tone="info">
          This company is classified as a <strong>Test / Demo</strong> workspace. Full ERP functionality is preserved without commercial billing.
        </InlineAlert>
      )}

      {current.status === 'read_only' && (
        <InlineAlert
          tone="error"
          action={
            authority.canManageBilling ? (
              <Button variant="primary" size="sm" onClick={onOpenPlans}>
                Renew subscription
              </Button>
            ) : undefined
          }
        >
          <strong>Your subscription has expired (read-only mode).</strong> You can continue viewing records, running reports, exporting data, and managing renewal billing. New operational writes are paused until payment is verified.
        </InlineAlert>
      )}

      {current.status === 'suspended' && (
        <InlineAlert tone="error">
          <div className="flex items-start gap-2">
            <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span>
              <strong>Subscription suspended.</strong>{' '}
              {sub?.suspendedReason
                ? `Reason: ${sub.suspendedReason}. `
                : ''}
              This workspace is in read-only mode. Please contact support to resolve the suspension before renewing or submitting payment.
            </span>
          </div>
        </InlineAlert>
      )}

      {current.status === 'cancelled' && (
        <InlineAlert
          tone="warning"
          action={
            authority.canManageBilling ? (
              <Button variant="primary" size="sm" onClick={onOpenPlans}>
                Start new subscription
              </Button>
            ) : undefined
          }
        >
          <strong>Subscription cancelled.</strong> Your billing period has ended and existing data remains readable. Start a new subscription purchase to restore full write access.
        </InlineAlert>
      )}

      {current.status === 'grace' && (
        <InlineAlert
          tone="warning"
          action={
            authority.canManageBilling ? (
              <Button variant="primary" size="sm" onClick={onOpenPlans}>
                Renew now
              </Button>
            ) : undefined
          }
        >
          <strong>Grace period active.</strong> Your billing period ended and full access continues temporarily until{' '}
          <strong className="font-mono">{formatShortDate(current.graceEndsAt)}</strong>. Renew before this date to avoid read-only mode.
        </InlineAlert>
      )}

      {current.status === 'pending_payment' && (
        <InlineAlert
          tone="info"
          action={
            authority.canManageBilling ? (
              <Button variant="secondary" size="sm" onClick={onOpenBilling}>
                Check payment status
              </Button>
            ) : undefined
          }
        >
          <strong>Pending payment verification.</strong> Your paid plan does not activate until payment is received and independently verified.
        </InlineAlert>
      )}

      {current.status === 'trial' && trialDaysLeft !== null && trialDaysLeft <= 5 && (
        <InlineAlert
          tone="warning"
          action={
            authority.canManageBilling ? (
              <Button variant="primary" size="sm" onClick={onOpenPlans}>
                Choose a plan
              </Button>
            ) : undefined
          }
        >
          <strong>
            {trialDaysLeft === 0
              ? 'Your trial ends today.'
              : `Your trial ends in ${trialDaysLeft} day${trialDaysLeft === 1 ? '' : 's'}.`}
          </strong>{' '}
          Select a paid plan and complete verification before {formatShortDate(current.trialEndsAt)} to keep uninterrupted write access.
        </InlineAlert>
      )}

      {current.status === 'missing' && !current.isTestDemo && (
        <InlineAlert tone="warning">
          <strong>No active subscription found.</strong> Write operations are currently disabled. Contact support or your workspace owner to activate a subscription.
        </InlineAlert>
      )}

      {sub?.cancelAtPeriodEnd && current.status !== 'cancelled' && (
        <InlineAlert
          tone="warning"
          action={
            canResume ? (
              <Button variant="primary" size="sm" onClick={onOpenResume}>
                Resume subscription
              </Button>
            ) : undefined
          }
        >
          <strong>Cancellation scheduled.</strong> Your subscription will end after{' '}
          <strong className="font-mono">{formatShortDate(current.currentPeriodEnd ?? current.trialEndsAt)}</strong>{' '}
          and move to read-only mode.{' '}
          {canResume
            ? 'Resume before then with no charge to keep your current period and re-enable renewal invoicing.'
            : authority.canCancelOrDelegate
              ? 'Your current period has ended — start a new subscription purchase to restore access.'
              : 'Your Business Owner can resume this subscription before the period ends.'}
        </InlineAlert>
      )}

      {sub?.pendingPlanId && sub.pendingChangeEffectiveAt && (
        <InlineAlert tone="info">
          <strong>Scheduled plan change:</strong> Switching to <strong>{pendingPlanName}</strong>{' '}
          ({sub.pendingBillingCycle || sub.billingCycle}) on{' '}
          <strong className="font-mono">{formatShortDate(sub.pendingChangeEffectiveAt)}</strong>. Your current plan remains active until then.
        </InlineAlert>
      )}

      {sub?.adminOverrideActive && (
        <InlineAlert tone="info">
          <strong>Administrative override active.</strong>{' '}
          {sub.adminOverrideExpiresAt
            ? `Expires ${formatShortDate(sub.adminOverrideExpiresAt)}.`
            : 'Custom allowance overrides are currently applied by platform administration.'}
        </InlineAlert>
      )}

      {hasLimitWarnings && (
        <InlineAlert tone="warning">
          <div className="flex items-start gap-2">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span>
              One or more resource allowances are approaching or have reached your plan limit. Server-side limits prevent creating resources beyond the allowed maximum.
            </span>
          </div>
        </InlineAlert>
      )}

      {/* Unified Plan Summary */}
      <Panel
        title={current.planDisplayName || (current.isTestDemo ? 'Test / Demo' : 'No plan selected')}
        description={statusMeta.description}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="secondary" size="sm" onClick={onOpenPlans}>
              {authority.canManageBilling ? 'Change or renew plan' : 'View plans'}
            </Button>
            {authority.canManageBilling && (
              <Button variant="primary" size="sm" onClick={onOpenBilling}>
                Invoices &amp; payments
              </Button>
            )}
            {canCancel && (
              <Button variant="danger" size="sm" onClick={onOpenCancel}>
                Cancel at period end
              </Button>
            )}
          </div>
        }
      >
        <dl className="grid grid-cols-2 gap-4 text-xs sm:grid-cols-3 lg:grid-cols-4">
          <div>
            <dt className="text-xs text-slate-500 dark:text-slate-400">Status</dt>
            <dd className="mt-1">
              <StatusBadge tone={statusMeta.tone} showIcon>
                {statusMeta.label}
              </StatusBadge>
            </dd>
          </div>
          <div>
            <dt className="text-xs text-slate-500 dark:text-slate-400">Access</dt>
            <dd className="mt-1 font-semibold text-slate-900 dark:text-slate-100">
              {current.isWritable ? 'Full access' : 'Read-only'}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-slate-500 dark:text-slate-400">Plan type</dt>
            <dd className="mt-1 font-medium text-slate-900 dark:text-slate-100">
              {sub?.billingCycle
                ? `${sub.billingCycle.charAt(0).toUpperCase()}${sub.billingCycle.slice(1)} billing`
                : formatClassificationLabel(current.classification) || 'Standard plan'}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-slate-500 dark:text-slate-400">Your billing role</dt>
            <dd className="mt-1 font-medium text-slate-900 dark:text-slate-100">
              {authority.isOwner
                ? 'Business Owner'
                : authority.isBillingAdmin
                  ? 'Billing Administrator'
                  : authority.isPlatformAdmin
                    ? 'Authorized Admin'
                    : 'Read-only viewer'}
            </dd>
          </div>
          {sub?.startedAt && (
            <div>
              <dt className="text-xs text-slate-500 dark:text-slate-400">Started</dt>
              <dd className="mt-1 font-mono font-medium tabular-nums text-slate-900 dark:text-slate-100">
                {formatShortDate(sub.startedAt)}
              </dd>
            </div>
          )}
          {current.currentPeriodEnd && (
            <div>
              <dt className="text-xs text-slate-500 dark:text-slate-400">Current period ends</dt>
              <dd className="mt-1 font-mono font-medium tabular-nums text-slate-900 dark:text-slate-100">
                {formatShortDate(current.currentPeriodEnd)}
                {periodDaysLeft !== null && (
                  <span className="ml-1.5 font-sans text-xs font-normal text-slate-500 dark:text-slate-400">
                    ({periodDaysLeft} day{periodDaysLeft === 1 ? '' : 's'} left)
                  </span>
                )}
              </dd>
            </div>
          )}
          {current.trialEndsAt && (
            <div>
              <dt className="text-xs text-slate-500 dark:text-slate-400">Trial ends</dt>
              <dd className="mt-1 font-mono font-medium tabular-nums text-slate-900 dark:text-slate-100">
                {formatShortDate(current.trialEndsAt)}
                {trialDaysLeft !== null && (
                  <span className="ml-1.5 font-sans text-xs font-normal text-slate-500 dark:text-slate-400">
                    ({trialDaysLeft} day{trialDaysLeft === 1 ? '' : 's'} left)
                  </span>
                )}
              </dd>
            </div>
          )}
          {current.graceEndsAt && (
            <div>
              <dt className="text-xs text-slate-500 dark:text-slate-400">Grace period ends</dt>
              <dd className="mt-1 font-mono font-medium tabular-nums text-slate-900 dark:text-slate-100">
                {formatShortDate(current.graceEndsAt)}
              </dd>
            </div>
          )}
        </dl>
      </Panel>

      <TenantSeatsPanel
        canManageBilling={authority.canManageBilling}
        isTestDemo={current.isTestDemo}
        onInvoiceCreated={onOpenBilling}
      />

      {/* Usage & Allowances */}
      <Panel
        title="Resource limits & live usage"
        description="Measured from server records. Plan allowances are enforced server-side on every write operation."
        bodyClassName="p-0"
      >
        {/* Two-line card list for phones (#12) */}
        <div className="divide-y divide-slate-100 dark:divide-white/[0.06] sm:hidden">
          {TENANT_USAGE_FIELDS.map(field => {
            const { used, label } = usageValueFor(field.key);
            const max = allowances?.[field.key];
            const pct = getUsagePercent(used, max);
            const tone = getUsageTone(used, max);
            const limitLabel =
              max === null || max === undefined
                ? 'No limit'
                : formatLimitNumber(max, field.format);
            return (
              <div key={field.key} className="space-y-1.5 px-4 py-3">
                <div className="flex items-baseline justify-between gap-2">
                  <span className="font-medium text-sm text-slate-900 dark:text-slate-100">
                    {field.label}
                  </span>
                  <span className="shrink-0 font-mono text-xs tabular-nums text-slate-700 dark:text-slate-200">
                    {label} / {limitLabel}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-3">
                  <span className="text-xs text-slate-500 dark:text-slate-400">
                    {field.hint}
                    {field.key === 'monthlyPrimeAiTokens'
                      ? ` · Period ${usage.primeAiPeriod}`
                      : ''}
                  </span>
                  {tone === 'critical' ? (
                    <StatusBadge tone="danger" showIcon>
                      Limit reached
                    </StatusBadge>
                  ) : tone === 'warning' ? (
                    <StatusBadge tone="warning" showIcon>
                      Approaching
                    </StatusBadge>
                  ) : null}
                </div>
                {pct !== null && (
                  <div
                    className="h-1.5 w-full overflow-hidden rounded bg-slate-100 dark:bg-white/10"
                    aria-hidden="true"
                  >
                    <div
                      className={`h-full rounded transition-all duration-200 ${
                        tone === 'critical'
                          ? 'bg-rose-600 dark:bg-rose-400'
                          : tone === 'warning'
                            ? 'bg-amber-500 dark:bg-amber-400'
                            : 'bg-brand-600 dark:bg-brand-400'
                      }`}
                      style={{ width: `${Math.max(used > 0 ? 4 : 0, pct)}%` }}
                    />
                  </div>
                )}
              </div>
            );
          })}
        </div>
        <div className="hidden overflow-x-auto sm:block">
          <table className="data-table data-table-compact w-full">
            <thead>
              <tr>
                <th className="text-left">Resource</th>
                <th className="text-right">Current usage</th>
                <th className="text-right">Plan limit</th>
                <th className="hidden min-[600px]:table-cell w-40 text-left">Utilization</th>
                <th className="text-left">State</th>
              </tr>
            </thead>
            <tbody>
              {TENANT_USAGE_FIELDS.map(field => {
                const { used, label } = usageValueFor(field.key);
                const max = allowances?.[field.key];
                const pct = getUsagePercent(used, max);
                const tone = getUsageTone(used, max);
                return (
                  <tr key={field.key}>
                    <td>
                      <div className="font-medium text-slate-900 dark:text-slate-100">
                        {field.label}
                      </div>
                      <div className="text-xs text-slate-500 dark:text-slate-400">
                        {field.hint}
                        {field.key === 'monthlyPrimeAiTokens'
                          ? ` · Period ${usage.primeAiPeriod}`
                          : ''}
                      </div>
                    </td>
                    <td className="numeric-cell font-mono tabular-nums">{label}</td>
                    <td className="numeric-cell font-mono tabular-nums">
                      {max === null || max === undefined ? (
                        <span className="font-sans text-xs text-slate-500 dark:text-slate-400">No limit</span>
                      ) : (
                        formatLimitNumber(max, field.format)
                      )}
                    </td>
                    <td className="hidden min-[600px]:table-cell">
                      {pct !== null && (
                        <div
                          className="h-2 w-full overflow-hidden rounded bg-slate-100 dark:bg-white/10"
                          aria-label={`${field.label} utilization ${pct}%`}
                        >
                          <div
                            className={`h-full rounded transition-all duration-200 ${
                              tone === 'critical'
                                ? 'bg-rose-600 dark:bg-rose-400'
                                : tone === 'warning'
                                  ? 'bg-amber-500 dark:bg-amber-400'
                                  : 'bg-brand-600 dark:bg-brand-400'
                            }`}
                            style={{ width: `${Math.max(used > 0 ? 4 : 0, pct)}%` }}
                          />
                        </div>
                      )}
                    </td>
                    <td>
                      {tone === 'critical' ? (
                        <StatusBadge tone="danger" showIcon>
                          Limit reached
                        </StatusBadge>
                      ) : tone === 'warning' ? (
                        <StatusBadge tone="warning" showIcon>
                          Approaching limit
                        </StatusBadge>
                      ) : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <div className="border-t border-slate-100 px-4 py-2 text-xs text-slate-500 dark:border-white/[0.06] dark:text-slate-400">
          Note: Branch counts are not currently tracked by the subscription usage API. Purchased extra seats (billed on renewal) and admin-granted bonus seats (never billed) are both reflected in the effective seat limit above.
        </div>
      </Panel>

      {/* Included Features */}
      <Panel
        title={`Included modules & features (${current.features.length})`}
        description="Server-resolved entitlements enabled for your active subscription."
      >
        {current.features.length === 0 ? (
          <EmptyState
            title="No module entitlements enabled"
            description="Active feature entitlements will appear here once your plan is provisioned."
          />
        ) : (
          <div className="grid grid-cols-1 gap-x-4 gap-y-1.5 text-xs sm:grid-cols-2 lg:grid-cols-3">
            {current.features.map(key => (
              <div
                key={key}
                className="flex items-baseline justify-between gap-2 border-b border-slate-100 py-1 dark:border-white/[0.05]"
              >
                <span className="font-medium text-slate-800 dark:text-slate-200">
                  {formatEntitlementLabel(key)}
                </span>
                <span className="shrink-0 font-mono text-xs text-slate-500">{key}</span>
              </div>
            ))}
          </div>
        )}
      </Panel>
    </div>
  );
};
