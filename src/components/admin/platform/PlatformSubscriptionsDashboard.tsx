import React, { useCallback, useEffect, useState } from 'react';
import {
  Building2,
  ClipboardList,
  FileText,
  Landmark,
  Layers,
  LayoutDashboard,
  Lock,
  Mail,
  Package,
  ReceiptText,
  RefreshCw,
  ShieldAlert,
  Users,
} from 'lucide-react';
import {
  platformSubscriptionsApi,
  type PlatformOverviewResponse,
  type PlatformPlan,
  type PlatformSellerProfileResponse,
} from '../../../services/platformSubscriptionsApi';
import { useAuth } from '../../../context/AuthContext';
import { Button, InlineAlert, LoadingState, Tabs } from '../../common/ui';
import { PlatformOverviewSection } from './PlatformOverviewSection';
import { PlatformTenantsSection } from './PlatformTenantsSection';
import { PlatformPlansSection } from './PlatformPlansSection';
import { PlatformAddonsSection } from './PlatformAddonsSection';
import { PlatformSeatPolicyPanel } from './PlatformSeatPolicyPanel';
import { PlatformPaymentsSection } from './PlatformPaymentsSection';
import { PlatformSellerProfileSection } from './PlatformSellerProfileSection';
import { PlatformNotificationsSection } from './PlatformNotificationsSection';
import { PlatformQuotesSection } from './PlatformQuotesSection';
import { PlatformClosedPeriodsSection } from './PlatformClosedPeriodsSection';
import { PlatformAuditSection } from './PlatformAuditSection';
import { TenantSubscriptionDetailModal } from './TenantSubscriptionDetailModal';
import { extractApiErrorInfo, type LifecycleAction } from './subscriptionUiHelpers';

type DashboardTab =
  | 'platform-overview'
  | 'platform-tenants'
  | 'platform-plans'
  | 'platform-addons'
  | 'platform-seats'
  | 'platform-quotes'
  | 'platform-payments'
  | 'platform-periods'
  | 'platform-seller-profile'
  | 'platform-notifications'
  | 'platform-audit';

type AccessState = 'checking' | 'authorized' | 'forbidden' | 'unauthenticated' | 'error';

export const PlatformSubscriptionsDashboard: React.FC = () => {
  const { refreshStatus } = useAuth();
  const [accessState, setAccessState] = useState<AccessState>('checking');
  const [accessError, setAccessError] = useState<string | null>(null);

  const [activeTab, setActiveTab] = useState<DashboardTab>('platform-overview');
  const [expiringWindowDays, setExpiringWindowDays] = useState(14);
  const [overview, setOverview] = useState<PlatformOverviewResponse | null>(null);
  const [overviewLoading, setOverviewLoading] = useState(true);
  const [overviewError, setOverviewError] = useState<string | null>(null);

  const [plans, setPlans] = useState<PlatformPlan[]>([]);
  const [versioningMode, setVersioningMode] = useState('live_reference');
  const [plansLoading, setPlansLoading] = useState(false);
  const [plansError, setPlansError] = useState<string | null>(null);

  const [tenantStatusFilter, setTenantStatusFilter] = useState('');
  const [paymentSubTab, setPaymentSubTab] = useState<'pending' | 'history' | 'invoices'>('pending');
  const [invoiceEligibilityFilter, setInvoiceEligibilityFilter] = useState<'all' | 'ineligible'>('all');
  const [paymentJumpNonce, setPaymentJumpNonce] = useState(0);
  const [refreshTick, setRefreshTick] = useState(0);
  const [statusBanner, setStatusBanner] = useState<string | null>(null);
  const [sellerProfileSummary, setSellerProfileSummary] =
    useState<PlatformSellerProfileResponse | null>(null);

  const [selectedCompanyId, setSelectedCompanyId] = useState<number | null>(null);
  const [selectedCompanyAction, setSelectedCompanyAction] = useState<LifecycleAction | null>(null);

  const loadOverview = useCallback(async (windowDays: number, isInitialProbe = false) => {
    setOverviewLoading(true);
    setOverviewError(null);
    if (isInitialProbe) {
      setAccessState('checking');
      setAccessError(null);
    }

    try {
      const data = await platformSubscriptionsApi.getOverview(windowDays);
      setOverview(data);
      setAccessState('authorized');
    } catch (err) {
      const info = extractApiErrorInfo(err);
      if (info.status === 401) {
        setAccessState('unauthenticated');
        setAccessError(info.message || 'Your session has expired. Please sign in again.');
        return;
      }
      if (info.status === 403) {
        setAccessState('forbidden');
        setAccessError(
          info.message ||
            'Platform administrator privileges are required to view or manage tenant subscriptions.'
        );
        return;
      }
      setOverviewError(info.message);
      if (isInitialProbe) {
        setAccessState('error');
        setAccessError(info.message);
      }
    } finally {
      setOverviewLoading(false);
    }
  }, []);

  const loadPlans = useCallback(async () => {
    setPlansLoading(true);
    setPlansError(null);
    try {
      const data = await platformSubscriptionsApi.listPlans();
      setPlans(data.plans);
      setVersioningMode(data.versioningMode || 'live_reference');
    } catch (err) {
      const info = extractApiErrorInfo(err);
      if (info.status === 401) {
        setAccessState('unauthenticated');
        setAccessError(info.message);
        return;
      }
      if (info.status === 403) {
        setAccessState('forbidden');
        setAccessError(info.message);
        return;
      }
      setPlansError(info.message);
    } finally {
      setPlansLoading(false);
    }
  }, []);

  const loadSellerProfileSummary = useCallback(async () => {
    try {
      const res = await platformSubscriptionsApi.getSellerProfile();
      if (res && res.completeness && typeof res.completeness.isComplete === 'boolean') {
        setSellerProfileSummary(res);
      }
    } catch {
      // Non-fatal probe; opening the Seller profile tab displays load errors directly.
    }
  }, []);

  useEffect(() => {
    void loadOverview(expiringWindowDays, true);
  }, [expiringWindowDays, loadOverview]);

  useEffect(() => {
    if (accessState === 'authorized') {
      void loadPlans();
      void loadSellerProfileSummary();
    }
  }, [accessState, loadPlans, loadSellerProfileSummary]);

  const handleGlobalRefresh = useCallback(() => {
    void loadOverview(expiringWindowDays, false);
    void loadPlans();
    void loadSellerProfileSummary();
    setRefreshTick(t => t + 1);
  }, [expiringWindowDays, loadOverview, loadPlans, loadSellerProfileSummary]);

  const handleDataMutated = useCallback(
    (message: string) => {
      setStatusBanner(message);
      void loadOverview(expiringWindowDays, false);
      void loadPlans();
      void loadSellerProfileSummary();
      setRefreshTick(t => t + 1);
    },
    [expiringWindowDays, loadOverview, loadPlans, loadSellerProfileSummary]
  );

  const handleSellerProfileSaved = useCallback(
    (message: string, summary: PlatformSellerProfileResponse) => {
      setSellerProfileSummary(summary);
      setStatusBanner(message);
    },
    []
  );

  const handleOpenCompanyDetail = useCallback(
    (companyId: number, initialAction: LifecycleAction | null = null) => {
      setSelectedCompanyId(companyId);
      setSelectedCompanyAction(initialAction);
    },
    []
  );

  const handleJumpToTenants = useCallback((statusFilter = '') => {
    setTenantStatusFilter(statusFilter);
    setActiveTab('platform-tenants');
  }, []);

  const handleJumpToPayments = useCallback(() => {
    setPaymentSubTab('pending');
    setInvoiceEligibilityFilter('all');
    setPaymentJumpNonce(n => n + 1);
    setActiveTab('platform-payments');
  }, []);

  const handleJumpToInvoices = useCallback((eligibility: 'all' | 'ineligible' = 'all') => {
    setPaymentSubTab('invoices');
    setInvoiceEligibilityFilter(eligibility);
    setPaymentJumpNonce(n => n + 1);
    setActiveTab('platform-payments');
  }, []);

  if (accessState === 'checking') {
    return (
      <div className="surface p-6">
        <LoadingState label="Verifying platform administrator access…" rows={5} immediate />
      </div>
    );
  }

  if (accessState === 'unauthenticated') {
    return (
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
          Session Expired
        </h2>
        <p className="mt-1.5 max-w-md text-body text-slate-600 dark:text-slate-300">
          {accessError || 'Please sign in again to access platform subscription administration.'}
        </p>
        <div className="mt-5 flex flex-wrap justify-center gap-2">
          <Button variant="primary" size="sm" onClick={() => void refreshStatus()}>
            Re-check session
          </Button>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void loadOverview(expiringWindowDays, true)}
          >
            Retry
          </Button>
        </div>
      </div>
    );
  }

  if (accessState === 'forbidden') {
    return (
      <div
        role="alert"
        className="surface flex flex-col items-center justify-center px-6 py-12 text-center"
      >
        <div
          className="mb-3 flex h-11 w-11 items-center justify-center rounded-xl bg-rose-100 text-rose-700 dark:bg-rose-500/20 dark:text-rose-300"
          aria-hidden="true"
        >
          <ShieldAlert className="h-5 w-5" strokeWidth={1.75} />
        </div>
        <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
          Access Denied — Platform Administrator Required
        </h2>
        <p className="mt-1.5 max-w-md text-body text-slate-600 dark:text-slate-300">
          {accessError ||
            'Tenant administrators do not inherit platform administration authority. Contact a platform administrator if you need access.'}
        </p>
        <div className="mt-5">
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void loadOverview(expiringWindowDays, true)}
            icon={<RefreshCw className="h-3.5 w-3.5" />}
          >
            Retry authorization check
          </Button>
        </div>
      </div>
    );
  }

  if (accessState === 'error') {
    return (
      <div
        role="alert"
        className="surface flex flex-col items-center justify-center px-6 py-12 text-center"
      >
        <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
          Unable to load platform subscriptions
        </h2>
        <p className="mt-1.5 max-w-md text-body text-slate-600 dark:text-slate-300">
          {accessError || 'An unexpected error occurred while contacting the platform API.'}
        </p>
        <div className="mt-5">
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void loadOverview(expiringWindowDays, true)}
            icon={<RefreshCw className="h-3.5 w-3.5" />}
          >
            Retry
          </Button>
        </div>
      </div>
    );
  }

  const pendingPaymentsCount = overview?.payments.pendingVerificationCount ?? 0;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
            Platform Subscription Administration
          </h2>
          <p className="text-caption text-slate-600 dark:text-slate-400">
            Manage tenant subscriptions, entitlements, manual payment verification, and audit history.
          </p>
        </div>
        <Button
          variant="secondary"
          size="sm"
          onClick={handleGlobalRefresh}
          disabled={overviewLoading || plansLoading}
          icon={
            <RefreshCw
              className={`h-3.5 w-3.5 ${overviewLoading || plansLoading ? 'animate-spin' : ''}`}
            />
          }
        >
          Refresh all
        </Button>
      </div>

      {statusBanner && (
        <InlineAlert tone="success" onDismiss={() => setStatusBanner(null)}>
          {statusBanner}
        </InlineAlert>
      )}

      {sellerProfileSummary &&
        sellerProfileSummary.completeness.isComplete === false &&
        activeTab !== 'platform-seller-profile' && (
          <InlineAlert
            tone="warning"
            action={
              <Button
                variant="secondary"
                size="sm"
                onClick={() => setActiveTab('platform-seller-profile')}
              >
                Configure seller profile
              </Button>
            }
          >
            <strong className="font-semibold">New subscription invoices are blocked.</strong>{' '}
            Required seller details are missing:{' '}
            {sellerProfileSummary.completeness.missingLabels.join(', ')}.
          </InlineAlert>
        )}

      <Tabs<DashboardTab>
        ariaLabel="Platform subscription sections"
        value={activeTab}
        onChange={setActiveTab}
        tabs={[
          {
            id: 'platform-overview',
            label: 'Overview',
            icon: <LayoutDashboard className="h-3.5 w-3.5" strokeWidth={1.75} />,
          },
          {
            id: 'platform-tenants',
            label: 'Tenants',
            icon: <Building2 className="h-3.5 w-3.5" strokeWidth={1.75} />,
          },
          {
            id: 'platform-plans',
            label: 'Plans',
            icon: <Layers className="h-3.5 w-3.5" strokeWidth={1.75} />,
          },
          {
            id: 'platform-addons',
            label: 'Add-ons',
            icon: <Package className="h-3.5 w-3.5" strokeWidth={1.75} />,
          },
          {
            id: 'platform-seats',
            label: 'Extra seats',
            icon: <Users className="h-3.5 w-3.5" strokeWidth={1.75} />,
          },
          {
            id: 'platform-quotes',
            label: 'Quotes',
            icon: <FileText className="h-3.5 w-3.5" strokeWidth={1.75} />,
          },
          {
            id: 'platform-payments',
            label: 'Payments',
            badge: pendingPaymentsCount > 0 ? pendingPaymentsCount : undefined,
            icon: <ReceiptText className="h-3.5 w-3.5" strokeWidth={1.75} />,
          },
          {
            id: 'platform-periods',
            label: 'Closed periods',
            icon: <Lock className="h-3.5 w-3.5" strokeWidth={1.75} />,
          },
          {
            id: 'platform-seller-profile',
            label: 'Seller profile',
            icon: <Landmark className="h-3.5 w-3.5" strokeWidth={1.75} />,
          },
          {
            id: 'platform-notifications',
            label: 'Notifications',
            icon: <Mail className="h-3.5 w-3.5" strokeWidth={1.75} />,
          },
          {
            id: 'platform-audit',
            label: 'Audit log',
            icon: <ClipboardList className="h-3.5 w-3.5" strokeWidth={1.75} />,
          },
        ]}
      />

      {activeTab === 'platform-overview' && (
        <PlatformOverviewSection
          overview={overview}
          loading={overviewLoading}
          error={overviewError}
          expiringWindowDays={expiringWindowDays}
          onExpiringWindowChange={setExpiringWindowDays}
          onRetry={() => void loadOverview(expiringWindowDays, false)}
          onInspectCompany={id => handleOpenCompanyDetail(id, null)}
          onJumpToTenants={handleJumpToTenants}
          onJumpToPayments={handleJumpToPayments}
          onJumpToInvoices={handleJumpToInvoices}
          onJumpToPlans={() => setActiveTab('platform-plans')}
          onJumpToSellerProfile={() => setActiveTab('platform-seller-profile')}
          onJumpToNotifications={() => setActiveTab('platform-notifications')}
        />
      )}

      {activeTab === 'platform-tenants' && (
        <PlatformTenantsSection
          plans={plans}
          initialStatusFilter={tenantStatusFilter}
          refreshTick={refreshTick}
          onOpenCompanyDetail={handleOpenCompanyDetail}
        />
      )}

      {activeTab === 'platform-plans' && (
        <PlatformPlansSection
          plans={plans}
          versioningMode={versioningMode}
          loading={plansLoading}
          error={plansError}
          onRefresh={() => void loadPlans()}
          onPlanMutated={handleDataMutated}
        />
      )}

      {activeTab === 'platform-addons' && (
        <PlatformAddonsSection
          plans={plans}
          refreshTick={refreshTick}
          onAddonMutated={handleDataMutated}
        />
      )}

      {activeTab === 'platform-seats' && (
        <PlatformSeatPolicyPanel
          plans={plans}
          refreshTick={refreshTick}
          onSaved={handleDataMutated}
        />
      )}

      {activeTab === 'platform-quotes' && (
        <PlatformQuotesSection
          plans={plans}
          refreshTick={refreshTick}
          onStatusMessage={msg => {
            setStatusBanner(msg);
            setRefreshTick(t => t + 1);
          }}
        />
      )}

      {activeTab === 'platform-payments' && (
        <PlatformPaymentsSection
          refreshTick={refreshTick}
          initialSubTab={paymentSubTab}
          initialInvoiceEligibility={invoiceEligibilityFilter}
          jumpNonce={paymentJumpNonce}
          onPaymentDecided={handleDataMutated}
        />
      )}

      {activeTab === 'platform-periods' && (
        <PlatformClosedPeriodsSection
          refreshTick={refreshTick}
          onStatusMessage={msg => {
            setStatusBanner(msg);
            setRefreshTick(t => t + 1);
          }}
        />
      )}

      {activeTab === 'platform-seller-profile' && (
        <PlatformSellerProfileSection
          refreshTick={refreshTick}
          onProfileSaved={handleSellerProfileSaved}
          onSummaryLoaded={setSellerProfileSummary}
        />
      )}

      {activeTab === 'platform-notifications' && (
        <PlatformNotificationsSection
          refreshTick={refreshTick}
          onStatusMessage={msg => setStatusBanner(msg)}
        />
      )}

      {activeTab === 'platform-audit' && (
        <PlatformAuditSection
          refreshTick={refreshTick}
          onInspectCompany={id => handleOpenCompanyDetail(id, null)}
        />
      )}

      <TenantSubscriptionDetailModal
        companyId={selectedCompanyId}
        plans={plans}
        initialAction={selectedCompanyAction}
        onClose={() => {
          setSelectedCompanyId(null);
          setSelectedCompanyAction(null);
        }}
        onDataMutated={handleDataMutated}
      />
    </div>
  );
};
