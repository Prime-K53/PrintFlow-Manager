import React, { useState } from 'react';
import { RefreshCw } from 'lucide-react';
import {
  platformSubscriptionsApi,
  type EvidenceConsistencyReport,
  type PlatformOverviewResponse,
  type StorageReadinessReport,
  type StorageReadinessState,
} from '../../../services/platformSubscriptionsApi';
import {
  Button,
  EmptyState,
  ErrorState,
  LoadingState,
  Panel,
  StatusBadge,
} from '../../common/ui';
import {
  formatMoneyString,
  formatShortDate,
  getStatusMeta,
} from './subscriptionUiHelpers';

interface PlatformOverviewSectionProps {
  overview: PlatformOverviewResponse | null;
  loading: boolean;
  error: string | null;
  expiringWindowDays: number;
  onExpiringWindowChange: (days: number) => void;
  onRetry: () => void;
  onInspectCompany: (companyId: number) => void;
  onJumpToTenants: (statusFilter?: string) => void;
  onJumpToPayments: () => void;
  onJumpToInvoices?: (eligibility?: 'all' | 'ineligible') => void;
  onJumpToPlans: () => void;
  onJumpToSellerProfile?: () => void;
  onJumpToNotifications?: () => void;
}

interface KpiItem {
  label: string;
  value: string | number;
  detail: string;
  tone?: 'default' | 'success' | 'warning' | 'danger';
  onClick?: () => void;
}

const VALUE_TONE_CLASS: Record<NonNullable<KpiItem['tone']>, string> = {
  default: 'text-slate-900 dark:text-slate-50',
  success: 'text-emerald-700 dark:text-emerald-400',
  warning: 'text-amber-700 dark:text-amber-400',
  danger: 'text-rose-700 dark:text-rose-400',
};

export const PlatformOverviewSection: React.FC<PlatformOverviewSectionProps> = ({
  overview,
  loading,
  error,
  expiringWindowDays,
  onExpiringWindowChange,
  onRetry,
  onInspectCompany,
  onJumpToTenants,
  onJumpToPayments,
  onJumpToInvoices,
  onJumpToPlans,
  onJumpToSellerProfile,
  onJumpToNotifications,
}) => {
  const [storageReadiness, setStorageReadiness] = useState<StorageReadinessReport | null>(null);
  const [storageConsistency, setStorageConsistency] = useState<EvidenceConsistencyReport | null>(null);
  const [storageBusy, setStorageBusy] = useState(false);
  const [storageError, setStorageError] = useState<string | null>(null);

  const storageStateLabel = (state: StorageReadinessState): string => {
    switch (state) {
      case 'verified_operational':
        return 'Verified operational';
      case 'configured_unverified':
        return 'Configured · Unverified';
      case 'private_access_invalid':
        return 'Private access invalid';
      case 'credentials_invalid':
        return 'Credentials invalid';
      case 'credentials_missing':
        return 'Credentials missing';
      case 'provider_unavailable':
        return 'Provider unavailable';
      case 'not_configured':
      default:
        return 'Not configured';
    }
  };

  const handleCheckStorage = async (probeLive: boolean) => {
    setStorageBusy(true);
    setStorageError(null);
    try {
      if (probeLive) {
        const res = await platformSubscriptionsApi.probeStorageReadiness();
        setStorageReadiness(res.readiness);
      } else {
        const res = await platformSubscriptionsApi.getStorageReadiness({ includeConsistency: true });
        setStorageReadiness(res.readiness);
        setStorageConsistency(res.consistency ?? null);
      }
    } catch (err: any) {
      setStorageError(err?.message || 'Unable to inspect payment evidence storage readiness.');
    } finally {
      setStorageBusy(false);
    }
  };

  if (error && !overview) {
    return (
      <ErrorState
        title="Unable to load subscription overview"
        message={error}
        onRetry={onRetry}
      />
    );
  }

  if (loading && !overview) {
    return <LoadingState label="Loading platform subscription metrics…" rows={5} immediate />;
  }

  if (!overview) {
    return (
      <EmptyState
        title="No overview data available"
        description="Retry loading to retrieve live platform subscription metrics."
        action={
          <Button variant="secondary" size="sm" onClick={onRetry} icon={<RefreshCw className="h-3.5 w-3.5" />}>
            Reload overview
          </Button>
        }
      />
    );
  }

  const { totals, outstandingInvoices, payments, planDistribution, expiringSoon, launchReadiness, commercialReadiness } = overview;
  const maxPlanTenants = Math.max(1, ...planDistribution.map(p => p.tenantCount));
  const unpricedCount = launchReadiness?.unpricedActivePlansCount ?? 0;
  const ineligibleOpenCount = launchReadiness?.ineligibleOpenInvoicesCount ?? 0;
  const restrictedTenantsCount = totals.suspendedSubscriptions + totals.readOnlySubscriptions;
  const hasAlerts =
    unpricedCount > 0 ||
    ineligibleOpenCount > 0 ||
    payments.pendingVerificationCount > 0 ||
    restrictedTenantsCount > 0;

  const kpis: KpiItem[] = [
    {
      label: 'Total subscribed tenants',
      value: totals.totalSubscribedTenants,
      detail: `${totals.totalCompanies} companies · ${totals.demoCompanies} demo · ${totals.missingSubscriptions} missing`,
      onClick: () => onJumpToTenants(),
    },
    {
      label: 'Active subscriptions',
      value: totals.activeSubscriptions,
      detail:
        totals.overrideActiveCount > 0
          ? `${totals.overrideActiveCount} with active override${(totals.overrideExpiredCount ?? 0) > 0 ? ` · ${totals.overrideExpiredCount} expired` : ''}`
          : (totals.overrideExpiredCount ?? 0) > 0
            ? `No active overrides (${totals.overrideExpiredCount} expired)`
            : 'No active overrides',
      tone: 'success',
      onClick: () => onJumpToTenants('active'),
    },
    {
      label: 'Trial subscriptions',
      value: totals.trialSubscriptions,
      detail: `${totals.pendingPaymentSubscriptions} pending payment`,
      onClick: () => onJumpToTenants('trial'),
    },
    {
      label: 'Expired subscriptions',
      value: totals.expiredSubscriptions,
      detail: `${totals.graceSubscriptions} grace · ${totals.readOnlySubscriptions} read-only`,
      tone: totals.expiredSubscriptions > 0 ? 'warning' : 'default',
      onClick: () => onJumpToTenants('read_only'),
    },
    {
      label: 'Suspended subscriptions',
      value: totals.suspendedSubscriptions,
      detail: `${totals.cancelledSubscriptions} cancelled`,
      tone: totals.suspendedSubscriptions > 0 ? 'danger' : 'default',
      onClick: () => onJumpToTenants('suspended'),
    },
    {
      label: `Expiring in ${overview.expiringWithinDays} days`,
      value: totals.expiringWithinWindow,
      detail: 'Active & trial renewals approaching',
      tone: totals.expiringWithinWindow > 0 ? 'warning' : 'default',
    },
    {
      label: 'Pending payment verification',
      value: payments.pendingVerificationCount,
      detail: formatMoneyString(payments.pendingAmount, outstandingInvoices.currency),
      tone: payments.pendingVerificationCount > 0 ? 'warning' : 'default',
      onClick: onJumpToPayments,
    },
    {
      label: 'Outstanding invoices',
      value: outstandingInvoices.totalCount,
      detail: `${formatMoneyString(outstandingInvoices.outstandingAmount, outstandingInvoices.currency)} (${outstandingInvoices.openCount} open${(outstandingInvoices.rejectedCount ?? 0) > 0 ? ` · ${outstandingInvoices.rejectedCount} rejected` : ''})`,
      tone: outstandingInvoices.totalCount > 0 ? 'warning' : 'default',
      onClick: () => (onJumpToInvoices ? onJumpToInvoices('all') : onJumpToPayments()),
    },
  ];

  return (
    <div className="space-y-5">
      {error && (
        <ErrorState
          title="Refresh failed — showing last loaded figures"
          message={error}
          onRetry={onRetry}
          retryLabel="Retry refresh"
        />
      )}

      {hasAlerts && (
        <div
          role="region"
          aria-label="Launch readiness and billing alerts"
          className="space-y-2 rounded-xl border border-amber-200 bg-amber-50/70 p-3.5 dark:border-amber-500/30 dark:bg-amber-500/10"
        >
          <div className="text-caption font-semibold text-amber-950 dark:text-amber-100">
            Launch readiness &amp; action alerts
          </div>
          <div className="space-y-2">
            {unpricedCount > 0 && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-200/80 bg-white/80 px-3 py-2 text-caption text-slate-800 dark:border-amber-500/20 dark:bg-slate-900/60 dark:text-slate-200">
                <span>
                  <strong>{unpricedCount} active plan{unpricedCount === 1 ? '' : 's'}</strong> still have placeholder (0.00) pricing.
                </span>
                <Button variant="secondary" size="sm" onClick={onJumpToPlans}>
                  Configure pricing
                </Button>
              </div>
            )}
            {ineligibleOpenCount > 0 && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-rose-200/80 bg-white/80 px-3 py-2 text-caption text-slate-800 dark:border-rose-500/30 dark:bg-slate-900/60 dark:text-slate-200">
                <span>
                  <strong>{ineligibleOpenCount} open invoice{ineligibleOpenCount === 1 ? '' : 's'}</strong> are currently ineligible for activation and should be reviewed or voided.
                </span>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => (onJumpToInvoices ? onJumpToInvoices('ineligible') : onJumpToPayments())}
                >
                  Review ineligible invoices
                </Button>
              </div>
            )}
            {payments.pendingVerificationCount > 0 && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-200/80 bg-white/80 px-3 py-2 text-caption text-slate-800 dark:border-amber-500/20 dark:bg-slate-900/60 dark:text-slate-200">
                <span>
                  <strong>{payments.pendingVerificationCount} manual payment{payments.pendingVerificationCount === 1 ? '' : 's'}</strong> awaiting verification ({formatMoneyString(payments.pendingAmount, outstandingInvoices.currency)}).
                </span>
                <Button variant="secondary" size="sm" onClick={onJumpToPayments}>
                  Review payments
                </Button>
              </div>
            )}
            {restrictedTenantsCount > 0 && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-white/80 px-3 py-2 text-caption text-slate-800 dark:border-white/10 dark:bg-slate-900/60 dark:text-slate-200">
                <span>
                  <strong>{restrictedTenantsCount} tenant{restrictedTenantsCount === 1 ? '' : 's'}</strong> currently restricted ({totals.suspendedSubscriptions} suspended, {totals.readOnlySubscriptions} read-only).
                </span>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() =>
                    onJumpToTenants(totals.suspendedSubscriptions > 0 ? 'suspended' : 'read_only')
                  }
                >
                  View tenants
                </Button>
              </div>
            )}
          </div>
        </div>
      )}

      {commercialReadiness && (
        <Panel
          title="Commercial configuration readiness"
          description="Configuration readiness is evaluated fail-closed separately from live commercial launch sign-off."
          actions={
            <StatusBadge
              tone={commercialReadiness.commercialActivationReady ? 'info' : 'warning'}
              showIcon
            >
              {commercialReadiness.commercialActivationReady
                ? 'Config ready · Launch pending'
                : `Blocked (${commercialReadiness.summary.blockedCount})`}
            </StatusBadge>
          }
          bodyClassName="p-0"
        >
          <ul className="divide-y divide-slate-100 dark:divide-white/[0.06]">
            {commercialReadiness.checks.map(check => {
              const badgeTone =
                check.status === 'ready'
                  ? 'success'
                  : check.status === 'blocked'
                    ? 'warning'
                    : 'neutral';
              const badgeLabel =
                check.status === 'ready'
                  ? 'Ready'
                  : check.status === 'blocked'
                    ? 'Blocked'
                    : 'Pending verification';
              const handleAction =
                check.actionTab === 'platform-plans'
                  ? onJumpToPlans
                  : check.actionTab === 'platform-seller-profile' && onJumpToSellerProfile
                    ? onJumpToSellerProfile
                    : check.actionTab === 'platform-notifications' && onJumpToNotifications
                      ? onJumpToNotifications
                      : check.actionTab === 'platform-payments'
                        ? () => (onJumpToInvoices ? onJumpToInvoices('ineligible') : onJumpToPayments())
                        : undefined;
              const actionLabel =
                check.actionTab === 'platform-plans'
                  ? 'Open plans'
                  : check.actionTab === 'platform-seller-profile'
                    ? 'Open seller profile'
                    : check.actionTab === 'platform-notifications'
                      ? 'Open notifications'
                      : check.actionTab === 'platform-payments'
                        ? 'Review invoices'
                        : undefined;
              return (
                <li
                  key={check.id}
                  className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 text-caption"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium text-slate-900 dark:text-slate-100">
                        {check.label}
                      </span>
                      <StatusBadge tone={badgeTone}>{badgeLabel}</StatusBadge>
                    </div>
                    <p className="mt-0.5 text-2xs text-slate-600 dark:text-slate-400">
                      {check.detail}
                    </p>
                  </div>
                  {handleAction && actionLabel && check.status === 'blocked' && (
                    <Button variant="secondary" size="sm" onClick={handleAction}>
                      {actionLabel}
                    </Button>
                  )}
                  {check.id === 'evidence_storage' && (
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={storageBusy}
                        onClick={() => handleCheckStorage(false)}
                      >
                        Check storage
                      </Button>
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={storageBusy}
                        onClick={() => handleCheckStorage(true)}
                      >
                        Verify bucket access
                      </Button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
          {(storageReadiness || storageError) && (
            <div className="border-t border-slate-100 bg-slate-50/70 px-4 py-2.5 text-2xs dark:border-white/[0.06] dark:bg-slate-800/40">
              {storageError && (
                <p className="text-rose-700 dark:text-rose-300" role="alert">
                  {storageError}
                </p>
              )}
              {storageReadiness && (
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium text-slate-800 dark:text-slate-200">
                      Storage status:
                    </span>
                    <StatusBadge
                      tone={
                        storageReadiness.state === 'verified_operational'
                          ? 'success'
                          : storageReadiness.state === 'configured_unverified'
                            ? 'neutral'
                            : 'warning'
                      }
                    >
                      {storageStateLabel(storageReadiness.state)}
                    </StatusBadge>
                    <span className="text-slate-600 dark:text-slate-400">
                      {storageReadiness.durable ? 'Durable private bucket' : 'Non-durable / unverified'}
                    </span>
                    <span className="text-slate-600 dark:text-slate-400">
                      — {storageReadiness.detail}
                    </span>
                  </div>
                  {storageConsistency && (
                    <span className="font-mono text-slate-600 dark:text-slate-400">
                      Checked: {storageConsistency.checkedMetadataCount} · Missing: {storageConsistency.missingObjectCount} · Unreferenced: {storageConsistency.unreferencedLocalFileCount}
                    </span>
                  )}
                </div>
              )}
            </div>
          )}
        </Panel>
      )}

      {/* Compact single-elevation KPI grid with hairline dividers */}
      <div className="grid grid-cols-1 gap-px overflow-hidden rounded-xl border border-slate-200 bg-slate-200 sm:grid-cols-2 lg:grid-cols-4 dark:border-white/10 dark:bg-white/10">
        {kpis.map(item => {
          const content = (
            <div className="flex h-full flex-col justify-between gap-1.5 bg-white px-4 py-3.5 text-left transition-colors hover:bg-slate-50/80 dark:bg-slate-900 dark:hover:bg-slate-800/70">
              <div className="text-caption font-medium text-slate-600 dark:text-slate-400">
                {item.label}
              </div>
              <div
                className={`font-mono text-2xl font-semibold leading-tight tracking-tight tabular-nums ${VALUE_TONE_CLASS[item.tone ?? 'default']}`}
              >
                {item.value}
              </div>
              <div className="text-2xs text-slate-500 tabular-nums dark:text-slate-400">
                {item.detail}
              </div>
            </div>
          );

          if (item.onClick) {
            return (
              <button
                key={item.label}
                type="button"
                onClick={item.onClick}
                className="h-full w-full text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand-500"
              >
                {content}
              </button>
            );
          }

          return <div key={item.label}>{content}</div>;
        })}
      </div>

      <div className="grid grid-cols-1 gap-5 xl:grid-cols-3">
        {/* Subscription Distribution by Plan */}
        <Panel
          className="xl:col-span-2"
          title="Subscription distribution by plan"
          description="Live subscriber counts grouped by configured subscription plan."
          actions={
            <Button variant="secondary" size="sm" onClick={onJumpToPlans}>
              Manage plans
            </Button>
          }
          bodyClassName="p-0"
        >
          {planDistribution.length === 0 ? (
            <EmptyState
              title="No subscription plans found"
              description="No plans are configured yet."
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="data-table data-table-compact w-full">
                <thead>
                  <tr>
                    <th className="text-left">Plan</th>
                    <th className="text-left">Availability</th>
                    <th className="text-right">Tenants</th>
                    <th className="text-right">Active</th>
                    <th className="text-right">Trial</th>
                    <th className="w-36 text-left">Share</th>
                  </tr>
                </thead>
                <tbody>
                  {planDistribution.map(plan => {
                    const pct = Math.round((plan.tenantCount / maxPlanTenants) * 100);
                    return (
                      <tr key={plan.planId}>
                        <td className="font-medium text-slate-900 dark:text-slate-100">
                          <div>{plan.displayName}</div>
                          <div className="font-mono text-2xs text-slate-500 dark:text-slate-400">
                            {plan.planSlug}
                            {plan.isQuoteOnly ? ' · Quote only' : ''}
                          </div>
                        </td>
                        <td className="text-caption text-slate-600 dark:text-slate-300">
                          {plan.isActive ? 'Active plan' : 'Inactive'}
                        </td>
                        <td className="numeric-cell font-mono tabular-nums">{plan.tenantCount}</td>
                        <td className="numeric-cell font-mono tabular-nums">{plan.activeCount}</td>
                        <td className="numeric-cell font-mono tabular-nums">{plan.trialCount}</td>
                        <td>
                          <div className="h-2 w-full overflow-hidden rounded bg-slate-100 dark:bg-white/10" aria-hidden="true">
                            <div
                              className="h-full rounded bg-brand-600 transition-all duration-200 dark:bg-brand-400"
                              style={{ width: `${plan.tenantCount > 0 ? Math.max(4, pct) : 0}%` }}
                            />
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </Panel>

        {/* Expiring Soon */}
        <Panel
          title="Approaching expiration"
          description="Active and trial subscriptions expiring within the selected window."
          actions={
            <label className="flex items-center gap-1.5 text-2xs font-medium text-slate-600 dark:text-slate-300">
              <span className="sr-only">Expiration window</span>
              <select
                aria-label="Expiration window"
                value={expiringWindowDays}
                onChange={e => onExpiringWindowChange(Number(e.target.value))}
                className="h-8 rounded-md border border-slate-200 bg-white px-2 text-2xs font-medium text-slate-800 dark:border-white/15 dark:bg-slate-900 dark:text-slate-100"
              >
                <option value={7}>7 days</option>
                <option value={14}>14 days</option>
                <option value={30}>30 days</option>
                <option value={60}>60 days</option>
                <option value={90}>90 days</option>
              </select>
            </label>
          }
          bodyClassName="p-0"
        >
          {expiringSoon.length === 0 ? (
            <EmptyState
              title="No subscriptions expiring soon"
              description={`No active or trial subscriptions expire within the next ${overview.expiringWithinDays} days.`}
            />
          ) : (
            <ul className="divide-y divide-slate-100 dark:divide-white/[0.06]">
              {expiringSoon.map(item => {
                const meta = getStatusMeta(item.status);
                return (
                  <li
                    key={`${item.companyId}-${item.expiresAt}`}
                    className="flex items-center justify-between gap-3 px-4 py-2.5 text-xs hover:bg-slate-50/80 dark:hover:bg-white/[0.03]"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="font-mono font-semibold text-slate-900 tabular-nums dark:text-slate-100">
                          Tenant #{item.companyId}
                        </span>
                        <StatusBadge tone={meta.tone} showIcon>
                          {meta.label}
                        </StatusBadge>
                      </div>
                      <div className="mt-0.5 text-2xs text-slate-500 tabular-nums dark:text-slate-400">
                        {item.planSlug || 'No plan'} · Ends {formatShortDate(item.expiresAt)}
                      </div>
                    </div>
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => onInspectCompany(item.companyId)}
                    >
                      Inspect
                    </Button>
                  </li>
                );
              })}
            </ul>
          )}
        </Panel>
      </div>

      {/* Payment Queue Summary Footnote */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 bg-slate-50/70 px-4 py-2.5 text-caption text-slate-600 dark:border-white/10 dark:bg-white/[0.03] dark:text-slate-300">
        <div className="tabular-nums">
          Payment decisions recorded: <strong className="text-slate-900 dark:text-white">{payments.approvedCount}</strong> approved
          <span aria-hidden="true"> · </span>
          <strong className="text-slate-900 dark:text-white">{payments.rejectedCount}</strong> rejected
          <span aria-hidden="true"> · </span>
          Updated {new Date(overview.generatedAt).toLocaleString()}
        </div>
        <Button variant="ghost" size="sm" onClick={onRetry} icon={<RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />}>
          Refresh metrics
        </Button>
      </div>
    </div>
  );
};
