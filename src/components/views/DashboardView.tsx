import React, { useCallback, useEffect, useRef, useState } from 'react';
import { FileCheck2, History, Landmark, Receipt, RefreshCw, Scale, TrendingUp } from 'lucide-react';
import { useAccounting } from '../../context/AccountingContext';
import { useAuth } from '../../context/AuthContext';
import { useEntitlements } from '../../context/EntitlementsContext';
import { ACCOUNTING_UPDATED_EVENT } from '../../services/accountingApi';
import { WORKSPACE_READY_EVENT } from '../../services/workspaceEvents';
import { commercialApi } from '../../services/commercialApi';
import { financeControlsApi } from '../../services/financeControlsApi';
import type { DashboardAlerts } from '../../services/financeControlsApi';
import { getViewCache, setViewCache } from '../../services/viewDataCache';
import { formatCurrency, getCurrencySymbol } from '../../utils/currency';
import { alertTargetView } from '../dashboard/dashboardAlertNavigation';
import { openInvoiceRecord } from '../../services/recordNavigation';
import { Button, InlineAlert, PageShell } from '../common/ui';
import { SendDocumentModal, type SendDocumentPayload } from '../modals/SendDocumentModal';

interface MoMDelta {
  delta: number;
  pct: number | null;
  direction: 'up' | 'down' | 'flat';
}

interface OverdueInvoiceTask {
  id: number;
  invoiceNumber: string;
  customerId: number;
  customerName: string;
  dueDate: string;
  daysOverdue: number;
  balanceDue: number;
}

interface DueSoonJobTask {
  id: number;
  source: string;
  jobNumber: string;
  title: string;
  dueDate: string | null;
  stage: string;
}

interface DashboardOverviewPayload {
  ledgerBalanced?: boolean;
  ledgerVariance?: number;
  kpis?: {
    ytdRevenue?: number;
    ytdCogs?: number;
    ytdExpenses?: number;
    ytdNetIncome?: number;
    netProfitMarginPct?: number;
    totalBankCash?: number;
    creditCardDebt?: number;
    netLiquidCash?: number;
    totalArOutstanding?: number;
    totalApOutstanding?: number;
    unpaidInvoicesTotal?: number;
    unpaidInvoicesCount?: number;
    overdueInvoicesCount?: number;
    overdueInvoicesTotal?: number;
  };
  pipeline?: {
    quoted?: number;
    inProduction?: number;
    delivered?: number;
    quotesAwaiting?: number;
    jobsOnPress?: number;
    readyToDeliver?: number;
    deliveredToInvoice?: number;
  };
  monthOverMonth?: {
    cash?: MoMDelta;
    ar?: MoMDelta;
    ap?: MoMDelta;
  };
  needsYouToday?: {
    overdueInvoices?: OverdueInvoiceTask[];
    dueSoonJobs?: DueSoonJobTask[];
  };
}

interface PeriodComparison {
  direction: 'up' | 'down' | 'flat';
  pct: number | null;
  label: string;
}

/** Whole-currency format matching the crisp mockup figures (e.g. K5,400). */
function formatWholeMoney(value: number, symbol: string): string {
  const safe = Number.isFinite(value) ? value : 0;
  const sign = safe < 0 ? '-' : '';
  const rounded = Math.round(Math.abs(safe));
  return `${sign}${symbol}${rounded.toLocaleString('en-US')}`;
}

/** Compact currency format matching "K3k prepaid" in the contracts card. */
function formatCompactMoney(value: number, symbol: string): string {
  const safe = Number.isFinite(value) ? value : 0;
  const sign = safe < 0 ? '-' : '';
  const abs = Math.abs(safe);
  const trim = (s: string) => s.replace(/\.0$/, '');
  if (abs >= 1_000_000) return `${sign}${symbol}${trim((abs / 1_000_000).toFixed(1))}M`;
  if (abs >= 1_000) return `${sign}${symbol}${trim((abs / 1_000).toFixed(1))}k`;
  return `${sign}${symbol}${Math.round(abs)}`;
}

function formatDayMonth(isoDate: string | null | undefined): string {
  if (!isoDate) return 'No due date';
  const parsed = new Date(`${isoDate.slice(0, 10)}T00:00:00`);
  if (Number.isNaN(parsed.getTime())) return isoDate;
  return parsed.toLocaleDateString('en-GB', { day: 'numeric', month: 'long' });
}

function formatHeaderDate(date: Date): string {
  return date.toLocaleDateString('en-GB', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
}

function formatStageLabel(stage: string): string {
  const map: Record<string, string> = {
    pending: 'Pending',
    scheduled: 'Scheduled',
    queued: 'Queued',
    in_production: 'In production',
    finishing: 'Finishing',
    qc: 'Quality check',
    qc_pending: 'QC pending',
    ready: 'Ready to deliver',
    partially_delivered: 'Partially delivered',
    delivered: 'Delivered',
  };
  return map[stage] || String(stage || '').replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
}

function shiftIsoDateByDays(value: string, days: number): string {
  const date = new Date(`${value}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function comparePeriod(current: number, previous: number, previousLabel: string): PeriodComparison | null {
  if (!Number.isFinite(current) || !Number.isFinite(previous)) return null;
  const diff = current - previous;
  if (diff === 0) return { direction: 'flat', pct: 0, label: `vs ${previousLabel}` };
  if (previous === 0) return { direction: diff > 0 ? 'up' : 'down', pct: 100, label: `vs ${previousLabel}` };
  const pct = Number(((Math.abs(diff) / Math.abs(previous)) * 100).toFixed(1));
  return { direction: diff > 0 ? 'up' : 'down', pct, label: `vs ${previousLabel}` };
}

function formatDeltaBadge(delta?: { direction: 'up' | 'down' | 'flat'; pct: number | null } | null): string {
  if (!delta || delta.direction === 'flat') return 'No change';
  const arrow = delta.direction === 'up' ? '▲' : '▼';
  if (delta.pct === null) return `${arrow} 100%`;
  const formattedPct = Number.isInteger(delta.pct) ? delta.pct.toString() : delta.pct.toFixed(1);
  return `${arrow} ${formattedPct}%`;
}

function cardDeltaClasses(
  delta: { direction: 'up' | 'down' | 'flat' } | null | undefined,
  invertPolarity = false
): string {
  if (!delta || delta.direction === 'flat') {
    return 'bg-[#edf1f0] text-[#455a56] dark:bg-white/10 dark:text-slate-300';
  }
  const isPositive = invertPolarity ? delta.direction === 'down' : delta.direction === 'up';
  return isPositive
    ? 'bg-[#e0f2e9] text-[#0f6b48] dark:bg-emerald-500/15 dark:text-emerald-300'
    : 'bg-[#fde8e8] text-[#b42318] dark:bg-rose-500/15 dark:text-rose-300';
}

export const DashboardView: React.FC = () => {
  const {
    companyProfile,
    setCurrentView,
    setIsNewInvoiceOpen,
    setIsEnterBillOpen,
    setIsReceivePaymentOpen,
    activeFinancialYear,
    activeFinancialYearId,
    financialYears,
    setActiveFinancialYearId,
    openSettingsDestination,
    printingContracts = [],
    financialData,
  } = useAccounting();
  const { activeCompany, hasPermission, user } = useAuth();
  const { loaded: entitlementsLoaded, hasEntitlement } = useEntitlements();

  const canViewAnalytics = entitlementsLoaded && hasEntitlement('finance.budgets');
  const overviewRestricted = entitlementsLoaded && !canViewAnalytics;
  const canLoadContracts = entitlementsLoaded && hasEntitlement('printing.contracts');
  const contractsRestricted = entitlementsLoaded && !canLoadContracts;
  const canReadReports = hasPermission('reports:read');
  const canReadInvoices = hasPermission('invoices:read');
  const canReadBills = hasPermission('bills:read');
  const canReadContracts = hasPermission('printing:read') && canLoadContracts;
  const canCreateInvoice = hasPermission('invoices:write');
  const canEnterBill = hasPermission('bills:write');
  const canReceivePayment = hasPermission('invoices:write') || hasPermission('payments:write');

  const currency = getCurrencySymbol(companyProfile.currency);
  const greetingName = (user?.displayName?.trim().split(/\s+/)[0] || user?.username || 'Team').trim();
  const displayCompanyName = activeCompany?.name || companyProfile.name || 'Prime Books';

  // Live clock so the greeting/date stay current across day boundaries.
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = window.setInterval(() => setNow(new Date()), 60_000);
    return () => window.clearInterval(id);
  }, []);

  const fyStartDate =
    activeFinancialYearId === 'all' ? '2000-01-01' : activeFinancialYear?.startDate;
  const fyEndDate =
    activeFinancialYearId === 'all' ? '2099-12-31' : activeFinancialYear?.endDate;

  const previousFinancialYear =
    activeFinancialYear && activeFinancialYearId !== 'all'
      ? financialYears
          .filter(year => year.endDate < activeFinancialYear.startDate)
          .sort((a, b) => b.endDate.localeCompare(a.endDate))[0] ?? null
      : null;

  const comparisonEndDate =
    previousFinancialYear && activeFinancialYear?.isCurrent
      ? (() => {
          const today = new Date().toISOString().slice(0, 10);
          const currentEnd = activeFinancialYear.endDate < today ? activeFinancialYear.endDate : today;
          const elapsedDays = Math.max(
            0,
            Math.floor(
              (Date.parse(`${currentEnd}T00:00:00.000Z`) -
                Date.parse(`${activeFinancialYear.startDate}T00:00:00.000Z`)) /
                86_400_000
            )
          );
          const shiftedEnd = shiftIsoDateByDays(previousFinancialYear.startDate, elapsedDays);
          return shiftedEnd < previousFinancialYear.endDate ? shiftedEnd : previousFinancialYear.endDate;
        })()
      : previousFinancialYear?.endDate;

  const comparisonPeriodLabel = previousFinancialYear ? previousFinancialYear.code : '';

  const periodLabel =
    activeFinancialYearId === 'all'
      ? 'All years'
      : activeFinancialYear?.code ?? 'FY-2026';

  const dashboardCacheKey = `dashboard:${activeFinancialYearId ?? 'default'}:${fyStartDate ?? ''}:${fyEndDate ?? ''}:comparison:${comparisonEndDate ?? 'none'}`;
  const cachedDash = getViewCache<{
    overview: DashboardOverviewPayload;
    alerts: DashboardAlerts | null;
    lastUpdated: string | null;
    comparisonOverview?: DashboardOverviewPayload | null;
  }>(dashboardCacheKey, activeCompany?.id);

  const [overview, setOverview] = useState<DashboardOverviewPayload | null>(() => cachedDash?.overview ?? null);
  const [overviewError, setOverviewError] = useState<string | null>(null);
  const [alerts, setAlerts] = useState<DashboardAlerts | null>(() => cachedDash?.alerts ?? null);
  const [comparisonOverview, setComparisonOverview] = useState<DashboardOverviewPayload | null>(
    () => cachedDash?.comparisonOverview ?? null
  );
  const [lastUpdated, setLastUpdated] = useState<string | null>(() => cachedDash?.lastUpdated ?? null);
  const [loading, setLoading] = useState(() => !cachedDash?.overview);
  const [reminderDoc, setReminderDoc] = useState<SendDocumentPayload | null>(null);

  useEffect(() => {
    const nextCached = getViewCache<{
      overview: DashboardOverviewPayload;
      alerts: DashboardAlerts | null;
      lastUpdated: string | null;
      comparisonOverview?: DashboardOverviewPayload | null;
    }>(dashboardCacheKey, activeCompany?.id);
    if (nextCached?.overview) {
      setOverview(nextCached.overview);
      setAlerts(nextCached.alerts);
      setLastUpdated(nextCached.lastUpdated);
      setComparisonOverview(nextCached.comparisonOverview ?? null);
      setLoading(false);
    } else {
      setOverview(null);
      setAlerts(null);
      setComparisonOverview(null);
      setOverviewError(null);
      setLastUpdated(null);
      setLoading(true);
    }
  }, [dashboardCacheKey, activeCompany?.id]);

  // Monotonic sequence guard so stale responses after a company/FY switch are discarded.
  const loadSeqRef = useRef(0);

  const loadDashboard = useCallback(async () => {
    const seq = ++loadSeqRef.current;
    const isCurrent = () => loadSeqRef.current === seq;
    setLoading(true);
    try {
      const ovPromise = canViewAnalytics
        ? fyStartDate && fyEndDate
          ? commercialApi.getAnalyticsOverview({ startDate: fyStartDate, endDate: fyEndDate })
          : commercialApi.getAnalyticsOverview()
        : Promise.resolve(null);

      const comparisonPromise =
        canViewAnalytics && previousFinancialYear
          ? commercialApi
              .getAnalyticsOverview({
                startDate: previousFinancialYear.startDate,
                endDate: comparisonEndDate,
              })
              .then(result => result as DashboardOverviewPayload)
              .catch(() => null)
          : Promise.resolve(null);

      const [ov, alertFeed, comparison] = await Promise.all([
        ovPromise.catch(err => {
          if (isCurrent()) setOverviewError(err?.message || 'Dashboard data unavailable');
          return null;
        }),
        canReadReports ? financeControlsApi.dashboardAlerts().catch(() => null) : Promise.resolve(null),
        comparisonPromise,
      ]);

      if (!isCurrent()) return;
      const updatedStr = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
      if (ov) {
        const typedOv = ov as DashboardOverviewPayload;
        setOverview(typedOv);
        setOverviewError(null);
        setComparisonOverview(comparison);
        setLastUpdated(updatedStr);
        setViewCache(
          dashboardCacheKey,
          {
            overview: typedOv,
            alerts: alertFeed,
            lastUpdated: updatedStr,
            comparisonOverview: comparison,
          },
          activeCompany?.id
        );
      }
      setAlerts(alertFeed);
    } finally {
      if (loadSeqRef.current === seq) setLoading(false);
    }
  }, [
    activeCompany?.id,
    canReadReports,
    canViewAnalytics,
    fyStartDate,
    fyEndDate,
    previousFinancialYear?.startDate,
    comparisonEndDate,
    dashboardCacheKey,
  ]);

  useEffect(() => {
    if (!entitlementsLoaded) return;
    loadDashboard();
  }, [entitlementsLoaded, loadDashboard]);

  useEffect(() => {
    if (!entitlementsLoaded) return;
    const onUpdated = () => loadDashboard();
    window.addEventListener(ACCOUNTING_UPDATED_EVENT, onUpdated);
    return () => window.removeEventListener(ACCOUNTING_UPDATED_EVENT, onUpdated);
  }, [entitlementsLoaded, loadDashboard]);

  // Signal the app shell splash gate once on initial settle.
  const initialReadyRef = useRef(false);
  useEffect(() => {
    if (loading || initialReadyRef.current) return;
    initialReadyRef.current = true;
    window.dispatchEvent(new Event(WORKSPACE_READY_EVENT));
  }, [loading]);

  // ---- Derived financial metrics ----
  const kpis = overview?.kpis || {};
  const totalCash = Number(kpis.totalBankCash ?? 0);
  const totalAr = Number(kpis.totalArOutstanding ?? 0);
  const totalAp = Number(kpis.totalApOutstanding ?? 0);
  const totalIncome = Number(kpis.ytdRevenue ?? 0);
  const totalCogs = Number(kpis.ytdCogs ?? 0);
  const totalExpenses = Number(kpis.ytdExpenses ?? 0);
  const grossProfit = totalIncome - totalCogs;
  const grossMarginPct = totalIncome > 0 ? (grossProfit / totalIncome) * 100 : null;
  const netBalance = totalIncome - totalExpenses;
  const barMax = Math.max(Math.abs(totalIncome), Math.abs(totalExpenses), 1);
  const incomeBarPct = totalIncome > 0 ? Math.min(100, Math.max(2, (totalIncome / barMax) * 100)) : 0;
  const expensesBarPct = totalExpenses > 0 ? Math.min(100, Math.max(2, (totalExpenses / barMax) * 100)) : 0;

  const priorKpis = comparisonOverview?.kpis;
  const revenueDelta =
    previousFinancialYear && priorKpis
      ? comparePeriod(totalIncome, Number(priorKpis.ytdRevenue ?? 0), comparisonPeriodLabel)
      : null;
  const grossProfitDelta =
    previousFinancialYear && priorKpis
      ? comparePeriod(
          grossProfit,
          Number(priorKpis.ytdRevenue ?? 0) - Number(priorKpis.ytdCogs ?? 0),
          comparisonPeriodLabel
        )
      : null;
  const expensesDelta =
    previousFinancialYear && priorKpis
      ? comparePeriod(totalExpenses, Number(priorKpis.ytdExpenses ?? 0), comparisonPeriodLabel)
      : null;

  const cashMoM = overview?.monthOverMonth?.cash ?? null;
  const arMoM = overview?.monthOverMonth?.ar ?? null;
  const apMoM = overview?.monthOverMonth?.ap ?? null;

  const ledgerBalanced = overview?.ledgerBalanced !== false;

  // Printing contracts KPI
  const contractsLoading =
    financialData?.printingContracts?.status === 'loading' && printingContracts.length === 0;
  const activeContractsCount = printingContracts.filter(c => c.status === 'active').length;
  const suspendedContractsCount = printingContracts.filter(c => c.status === 'suspended').length;
  const draftContractsCount = printingContracts.filter(c => c.status === 'draft').length;
  const inForceContracts = printingContracts.filter(
    c => c.status === 'active' || c.status === 'suspended' || c.status === 'draft'
  );
  const inForceContractsCount = inForceContracts.length;
  const activePrepaidBalance = inForceContracts.reduce(
    (sum, c) => sum + Number(c.remainingBalance || 0),
    0
  );
  const contractsBadgeText = contractsRestricted
    ? 'Plan locked'
    : suspendedContractsCount > 0
      ? `${suspendedContractsCount} suspended`
      : draftContractsCount > 0
        ? `${draftContractsCount} draft`
        : 'No change';

  // Print pipeline 4 stages
  const pipeline = overview?.pipeline;
  const pipelineStages = [
    {
      label: 'Quotes',
      count: Number(pipeline?.quotesAwaiting ?? pipeline?.quoted ?? 0),
      caption: 'awaiting approval',
      barColor: 'bg-[#d99a38]',
      onClick: () => setCurrentView('quotes'),
    },
    {
      label: 'In production',
      count: Number(pipeline?.jobsOnPress ?? pipeline?.inProduction ?? 0),
      caption: 'jobs on press',
      barColor: 'bg-[#0e6257]',
      onClick: () => setCurrentView('production-schedule'),
    },
    {
      label: 'Ready',
      count: Number(pipeline?.readyToDeliver ?? 0),
      caption: 'to deliver',
      barColor: 'bg-[#319488]',
      onClick: () => setCurrentView('production-schedule'),
    },
    {
      label: 'Delivered',
      count: Number(pipeline?.deliveredToInvoice ?? pipeline?.delivered ?? 0),
      caption: 'to invoice',
      barColor: 'bg-[#08352e]',
      onClick: () => setCurrentView('sales-orders'),
    },
  ];

  // Needs you today action rows
  const overdueInvoices = overview?.needsYouToday?.overdueInvoices ?? [];
  const dueSoonJobs = overview?.needsYouToday?.dueSoonJobs ?? [];
  const fallbackAlerts =
    overdueInvoices.length === 0 && dueSoonJobs.length === 0 ? (alerts?.alerts ?? []).slice(0, 3) : [];

  const hasTasks = overdueInvoices.length > 0 || dueSoonJobs.length > 0 || fallbackAlerts.length > 0;
  const isInitialLoading = loading && !overview && !overviewError && !overviewRestricted;

  const openReminderForInvoice = (inv: OverdueInvoiceTask) => {
    setReminderDoc({
      documentType: 'Invoice Payment Reminder',
      documentNumber: inv.invoiceNumber,
      title: `Payment reminder · ${inv.invoiceNumber}`,
      recipientName: inv.customerName,
      amountLabel: formatCurrency(inv.balanceDue, currency),
      statusLabel: `Overdue (${inv.daysOverdue}d)`,
      dateLabel: inv.dueDate,
      sourceModule: 'invoices_reminder',
      documentKind: 'invoice',
      documentId: inv.id,
      customerId: inv.customerId,
      summaryText: `Friendly payment reminder for ${inv.invoiceNumber}. Outstanding balance due: ${formatCurrency(inv.balanceDue, currency)} (Due ${formatDayMonth(inv.dueDate)}, ${inv.daysOverdue} day${inv.daysOverdue === 1 ? '' : 's'} late).`,
    });
  };

  const opexMultiple = totalIncome > 0 ? totalExpenses / totalIncome : null;
  const showExpenseAnomaly =
    overview !== null &&
    ((opexMultiple !== null && opexMultiple > 2 && totalExpenses > 0) || (totalIncome <= 0 && totalExpenses > 0));
  const apMultiple = totalIncome > 0 ? totalAp / totalIncome : null;
  const showApAnomaly = overview !== null && apMultiple !== null && apMultiple > 10 && totalAp > 0;

  const greetingText = `Good ${now.getHours() < 12 ? 'morning' : now.getHours() < 17 ? 'afternoon' : 'evening'}, ${greetingName}`;
  const netLabel = activeFinancialYear?.isCurrent === false ? `Net in ${periodLabel}:` : 'Net this year:';

  return (
    <PageShell className="!space-y-4 min-[600px]:!space-y-5 !max-w-[1440px]">
      {/* Header Row */}
      <header className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <h1 className="page-title text-[24px] sm:text-[26px]">
            {greetingText}
          </h1>
          <p className="mt-1 text-[13px] font-normal text-[#566b66] dark:text-slate-400">
            {formatHeaderDate(now)} · {displayCompanyName} · {periodLabel}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 sm:flex-nowrap shrink-0">
          {canReceivePayment && (
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setIsReceivePaymentOpen(true)}
            >
              Receive payment
            </Button>
          )}
          {canEnterBill && (
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setIsEnterBillOpen(true)}
            >
              Enter bill
            </Button>
          )}
          {canCreateInvoice && (
            <Button
              variant="primary"
              size="sm"
              onClick={() => setIsNewInvoiceOpen(true)}
            >
              Create invoice
            </Button>
          )}
        </div>
      </header>

      {/* Contextual banners — only rendered when active/error */}
      {activeFinancialYear && !activeFinancialYear.isCurrent && (
        <InlineAlert
          tone="warning"
          action={
            <div className="flex flex-wrap items-center gap-1.5">
              {financialYears.find(fy => fy.isCurrent) && (
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    const current = financialYears.find(fy => fy.isCurrent);
                    if (current) setActiveFinancialYearId(current.id);
                  }}
                >
                  Return to Current Year
                </Button>
              )}
              <Button variant="ghost" size="sm" onClick={() => openSettingsDestination('financial_years')}>
                Manage Years
              </Button>
            </div>
          }
        >
          <span className="inline-flex items-center gap-1.5">
            <History className="h-3.5 w-3.5 shrink-0" />
            <span>
              <strong>Historical Year View:</strong> Showing figures for <strong>{activeFinancialYear.label}</strong> ({activeFinancialYear.startDate} to {activeFinancialYear.endDate}).
            </span>
          </span>
        </InlineAlert>
      )}

      {overviewError && (
        <InlineAlert
          tone="error"
          action={
            <Button
              variant="secondary"
              size="sm"
              onClick={() => loadDashboard()}
              disabled={loading}
              icon={<RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />}
            >
              Retry
            </Button>
          }
        >
          {overviewError} —{' '}
          {overview
            ? `showing last successful figures${lastUpdated ? ` from ${lastUpdated}` : ''}.`
            : 'figures below are temporarily unavailable.'}
        </InlineAlert>
      )}

      {(showExpenseAnomaly || showApAnomaly) && (
        <InlineAlert
          tone="warning"
          action={
            canReadReports ? (
              <Button variant="secondary" size="sm" onClick={() => setCurrentView('reports')}>
                Inspect P&amp;L
              </Button>
            ) : undefined
          }
        >
          <strong>Figures need review:</strong>
          {showExpenseAnomaly && (
            <>
              {' '}Operating expenses of {formatCurrency(totalExpenses, currency)}
              {opexMultiple !== null && opexMultiple > 0
                ? ` are ${Math.round(opexMultiple)}× revenue (${formatCurrency(totalIncome, currency)})`
                : ' with no revenue recorded'}{' '}
              — check the P&amp;L for opening balances or miscoded journals.
            </>
          )}
          {showApAnomaly && (
            <> Open payables of {formatCurrency(totalAp, currency)} are {apMultiple !== null ? `${Math.round(apMultiple)}×` : 'many times'} revenue.</>
          )}
        </InlineAlert>
      )}

      {/* Hero Row: Dark Pine Cash Card (left) + 3+1 White KPI Grid (right) */}
      <section className="grid grid-cols-1 gap-3 lg:grid-cols-12 items-stretch" aria-label="Financial overview">
        {/* Left Dominant Cash Card */}
        <div className="group lg:col-span-5 relative overflow-hidden rounded-2xl bg-gradient-to-br from-[#0a3f36] via-[#08352e] to-[#062923] px-5 py-3.5 sm:px-6 sm:py-4 text-white shadow-[0_2px_8px_rgba(8,53,46,0.16)] transition-[transform,box-shadow] duration-200 ease-out hover:-translate-y-0.5 hover:scale-[1.01] hover:shadow-[0_14px_30px_-10px_rgba(8,53,46,0.38)] motion-reduce:transform-none flex flex-col justify-between">
          <div>
            <button
              type="button"
              onClick={canReadReports ? () => setCurrentView('banking') : undefined}
              className={`block w-full text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40 rounded-lg ${canReadReports ? 'cursor-pointer' : 'cursor-default'}`}
              aria-label={`Cash in bank and on hand: ${formatCurrency(totalCash, currency)}`}
            >
              <div className="flex items-start justify-between gap-3">
                <span className="text-[13px] font-medium text-[#cbe0dc]">Cash in bank and on hand</span>
                <span
                  className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-white/10 text-[#cbe0dc] transition-transform duration-200 group-hover:scale-110 motion-reduce:transform-none"
                  aria-hidden="true"
                >
                  <Landmark className="h-4 w-4" strokeWidth={1.75} />
                </span>
              </div>
              {isInitialLoading ? (
                <div className="skeleton mt-1.5 h-11 w-56 rounded-lg bg-white/15" aria-label="Loading cash balance" />
              ) : (
                <div className="mt-0.5 text-[36px] sm:text-[42px] font-bold leading-[1.1] tracking-tight tabular-nums text-white">
                  {formatCurrency(totalCash, currency)}
                </div>
              )}
              <div className="mt-2 flex flex-wrap items-center gap-2 text-[13px]">
                <span className="inline-flex items-center rounded bg-white/15 px-2 py-0.5 text-[11.5px] font-semibold tabular-nums text-white">
                  {formatDeltaBadge(cashMoM)}
                </span>
                <span className="text-[#c1d8d4]">
                  vs last month · {ledgerBalanced ? 'ledger balanced' : 'ledger differs'}
                </span>
              </div>
            </button>
          </div>

          <div className="mt-3 border-t border-white/15 pt-2.5 grid grid-cols-1 gap-3 min-[400px]:grid-cols-2">
            <button
              type="button"
              onClick={canReadInvoices ? () => setCurrentView('invoices') : undefined}
              className={`text-left rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40 ${canReadInvoices ? 'cursor-pointer group/sub' : 'cursor-default'}`}
              aria-label={`Customers owe you: ${formatCurrency(totalAr, currency)}`}
            >
              <div className="text-[12.5px] text-[#b4ccc7] group-hover/sub:text-white transition-colors">
                Customers owe you
              </div>
              <div className="mt-0.5 flex flex-wrap items-baseline gap-2">
                <span className="text-[18px] sm:text-[19px] font-bold tabular-nums text-[#f0c472]">
                  {isInitialLoading ? '—' : formatCurrency(totalAr, currency)}
                </span>
                <span className="inline-flex items-center rounded bg-white/15 px-1.5 py-0.5 text-[11px] font-semibold tabular-nums text-white">
                  {formatDeltaBadge(arMoM)}
                </span>
              </div>
            </button>

            <button
              type="button"
              onClick={canReadBills ? () => setCurrentView('bills') : undefined}
              className={`text-left rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40 ${canReadBills ? 'cursor-pointer group/sub' : 'cursor-default'}`}
              aria-label={`You owe suppliers: ${formatCurrency(totalAp, currency)}`}
            >
              <div className="text-[12.5px] text-[#b4ccc7] group-hover/sub:text-white transition-colors">
                You owe suppliers
              </div>
              <div className="mt-0.5 flex flex-wrap items-baseline gap-2">
                <span className="text-[18px] sm:text-[19px] font-bold tabular-nums text-white">
                  {isInitialLoading ? '—' : formatCurrency(totalAp, currency)}
                </span>
                <span className="inline-flex items-center rounded bg-white/15 px-1.5 py-0.5 text-[11px] font-semibold tabular-nums text-white">
                  {formatDeltaBadge(apMoM)}
                </span>
              </div>
            </button>
          </div>
        </div>

        {/* Right 3+1 KPI Cards Grid */}
        <div className="lg:col-span-7 grid grid-cols-1 gap-3 sm:grid-cols-3 content-start">
          {/* Card 1: Revenue */}
          <button
            type="button"
            onClick={canReadReports ? () => setCurrentView('reports') : undefined}
            title={formatCurrency(totalIncome, currency)}
            aria-label={`Revenue, ${periodLabel}: ${formatCurrency(totalIncome, currency)}`}
            className={`group relative overflow-hidden text-left rounded-2xl border border-[#dbe4e1] dark:border-white/10 bg-gradient-to-br from-white via-white to-[#f5faf8] dark:from-[#1e2330] dark:via-[#1e2330] dark:to-[#17212c] px-4 py-2.5 sm:px-4 sm:py-3 shadow-[0_1px_3px_rgba(8,53,46,0.04)] transition-[transform,box-shadow,border-color] duration-200 ease-out flex flex-col justify-between focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0e6257]/40 motion-reduce:transform-none ${
              canReadReports
                ? 'hover:-translate-y-0.5 hover:scale-[1.02] hover:border-[#a8c6be] dark:hover:border-emerald-400/30 hover:shadow-[0_12px_24px_-12px_rgba(14,98,87,0.28)] cursor-pointer'
                : 'cursor-default'
            }`}
          >
            <span className="absolute inset-x-0 top-0 h-[3px] bg-gradient-to-r from-[#0e6257] to-[#2ea493]" aria-hidden="true" />
            <div className="flex items-start justify-between gap-2">
              <div className="text-[12.5px] font-medium text-[#4f6560] dark:text-slate-400 leading-snug">
                Revenue, {periodLabel}
              </div>
              <span
                className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[#e4f3ef] text-[#0e6257] dark:bg-emerald-500/15 dark:text-emerald-300 transition-transform duration-200 group-hover:scale-110 motion-reduce:transform-none"
                aria-hidden="true"
              >
                <TrendingUp className="h-3.5 w-3.5" strokeWidth={2} />
              </span>
            </div>
            {isInitialLoading ? (
              <div className="skeleton my-1 h-8 w-24 rounded" />
            ) : (
              <div className="mt-0.5 text-[27px] font-bold leading-tight tracking-[-0.02em] tabular-nums text-[#0b2622] dark:text-white">
                {formatWholeMoney(totalIncome, currency)}
              </div>
            )}
            <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[12px]">
              <span className={`inline-flex items-center rounded-md px-1.5 py-0.5 text-[11px] font-semibold tabular-nums ${cardDeltaClasses(revenueDelta)}`}>
                {formatDeltaBadge(revenueDelta)}
              </span>
              <span className="text-[#5c706b] dark:text-slate-400">
                {revenueDelta ? revenueDelta.label : 'Posted revenue'}
              </span>
            </div>
          </button>

          {/* Card 2: Gross profit */}
          <button
            type="button"
            onClick={canReadReports ? () => setCurrentView('reports') : undefined}
            title={formatCurrency(grossProfit, currency)}
            aria-label={`Gross profit: ${formatCurrency(grossProfit, currency)}`}
            className={`group relative overflow-hidden text-left rounded-2xl border border-[#dbe4e1] dark:border-white/10 bg-gradient-to-br from-white via-white to-[#f3f9fa] dark:from-[#1e2330] dark:via-[#1e2330] dark:to-[#16222a] px-4 py-2.5 sm:px-4 sm:py-3 shadow-[0_1px_3px_rgba(8,53,46,0.04)] transition-[transform,box-shadow,border-color] duration-200 ease-out flex flex-col justify-between focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0e6257]/40 motion-reduce:transform-none ${
              canReadReports
                ? 'hover:-translate-y-0.5 hover:scale-[1.02] hover:border-[#9ec3cb] dark:hover:border-cyan-400/30 hover:shadow-[0_12px_24px_-12px_rgba(11,107,120,0.26)] cursor-pointer'
                : 'cursor-default'
            }`}
          >
            <span className="absolute inset-x-0 top-0 h-[3px] bg-gradient-to-r from-[#0b6b78] to-[#32a2b2]" aria-hidden="true" />
            <div className="flex items-start justify-between gap-2">
              <div className="text-[12.5px] font-medium text-[#4f6560] dark:text-slate-400 leading-snug">
                Gross profit
              </div>
              <span
                className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[#e3f2f4] text-[#0b6b78] dark:bg-cyan-500/15 dark:text-cyan-300 transition-transform duration-200 group-hover:scale-110 motion-reduce:transform-none"
                aria-hidden="true"
              >
                <Scale className="h-3.5 w-3.5" strokeWidth={2} />
              </span>
            </div>
            {isInitialLoading ? (
              <div className="skeleton my-1 h-8 w-24 rounded" />
            ) : (
              <div className="mt-0.5 text-[27px] font-bold leading-tight tracking-[-0.02em] tabular-nums text-[#0b2622] dark:text-white">
                {formatWholeMoney(grossProfit, currency)}
              </div>
            )}
            <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[12px]">
              <span className={`inline-flex items-center rounded-md px-1.5 py-0.5 text-[11px] font-semibold tabular-nums ${cardDeltaClasses(grossProfitDelta)}`}>
                {formatDeltaBadge(grossProfitDelta)}
              </span>
              <span className="text-[#5c706b] dark:text-slate-400 tabular-nums">
                {grossMarginPct !== null ? `${grossMarginPct.toFixed(1)}% margin` : 'No revenue'}
              </span>
            </div>
          </button>

          {/* Card 3: Expenses */}
          <button
            type="button"
            onClick={canReadReports ? () => setCurrentView('expenses') : undefined}
            title={formatCurrency(totalExpenses, currency)}
            aria-label={`Expenses: ${formatCurrency(totalExpenses, currency)}`}
            className={`group relative overflow-hidden text-left rounded-2xl border border-[#dbe4e1] dark:border-white/10 bg-gradient-to-br from-white via-white to-[#fcf8f2] dark:from-[#1e2330] dark:via-[#1e2330] dark:to-[#24201c] px-4 py-2.5 sm:px-4 sm:py-3 shadow-[0_1px_3px_rgba(8,53,46,0.04)] transition-[transform,box-shadow,border-color] duration-200 ease-out flex flex-col justify-between focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0e6257]/40 motion-reduce:transform-none ${
              canReadReports
                ? 'hover:-translate-y-0.5 hover:scale-[1.02] hover:border-[#dfbe8a] dark:hover:border-amber-400/30 hover:shadow-[0_12px_24px_-12px_rgba(200,138,46,0.28)] cursor-pointer'
                : 'cursor-default'
            }`}
          >
            <span className="absolute inset-x-0 top-0 h-[3px] bg-gradient-to-r from-[#c88a2e] to-[#e2b05c]" aria-hidden="true" />
            <div className="flex items-start justify-between gap-2">
              <div className="text-[12.5px] font-medium text-[#4f6560] dark:text-slate-400 leading-snug">
                Expenses
              </div>
              <span
                className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[#fbf1df] text-[#9a6309] dark:bg-amber-500/15 dark:text-amber-300 transition-transform duration-200 group-hover:scale-110 motion-reduce:transform-none"
                aria-hidden="true"
              >
                <Receipt className="h-3.5 w-3.5" strokeWidth={2} />
              </span>
            </div>
            {isInitialLoading ? (
              <div className="skeleton my-1 h-8 w-24 rounded" />
            ) : (
              <div className="mt-0.5 text-[27px] font-bold leading-tight tracking-[-0.02em] tabular-nums text-[#0b2622] dark:text-white">
                {formatWholeMoney(totalExpenses, currency)}
              </div>
            )}
            <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[12px]">
              <span className={`inline-flex items-center rounded-md px-1.5 py-0.5 text-[11px] font-semibold tabular-nums ${cardDeltaClasses(expensesDelta, true)}`}>
                {formatDeltaBadge(expensesDelta)}
              </span>
              <span className="text-[#5c706b] dark:text-slate-400">
                {expensesDelta ? expensesDelta.label : 'Operating total'}
              </span>
            </div>
          </button>

          {/* Card 4: Active print contracts (second row, first column) */}
          <button
            type="button"
            onClick={canReadContracts ? () => setCurrentView('contracts') : undefined}
            aria-label={`Active print contracts: ${inForceContractsCount} (${activeContractsCount} active, ${suspendedContractsCount} suspended, ${draftContractsCount} draft), ${formatCurrency(activePrepaidBalance, currency)} prepaid`}
            className={`group sm:col-start-1 relative overflow-hidden text-left rounded-2xl border border-[#dbe4e1] dark:border-white/10 bg-gradient-to-br from-white via-white to-[#f5f8f7] dark:from-[#1e2330] dark:via-[#1e2330] dark:to-[#1a2228] px-4 py-2.5 sm:px-4 sm:py-3 shadow-[0_1px_3px_rgba(8,53,46,0.04)] transition-[transform,box-shadow,border-color] duration-200 ease-out flex flex-col justify-between focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0e6257]/40 motion-reduce:transform-none ${
              canReadContracts
                ? 'hover:-translate-y-0.5 hover:scale-[1.02] hover:border-[#a9beb8] dark:hover:border-teal-400/30 hover:shadow-[0_12px_24px_-12px_rgba(8,53,46,0.24)] cursor-pointer'
                : 'cursor-default'
            }`}
          >
            <span className="absolute inset-x-0 top-0 h-[3px] bg-gradient-to-r from-[#08352e] to-[#237468]" aria-hidden="true" />
            <div className="flex items-start justify-between gap-2">
              <div className="text-[12.5px] font-medium text-[#4f6560] dark:text-slate-400 leading-snug">
                Active print contracts
              </div>
              <span
                className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[#e7eeec] text-[#08352e] dark:bg-teal-500/15 dark:text-teal-300 transition-transform duration-200 group-hover:scale-110 motion-reduce:transform-none"
                aria-hidden="true"
              >
                <FileCheck2 className="h-3.5 w-3.5" strokeWidth={2} />
              </span>
            </div>
            {contractsLoading ? (
              <div className="skeleton my-1 h-8 w-12 rounded" />
            ) : (
              <div className="mt-0.5 text-[27px] font-bold leading-tight tracking-[-0.02em] tabular-nums text-[#0b2622] dark:text-white">
                {inForceContractsCount}
              </div>
            )}
            <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[12px]">
              <span className="inline-flex items-center rounded-md bg-[#edf1f0] dark:bg-white/10 px-1.5 py-0.5 text-[11px] font-semibold text-[#3f5450] dark:text-slate-300 whitespace-nowrap">
                {contractsBadgeText}
              </span>
              <span className="text-[#5c706b] dark:text-slate-400 tabular-nums whitespace-nowrap">
                {formatCompactMoney(activePrepaidBalance, currency)} prepaid
              </span>
            </div>
          </button>
        </div>
      </section>

      {/* Needs you today — Full-width operational action panel */}
      <section
        className="rounded-2xl border border-[#dfe6e4] dark:border-white/10 bg-white dark:bg-[#1e2330] shadow-[0_1px_2px_rgba(8,53,46,0.03)] overflow-hidden"
        aria-label="Needs you today"
      >
        <div className="flex items-center justify-between gap-4 px-5 sm:px-6 py-2.5 border-b border-[#ebf0ee] dark:border-white/10">
          <h2 className="text-[15px] font-semibold text-[#0b2622] dark:text-white">
            Needs you today
          </h2>
          <button
            type="button"
            onClick={() => setCurrentView(canReadReports ? 'finance-controls' : 'notifications')}
            className="text-[12.5px] font-medium text-[#0e6257] dark:text-[#4eb8a9] underline underline-offset-2 hover:text-[#08352e] dark:hover:text-[#7ad1c5] whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0e6257]/40 rounded"
          >
            All tasks
          </button>
        </div>

        <div className="divide-y divide-[#ebf0ee] dark:divide-white/10">
          {isInitialLoading ? (
            <div className="px-5 sm:px-6 py-3 space-y-2.5">
              <div className="skeleton h-9 w-full rounded-lg" />
              <div className="skeleton h-9 w-full rounded-lg" />
            </div>
          ) : !hasTasks ? (
            <div className="px-5 sm:px-6 py-5 text-center">
              <p className="text-[13.5px] font-medium text-[#0b2622] dark:text-slate-100">
                All caught up for today
              </p>
              <p className="mt-0.5 text-[12.5px] text-[#5c706b] dark:text-slate-400">
                No overdue invoices or urgent production jobs need attention right now.
              </p>
            </div>
          ) : (
            <>
              {overdueInvoices.map(inv => (
                <div
                  key={`overdue-${inv.id}`}
                  className="flex flex-col gap-2 px-5 sm:px-6 py-2.5 sm:flex-row sm:items-center sm:justify-between hover:bg-[#f8fbfa] dark:hover:bg-white/[0.02] transition-colors"
                >
                  <div className="flex items-start sm:items-center gap-3.5 min-w-0">
                    <span className="mt-0.5 sm:mt-0 inline-flex w-[76px] shrink-0 items-center justify-center rounded-md bg-[#fceaea] dark:bg-rose-500/15 px-2 py-0.5 text-[11.5px] font-semibold text-[#b42318] dark:text-rose-300">
                      Overdue
                    </span>
                    <div className="min-w-0">
                      <button
                        type="button"
                        onClick={() => {
                          openInvoiceRecord({ invoiceId: inv.id, invoiceNumber: inv.invoiceNumber, mode: 'workspace' });
                          setCurrentView('invoices');
                        }}
                        className="block max-w-full truncate text-left text-[13.5px] font-semibold leading-tight text-[#0b2622] dark:text-white hover:text-[#0e6257] dark:hover:text-[#4eb8a9] transition-colors"
                      >
                        {inv.customerName}
                      </button>
                      <p className="mt-0.5 text-[12.5px] leading-tight text-[#5c706b] dark:text-slate-400 tabular-nums">
                        {inv.invoiceNumber} · due {formatDayMonth(inv.dueDate)}
                        {inv.daysOverdue > 0
                          ? `, ${inv.daysOverdue} day${inv.daysOverdue === 1 ? '' : 's'} late`
                          : ''}
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center justify-between sm:justify-end gap-3.5 shrink-0">
                    <span className="text-[13.5px] font-semibold tabular-nums text-[#0b2622] dark:text-white">
                      {formatWholeMoney(inv.balanceDue, currency)}
                    </span>
                    <Button
                      variant="primary"
                      size="sm"
                      onClick={() => openReminderForInvoice(inv)}
                    >
                      Send reminder
                    </Button>
                  </div>
                </div>
              ))}

              {dueSoonJobs.map(job => (
                <div
                  key={`job-${job.source}-${job.id}`}
                  className="flex flex-col gap-2 px-5 sm:px-6 py-2.5 sm:flex-row sm:items-center sm:justify-between hover:bg-[#f8fbfa] dark:hover:bg-white/[0.02] transition-colors"
                >
                  <div className="flex items-start sm:items-center gap-3.5 min-w-0">
                    <span className="mt-0.5 sm:mt-0 inline-flex w-[76px] shrink-0 items-center justify-center rounded-md bg-[#fef3dc] dark:bg-amber-500/15 px-2 py-0.5 text-[11.5px] font-semibold text-[#9a6309] dark:text-amber-300">
                      Due soon
                    </span>
                    <div className="min-w-0">
                      <div className="truncate text-[13.5px] font-semibold leading-tight text-[#0b2622] dark:text-white">
                        {job.title}
                      </div>
                      <p className="mt-0.5 text-[12.5px] leading-tight text-[#5c706b] dark:text-slate-400">
                        {formatDayMonth(job.dueDate)} · {formatStageLabel(job.stage)}
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center justify-end shrink-0">
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => setCurrentView('production-schedule')}
                    >
                      Open job
                    </Button>
                  </div>
                </div>
              ))}

              {fallbackAlerts.map(alert => (
                <div
                  key={alert.key}
                  className="flex flex-col gap-2 px-5 sm:px-6 py-2.5 sm:flex-row sm:items-center sm:justify-between hover:bg-[#f8fbfa] dark:hover:bg-white/[0.02] transition-colors"
                >
                  <div className="flex items-start sm:items-center gap-3.5 min-w-0">
                    <span
                      className={`mt-0.5 sm:mt-0 inline-flex w-[76px] shrink-0 items-center justify-center rounded-md px-2 py-0.5 text-[11.5px] font-semibold ${
                        alert.severity === 'critical'
                          ? 'bg-[#fceaea] text-[#b42318] dark:bg-rose-500/15 dark:text-rose-300'
                          : 'bg-[#fef3dc] text-[#9a6309] dark:bg-amber-500/15 dark:text-amber-300'
                      }`}
                    >
                      {alert.severity === 'critical' ? 'Action' : 'Review'}
                    </span>
                    <div className="min-w-0">
                      <div className="truncate text-[13.5px] font-semibold leading-tight text-[#0b2622] dark:text-white">
                        {alert.title}
                      </div>
                      {alert.detail && (
                        <p className="mt-0.5 text-[12.5px] leading-tight text-[#5c706b] dark:text-slate-400">
                          {alert.detail}
                        </p>
                      )}
                    </div>
                  </div>
                  <div className="flex items-center justify-end gap-3.5 shrink-0">
                    {alert.amount !== undefined && Number(alert.amount) > 0 && (
                      <span className="text-[13.5px] font-semibold tabular-nums text-[#0b2622] dark:text-white">
                        {formatWholeMoney(Number(alert.amount), currency)}
                      </span>
                    )}
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => setCurrentView(alertTargetView(alert.key))}
                    >
                      Open
                    </Button>
                  </div>
                </div>
              ))}
            </>
          )}
        </div>
      </section>

      {/* Bottom 2-Column Row: Print pipeline (left) + Income against expenses (right) */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12 items-stretch">
        {/* Print pipeline */}
        <section
          className="lg:col-span-7 rounded-2xl border border-[#dfe6e4] dark:border-white/10 bg-white dark:bg-[#1e2330] p-5 sm:p-6 shadow-[0_1px_2px_rgba(8,53,46,0.03)]"
          aria-label="Print pipeline"
        >
          <h2 className="text-[15.5px] font-semibold text-[#0b2622] dark:text-white">
            Print pipeline
          </h2>

          <div className="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-4 sm:gap-5">
            {pipelineStages.map(stage => (
              <button
                key={stage.label}
                type="button"
                onClick={stage.onClick}
                aria-label={`${stage.label}: ${stage.count} ${stage.caption}`}
                className="group text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0e6257]/40 rounded-lg transition-transform duration-200 ease-out hover:-translate-y-0.5 hover:scale-[1.02] motion-reduce:transform-none"
              >
                <div className={`h-[3px] w-full rounded-full ${stage.barColor}`} aria-hidden="true" />
                <div className="mt-3 text-[12.5px] font-medium text-[#566b66] dark:text-slate-400 group-hover:text-[#0b2622] dark:group-hover:text-white transition-colors">
                  {stage.label}
                </div>
                {isInitialLoading ? (
                  <div className="skeleton mt-1.5 h-8 w-10 rounded" />
                ) : (
                  <div className="mt-1 text-[28px] font-bold leading-tight tracking-tight tabular-nums text-[#0b2622] dark:text-white">
                    {stage.count}
                  </div>
                )}
                <div className="mt-1 text-[12px] text-[#5c706b] dark:text-slate-400">
                  {stage.caption}
                </div>
              </button>
            ))}
          </div>
        </section>

        {/* Income against expenses */}
        <section
          className="lg:col-span-5 rounded-2xl border border-[#dfe6e4] dark:border-white/10 bg-white dark:bg-[#1e2330] p-5 sm:p-6 shadow-[0_1px_2px_rgba(8,53,46,0.03)] flex flex-col justify-between"
          aria-label="Income against expenses"
        >
          <div>
            <h2 className="text-[15.5px] font-semibold text-[#0b2622] dark:text-white">
              Income against expenses
            </h2>

            <div className="mt-4 space-y-4">
              <div>
                <div className="flex items-center justify-between gap-2 text-[13px]">
                  <span className="text-[#4b605c] dark:text-slate-300">Income</span>
                  <span className="font-semibold tabular-nums text-[#0b2622] dark:text-white">
                    {isInitialLoading ? '—' : formatWholeMoney(totalIncome, currency)}
                  </span>
                </div>
                <div className="mt-2 h-2.5 w-full rounded-full bg-[#edf1f0] dark:bg-white/10 overflow-hidden" aria-hidden="true">
                  <div
                    className="h-full rounded-full bg-[#0e6257] transition-[width] duration-300"
                    style={{ width: `${incomeBarPct}%` }}
                  />
                </div>
              </div>

              <div>
                <div className="flex items-center justify-between gap-2 text-[13px]">
                  <span className="text-[#4b605c] dark:text-slate-300">Expenses</span>
                  <span className="font-semibold tabular-nums text-[#0b2622] dark:text-white">
                    {isInitialLoading ? '—' : formatWholeMoney(totalExpenses, currency)}
                  </span>
                </div>
                <div className="mt-2 h-2.5 w-full rounded-full bg-[#edf1f0] dark:bg-white/10 overflow-hidden" aria-hidden="true">
                  <div
                    className="h-full rounded-full bg-[#c88a2e] transition-[width] duration-300"
                    style={{ width: `${expensesBarPct}%` }}
                  />
                </div>
              </div>
            </div>
          </div>

          <p className="mt-5 text-[13px] text-[#566b66] dark:text-slate-400">
            {netLabel}{' '}
            {isInitialLoading ? (
              <span className="font-semibold text-[#0b2622] dark:text-white">—</span>
            ) : netBalance > 0 ? (
              <span className="font-semibold tabular-nums text-[#0e6257] dark:text-[#4eb8a9]">
                {formatWholeMoney(netBalance, currency)} ahead
              </span>
            ) : netBalance < 0 ? (
              <span className="font-semibold tabular-nums text-[#b42318] dark:text-rose-400">
                {formatWholeMoney(Math.abs(netBalance), currency)} behind
              </span>
            ) : (
              <span className="font-semibold text-[#0b2622] dark:text-white">Break even</span>
            )}
          </p>
        </section>
      </div>

      {/* Reminder send modal for overdue invoices */}
      <SendDocumentModal
        open={Boolean(reminderDoc)}
        onClose={() => setReminderDoc(null)}
        document={reminderDoc}
      />
    </PageShell>
  );
};
