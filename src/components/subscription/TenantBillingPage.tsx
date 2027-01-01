import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import {
  Bell,
  CreditCard,
  FileText,
  Layers,
  LayoutDashboard,
  Lock,
  Package,
  ReceiptText,
  RefreshCw,
} from 'lucide-react';
import {
  generateTenantIdempotencyKey,
  tenantSubscriptionsApi,
  type BillingNotificationItem,
  type TenantCurrentSubscriptionResponse,
  type TenantPublicPlan,
} from '../../services/tenantSubscriptionsApi';
import { useAuth } from '../../context/AuthContext';
import { parseWorkspaceLocation } from '../../routing/workspaceRoutes';
import {
  consumePendingViewTabTarget,
  OPEN_VIEW_TAB_EVENT,
  type ViewTabTarget,
} from '../../services/recordNavigation';
import {
  Button,
  ErrorState,
  FormField,
  InlineAlert,
  LoadingState,
  ModalBody,
  ModalFooter,
  ModalHeader,
  ModalShell,
  PageHeader,
  PageShell,
  Tabs,
  Textarea,
} from '../common/ui';
import { TenantSubscriptionOverviewSection } from './TenantSubscriptionOverviewSection';
import { TenantPlansSection } from './TenantPlansSection';
import {
  TenantBillingWorkspaceSection,
  type TenantBillingAlertSummary,
} from './TenantBillingWorkspaceSection';
import { TenantQuotesSection } from './TenantQuotesSection';
import { TenantAddonsSection } from './TenantAddonsSection';
import { BillingNotificationsPanel, BillingUnreadBellChip } from './BillingNotificationsPanel';
import { extractTenantApiError, formatShortDate } from './tenantSubscriptionHelpers';

type TenantBillingTab =
  | 'tenant-sub-overview'
  | 'tenant-sub-plans'
  | 'tenant-sub-addons'
  | 'tenant-sub-quotes'
  | 'tenant-sub-billing'
  | 'tenant-sub-notifications';

const TAB_ALIAS_MAP: Record<string, TenantBillingTab> = {
  overview: 'tenant-sub-overview',
  'tenant-sub-overview': 'tenant-sub-overview',
  plans: 'tenant-sub-plans',
  'tenant-sub-plans': 'tenant-sub-plans',
  addons: 'tenant-sub-addons',
  'tenant-sub-addons': 'tenant-sub-addons',
  quotes: 'tenant-sub-quotes',
  'tenant-sub-quotes': 'tenant-sub-quotes',
  billing: 'tenant-sub-billing',
  invoices: 'tenant-sub-billing',
  payments: 'tenant-sub-billing',
  'tenant-sub-billing': 'tenant-sub-billing',
  notifications: 'tenant-sub-notifications',
  'tenant-sub-notifications': 'tenant-sub-notifications',
};

function resolveTenantTab(raw: string | undefined): TenantBillingTab | null {
  if (!raw) return null;
  return TAB_ALIAS_MAP[raw.toLowerCase()] ?? null;
}

interface TenantBillingPageProps {
  /** When embedded inside System Administration -> Billing, omits duplicate PageShell/PageHeader. */
  embedded?: boolean;
}

/**
 * Tenant-facing Subscription & Billing self-service workspace (Phase 4).
 *
 * Strictly scoped to `/api/subscriptions/*` endpoints. Contains NO platform
 * administrator controls. Accessible to all authenticated tenant users so
 * non-admin delegated Billing Administrators and expired tenants can always
 * inspect status or reach renewal billing without redirect loops.
 */
export const TenantBillingPage: React.FC<TenantBillingPageProps> = ({ embedded = false }) => {
  const { refreshStatus } = useAuth();
  const [activeTab, setActiveTab] = useState<TenantBillingTab>(() => {
    const pending = resolveTenantTab(consumePendingViewTabTarget('subscription-billing')?.tab);
    if (pending) return pending;
    if (typeof window !== 'undefined' && !embedded) {
      const fromUrl = resolveTenantTab(parseWorkspaceLocation(window.location)?.query?.tab);
      if (fromUrl) return fromUrl;
    }
    return 'tenant-sub-overview';
  });

  const [current, setCurrent] = useState<TenantCurrentSubscriptionResponse | null>(null);
  const [plans, setPlans] = useState<TenantPublicPlan[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [errorStatus, setErrorStatus] = useState<number | undefined>(undefined);
  const [banner, setBanner] = useState<string | null>(null);
  const [refreshTick, setRefreshTick] = useState(0);
  const [billingSummary, setBillingSummary] = useState<TenantBillingAlertSummary | null>(null);
  const [quoteRequestPlanSlug, setQuoteRequestPlanSlug] = useState<string | null>(null);
  const [unreadBillingNotifs, setUnreadBillingNotifs] = useState(0);
  const [focusInvoiceId, setFocusInvoiceId] = useState<number | null>(null);

  // Owner-only cancel-at-period-end confirmation modal
  const [cancelOpen, setCancelOpen] = useState(false);
  const [cancelReason, setCancelReason] = useState('');
  const [cancelConfirmed, setCancelConfirmed] = useState(false);
  const [cancelBusy, setCancelBusy] = useState(false);
  const [cancelError, setCancelError] = useState<string | null>(null);
  const cancelInFlightRef = useRef(false);
  const cancelTitleId = useId();
  const cancelCheckId = useId();

  // Owner-only resume cancelled subscription modal
  const [resumeOpen, setResumeOpen] = useState(false);
  const [resumeReason, setResumeReason] = useState('');
  const [resumeBusy, setResumeBusy] = useState(false);
  const [resumeError, setResumeError] = useState<string | null>(null);
  const [resumeIdempotencyKey, setResumeIdempotencyKey] = useState('');
  const resumeInFlightRef = useRef(false);
  const resumeTitleId = useId();

  useEffect(() => {
    if (embedded) return;
    const onOpenViewTab = (ev: Event) => {
      const detail = (ev as CustomEvent<ViewTabTarget>).detail;
      if (detail?.view !== 'subscription-billing') return;
      const next = resolveTenantTab(detail.tab);
      if (next) setActiveTab(next);
    };
    window.addEventListener(OPEN_VIEW_TAB_EVENT, onOpenViewTab);
    return () => window.removeEventListener(OPEN_VIEW_TAB_EVENT, onOpenViewTab);
  }, [embedded]);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    setErrorStatus(undefined);
    try {
      const [curRes, plansRes] = await Promise.all([
        tenantSubscriptionsApi.getCurrentSubscription(),
        tenantSubscriptionsApi.getPublicPlans().catch(() => ({
          currency: 'MWK',
          currencySymbol: 'K',
          plans: [] as TenantPublicPlan[],
        })),
      ]);
      setCurrent(curRes);
      setPlans(plansRes.plans);
      if (curRes.authority.canManageBilling) {
        const [invRes, payRes, notifRes] = await Promise.all([
          tenantSubscriptionsApi.listInvoices().catch(() => null),
          tenantSubscriptionsApi.listPayments().catch(() => null),
          tenantSubscriptionsApi.listBillingNotifications({ unreadOnly: true, limit: 1 }).catch(() => null),
        ]);
        if (notifRes) {
          setUnreadBillingNotifs(Number(notifRes.unreadCount ?? 0));
        }
        if (invRes) {
          const rejByInv = new Map<number, string>();
          if (payRes) {
            const sortedRej = [...payRes.payments]
              .filter(p => p.status === 'rejected')
              .sort((a, b) => {
                const at = new Date(a.verified_at || a.submitted_at || 0).getTime();
                const bt = new Date(b.verified_at || b.submitted_at || 0).getTime();
                if (bt !== at) return bt - at;
                return b.id - a.id;
              });
            for (const p of sortedRej) {
              if (!rejByInv.has(p.invoice_id) && p.rejection_reason) {
                rejByInv.set(p.invoice_id, p.rejection_reason);
              }
            }
          }
          let openCount = 0;
          let rejectedCount = 0;
          let pendingVerificationCount = 0;
          let ineligibleOpenCount = 0;
          let latestRejectionReason: string | null = null;
          for (const inv of invRes.invoices) {
            if (inv.status === 'open') {
              openCount += 1;
              if (inv.paymentEligibility && !inv.paymentEligibility.allowed) ineligibleOpenCount += 1;
            } else if (inv.status === 'rejected') {
              rejectedCount += 1;
              if (inv.paymentEligibility && !inv.paymentEligibility.allowed) ineligibleOpenCount += 1;
              if (!latestRejectionReason && rejByInv.has(inv.id)) {
                latestRejectionReason = rejByInv.get(inv.id) || null;
              }
            } else if (inv.status === 'pending_verification') {
              pendingVerificationCount += 1;
            }
          }
          setBillingSummary({
            openCount,
            rejectedCount,
            pendingVerificationCount,
            ineligibleOpenCount,
            latestRejectionReason,
          });
        }
      } else {
        setBillingSummary(null);
        setUnreadBillingNotifs(0);
      }
    } catch (err) {
      const info = extractTenantApiError(err);
      setError(info.code ? `${info.message} (${info.code})` : info.message);
      setErrorStatus(info.status);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleMutated = useCallback(
    (message: string, options?: { openBilling?: boolean }) => {
      setBanner(message);
      if (options?.openBilling) setActiveTab('tenant-sub-billing');
      void loadAll();
      setRefreshTick(t => t + 1);
    },
    [loadAll]
  );

  const handleConfirmCancel = async (e: React.FormEvent) => {
    e.preventDefault();
    if (cancelInFlightRef.current || cancelBusy || !cancelConfirmed) return;
    cancelInFlightRef.current = true;
    setCancelBusy(true);
    setCancelError(null);
    try {
      await tenantSubscriptionsApi.requestCancellation(cancelReason.trim() || undefined);
      setCancelOpen(false);
      setCancelReason('');
      setCancelConfirmed(false);
      handleMutated(
        `Cancellation scheduled at end of your current period (${formatShortDate(current?.currentPeriodEnd ?? current?.trialEndsAt)}).`
      );
    } catch (err) {
      const info = extractTenantApiError(err);
      setCancelError(info.code ? `${info.message} (${info.code})` : info.message);
    } finally {
      cancelInFlightRef.current = false;
      setCancelBusy(false);
    }
  };

  const handleConfirmResume = async (e: React.FormEvent) => {
    e.preventDefault();
    if (resumeInFlightRef.current || resumeBusy) return;
    resumeInFlightRef.current = true;
    setResumeBusy(true);
    setResumeError(null);
    try {
      const res = await tenantSubscriptionsApi.resumeSubscription(
        resumeReason.trim() || undefined,
        resumeIdempotencyKey || undefined
      );
      setResumeOpen(false);
      setResumeReason('');
      handleMutated(
        res.renewalInvoicingEnabled
          ? `Subscription resumed with no charge. Your current period stays through ${formatShortDate(current?.currentPeriodEnd ?? current?.trialEndsAt)} and automatic renewal invoicing is re-enabled.`
          : `Subscription resumed with no charge. Your trial continues through ${formatShortDate(current?.trialEndsAt ?? current?.currentPeriodEnd)}.`
      );
    } catch (err) {
      const info = extractTenantApiError(err);
      setResumeError(info.code ? `${info.message} (${info.code})` : info.message);
    } finally {
      resumeInFlightRef.current = false;
      setResumeBusy(false);
    }
  };

  let body: React.ReactNode;

  if (loading && !current) {
    body = <LoadingState label="Loading subscription and billing details…" rows={5} immediate />;
  } else if (errorStatus === 401 && !current) {
    body = (
      <div
        role="alert"
        className="surface flex flex-col items-center justify-center px-6 py-12 text-center"
      >
        <div
          className="mb-3 flex h-11 w-11 items-center justify-center rounded-xl bg-amber-100 text-amber-700 dark:bg-amber-500/20 dark:text-amber-300"
          aria-hidden="true"
        >
          <Lock className="h-5 w-5" strokeWidth={1.75} />
        </div>
        <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
          Session expired
        </h2>
        <p className="mt-1.5 max-w-md text-body text-slate-600 dark:text-slate-300">
          {error || 'Please sign in again to view your subscription and billing status.'}
        </p>
        <div className="mt-4 flex gap-2">
          <Button variant="primary" size="sm" onClick={() => void refreshStatus()}>
            Re-check session
          </Button>
          <Button variant="secondary" size="sm" onClick={() => void loadAll()}>
            Retry
          </Button>
        </div>
      </div>
    );
  } else if (error && !current) {
    body = (
      <ErrorState
        title="Unable to load subscription details"
        message={error}
        onRetry={() => void loadAll()}
      />
    );
  } else if (!current) {
    body = (
      <ErrorState
        title="No subscription data returned"
        message="Unable to retrieve your workspace subscription record."
        onRetry={() => void loadAll()}
      />
    );
  } else {
    body = (
      <div className="space-y-4">
        {banner && (
          <InlineAlert tone="success" onDismiss={() => setBanner(null)}>
            {banner}
          </InlineAlert>
        )}
        {error && (
          <ErrorState
            title="Refresh failed — showing last loaded state"
            message={error}
            onRetry={() => void loadAll()}
          />
        )}

        {(() => {
          const alerts: Array<{
            key: string;
            tone: 'error' | 'warning' | 'info';
            text: React.ReactNode;
            actionLabel?: string;
            onAction?: () => void;
          }> = [];

          if (current.status === 'suspended') {
            alerts.push({
              key: 'status-suspended',
              tone: 'error',
              text: (
                <>
                  <strong>Subscription suspended.</strong> Contact support to restore access. Self-service payment submission is paused while suspended.
                </>
              ),
            });
          } else if (current.status === 'read_only') {
            alerts.push({
              key: 'status-readonly',
              tone: 'error',
              text: (
                <>
                  <strong>Workspace is in read-only mode.</strong> Renew or start a new subscription to restore full editing access.
                </>
              ),
              actionLabel: 'Choose a plan',
              onAction: () => setActiveTab('tenant-sub-plans'),
            });
          } else if (current.status === 'grace') {
            alerts.push({
              key: 'status-grace',
              tone: 'warning',
              text: (
                <>
                  <strong>Grace period active.</strong> Renew before{' '}
                  {formatShortDate(current.graceEndsAt ?? current.currentPeriodEnd)} to avoid read-only mode.
                </>
              ),
              actionLabel: 'View invoices',
              onAction: () => setActiveTab('tenant-sub-billing'),
            });
          } else if (current.status === 'trial' && current.trialEndsAt) {
            const msLeft = new Date(current.trialEndsAt).getTime() - Date.now();
            const daysLeft = Math.ceil(msLeft / (1000 * 60 * 60 * 24));
            if (daysLeft <= 7 && daysLeft >= 0) {
              alerts.push({
                key: 'trial-ending',
                tone: 'warning',
                text: (
                  <>
                    <strong>Trial ends in {daysLeft} day{daysLeft === 1 ? '' : 's'}</strong> ({formatShortDate(current.trialEndsAt)}). Select a plan to continue uninterrupted access.
                  </>
                ),
                actionLabel: 'View plans',
                onAction: () => setActiveTab('tenant-sub-plans'),
              });
            }
          }

          if (billingSummary) {
            if (billingSummary.rejectedCount > 0) {
              alerts.push({
                key: 'rejected-payments',
                tone: 'error',
                text: (
                  <>
                    <strong>
                      {billingSummary.rejectedCount} payment{billingSummary.rejectedCount === 1 ? '' : 's'} rejected
                    </strong>
                    {billingSummary.latestRejectionReason
                      ? ` — ${billingSummary.latestRejectionReason}`
                      : ' — review the reason and resubmit your payment proof.'}
                  </>
                ),
                actionLabel: 'Resubmit payment',
                onAction: () => setActiveTab('tenant-sub-billing'),
              });
            }
            if (billingSummary.ineligibleOpenCount > 0) {
              alerts.push({
                key: 'ineligible-invoices',
                tone: 'warning',
                text: (
                  <>
                    <strong>
                      {billingSummary.ineligibleOpenCount} open invoice{billingSummary.ineligibleOpenCount === 1 ? '' : 's'} cannot be paid right now.
                    </strong>{' '}
                    Create a fresh eligible request or contact support to void stale invoices.
                  </>
                ),
                actionLabel: 'View invoices',
                onAction: () => setActiveTab('tenant-sub-billing'),
              });
            }
            if (billingSummary.openCount > 0 && billingSummary.openCount > billingSummary.ineligibleOpenCount) {
              const payableCount = billingSummary.openCount - billingSummary.ineligibleOpenCount;
              alerts.push({
                key: 'open-payable-invoices',
                tone: 'info',
                text: (
                  <>
                    <strong>
                      {payableCount} open invoice{payableCount === 1 ? '' : 's'} awaiting payment proof.
                    </strong>{' '}
                    Submit your bank transfer or mobile-money reference for verification.
                  </>
                ),
                actionLabel: 'Open billing',
                onAction: () => setActiveTab('tenant-sub-billing'),
              });
            }
          }

          if (alerts.length === 0) return null;
          return (
            <div role="region" aria-label="Billing alerts" className="space-y-2">
              {alerts.map(alert => (
                <InlineAlert key={alert.key} tone={alert.tone}>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-caption">{alert.text}</span>
                    {alert.actionLabel && alert.onAction && (
                      <Button variant="secondary" size="sm" onClick={alert.onAction}>
                        {alert.actionLabel}
                      </Button>
                    )}
                  </div>
                </InlineAlert>
              ))}
            </div>
          );
        })()}

        <div className="flex flex-wrap items-center justify-between gap-2">
          <Tabs<TenantBillingTab>
            ariaLabel="Subscription and billing sections"
            value={activeTab}
            onChange={setActiveTab}
            tabs={[
              {
                id: 'tenant-sub-overview',
                label: 'Overview & Usage',
                icon: <LayoutDashboard className="h-3.5 w-3.5" strokeWidth={1.75} />,
              },
              {
                id: 'tenant-sub-plans',
                label: 'Plans & Changes',
                icon: <Layers className="h-3.5 w-3.5" strokeWidth={1.75} />,
              },
              ...(current.authority.canManageBilling
                ? [
                    {
                      id: 'tenant-sub-addons' as TenantBillingTab,
                      label: 'Add-ons',
                      icon: <Package className="h-3.5 w-3.5" strokeWidth={1.75} />,
                    },
                    {
                      id: 'tenant-sub-quotes' as TenantBillingTab,
                      label: 'Quotes',
                      icon: <FileText className="h-3.5 w-3.5" strokeWidth={1.75} />,
                    },
                  ]
                : []),
              {
                id: 'tenant-sub-billing',
                label: 'Invoices & Payments',
                icon: <ReceiptText className="h-3.5 w-3.5" strokeWidth={1.75} />,
              },
              ...(current.authority.canManageBilling
                ? [
                    {
                      id: 'tenant-sub-notifications' as TenantBillingTab,
                      label:
                        unreadBillingNotifs > 0
                          ? `Notifications (${unreadBillingNotifs})`
                          : 'Notifications',
                      icon: <Bell className="h-3.5 w-3.5" strokeWidth={1.75} />,
                    },
                  ]
                : []),
            ]}
          />
          <div className="flex items-center gap-2">
            {current.authority.canManageBilling && activeTab !== 'tenant-sub-notifications' && (
              <BillingUnreadBellChip
                count={unreadBillingNotifs}
                onClick={() => setActiveTab('tenant-sub-notifications')}
              />
            )}
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                void loadAll();
                setRefreshTick(t => t + 1);
              }}
              disabled={loading}
              icon={<RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />}
            >
              Refresh
            </Button>
          </div>
        </div>

        {activeTab === 'tenant-sub-overview' && (
          <TenantSubscriptionOverviewSection
            current={current}
            plans={plans}
            onOpenPlans={() => setActiveTab('tenant-sub-plans')}
            onOpenBilling={() => setActiveTab('tenant-sub-billing')}
            onOpenCancel={() => {
              setCancelReason('');
              setCancelConfirmed(false);
              setCancelError(null);
              setCancelOpen(true);
            }}
            onOpenResume={() => {
              setResumeReason('');
              setResumeError(null);
              setResumeIdempotencyKey(
                generateTenantIdempotencyKey('resume', current.planSlug || 'subscription')
              );
              setResumeOpen(true);
            }}
          />
        )}

        {activeTab === 'tenant-sub-plans' && (
          <TenantPlansSection
            current={current}
            plans={plans}
            onMutated={handleMutated}
            onRequestCustomQuote={slug => {
              setQuoteRequestPlanSlug(slug);
              setActiveTab('tenant-sub-quotes');
            }}
          />
        )}

        {activeTab === 'tenant-sub-addons' && current.authority.canManageBilling && (
          <TenantAddonsSection
            current={current}
            refreshTick={refreshTick}
            onMutated={handleMutated}
            onOpenBilling={() => setActiveTab('tenant-sub-billing')}
          />
        )}

        {activeTab === 'tenant-sub-quotes' && current.authority.canManageBilling && (
          <TenantQuotesSection
            current={current}
            plans={plans}
            refreshTick={refreshTick}
            initialPlanSlug={quoteRequestPlanSlug}
            onQuoteAccepted={(invoiceId, msg) => {
              setQuoteRequestPlanSlug(null);
              setFocusInvoiceId(invoiceId);
              setBanner(msg);
              setActiveTab('tenant-sub-billing');
              setRefreshTick(t => t + 1);
            }}
            onMutated={msg => {
              setQuoteRequestPlanSlug(null);
              handleMutated(msg);
            }}
          />
        )}

        {activeTab === 'tenant-sub-billing' && (
          <TenantBillingWorkspaceSection
            current={current}
            refreshTick={refreshTick}
            focusInvoiceId={focusInvoiceId}
            onFocusInvoiceHandled={() => setFocusInvoiceId(null)}
            onPaymentSubmitted={msg => handleMutated(msg)}
            onBillingSummary={setBillingSummary}
          />
        )}

        {activeTab === 'tenant-sub-notifications' && current.authority.canManageBilling && (
          <BillingNotificationsPanel
            refreshTick={refreshTick}
            onUnreadCountChange={setUnreadBillingNotifs}
            onNavigateLink={(item: BillingNotificationItem) => {
              const link = item.linkPath || '';
              if (link.includes('tab=quotes')) {
                setActiveTab('tenant-sub-quotes');
              } else if (link.includes('tab=addons')) {
                setActiveTab('tenant-sub-addons');
              } else if (link.includes('tab=plans')) {
                setActiveTab('tenant-sub-plans');
              } else if (link.includes('tab=billing')) {
                const match = link.match(/[?&]invoiceId=(\d+)/);
                setFocusInvoiceId(match ? Number(match[1]) : item.invoiceId ?? null);
                setActiveTab('tenant-sub-billing');
              } else {
                setActiveTab('tenant-sub-overview');
              }
            }}
          />
        )}

        {/* Owner-only Cancel at Period End Modal */}
        <ModalShell
          open={cancelOpen}
          onClose={() => {
            if (!cancelBusy) setCancelOpen(false);
          }}
          titleId={cancelTitleId}
          size="md"
          overlayZIndex={75}
        >
          <ModalHeader
            titleId={cancelTitleId}
            title="Cancel subscription at period end"
            subtitle={`Current plan: ${current.planDisplayName || 'Active subscription'}`}
            tone="rose"
            onClose={() => {
              if (!cancelBusy) setCancelOpen(false);
            }}
          />
          <form onSubmit={handleConfirmCancel} className="flex flex-col">
            <ModalBody>
              <InlineAlert tone="warning">
                Your workspace will retain access until{' '}
                <strong>{formatShortDate(current.currentPeriodEnd ?? current.trialEndsAt)}</strong>, then switch to read-only mode. You can resume your subscription before that date with no charge to keep your plan and re-enable renewal invoicing.
              </InlineAlert>
              {cancelError && <InlineAlert tone="error">{cancelError}</InlineAlert>}
              <FormField label="Reason (optional)">
                <Textarea
                  rows={2}
                  maxLength={500}
                  placeholder="Let us know why you are cancelling…"
                  value={cancelReason}
                  onChange={e => setCancelReason(e.target.value)}
                />
              </FormField>
              <label
                htmlFor={cancelCheckId}
                className="flex items-start gap-2 text-caption text-slate-800 dark:text-slate-200"
              >
                <input
                  id={cancelCheckId}
                  type="checkbox"
                  checked={cancelConfirmed}
                  onChange={e => setCancelConfirmed(e.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded border-slate-300 text-rose-600"
                />
                <span>
                  I confirm I want to cancel this subscription at the end of the current period.
                </span>
              </label>
            </ModalBody>
            <ModalFooter
              onCancel={() => {
                if (!cancelBusy) setCancelOpen(false);
              }}
              submitLabel="Confirm cancellation"
              tone="rose"
              busy={cancelBusy}
              disabled={cancelBusy || !cancelConfirmed}
            />
          </form>
        </ModalShell>

        {/* Owner-only Resume Cancelled Subscription Modal */}
        <ModalShell
          open={resumeOpen}
          onClose={() => {
            if (!resumeBusy) setResumeOpen(false);
          }}
          titleId={resumeTitleId}
          size="md"
          overlayZIndex={75}
        >
          <ModalHeader
            titleId={resumeTitleId}
            title="Resume subscription"
            subtitle={`Current plan: ${current.planDisplayName || 'Active subscription'}`}
            onClose={() => {
              if (!resumeBusy) setResumeOpen(false);
            }}
          />
          <form onSubmit={handleConfirmResume} className="flex flex-col">
            <ModalBody>
              <InlineAlert tone="info">
                <strong>No charge today (MWK 0.00).</strong> Your paid period end date (
                <strong>{formatShortDate(current.currentPeriodEnd ?? current.trialEndsAt)}</strong>) will not be extended, and no duplicate invoice will be created.
                {current.status === 'active'
                  ? ' Scheduled renewal invoicing will be re-enabled for your next billing period.'
                  : ''}
              </InlineAlert>
              {resumeError && <InlineAlert tone="error">{resumeError}</InlineAlert>}
              <FormField label="Note (optional)">
                <Textarea
                  rows={2}
                  maxLength={500}
                  placeholder="Optional reason for resuming…"
                  value={resumeReason}
                  onChange={e => setResumeReason(e.target.value)}
                />
              </FormField>
            </ModalBody>
            <ModalFooter
              onCancel={() => {
                if (!resumeBusy) setResumeOpen(false);
              }}
              submitLabel="Confirm resume"
              busy={resumeBusy}
              disabled={resumeBusy}
            />
          </form>
        </ModalShell>
      </div>
    );
  }

  if (embedded) {
    return body;
  }

  return (
    <PageShell>
      <PageHeader
        title="Subscription & Billing"
        subtitle="Review your active plan, resource usage, invoices, and payment verification status."
        icon={<CreditCard className="h-4 w-4" strokeWidth={1.75} />}
      />
      {body}
    </PageShell>
  );
};
