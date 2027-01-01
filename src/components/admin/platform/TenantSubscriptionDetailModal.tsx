import React, { useCallback, useEffect, useId, useState } from 'react';
import { RefreshCw, ShieldAlert } from 'lucide-react';
import {
  platformSubscriptionsApi,
  type CompanySubscriptionRecord,
  type PlatformCompanySubscriptionDetail,
  type PlatformInvoiceRow,
  type PlatformPaymentRow,
  type PlatformPlan,
  type SubscriptionAuditEventRow,
} from '../../../services/platformSubscriptionsApi';
import {
  Button,
  EmptyState,
  ErrorState,
  InlineAlert,
  LoadingState,
  ModalBody,
  ModalHeader,
  ModalShell,
  StatusBadge,
  Tabs,
} from '../../common/ui';
import { Pagination } from '../../common/Pagination';
import { LifecycleActionDialog } from './LifecycleActionDialog';
import {
  ALLOWANCE_FIELD_META,
  extractApiErrorInfo,
  formatActivationSource,
  formatBytesCompact,
  formatDateTime,
  formatMoneyString,
  formatShortDate,
  getPermittedLifecycleActions,
  getStatusMeta,
  LIFECYCLE_ACTION_META,
  type LifecycleAction,
} from './subscriptionUiHelpers';

type DetailTab = 'overview' | 'invoices' | 'payments' | 'history';

interface TenantSubscriptionDetailModalProps {
  companyId: number | null;
  plans: PlatformPlan[];
  initialAction?: LifecycleAction | null;
  onClose: () => void;
  onDataMutated: (message: string) => void;
}

export const TenantSubscriptionDetailModal: React.FC<TenantSubscriptionDetailModalProps> = ({
  companyId,
  plans,
  initialAction = null,
  onClose,
  onDataMutated,
}) => {
  const titleId = useId();
  const [tab, setTab] = useState<DetailTab>('overview');
  const [detail, setDetail] = useState<PlatformCompanySubscriptionDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [actionBanner, setActionBanner] = useState<string | null>(null);
  const [activeAction, setActiveAction] = useState<LifecycleAction | null>(null);

  const [invoices, setInvoices] = useState<PlatformInvoiceRow[]>([]);
  const [invoicesTotal, setInvoicesTotal] = useState(0);
  const [invoicesPage, setInvoicesPage] = useState(1);
  const [invoicesLoading, setInvoicesLoading] = useState(false);
  const [invoicesError, setInvoicesError] = useState<string | null>(null);

  const [payments, setPayments] = useState<PlatformPaymentRow[]>([]);
  const [paymentsTotal, setPaymentsTotal] = useState(0);
  const [paymentsPage, setPaymentsPage] = useState(1);
  const [paymentsLoading, setPaymentsLoading] = useState(false);
  const [paymentsError, setPaymentsError] = useState<string | null>(null);

  const [history, setHistory] = useState<SubscriptionAuditEventRow[]>([]);
  const [historyTotal, setHistoryTotal] = useState(0);
  const [historyPage, setHistoryPage] = useState(1);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);

  const loadDetail = useCallback(async (id: number) => {
    setLoading(true);
    setError(null);
    try {
      const res = await platformSubscriptionsApi.getCompanySubscription(id);
      setDetail(res);
    } catch (err) {
      setError(extractApiErrorInfo(err).message);
    } finally {
      setLoading(false);
    }
  }, []);

  const loadInvoices = useCallback(async (id: number, page: number) => {
    setInvoicesLoading(true);
    setInvoicesError(null);
    try {
      const res = await platformSubscriptionsApi.getCompanyInvoices(id, { page, limit: 25 });
      setInvoices(res.invoices);
      setInvoicesTotal(res.pagination.total);
    } catch (err) {
      setInvoicesError(extractApiErrorInfo(err).message);
    } finally {
      setInvoicesLoading(false);
    }
  }, []);

  const loadPayments = useCallback(async (id: number, page: number) => {
    setPaymentsLoading(true);
    setPaymentsError(null);
    try {
      const res = await platformSubscriptionsApi.getCompanyPayments(id, { page, limit: 25 });
      setPayments(res.payments);
      setPaymentsTotal(res.pagination.total);
    } catch (err) {
      setPaymentsError(extractApiErrorInfo(err).message);
    } finally {
      setPaymentsLoading(false);
    }
  }, []);

  const loadHistory = useCallback(async (id: number, page: number) => {
    setHistoryLoading(true);
    setHistoryError(null);
    try {
      const res = await platformSubscriptionsApi.getCompanyHistory(id, { page, limit: 25 });
      setHistory(res.events);
      setHistoryTotal(res.pagination.total);
    } catch (err) {
      setHistoryError(extractApiErrorInfo(err).message);
    } finally {
      setHistoryLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!companyId) return;
    setTab('overview');
    setActionBanner(null);
    setActiveAction(initialAction ?? null);
    setInvoicesPage(1);
    setPaymentsPage(1);
    setHistoryPage(1);
    void loadDetail(companyId);
  }, [companyId, initialAction, loadDetail]);

  useEffect(() => {
    if (!companyId) return;
    if (tab === 'invoices') void loadInvoices(companyId, invoicesPage);
    if (tab === 'payments') void loadPayments(companyId, paymentsPage);
    if (tab === 'history') void loadHistory(companyId, historyPage);
  }, [companyId, tab, invoicesPage, paymentsPage, historyPage, loadInvoices, loadPayments, loadHistory]);

  if (!companyId) return null;

  const sub = detail?.subscription ?? null;
  const statusMeta = getStatusMeta(sub?.status ?? (detail?.isTestDemo ? 'test_demo' : detail?.effectiveStatus));
  const permittedActions = detail
    ? getPermittedLifecycleActions(sub?.status ?? null, Boolean(sub))
    : [];

  const handleActionSuccess = (
    updated: CompanySubscriptionRecord,
    action: LifecycleAction,
    idempotentReplay?: boolean
  ) => {
    setActiveAction(null);
    const label = LIFECYCLE_ACTION_META[action].label;
    const msg = `${label} confirmed for ${detail?.company.name || `Tenant #${companyId}`} (status: ${updated.status})${idempotentReplay ? ' — idempotent replay' : ''}.`;
    setActionBanner(msg);
    onDataMutated(msg);
    void loadDetail(companyId);
    if (tab === 'history') void loadHistory(companyId, 1);
  };

  const usageForKey = (key: string): string => {
    if (!detail) return '—';
    switch (key) {
      case 'maxUsers':
        return String(detail.usage.activeSeats);
      case 'maxPresses':
        return String(detail.usage.presses);
      case 'maxOpenPosShifts':
        return String(detail.usage.openPosShifts);
      case 'maxVehicles':
        return String(detail.usage.vehicles);
      case 'maxWarehouses':
        return String(detail.usage.warehouses);
      case 'maxStorageBytes':
        return formatBytesCompact(detail.usage.storageBytes);
      case 'monthlyPrimeAiTokens':
        return detail.usage.primeAiTotalTokens === 0 && detail.allowances?.monthlyPrimeAiTokens === 0
          ? 'Not included'
          : `${detail.usage.primeAiTotalTokens.toLocaleString()} tokens`;
      default:
        return '—';
    }
  };

  const limitForKey = (key: keyof NonNullable<PlatformCompanySubscriptionDetail['allowances']>): string => {
    const val = detail?.allowances?.[key];
    if (val === null || val === undefined) return 'Unlimited';
    if (key === 'maxStorageBytes') return formatBytesCompact(val);
    if (key === 'monthlyPrimeAiTokens') {
      return val <= 0 ? 'Not included' : `${val.toLocaleString()} tokens`;
    }
    return String(val);
  };

  return (
    <>
      <ModalShell open={Boolean(companyId)} onClose={onClose} titleId={titleId} size="4xl" overlayZIndex={60}>
        <ModalHeader
          titleId={titleId}
          title={detail?.company.name ?? `Tenant #${companyId}`}
          subtitle={
            detail
              ? `Slug: ${detail.company.slug} · Classification: ${detail.classification} · Created ${formatShortDate(detail.company.created_at)}`
              : 'Loading tenant subscription record…'
          }
          onClose={onClose}
        />

        <div className="border-b border-slate-200 px-4 py-2.5 sm:px-5 dark:border-white/[0.06]">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Tabs<DetailTab>
              ariaLabel="Tenant subscription detail tabs"
              value={tab}
              onChange={setTab}
              tabs={[
                { id: 'overview', label: 'Overview & Entitlements' },
                { id: 'invoices', label: 'Invoices' },
                { id: 'payments', label: 'Payments' },
                { id: 'history', label: 'History & Audit' },
              ]}
            />
            <Button
              variant="ghost"
              size="sm"
              onClick={() => void loadDetail(companyId)}
              disabled={loading}
              icon={<RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />}
            >
              Refresh
            </Button>
          </div>
        </div>

        <ModalBody>
          {actionBanner && (
            <InlineAlert tone="success" onDismiss={() => setActionBanner(null)}>
              {actionBanner}
            </InlineAlert>
          )}

          {loading && !detail ? (
            <LoadingState label="Loading tenant subscription details…" rows={5} immediate />
          ) : error && !detail ? (
            <ErrorState
              title="Unable to load tenant subscription"
              message={error}
              onRetry={() => void loadDetail(companyId)}
            />
          ) : detail ? (
            <>
              {tab === 'overview' && (
                <div className="space-y-5">
                  {detail.adminOverride?.active && (
                    <InlineAlert tone="warning">
                      <div className="flex items-start gap-2 text-caption">
                        <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
                        <div>
                          <strong>Administrative Override Active (Not a Paid Subscription).</strong>{' '}
                          {detail.adminOverride.reason && <span>Reason: {detail.adminOverride.reason}. </span>}
                          <span>
                            Admin-granted seats (free): {detail.adminOverride.extraSeats}
                            {' · '}
                            Expires: {detail.adminOverride.expiresAt ? formatDateTime(detail.adminOverride.expiresAt) : 'No expiry set'}
                          </span>
                        </div>
                      </div>
                    </InlineAlert>
                  )}

                  {detail.seatBreakdown && (
                    <dl className="grid grid-cols-2 gap-x-6 gap-y-2 rounded-lg border border-slate-200 p-3 text-xs sm:grid-cols-5 dark:border-white/10">
                      <div>
                        <dt className="text-slate-500 dark:text-slate-400">Plan base seats</dt>
                        <dd className="mt-0.5 font-mono font-semibold text-slate-900 dark:text-slate-100">
                          {detail.seatBreakdown.planBaseSeats ?? 'Unlimited'}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-slate-500 dark:text-slate-400">Purchased (billed)</dt>
                        <dd className="mt-0.5 font-mono font-semibold text-slate-900 dark:text-slate-100">
                          +{detail.seatBreakdown.purchasedExtraSeats}
                          {detail.seatBreakdown.pendingPurchasedExtraSeats !== null && (
                            <span className="ml-1 font-sans text-xs font-normal text-amber-600 dark:text-amber-400">
                              → {detail.seatBreakdown.pendingPurchasedExtraSeats} next
                            </span>
                          )}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-slate-500 dark:text-slate-400">Admin grant (free)</dt>
                        <dd className="mt-0.5 font-mono font-semibold text-slate-900 dark:text-slate-100">
                          +{detail.seatBreakdown.adminGrantSeats}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-slate-500 dark:text-slate-400">Effective limit</dt>
                        <dd className="mt-0.5 font-mono font-semibold text-slate-900 dark:text-slate-100">
                          {detail.seatBreakdown.effectiveSeatLimit ?? 'Unlimited'}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-slate-500 dark:text-slate-400">Active users</dt>
                        <dd className="mt-0.5 font-mono font-semibold text-slate-900 dark:text-slate-100">
                          {detail.seatBreakdown.activeUsers}
                        </dd>
                      </div>
                    </dl>
                  )}

                  {sub && sub.lastActivationSource && sub.lastActivationSource !== 'manual_payment' && !detail.adminOverride?.active && (
                    <InlineAlert tone="info">
                      Last access source: <strong>{formatActivationSource(sub.lastActivationSource)}</strong>. This subscription was not last activated by a verified manual payment.
                    </InlineAlert>
                  )}

                  {sub?.status === 'suspended' && sub.suspendedReason && (
                    <InlineAlert tone="error">
                      <strong>Suspended:</strong> {sub.suspendedReason} ({formatDateTime(sub.suspendedAt)})
                    </InlineAlert>
                  )}

                  {/* Summary grid */}
                  <dl className="grid grid-cols-1 gap-x-6 gap-y-3 rounded-lg border border-slate-200 p-4 text-xs sm:grid-cols-2 lg:grid-cols-4 dark:border-white/10">
                    <div>
                      <dt className="text-xs font-medium text-slate-500 dark:text-slate-400">Status</dt>
                      <dd className="mt-1">
                        <StatusBadge tone={statusMeta.tone} showIcon>
                          {statusMeta.label}
                        </StatusBadge>
                      </dd>
                    </div>
                    <div>
                      <dt className="text-xs font-medium text-slate-500 dark:text-slate-400">Current plan</dt>
                      <dd className="mt-1 font-semibold text-slate-900 dark:text-slate-100">
                        {detail.planDisplayName || 'None'}
                        {detail.planSlug && (
                          <span className="ml-1.5 font-mono text-xs font-normal text-slate-500">
                            ({detail.planSlug})
                          </span>
                        )}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-xs font-medium text-slate-500 dark:text-slate-400">Billing cycle</dt>
                      <dd className="mt-1 font-medium capitalize text-slate-900 dark:text-slate-100">
                        {sub?.billingCycle ?? '—'}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-xs font-medium text-slate-500 dark:text-slate-400">Access source</dt>
                      <dd className="mt-1 font-medium text-slate-900 dark:text-slate-100">
                        {formatActivationSource(sub?.lastActivationSource)}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-xs font-medium text-slate-500 dark:text-slate-400">Started</dt>
                      <dd className="mt-1 font-mono tabular-nums text-slate-800 dark:text-slate-200">
                        {formatShortDate(sub?.startedAt)}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-xs font-medium text-slate-500 dark:text-slate-400">Period / Trial end</dt>
                      <dd className="mt-1 font-mono tabular-nums text-slate-800 dark:text-slate-200">
                        {formatShortDate(sub?.currentPeriodEnd ?? sub?.trialEndsAt)}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-xs font-medium text-slate-500 dark:text-slate-400">Grace end</dt>
                      <dd className="mt-1 font-mono tabular-nums text-slate-800 dark:text-slate-200">
                        {formatShortDate(sub?.graceEndsAt)}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-xs font-medium text-slate-500 dark:text-slate-400">Access mode</dt>
                      <dd className="mt-1 font-medium text-slate-900 dark:text-slate-100">
                        {detail.isWritable ? 'Writable' : 'Read-only'}
                        {sub?.cancelAtPeriodEnd ? ' · Cancels at period end' : ''}
                      </dd>
                    </div>
                  </dl>

                  {/* Permitted lifecycle actions */}
                  <div className="space-y-2">
                    <div className="text-caption font-semibold text-slate-800 dark:text-slate-200">
                      Permitted administrative actions
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {permittedActions.map(action => {
                        const meta = LIFECYCLE_ACTION_META[action];
                        return (
                          <Button
                            key={action}
                            variant={meta.destructive ? 'danger' : action === 'activate' || action === 'reactivate' ? 'primary' : 'secondary'}
                            size="sm"
                            onClick={() => setActiveAction(action)}
                          >
                            {meta.label}
                          </Button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Resource Limits & Usage */}
                  <div className="space-y-2">
                    <div className="text-caption font-semibold text-slate-800 dark:text-slate-200">
                      Resource limits &amp; live usage
                    </div>
                    <div className="overflow-x-auto rounded-lg border border-slate-200 dark:border-white/10">
                      <table className="data-table data-table-compact w-full">
                        <thead>
                          <tr>
                            <th className="text-left">Resource</th>
                            <th className="text-right">Current usage</th>
                            <th className="text-right">Effective limit</th>
                          </tr>
                        </thead>
                        <tbody>
                          {ALLOWANCE_FIELD_META.map(field => (
                            <tr key={field.key}>
                              <td className="font-medium text-slate-800 dark:text-slate-200">
                                {field.label}
                              </td>
                              <td className="numeric-cell font-mono tabular-nums">
                                {usageForKey(field.key)}
                              </td>
                              <td className="numeric-cell font-mono tabular-nums">
                                {limitForKey(field.key)}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>

                  {/* Enabled Entitlements */}
                  <div className="space-y-2">
                    <div className="text-caption font-semibold text-slate-800 dark:text-slate-200">
                      Enabled entitlements ({detail.features.length})
                    </div>
                    {detail.features.length === 0 ? (
                      <p className="text-caption text-slate-500 dark:text-slate-400">
                        No feature entitlements enabled.
                      </p>
                    ) : (
                      <div className="rounded-lg border border-slate-200 p-3 font-mono text-xs leading-relaxed text-slate-700 dark:border-white/10 dark:text-slate-300">
                        {detail.features.join(' · ')}
                      </div>
                    )}
                  </div>
                </div>
              )}

              {tab === 'invoices' && (
                <div>
                  {invoicesLoading && invoices.length === 0 ? (
                    <LoadingState label="Loading invoice history…" rows={4} immediate />
                  ) : invoicesError ? (
                    <ErrorState
                      title="Unable to load invoices"
                      message={invoicesError}
                      onRetry={() => void loadInvoices(companyId, invoicesPage)}
                    />
                  ) : invoices.length === 0 ? (
                    <EmptyState
                      title="No subscription invoices"
                      description="This tenant has no subscription invoices on record."
                    />
                  ) : (
                    <div className="overflow-hidden rounded-lg border border-slate-200 dark:border-white/10">
                      <div className="overflow-x-auto">
                        <table className="data-table data-table-compact w-full">
                          <thead>
                            <tr>
                              <th className="text-left">Invoice #</th>
                              <th className="text-left">Type / Plan</th>
                              <th className="text-left">Status</th>
                              <th className="text-right">Total</th>
                              <th className="text-left">Due</th>
                              <th className="text-left">Paid</th>
                            </tr>
                          </thead>
                          <tbody>
                            {invoices.map(inv => (
                              <tr key={inv.id}>
                                <td className="font-mono text-xs font-medium">{inv.invoice_number}</td>
                                <td className="text-xs">
                                  <div>{inv.invoice_type}</div>
                                  <div className="text-xs text-slate-500">
                                    {inv.plan_display_name || inv.plan_slug || '—'} · {inv.billing_cycle || '—'}
                                  </div>
                                </td>
                                <td className="text-xs capitalize">{inv.status.replace(/_/g, ' ')}</td>
                                <td className="numeric-cell font-mono tabular-nums">
                                  {formatMoneyString(inv.total_amount, inv.currency)}
                                </td>
                                <td className="font-mono text-xs tabular-nums">{formatShortDate(inv.due_at)}</td>
                                <td className="font-mono text-xs tabular-nums">{formatShortDate(inv.paid_at)}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                      <Pagination
                        page={invoicesPage}
                        pageSize={25}
                        total={invoicesTotal}
                        onPageChange={setInvoicesPage}
                        label="invoices"
                      />
                    </div>
                  )}
                </div>
              )}

              {tab === 'payments' && (
                <div>
                  {paymentsLoading && payments.length === 0 ? (
                    <LoadingState label="Loading payment history…" rows={4} immediate />
                  ) : paymentsError ? (
                    <ErrorState
                      title="Unable to load payments"
                      message={paymentsError}
                      onRetry={() => void loadPayments(companyId, paymentsPage)}
                    />
                  ) : payments.length === 0 ? (
                    <EmptyState
                      title="No payment submissions"
                      description="This tenant has not submitted any manual subscription payments."
                    />
                  ) : (
                    <div className="overflow-hidden rounded-lg border border-slate-200 dark:border-white/10">
                      <div className="overflow-x-auto">
                        <table className="data-table data-table-compact w-full">
                          <thead>
                            <tr>
                              <th className="text-left">Reference</th>
                              <th className="text-left">Invoice</th>
                              <th className="text-left">Status</th>
                              <th className="text-right">Amount</th>
                              <th className="text-left">Submitted</th>
                              <th className="text-left">Verified</th>
                            </tr>
                          </thead>
                          <tbody>
                            {payments.map(pay => (
                              <tr key={pay.id}>
                                <td className="font-mono text-xs">
                                  {pay.normalized_reference || pay.payment_reference || `#${pay.id}`}
                                </td>
                                <td className="font-mono text-xs">{pay.invoice_number}</td>
                                <td className="text-xs">
                                  <StatusBadge
                                    tone={
                                      pay.status === 'approved'
                                        ? 'success'
                                        : pay.status === 'rejected'
                                          ? 'danger'
                                          : 'warning'
                                    }
                                    showIcon
                                  >
                                    {pay.status.replace(/_/g, ' ')}
                                  </StatusBadge>
                                </td>
                                <td className="numeric-cell font-mono tabular-nums">
                                  {formatMoneyString(pay.amount_paid, pay.currency)}
                                </td>
                                <td className="font-mono text-xs tabular-nums">
                                  {formatShortDate(pay.submitted_at)}
                                </td>
                                <td className="font-mono text-xs tabular-nums">
                                  {pay.verified_at ? formatShortDate(pay.verified_at) : pay.rejection_reason || '—'}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                      <Pagination
                        page={paymentsPage}
                        pageSize={25}
                        total={paymentsTotal}
                        onPageChange={setPaymentsPage}
                        label="payments"
                      />
                    </div>
                  )}
                </div>
              )}

              {tab === 'history' && (
                <div>
                  {historyLoading && history.length === 0 ? (
                    <LoadingState label="Loading subscription audit history…" rows={4} immediate />
                  ) : historyError ? (
                    <ErrorState
                      title="Unable to load audit history"
                      message={historyError}
                      onRetry={() => void loadHistory(companyId, historyPage)}
                    />
                  ) : history.length === 0 ? (
                    <EmptyState
                      title="No audit events recorded"
                      description="Lifecycle and administrative changes for this tenant will appear here."
                    />
                  ) : (
                    <div className="overflow-hidden rounded-lg border border-slate-200 dark:border-white/10">
                      <div className="overflow-x-auto">
                        <table className="data-table data-table-compact w-full">
                          <thead>
                            <tr>
                              <th className="text-left">Timestamp</th>
                              <th className="text-left">Event</th>
                              <th className="text-left">Actor</th>
                              <th className="text-left">Reason / Details</th>
                            </tr>
                          </thead>
                          <tbody>
                            {history.map(ev => (
                              <tr key={ev.id}>
                                <td className="whitespace-nowrap font-mono text-xs tabular-nums">
                                  {formatDateTime(ev.created_at)}
                                </td>
                                <td className="font-mono text-xs font-medium text-slate-900 dark:text-slate-100">
                                  {ev.event_type}
                                </td>
                                <td className="text-xs">
                                  <div>{ev.actor_username || 'system'}</div>
                                  <div className="text-slate-500">{ev.actor_scope}</div>
                                </td>
                                <td className="text-xs text-slate-700 dark:text-slate-300">
                                  {ev.reason || '—'}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                      <Pagination
                        page={historyPage}
                        pageSize={25}
                        total={historyTotal}
                        onPageChange={setHistoryPage}
                        label="audit events"
                      />
                    </div>
                  )}
                </div>
              )}
            </>
          ) : null}
        </ModalBody>
      </ModalShell>

      <LifecycleActionDialog
        open={Boolean(activeAction && detail)}
        action={activeAction}
        companyId={companyId}
        companyName={detail?.company.name ?? `Tenant #${companyId}`}
        subscription={sub}
        plans={plans}
        onClose={() => setActiveAction(null)}
        onSuccess={handleActionSuccess}
      />
    </>
  );
};
