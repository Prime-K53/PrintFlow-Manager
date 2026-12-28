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
  formatEntitlementLabel,
  formatLimitNumber,
  formatShortDate,
  getRemainingDays,
  getTenantStatusMeta,
  getUsagePercent,
  getUsageTone,
  TENANT_USAGE_FIELDS,
} from './tenantSubscriptionHelpers';

interface TenantSubscriptionOverviewSectionProps {
  current: TenantCurrentSubscriptionResponse;
  plans: TenantPublicPlan[];
  onOpenPlans: () => void;
  onOpenBilling: () => void;
  onOpenCancel: () => void;
}

export const TenantSubscriptionOverviewSection: React.FC<
  TenantSubscriptionOverviewSectionProps
> = ({ current, plans, onOpenPlans, onOpenBilling, onOpenCancel }) => {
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
          label: `${usage.primeAiTotalTokens.toLocaleString()} tok`,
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
        <InlineAlert tone="warning">
          <strong>Subscription cancelled.</strong> Existing data remains readable. Contact your Business Owner or submit a new subscription request to restore write access.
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
          <strong>Grace period active.</strong> Your billing period ended and writable access continues temporarily until{' '}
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
        <InlineAlert tone="warning">
          <strong>Cancellation scheduled.</strong> Your subscription will end after{' '}
          <strong className="font-mono">{formatShortDate(current.currentPeriodEnd ?? current.trialEndsAt)}</strong>{' '}
          and move to read-only mode. Self-service undo is not currently available; contact support to keep this subscription active.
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

      {/* Summary Grid */}
      <div className="grid grid-cols-1 gap-px overflow-hidden rounded-xl border border-slate-200 bg-slate-200 sm:grid-cols-2 lg:grid-cols-4 dark:border-white/10 dark:bg-white/10">
        <div className="bg-white px-4 py-3.5 dark:bg-slate-900">
          <div className="text-caption font-medium text-slate-600 dark:text-slate-400">
            Current plan
          </div>
          <div className="mt-1 text-lg font-semibold text-slate-900 dark:text-slate-50">
            {current.planDisplayName || (current.isTestDemo ? 'Test / Demo' : 'None')}
          </div>
          <div className="mt-0.5 text-2xs capitalize text-slate-500 dark:text-slate-400">
            {sub?.billingCycle ? `${sub.billingCycle} cycle` : current.classification}
          </div>
        </div>

        <div className="bg-white px-4 py-3.5 dark:bg-slate-900">
          <div className="text-caption font-medium text-slate-600 dark:text-slate-400">
            Subscription status
          </div>
          <div className="mt-1.5">
            <StatusBadge tone={statusMeta.tone} showIcon>
              {statusMeta.label}
            </StatusBadge>
          </div>
          <div className="mt-1 text-2xs text-slate-500 dark:text-slate-400">
            {current.isWritable ? 'Writable access' : 'Read-only access'}
          </div>
        </div>

        <div className="bg-white px-4 py-3.5 dark:bg-slate-900">
          <div className="text-caption font-medium text-slate-600 dark:text-slate-400">
            {current.status === 'trial' ? 'Trial remaining' : 'Period expiration'}
          </div>
          <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-slate-900 dark:text-slate-50">
            {current.status === 'trial' && trialDaysLeft !== null
              ? `${trialDaysLeft} day${trialDaysLeft === 1 ? '' : 's'}`
              : formatShortDate(current.currentPeriodEnd ?? current.graceEndsAt ?? sub?.endsAt)}
          </div>
          <div className="mt-0.5 text-2xs tabular-nums text-slate-500 dark:text-slate-400">
            {current.status === 'trial'
              ? `Ends ${formatShortDate(current.trialEndsAt)}`
              : periodDaysLeft !== null
                ? `${periodDaysLeft} day${periodDaysLeft === 1 ? '' : 's'} remaining`
                : `Started ${formatShortDate(sub?.startedAt)}`}
          </div>
        </div>

        <div className="bg-white px-4 py-3.5 dark:bg-slate-900">
          <div className="text-caption font-medium text-slate-600 dark:text-slate-400">
            Your billing role
          </div>
          <div className="mt-1 text-sm font-semibold text-slate-900 dark:text-slate-50">
            {authority.isOwner
              ? 'Business Owner'
              : authority.isBillingAdmin
                ? 'Billing Administrator'
                : authority.isPlatformAdmin
                  ? 'Authorized Admin'
                  : 'Read-only viewer'}
          </div>
          <div className="mt-0.5 text-2xs text-slate-500 dark:text-slate-400">
            {authority.canManageBilling
              ? 'May manage plans, invoices & payments'
              : 'Contact owner to make billing changes'}
          </div>
        </div>
      </div>

      {/* Subscription Dates & Actions */}
      <Panel
        title="Subscription details & actions"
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
        <dl className="grid grid-cols-2 gap-4 text-xs sm:grid-cols-4">
          <div>
            <dt className="text-2xs text-slate-500 dark:text-slate-400">Subscription started</dt>
            <dd className="mt-0.5 font-mono font-medium tabular-nums text-slate-900 dark:text-slate-100">
              {formatShortDate(sub?.startedAt)}
            </dd>
          </div>
          <div>
            <dt className="text-2xs text-slate-500 dark:text-slate-400">Current period end</dt>
            <dd className="mt-0.5 font-mono font-medium tabular-nums text-slate-900 dark:text-slate-100">
              {formatShortDate(current.currentPeriodEnd)}
            </dd>
          </div>
          <div>
            <dt className="text-2xs text-slate-500 dark:text-slate-400">Trial end</dt>
            <dd className="mt-0.5 font-mono font-medium tabular-nums text-slate-900 dark:text-slate-100">
              {formatShortDate(current.trialEndsAt)}
            </dd>
          </div>
          <div>
            <dt className="text-2xs text-slate-500 dark:text-slate-400">Grace period end</dt>
            <dd className="mt-0.5 font-mono font-medium tabular-nums text-slate-900 dark:text-slate-100">
              {formatShortDate(current.graceEndsAt)}
            </dd>
          </div>
        </dl>
      </Panel>

      {/* Usage & Allowances */}
      <Panel
        title="Resource limits & live usage"
        description="Measured from server records. Plan allowances are enforced server-side on every write operation."
        bodyClassName="p-0"
      >
        <div className="overflow-x-auto">
          <table className="data-table data-table-compact w-full">
            <thead>
              <tr>
                <th className="text-left">Resource</th>
                <th className="text-right">Current usage</th>
                <th className="text-right">Plan limit</th>
                <th className="w-40 text-left">Utilization</th>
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
                      <div className="text-2xs text-slate-500 dark:text-slate-400">
                        {field.hint}
                        {field.key === 'monthlyPrimeAiTokens'
                          ? ` · Period ${usage.primeAiPeriod}`
                          : ''}
                      </div>
                    </td>
                    <td className="numeric-cell font-mono tabular-nums">{label}</td>
                    <td className="numeric-cell font-mono tabular-nums">
                      {formatLimitNumber(max, field.format)}
                    </td>
                    <td>
                      {pct === null ? (
                        <span className="text-2xs text-slate-500 dark:text-slate-400">Unlimited</span>
                      ) : (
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
                      ) : (
                        <span className="text-2xs text-slate-500 dark:text-slate-400">Within limit</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <div className="border-t border-slate-100 px-4 py-2 text-2xs text-slate-500 dark:border-white/[0.06] dark:text-slate-400">
          Note: Branch counts are not currently tracked by the subscription usage API. Extra seats granted via platform override are already reflected in the effective seat limit above.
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
                <span className="shrink-0 font-mono text-2xs text-slate-400">{key}</span>
              </div>
            ))}
          </div>
        )}
      </Panel>
    </div>
  );
};
