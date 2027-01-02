import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowDown,
  ArrowRight,
  ArrowUp,
  ChartColumnIncreasing,
  ChartPie,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ClipboardList,
  Clock,
  FileCheck2,
  FileText,
  History,
  Landmark,
  Minus,
  Printer,
  ReceiptText,
  RefreshCw,
  Send,
  Settings,
  TrendingUp,
  Truck,
} from 'lucide-react';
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
import {
  BUSINESS_PERFORMANCE_PERIOD_OPTIONS,
  formatPerformanceDelta,
  resolvePerformancePeriodRange,
  type BusinessPerformancePeriod,
} from '../dashboard/businessPerformancePeriod';
import { openInvoiceRecord, openViewTabTarget } from '../../services/recordNavigation';
import { Button, InlineAlert, PageShell } from '../common/ui';
import { SendDocumentModal, type SendDocumentPayload } from '../modals/SendDocumentModal';
import { NewPurchaseOrderModal } from '../modals/NewPurchaseOrderModal';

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

interface MonthlyTrendPoint {
  month: string;
  revenue: number;
  cogs?: number;
  operatingExpenses?: number;
  expenses: number;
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
  monthlyTrend?: MonthlyTrendPoint[];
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

/** Whole-currency format matching crisp dashboard figures (e.g. K5,400). */
function formatWholeMoney(value: number, symbol: string): string {
  const safe = Number.isFinite(value) ? value : 0;
  const sign = safe < 0 ? '-' : '';
  const rounded = Math.round(Math.abs(safe));
  return `${sign}${symbol}${rounded.toLocaleString('en-US')}`;
}

/** Compact currency format matching "K3k prepaid" in the contracts strip. */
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
  return parsed.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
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
  if (previous === 0) return { direction: 'flat', pct: null, label: `vs ${previousLabel}` };
  const pct = Number(((Math.abs(diff) / Math.abs(previous)) * 100).toFixed(1));
  return { direction: diff > 0 ? 'up' : 'down', pct, label: `vs ${previousLabel}` };
}

function shiftYearMonth(ym: string, deltaMonths: number): string {
  const [yStr, mStr] = ym.slice(0, 7).split('-');
  const y = Number(yStr);
  const m = Number(mStr);
  if (!Number.isFinite(y) || !Number.isFinite(m) || m < 1 || m > 12) return ym.slice(0, 7);
  const date = new Date(Date.UTC(y, m - 1 + deltaMonths, 1));
  const outY = date.getUTCFullYear();
  const outM = String(date.getUTCMonth() + 1).padStart(2, '0');
  return `${outY}-${outM}`;
}

function formatShortMonthUpper(ym: string): string {
  const [yStr, mStr] = ym.slice(0, 7).split('-');
  const y = Number(yStr);
  const m = Number(mStr);
  if (!Number.isFinite(y) || !Number.isFinite(m) || m < 1 || m > 12) return ym;
  return new Date(Date.UTC(y, m - 1, 1))
    .toLocaleDateString('en-US', { month: 'short', timeZone: 'UTC' })
    .toUpperCase();
}

function formatDeltaBadge(delta?: { direction: 'up' | 'down' | 'flat'; pct: number | null } | null): string {
  if (!delta) return 'No change';
  if (delta.pct === null) return 'No prior data';
  if (delta.direction === 'flat') return 'No change';
  const arrow = delta.direction === 'up' ? '▲' : '▼';
  const formattedPct = Number.isInteger(delta.pct) ? delta.pct.toString() : delta.pct.toFixed(1);
  return `${arrow} ${formattedPct}%`;
}

export const DashboardView: React.FC = () => {
  const {
    companyProfile,
    setCurrentView,
    setIsNewInvoiceOpen,
    setIsReceivePaymentOpen,
    activeFinancialYear,
    activeFinancialYearId,
    financialYears,
    financialYearsLoading,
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
  const [isNewPoOpen, setIsNewPoOpen] = useState(false);

  // Business Performance card period selector & data (defaults to This Month)
  const [perfPeriod, setPerfPeriod] = useState<BusinessPerformancePeriod>('this_month');
  const [perfOverview, setPerfOverview] = useState<DashboardOverviewPayload | null>(null);
  const [perfPrevOverview, setPerfPrevOverview] = useState<DashboardOverviewPayload | null>(null);
  const [perfLoading, setPerfLoading] = useState(false);
  const perfSeqRef = useRef(0);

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

      const [ov, alertFeed] = await Promise.all([
        ovPromise.catch(err => {
          if (isCurrent()) setOverviewError(err?.message || 'Dashboard data unavailable');
          return null;
        }),
        canReadReports ? financeControlsApi.dashboardAlerts().catch(() => null) : Promise.resolve(null),
      ]);

      if (!isCurrent()) return;
      const updatedStr = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
      if (ov) {
        const typedOv = ov as DashboardOverviewPayload;
        setOverview(typedOv);
        setOverviewError(null);
        setLastUpdated(updatedStr);
        setViewCache(
          dashboardCacheKey,
          {
            overview: typedOv,
            alerts: alertFeed,
            lastUpdated: updatedStr,
            comparisonOverview: null,
          },
          activeCompany?.id
        );
      }
      setAlerts(alertFeed);

      // Load prior-year YoY comparison asynchronously without blocking dashboard readiness.
      void comparisonPromise.then(comparison => {
        if (!isCurrent() || !comparison) return;
        setComparisonOverview(comparison);
        if (ov) {
          setViewCache(
            dashboardCacheKey,
            {
              overview: ov as DashboardOverviewPayload,
              alerts: alertFeed,
              lastUpdated: updatedStr,
              comparisonOverview: comparison,
            },
            activeCompany?.id
          );
        }
      });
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
    // Wait briefly for financialYears to settle on initial mount so we don't
    // fire a duplicate unfiltered analytics overview before FY dates arrive.
    if (financialYearsLoading && activeFinancialYearId === null) return;
    loadDashboard();
  }, [entitlementsLoaded, financialYearsLoading, activeFinancialYearId, loadDashboard]);

  useEffect(() => {
    if (!entitlementsLoaded) return;
    const onUpdated = () => loadDashboard();
    window.addEventListener(ACCOUNTING_UPDATED_EVENT, onUpdated);
    return () => window.removeEventListener(ACCOUNTING_UPDATED_EVENT, onUpdated);
  }, [entitlementsLoaded, loadDashboard]);

  // Fetch period-scoped Business Performance actuals & prior comparable period when not using full FY overview.
  useEffect(() => {
    if (!entitlementsLoaded || !canViewAnalytics) return;
    if (perfPeriod === 'this_year') {
      setPerfOverview(null);
      setPerfPrevOverview(null);
      setPerfLoading(false);
      return;
    }
    const seq = ++perfSeqRef.current;
    const range = resolvePerformancePeriodRange(perfPeriod, now, activeFinancialYear);
    setPerfLoading(true);
    Promise.all([
      commercialApi
        .getAnalyticsOverview({ startDate: range.startDate, endDate: range.endDate })
        .then(res => res as DashboardOverviewPayload)
        .catch(() => null),
      commercialApi
        .getAnalyticsOverview({ startDate: range.prevStartDate, endDate: range.prevEndDate })
        .then(res => res as DashboardOverviewPayload)
        .catch(() => null),
    ]).then(([curr, prev]) => {
      if (perfSeqRef.current !== seq) return;
      setPerfOverview(curr);
      setPerfPrevOverview(prev);
      setPerfLoading(false);
    });
  }, [
    entitlementsLoaded,
    canViewAnalytics,
    perfPeriod,
    activeCompany?.id,
    activeFinancialYear?.startDate,
    activeFinancialYear?.endDate,
    activeFinancialYear?.code,
    now.getUTCFullYear(),
    now.getUTCMonth(),
  ]);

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
  const netBalance = totalIncome - totalExpenses;
  const barMax = Math.max(Math.abs(totalIncome), Math.abs(totalExpenses), 1);
  const incomeBarPct = totalIncome > 0 ? Math.min(100, Math.max(3, (totalIncome / barMax) * 100)) : 0;
  const expensesBarPct = totalExpenses > 0 ? Math.min(100, Math.max(3, (totalExpenses / barMax) * 100)) : 0;

  const monthlyTrend = overview?.monthlyTrend ?? [];

  // Reference month for fallback month-over-month comparison when prior year has no data.
  const todayYm = new Date().toISOString().slice(0, 7);
  const refYm =
    fyEndDate && fyEndDate < `${todayYm}-01`
      ? fyEndDate.slice(0, 7)
      : todayYm;
  const prevYm = shiftYearMonth(refYm, -1);
  const prevMonthLabel = formatShortMonthUpper(prevYm);
  const currMonthPoint = monthlyTrend.find(m => m.month.slice(0, 7) === refYm);
  const prevMonthPoint = monthlyTrend.find(m => m.month.slice(0, 7) === prevYm);

  const currMonthRevenue = Number(currMonthPoint?.revenue ?? 0);
  const prevMonthRevenue = Number(prevMonthPoint?.revenue ?? 0);
  const currMonthGrossProfit = currMonthRevenue - Number(currMonthPoint?.cogs ?? 0);
  const prevMonthGrossProfit = prevMonthRevenue - Number(prevMonthPoint?.cogs ?? 0);
  const currMonthExpenses = Number(currMonthPoint?.expenses ?? 0);
  const prevMonthExpenses = Number(prevMonthPoint?.expenses ?? 0);

  const priorKpis = comparisonOverview?.kpis;
  const resolveKpiDelta = (
    priorYearCurrent: number,
    priorYearPrevious: number | undefined,
    monthCurrent: number,
    monthPrevious: number
  ): PeriodComparison | null => {
    if (previousFinancialYear && priorKpis && priorYearPrevious !== undefined) {
      const yoy = comparePeriod(priorYearCurrent, priorYearPrevious, comparisonPeriodLabel);
      if (yoy && yoy.pct !== null) {
        return yoy;
      }
      // On "No prior data" vs prior FY, compare against last month (e.g. vs FEB).
      return comparePeriod(monthCurrent, monthPrevious, prevMonthLabel);
    }
    return null;
  };
  const revenueDelta = resolveKpiDelta(
    totalIncome,
    priorKpis ? Number(priorKpis.ytdRevenue ?? 0) : undefined,
    currMonthRevenue,
    prevMonthRevenue
  );
  const grossProfitDelta = resolveKpiDelta(
    grossProfit,
    priorKpis ? Number(priorKpis.ytdRevenue ?? 0) - Number(priorKpis.ytdCogs ?? 0) : undefined,
    currMonthGrossProfit,
    prevMonthGrossProfit
  );
  const expensesDelta = resolveKpiDelta(
    totalExpenses,
    priorKpis ? Number(priorKpis.ytdExpenses ?? 0) : undefined,
    currMonthExpenses,
    prevMonthExpenses
  );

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
      barColor: 'bg-[#10935d]',
      iconBg: 'bg-[#10935d] text-white',
      Icon: Check,
      onClick: () => setCurrentView('quotes'),
    },
    {
      label: 'In production',
      count: Number(pipeline?.jobsOnPress ?? pipeline?.inProduction ?? 0),
      caption: 'jobs on press',
      barColor: 'bg-[#94a8b0]',
      iconBg: 'bg-[#94a8b0] text-white',
      Icon: Settings,
      onClick: () => setCurrentView('production-schedule'),
    },
    {
      label: 'Ready',
      count: Number(pipeline?.readyToDeliver ?? 0),
      caption: 'to deliver',
      barColor: 'bg-[#0b8a78]',
      iconBg: 'bg-[#0b8a78] text-white',
      Icon: Check,
      onClick: () => setCurrentView('production-schedule'),
    },
    {
      label: 'Delivered',
      count: Number(pipeline?.deliveredToInvoice ?? pipeline?.delivered ?? 0),
      caption: 'to invoice',
      barColor: 'bg-[#08352e]',
      iconBg: 'bg-[#08352e] text-white',
      Icon: Truck,
      onClick: () => setCurrentView('sales-orders'),
    },
  ];

  // Needs you today action rows
  const overdueInvoices = overview?.needsYouToday?.overdueInvoices ?? [];
  const dueSoonJobs = overview?.needsYouToday?.dueSoonJobs ?? [];
  // Include operational alerts alongside overdue invoices / due-soon jobs so
  // the queue matches the notification bell instead of hiding active alerts.
  // Deduplicate `overdue_receivables` when individual overdue invoices are listed.
  const remainingAlerts = (alerts?.alerts ?? [])
    .filter(alert => !(overdueInvoices.length > 0 && alert.key === 'overdue_receivables'))
    .slice(0, 5);
  const needsYouCount = overdueInvoices.length + dueSoonJobs.length + remainingAlerts.length;
  const hasCriticalAlert = remainingAlerts.some(alert => alert.severity === 'critical');
  const hasWarningAlert = remainingAlerts.some(alert => alert.severity === 'warning');

  const hasTasks = needsYouCount > 0;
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

  const handlePeriodSelectChange = (value: string) => {
    if (!setActiveFinancialYearId) return;
    if (value === 'all') {
      setActiveFinancialYearId('all');
      return;
    }
    const parsedId = Number(value);
    if (Number.isFinite(parsedId)) {
      setActiveFinancialYearId(parsedId);
    }
  };

  return (
    <PageShell className="dashboard-page-shell">
      {/* Header Greeting & Primary Quick Actions */}
      <header className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <h1 className="page-title text-[var(--color-fg-heading)] dark:text-emerald-300">
            {greetingText}
          </h1>
          <p className="mt-1 text-sm font-normal text-[var(--color-fg-subtle)]">
            {formatHeaderDate(now)}
          </p>
        </div>

        <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-nowrap sm:items-center shrink-0">
          {canReceivePayment && (
            <button
              type="button"
              onClick={() => setIsReceivePaymentOpen(true)}
              className="inline-flex h-[40px] items-center justify-center rounded-full border border-[#d4e0dc] dark:border-white/15 bg-white dark:bg-[#1e2330] px-4.5 text-sm font-semibold text-[#172b27] dark:text-slate-100 shadow-[0_1px_2px_rgba(6,60,50,0.04)] transition-colors hover:bg-[#f2f7f5] hover:border-[#b7cbc4] dark:hover:bg-white/10 whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#146b60]/40"
            >
              Receive payment
            </button>
          )}
          {canEnterBill && (
            <button
              type="button"
              onClick={() => setIsNewPoOpen(true)}
              className="inline-flex h-[40px] items-center justify-center gap-1.5 rounded-full border border-[#d4e0dc] dark:border-white/15 bg-white dark:bg-[#1e2330] px-4.5 text-sm font-semibold text-[#172b27] dark:text-slate-100 shadow-[0_1px_2px_rgba(6,60,50,0.04)] transition-colors hover:bg-[#f2f7f5] hover:border-[#b7cbc4] dark:hover:bg-white/10 whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#146b60]/40"
            >
              <ClipboardList className="h-4 w-4 shrink-0" strokeWidth={2} aria-hidden="true" />
              New order
            </button>
          )}
          {canCreateInvoice && (
            <button
              type="button"
              onClick={() => setIsNewInvoiceOpen(true)}
              className="col-span-2 order-first sm:order-last inline-flex h-[40px] items-center justify-center gap-2 rounded-full bg-brand-600 px-5 text-sm font-semibold text-white shadow-[0_2px_8px_rgba(8,122,91,0.3)] transition-colors hover:bg-[#06634a] whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#146b60]/40"
            >
              <FileText className="h-4 w-4 shrink-0" strokeWidth={2} aria-hidden="true" />
              New invoice
            </button>
          )}
        </div>
      </header>

      {/* Contextual banners — only rendered when active/error */}
      {activeFinancialYear && !activeFinancialYear.isCurrent && (
        <InlineAlert
          tone="warning"
          action={
            <div className="flex flex-wrap items-center gap-2">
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
          <span className="inline-flex items-center gap-2">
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

      {/* Hero Financial Row: Deep Emerald Cash Card (left) + Performance panel + Contracts Strip (right) */}
      <section className="grid grid-cols-1 gap-3 xl:gap-4 lg:grid-cols-12 items-stretch" aria-label="Financial overview">
        {/* Left Dominant Cash Position Card */}
        <div className="group lg:col-span-5 relative overflow-hidden rounded-2xl bg-gradient-to-br from-[#066547] via-[#063f32] to-[#04271e] px-6 xl:px-7 py-3.5 xl:py-4 text-white ring-1 ring-inset ring-white/10 shadow-[0_12px_32px_-12px_rgba(4,39,30,0.46)] transition-[transform,box-shadow] duration-200 ease-out hover:-translate-y-0.5 hover:shadow-[0_18px_38px_-14px_rgba(4,39,30,0.54)] motion-reduce:transform-none flex flex-col justify-between">
          {/* Ambient glow + smooth layered emerald wave crest matching reference */}
          <div
            className="pointer-events-none absolute -right-14 -top-14 h-56 w-56 rounded-full bg-[#1ec088]/22 blur-3xl"
            aria-hidden="true"
          />
          <svg
            viewBox="0 0 480 200"
            preserveAspectRatio="none"
            className="pointer-events-none absolute inset-x-0 bottom-0 h-[62%] w-full opacity-95"
            aria-hidden="true"
          >
            <defs>
              <linearGradient id="pf-cash-wave-1" x1="0" y1="0" x2="1" y2="0">
                <stop offset="0%" stopColor="#0e865e" stopOpacity="0.14" />
                <stop offset="52%" stopColor="#12a36e" stopOpacity="0.46" />
                <stop offset="100%" stopColor="#28c88a" stopOpacity="0.60" />
              </linearGradient>
              <linearGradient id="pf-cash-wave-2" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#149e6b" stopOpacity="0.34" />
                <stop offset="100%" stopColor="#04241c" stopOpacity="0.06" />
              </linearGradient>
            </defs>
            <path
              d="M 0 138 C 66 116, 126 156, 188 126 C 250 96, 298 114, 358 78 C 408 48, 444 52, 480 32 L 480 200 L 0 200 Z"
              fill="url(#pf-cash-wave-2)"
            />
            <path
              d="M 0 138 C 66 116, 126 156, 188 126 C 250 96, 298 114, 358 78 C 408 48, 444 52, 480 32"
              fill="none"
              stroke="#48e6a4"
              strokeOpacity="0.32"
              strokeWidth="1.5"
            />
            <path
              d="M 0 154 C 74 138, 136 164, 212 134 C 288 104, 340 120, 400 84 C 436 62, 460 66, 480 54 L 480 200 L 0 200 Z"
              fill="url(#pf-cash-wave-1)"
            />
          </svg>

          <div className="relative z-10">
            <button
              type="button"
              onClick={canReadReports ? () => setCurrentView('banking') : undefined}
              className={`block w-full text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40 rounded-lg ${canReadReports ? 'cursor-pointer' : 'cursor-default'}`}
              aria-label={`Cash in bank and on hand: ${formatCurrency(totalCash, currency)}`}
            >
              <div className="flex items-start justify-between gap-3">
                <span className="text-[14.5px] font-medium text-[#d7efe7]">Cash in bank and on hand</span>
                <span
                  className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-white/15 text-white ring-1 ring-white/15 transition-colors duration-150 group-hover:bg-white/20"
                  aria-hidden="true"
                >
                  <Landmark className="h-[19px] w-[19px]" strokeWidth={1.75} />
                </span>
              </div>

              {isInitialLoading ? (
                <div className="skeleton mt-2 h-13 w-60 rounded-lg bg-white/15" aria-label="Loading cash balance" />
              ) : (
                <div className="mt-1.5 text-[40px] sm:text-[44px] xl:text-[48px] font-bold leading-[1.05] tracking-[-0.03em] tabular-nums text-white">
                  {formatCurrency(totalCash, currency)}
                </div>
              )}

              <div className="mt-2 flex flex-wrap items-center gap-2 text-sm">
                <span className="inline-flex items-center gap-1 rounded-full bg-[#107c57]/90 border border-white/12 px-3 py-0.5 text-[12px] font-semibold tabular-nums text-white">
                  <CheckCircle2 className="h-3.5 w-3.5 text-[#52eba4]" strokeWidth={2.4} aria-hidden="true" />
                  {formatDeltaBadge(cashMoM)}
                </span>
                <span className="text-[#d2e7e0]">
                  vs last month · {ledgerBalanced ? 'ledger balanced' : 'ledger differs'}
                </span>
              </div>
            </button>
          </div>

          <div className="relative z-10 mt-3 border-t border-white/15 pt-2.5 grid grid-cols-1 gap-3 min-[420px]:grid-cols-2 min-[420px]:gap-0 min-[420px]:divide-x min-[420px]:divide-white/15">
            <button
              type="button"
              onClick={canReadInvoices ? () => setCurrentView('invoices') : undefined}
              className={`text-left min-[420px]:pr-5 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40 ${canReadInvoices ? 'cursor-pointer group/sub' : 'cursor-default'}`}
              aria-label={`Customers owe you: ${formatCurrency(totalAr, currency)}`}
            >
              <div className="text-[13px] text-[#c3ddd5] group-hover/sub:text-white transition-colors">
                Customers owe you
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-2">
                <span className="text-[20px] xl:text-[22px] font-bold tabular-nums text-[#f4c96d]">
                  {isInitialLoading ? '—' : formatCurrency(totalAr, currency)}
                </span>
                <span className="inline-flex items-center rounded-full bg-white/14 px-2.5 py-0.5 text-xs font-semibold tabular-nums text-[#ecf6f2]">
                  {formatDeltaBadge(arMoM)}
                </span>
              </div>
            </button>

            <button
              type="button"
              onClick={canReadBills ? () => setCurrentView('bills') : undefined}
              className={`text-left min-[420px]:pl-6 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40 ${canReadBills ? 'cursor-pointer group/sub' : 'cursor-default'}`}
              aria-label={`You owe suppliers: ${formatCurrency(totalAp, currency)}`}
            >
              <div className="text-[13px] text-[#c3ddd5] group-hover/sub:text-white transition-colors">
                You owe suppliers
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-2">
                <span className="text-[20px] xl:text-[22px] font-bold tabular-nums text-white">
                  {isInitialLoading ? '—' : formatCurrency(totalAp, currency)}
                </span>
                <span className="inline-flex items-center rounded-full bg-white/14 px-2.5 py-0.5 text-xs font-semibold tabular-nums text-[#ecf6f2]">
                  {formatDeltaBadge(apMoM)}
                </span>
              </div>
            </button>
          </div>
        </div>

        {/* Right Column: upgraded Business Performance panel + Full-Width Active Print Contracts Strip */}
        <div className="lg:col-span-7 flex flex-col gap-3 xl:gap-4">
          {(() => {
            const perfRange = resolvePerformancePeriodRange(perfPeriod, now, activeFinancialYear);
            const activePerfOv = perfPeriod === 'this_year' ? overview : perfOverview;
            const activePerfKpis = activePerfOv?.kpis || {};
            const perfRevenue = Number(activePerfKpis.ytdRevenue ?? 0);
            const perfCogs = Number(activePerfKpis.ytdCogs ?? 0);
            const perfExpenses = Number(activePerfKpis.ytdExpenses ?? 0);
            const perfGrossProfit = perfRevenue - perfCogs;
            const perfGrossMarginPct = perfRevenue > 0 ? (perfGrossProfit / perfRevenue) * 100 : null;
            const prevK = perfPeriod === 'this_year' ? priorKpis : perfPrevOverview?.kpis;
            const perfRevDelta =
              perfPeriod === 'this_year'
                ? revenueDelta
                : formatPerformanceDelta(
                    perfRevenue,
                    prevK ? Number(prevK.ytdRevenue ?? 0) : null
                  );
            const perfGrossDelta =
              perfPeriod === 'this_year'
                ? grossProfitDelta
                : formatPerformanceDelta(
                    perfGrossProfit,
                    prevK ? Number(prevK.ytdRevenue ?? 0) - Number(prevK.ytdCogs ?? 0) : null
                  );
            const perfExpDelta =
              perfPeriod === 'this_year'
                ? expensesDelta
                : formatPerformanceDelta(
                    perfExpenses,
                    prevK ? Number(prevK.ytdExpenses ?? 0) : null
                  );
            const isPerfBusy = isInitialLoading || (perfPeriod !== 'this_year' && perfLoading && !perfOverview);

            const renderPerfBadge = (
              delta: PeriodComparison | { direction: 'up' | 'down' | 'flat'; pct: number | null; text: string } | null,
              value: number,
              emptyHint: string,
              invertPolarity = false
            ) => {
              if (!delta) {
                if (value === 0) {
                  return (
                    <span className="inline-flex items-center gap-1 rounded-full bg-[var(--color-surface-sunken)] px-2.5 py-0.5 text-[12px] font-medium text-[var(--color-fg-subtle)]">
                      <Minus className="h-3 w-3 shrink-0" strokeWidth={2.4} aria-hidden="true" />
                      <span>{emptyHint}</span>
                    </span>
                  );
                }
                return null;
              }
              const badgeText =
                'text' in delta
                  ? delta.text
                  : delta.pct === null
                    ? 'No prior data'
                    : delta.direction === 'flat'
                      ? '0%'
                      : `${delta.direction === 'up' ? '+' : '-'}${Number.isInteger(delta.pct) ? delta.pct : delta.pct.toFixed(1)}%`;

              if (delta.direction === 'flat') {
                return (
                  <span className="inline-flex items-center gap-1 rounded-full bg-[var(--color-surface-sunken)] px-2.5 py-0.5 text-[12px] font-semibold tabular-nums text-[var(--color-fg-subtle)]">
                    <Minus className="h-3 w-3 shrink-0" strokeWidth={2.4} aria-hidden="true" />
                    <span>{value === 0 ? emptyHint : badgeText}</span>
                  </span>
                );
              }
              const isGood = invertPolarity ? delta.direction === 'down' : delta.direction === 'up';
              const DirIcon = delta.direction === 'up' ? ArrowUp : ArrowDown;
              return (
                <span
                  className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[12px] font-bold tabular-nums ${
                    isGood
                      ? 'bg-[#e6f6ee] text-[#0b8a5a] dark:bg-emerald-500/15 dark:text-emerald-300'
                      : 'bg-[#fdecec] text-[#b42318] dark:bg-rose-500/15 dark:text-rose-300'
                  }`}
                >
                  <DirIcon className="h-3.5 w-3.5 shrink-0" strokeWidth={2.6} aria-hidden="true" />
                  <span>{badgeText}</span>
                </span>
              );
            };

            return (
              <section
                aria-label="Business Performance"
                className="flex flex-col overflow-hidden rounded-2xl border border-[var(--color-line)] bg-[var(--color-surface)] shadow-[var(--shadow-card)]"
              >
                <div className="flex items-center justify-between gap-3 px-5 pt-3 pb-1.5 xl:px-6">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span
                      className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[#e3f5ee] text-[#0b8a5a] dark:bg-emerald-500/15 dark:text-emerald-300"
                      aria-hidden="true"
                    >
                      <TrendingUp className="h-4.5 w-4.5" strokeWidth={2.4} />
                    </span>
                    <h2 className="truncate text-[17px] font-bold tracking-[-0.01em] text-[var(--color-fg-heading)]">
                      Business Performance
                    </h2>
                  </div>

                  <div className="relative shrink-0">
                    <select
                      aria-label="Business Performance period"
                      value={perfPeriod}
                      onChange={e => setPerfPeriod(e.target.value as BusinessPerformancePeriod)}
                      className="appearance-none rounded-full border border-[var(--color-line-strong)] bg-[var(--color-surface)] py-1.5 pl-3.5 pr-8 text-[13px] font-medium text-[var(--color-fg-heading)] shadow-[0_1px_2px_rgba(6,60,50,0.04)] transition-colors hover:border-brand-500/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500/35 cursor-pointer"
                    >
                      {BUSINESS_PERFORMANCE_PERIOD_OPTIONS.map(opt => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                    <ChevronDown
                      aria-hidden="true"
                      className="pointer-events-none absolute right-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--color-fg-subtle)]"
                      strokeWidth={2.3}
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 divide-y divide-[var(--color-line)] sm:grid-cols-3 sm:divide-x sm:divide-y-0 pb-1.5">
                  {/* Metric 1: Revenue */}
                  <button
                    type="button"
                    onClick={canReadReports ? () => setCurrentView('reports') : undefined}
                    title={formatCurrency(perfRevenue, currency)}
                    aria-label={`Revenue, ${perfRange.label}: ${formatCurrency(perfRevenue, currency)}`}
                    className={`kpi-metric kpi-metric--revenue flex flex-col justify-start px-5 py-2 text-left xl:px-6 ${
                      canReadReports ? 'cursor-pointer' : 'cursor-default'
                    }`}
                  >
                    <span className="flex items-center justify-between gap-2">
                      <span className="block text-[13.5px] font-medium text-[var(--color-fg-heading)]">
                        Revenue
                      </span>
                      <span className="kpi-metric-icon" aria-hidden="true">
                        <ChartColumnIncreasing className="h-[16px] w-[16px]" strokeWidth={2.2} />
                      </span>
                    </span>
                    {isPerfBusy ? (
                      <span className="skeleton mt-1 block h-7 w-28 rounded" />
                    ) : (
                      <span className="mt-1 block text-[22px] font-bold leading-tight tracking-[-0.025em] tabular-nums text-[var(--color-fg-heading)] xl:text-[24px]">
                        {formatCurrency(perfRevenue, currency)}
                      </span>
                    )}
                    <span className="mt-1.5 flex flex-wrap items-center gap-1.5 min-h-[22px]">
                      {isPerfBusy ? (
                        <span className="skeleton block h-5 w-16 rounded-full" />
                      ) : (
                        <>
                          {renderPerfBadge(perfRevDelta, perfRevenue, 'No revenue')}
                          <span className="text-[11.5px] text-[var(--color-fg-subtle)]">
                            {perfRevDelta && 'label' in perfRevDelta ? perfRevDelta.label : perfRange.prevLabel}
                          </span>
                        </>
                      )}
                    </span>
                  </button>

                  {/* Metric 2: Gross Profit */}
                  <button
                    type="button"
                    onClick={canReadReports ? () => setCurrentView('reports') : undefined}
                    title={formatCurrency(perfGrossProfit, currency)}
                    aria-label={`Gross Profit, ${perfRange.label}: ${formatCurrency(perfGrossProfit, currency)}`}
                    className={`kpi-metric kpi-metric--gross flex flex-col justify-start px-5 py-2 text-left xl:px-6 ${
                      canReadReports ? 'cursor-pointer' : 'cursor-default'
                    }`}
                  >
                    <span className="flex items-center justify-between gap-2">
                      <span className="block text-[13.5px] font-medium text-[var(--color-fg-heading)]">
                        Gross Profit
                      </span>
                      <span className="kpi-metric-icon" aria-hidden="true">
                        <ChartPie className="h-[16px] w-[16px]" strokeWidth={2.2} />
                      </span>
                    </span>
                    {isPerfBusy ? (
                      <span className="skeleton mt-1 block h-7 w-28 rounded" />
                    ) : (
                      <span className="mt-1 block text-[22px] font-bold leading-tight tracking-[-0.025em] tabular-nums text-[var(--color-fg-heading)] xl:text-[24px]">
                        {formatCurrency(perfGrossProfit, currency)}
                      </span>
                    )}
                    <span className="mt-1.5 flex flex-wrap items-center gap-1.5 min-h-[22px]">
                      {isPerfBusy ? (
                        <span className="skeleton block h-5 w-16 rounded-full" />
                      ) : (
                        <>
                          {renderPerfBadge(perfGrossDelta, perfGrossProfit, 'No margin')}
                          {perfGrossMarginPct !== null ? (
                            <span className="text-[11.5px] font-medium text-[var(--color-fg-subtle)] tabular-nums">
                              {perfGrossMarginPct.toFixed(1)}% margin
                            </span>
                          ) : null}
                        </>
                      )}
                    </span>
                  </button>

                  {/* Metric 3: Expenses */}
                  <button
                    type="button"
                    onClick={canReadReports ? () => setCurrentView('expenses') : undefined}
                    title={formatCurrency(perfExpenses, currency)}
                    aria-label={`Expenses, ${perfRange.label}: ${formatCurrency(perfExpenses, currency)}`}
                    className={`kpi-metric kpi-metric--expenses flex flex-col justify-start px-5 py-2 text-left xl:px-6 ${
                      canReadReports ? 'cursor-pointer' : 'cursor-default'
                    }`}
                  >
                    <span className="flex items-center justify-between gap-2">
                      <span className="block text-[13.5px] font-medium text-[var(--color-fg-heading)]">
                        Expenses
                      </span>
                      <span className="kpi-metric-icon" aria-hidden="true">
                        <ReceiptText className="h-[16px] w-[16px]" strokeWidth={2.2} />
                      </span>
                    </span>
                    {isPerfBusy ? (
                      <span className="skeleton mt-1 block h-7 w-28 rounded" />
                    ) : (
                      <span className="mt-1 block text-[22px] font-bold leading-tight tracking-[-0.025em] tabular-nums text-[var(--color-fg-heading)] xl:text-[24px]">
                        {formatCurrency(perfExpenses, currency)}
                      </span>
                    )}
                    <span className="mt-1.5 flex flex-wrap items-center gap-1.5 min-h-[22px]">
                      {isPerfBusy ? (
                        <span className="skeleton block h-5 w-16 rounded-full" />
                      ) : (
                        <>
                          {renderPerfBadge(perfExpDelta, perfExpenses, 'No expenses', true)}
                          <span className="text-[11.5px] text-[var(--color-fg-subtle)]">
                            {perfExpDelta && 'label' in perfExpDelta ? perfExpDelta.label : perfRange.prevLabel}
                          </span>
                        </>
                      )}
                    </span>
                  </button>
                </div>
              </section>
            );
          })()}

          {/* Horizontal Full-Width Strip: Active print contracts */}
          <button
            type="button"
            onClick={canReadContracts ? () => setCurrentView('contracts') : undefined}
            aria-label={`Active print contracts: ${inForceContractsCount} (${activeContractsCount} active, ${suspendedContractsCount} suspended, ${draftContractsCount} draft), ${formatCurrency(activePrepaidBalance, currency)} prepaid`}
            className={`group flex items-center justify-between gap-4 rounded-2xl border border-[#dce6e2] dark:border-white/10 bg-white dark:bg-[#1e2330] px-5 xl:px-6 py-2.5 text-left shadow-[0_1px_2px_rgba(6,60,50,0.03),0_4px_14px_-6px_rgba(6,60,50,0.06)] transition-[transform,box-shadow,border-color] duration-200 ease-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#146b60]/40 motion-reduce:transform-none ${
              canReadContracts
                ? 'hover:-translate-y-0.5 hover:border-[#a2c8bc] dark:hover:border-emerald-400/30 hover:shadow-[0_10px_22px_-14px_rgba(8,122,91,0.26)] cursor-pointer'
                : 'cursor-default'
            }`}
          >
            <div className="flex items-center gap-4 min-w-0">
              <span
                className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-[#e3f5ee] text-brand-600 dark:bg-emerald-500/15 dark:text-emerald-300 ring-1 ring-[#146b60]/10"
                aria-hidden="true"
              >
                <FileCheck2 className="h-[22px] w-[22px]" strokeWidth={2} />
              </span>
              <div className="min-w-0">
                <div className="text-[14px] font-semibold text-[#172b27] dark:text-white leading-tight">
                  Active print contracts
                </div>
                <div className="mt-0.5 flex flex-wrap items-baseline gap-3">
                  {contractsLoading ? (
                    <span className="skeleton inline-block h-6 w-12 rounded align-middle" />
                  ) : (
                    <span className="text-[24px] font-bold leading-none tabular-nums text-[#172b27] dark:text-white">
                      {inForceContractsCount}
                    </span>
                  )}
                  <span className="text-[13px] font-medium text-[#5e736e] dark:text-slate-400 whitespace-nowrap">
                    {contractsBadgeText}
                  </span>
                  <span className="hidden sm:inline-block h-4 w-px bg-[#d6e2de] dark:bg-white/15" aria-hidden="true" />
                  <span className="text-sm font-medium text-[#4a605b] dark:text-slate-300 tabular-nums whitespace-nowrap">
                    {formatCompactMoney(activePrepaidBalance, currency)} prepaid
                  </span>
                </div>
              </div>
            </div>

            <span
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-[#d6e2de] dark:border-white/15 bg-[#f6faf8] dark:bg-white/5 text-[#172b27] dark:text-slate-200 transition-transform duration-200 group-hover:translate-x-0.5 group-hover:border-brand-600/45 group-hover:text-brand-600 motion-reduce:transform-none"
              aria-hidden="true"
            >
              <ChevronRight className="h-4 w-4" strokeWidth={2.2} />
            </span>
          </button>
        </div>
      </section>

      {/* Needs you today — Full-width action queue */}
      <section
        className="rounded-2xl border border-[#dce6e2] dark:border-white/10 bg-white dark:bg-[#1e2330] shadow-[0_1px_2px_rgba(6,60,50,0.03),0_4px_14px_-6px_rgba(6,60,50,0.06)] overflow-hidden"
        aria-label="Needs you today"
      >
        <div className="flex items-center justify-between gap-4 px-5 sm:px-6 py-2 border-b border-[#ebf1ef] dark:border-white/10">
          <div className="flex items-center gap-2 min-w-0">
            <span
              className={`flex h-6.5 w-6.5 shrink-0 items-center justify-center rounded-full text-white ${
                overdueInvoices.length > 0 || hasCriticalAlert
                  ? 'bg-rose-600 dark:bg-rose-500'
                  : dueSoonJobs.length > 0 || hasWarningAlert
                    ? 'bg-amber-500 dark:bg-amber-500'
                    : 'bg-[#0d9460]'
              }`}
              aria-hidden="true"
            >
              {overdueInvoices.length > 0 || hasCriticalAlert ? (
                <AlertTriangle className="h-3.5 w-3.5" strokeWidth={2.5} />
              ) : dueSoonJobs.length > 0 || hasWarningAlert ? (
                <Clock className="h-3.5 w-3.5" strokeWidth={2.5} />
              ) : (
                <Check className="h-3.5 w-3.5" strokeWidth={3} />
              )}
            </span>
            <h2 className="text-[16px] font-semibold text-[#172b27] dark:text-white truncate">
              Needs you today
            </h2>
            {needsYouCount > 0 && (
              <span
                className="inline-flex h-5 min-w-[20px] items-center justify-center rounded-full bg-[#ebf1ef] dark:bg-white/10 px-1.5 text-[12px] font-semibold tabular-nums text-[#3b524d] dark:text-slate-200"
                aria-label={`${needsYouCount} item${needsYouCount === 1 ? '' : 's'} needing attention`}
              >
                {needsYouCount}
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={() => {
              if (remainingAlerts.length > 0 || overdueInvoices.length > 0 || canReadReports) {
                openViewTabTarget({ view: 'notifications', tab: 'alerts' });
              }
              setCurrentView('notifications');
            }}
            className="inline-flex items-center gap-2 text-[13px] font-semibold text-brand-600 dark:text-[#4eb8a9] hover:text-[#064d3a] dark:hover:text-[#7ad1c5] whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#146b60]/40 rounded"
          >
            All tasks
            <ArrowRight className="h-4 w-4" strokeWidth={2.2} aria-hidden="true" />
          </button>
        </div>

        <div className="divide-y divide-[#ebf1ef] dark:divide-white/10">
          {isInitialLoading ? (
            <div className="px-5 sm:px-6 py-2.5 space-y-2">
              <div className="skeleton h-10 w-full rounded-lg" />
              <div className="skeleton h-10 w-full rounded-lg" />
            </div>
          ) : !hasTasks ? (
            <div className="px-5 sm:px-6 py-4 text-center">
              <p className="text-[14px] font-medium text-[#172b27] dark:text-slate-100">
                All caught up for today
              </p>
              <p className="mt-0.5 text-[13px] text-[#5c706b] dark:text-slate-400">
                No overdue invoices or urgent production jobs need attention right now.
              </p>
            </div>
          ) : (
            <>
              {overdueInvoices.map(inv => (
                <div
                  key={`overdue-${inv.id}`}
                  className="flex flex-col gap-2 px-5 sm:px-6 py-2 sm:flex-row sm:items-center sm:justify-between hover:bg-[#f6faf8] dark:hover:bg-white/[0.02] transition-colors"
                >
                  <div className="flex items-start sm:items-center gap-4 min-w-0">
                    <span className="mt-0.5 sm:mt-0 inline-flex min-w-[84px] shrink-0 items-center justify-center rounded-lg bg-[#fce8e8] dark:bg-rose-500/15 px-3 py-1 text-[13px] font-semibold text-[#c23535] dark:text-rose-300">
                      Overdue
                    </span>
                    <div className="min-w-0">
                      <button
                        type="button"
                        onClick={() => {
                          openInvoiceRecord({ invoiceId: inv.id, invoiceNumber: inv.invoiceNumber, mode: 'workspace' });
                          setCurrentView('invoices');
                        }}
                        className="block max-w-full truncate text-left text-[14.5px] font-semibold leading-tight text-[#172b27] dark:text-white hover:text-brand-600 dark:hover:text-[#4eb8a9] transition-colors"
                      >
                        {inv.customerName}
                      </button>
                      <p className="mt-0.5 text-[13px] leading-tight text-[#5a6f6a] dark:text-slate-400 tabular-nums">
                        {inv.invoiceNumber} · due {formatDayMonth(inv.dueDate)}
                        {inv.daysOverdue > 0
                          ? `, ${inv.daysOverdue} day${inv.daysOverdue === 1 ? '' : 's'} late`
                          : ''}
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center justify-between sm:justify-end gap-4.5 shrink-0">
                    <span className="text-[15px] font-bold tabular-nums text-[#172b27] dark:text-white">
                      {formatWholeMoney(inv.balanceDue, currency)}
                    </span>
                    <button
                      type="button"
                      onClick={() => openReminderForInvoice(inv)}
                      className="inline-flex h-[36px] items-center justify-center gap-2 rounded-full bg-brand-600 px-4.5 text-[13px] font-semibold text-white shadow-[0_1px_4px_rgba(8,122,91,0.28)] transition-colors hover:bg-[#06634a] whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#146b60]/40"
                    >
                      <Send className="h-3.5 w-3.5" strokeWidth={2.1} aria-hidden="true" />
                      Send reminder
                    </button>
                  </div>
                </div>
              ))}

              {dueSoonJobs.map(job => (
                <div
                  key={`job-${job.source}-${job.id}`}
                  className="flex flex-col gap-2 px-5 sm:px-6 py-2 sm:flex-row sm:items-center sm:justify-between hover:bg-[#f6faf8] dark:hover:bg-white/[0.02] transition-colors"
                >
                  <div className="flex items-start sm:items-center gap-4 min-w-0">
                    <span className="mt-0.5 sm:mt-0 inline-flex min-w-[84px] shrink-0 items-center justify-center rounded-lg bg-[#fef3dc] dark:bg-amber-500/15 px-3 py-1 text-[13px] font-semibold text-[#9a6309] dark:text-amber-300">
                      Due soon
                    </span>
                    <div className="min-w-0">
                      <div className="truncate text-[14.5px] font-semibold leading-tight text-[#172b27] dark:text-white">
                        {job.title}
                      </div>
                      <p className="mt-0.5 text-[13px] leading-tight text-[#5a6f6a] dark:text-slate-400">
                        {formatDayMonth(job.dueDate)} · {formatStageLabel(job.stage)}
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center justify-end shrink-0">
                    <button
                      type="button"
                      onClick={() => setCurrentView('production-schedule')}
                      className="inline-flex h-[36px] items-center justify-center rounded-full border border-[#d4e0dc] dark:border-white/15 bg-white dark:bg-[#1e2330] px-4.5 text-[13px] font-semibold text-[#172b27] dark:text-slate-100 transition-colors hover:bg-[#f2f7f5] dark:hover:bg-white/10 whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#146b60]/40"
                    >
                      Open job
                    </button>
                  </div>
                </div>
              ))}

              {remainingAlerts.map(alert => (
                <div
                  key={alert.key}
                  className="flex flex-col gap-2 px-5 sm:px-6 py-2 sm:flex-row sm:items-center sm:justify-between hover:bg-[#f6faf8] dark:hover:bg-white/[0.02] transition-colors"
                >
                  <div className="flex items-start sm:items-center gap-4 min-w-0">
                    <span
                      className={`mt-0.5 sm:mt-0 inline-flex min-w-[84px] shrink-0 items-center justify-center rounded-lg px-3 py-1 text-[13px] font-semibold ${
                        alert.severity === 'critical'
                          ? 'bg-[#fce8e8] text-[#c23535] dark:bg-rose-500/15 dark:text-rose-300'
                          : alert.severity === 'info'
                            ? 'bg-[#e6f3f0] text-[#0c5d4c] dark:bg-emerald-500/15 dark:text-emerald-300'
                            : 'bg-[#fef3dc] text-[#9a6309] dark:bg-amber-500/15 dark:text-amber-300'
                      }`}
                    >
                      {alert.severity === 'critical'
                        ? 'Action'
                        : alert.severity === 'info'
                          ? 'Notice'
                          : 'Review'}
                    </span>
                    <div className="min-w-0">
                      <div className="truncate text-[14.5px] font-semibold leading-tight text-[#172b27] dark:text-white">
                        {alert.title}
                      </div>
                      {alert.detail && (
                        <p className="mt-0.5 text-[13px] leading-tight text-[#5a6f6a] dark:text-slate-400">
                          {alert.detail}
                        </p>
                      )}
                    </div>
                  </div>
                  <div className="flex items-center justify-end gap-4.5 shrink-0">
                    {alert.amount !== undefined && Number(alert.amount) > 0 && (
                      <span className="text-[15px] font-bold tabular-nums text-[#172b27] dark:text-white">
                        {formatWholeMoney(Number(alert.amount), currency)}
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={() => setCurrentView(alertTargetView(alert.key))}
                      className="inline-flex h-[36px] items-center justify-center rounded-full border border-[#d4e0dc] dark:border-white/15 bg-white dark:bg-[#1e2330] px-4.5 text-[13px] font-semibold text-[#172b27] dark:text-slate-100 transition-colors hover:bg-[#f2f7f5] dark:hover:bg-white/10 whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#146b60]/40"
                    >
                      Open
                    </button>
                  </div>
                </div>
              ))}
            </>
          )}
        </div>
      </section>

      {/* Bottom 2-Column Row: Print pipeline (left) + Income against expenses (right) */}
      <div className="grid grid-cols-1 gap-3 xl:gap-4 lg:grid-cols-12 items-stretch">
        {/* Print pipeline */}
        <section
          className="lg:col-span-7 rounded-2xl border border-[#dce6e2] dark:border-white/10 bg-white dark:bg-[#1e2330] px-5 py-3 sm:px-6 sm:py-3.5 shadow-[0_1px_2px_rgba(6,60,50,0.03),0_4px_14px_-6px_rgba(6,60,50,0.06)] flex flex-col justify-between"
          aria-label="Print pipeline"
        >
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2 min-w-0">
              <Printer className="h-[19px] w-[19px] shrink-0 text-brand-600 dark:text-[#4eb8a9]" strokeWidth={2} aria-hidden="true" />
              <h2 className="text-[16px] font-semibold text-[#172b27] dark:text-white truncate">
                Print pipeline
              </h2>
            </div>
            <button
              type="button"
              onClick={() => setCurrentView('production-schedule')}
              className="inline-flex items-center gap-2 text-[13px] font-semibold text-brand-600 dark:text-[#4eb8a9] hover:text-[#064d3a] dark:hover:text-[#7ad1c5] whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#146b60]/40 rounded"
            >
              View details
              <ArrowRight className="h-4 w-4" strokeWidth={2.2} aria-hidden="true" />
            </button>
          </div>

          <div className="mt-2.5 grid grid-cols-2 gap-4 sm:grid-cols-4 sm:gap-5">
            {pipelineStages.map((stage, idx) => {
              const StageIcon = stage.count > 0 ? stage.Icon : Minus;
              const isLast = idx === pipelineStages.length - 1;
              return (
                <button
                  key={stage.label}
                  type="button"
                  onClick={stage.onClick}
                  aria-label={`${stage.label}: ${stage.count} ${stage.caption}`}
                  className="group text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#146b60]/40 rounded-lg transition-transform duration-200 ease-out hover:-translate-y-0.5 motion-reduce:transform-none flex flex-col justify-between"
                >
                  <div>
                    {/* Stage circular icon + faint connecting track */}
                    <div className="flex items-center">
                      <span
                        className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full ${
                          stage.count > 0
                            ? `${stage.iconBg} shadow-[0_2px_5px_rgba(6,60,50,0.16)]`
                            : 'bg-slate-200 text-slate-500 dark:bg-white/10 dark:text-slate-400'
                        }`}
                        aria-hidden="true"
                      >
                        <StageIcon className="h-4 w-4" strokeWidth={2.4} />
                      </span>
                      {!isLast && (
                        <span
                          className="ml-2.5 h-[3px] flex-1 rounded-full bg-[#e4ece9] dark:bg-white/10"
                          aria-hidden="true"
                        />
                      )}
                    </div>

                    <div className="mt-1.5 flex items-center justify-between gap-1 pr-1">
                      <span className="text-sm font-semibold text-[#172b27] dark:text-slate-200 group-hover:text-brand-600 dark:group-hover:text-emerald-300 transition-colors truncate">
                        {stage.label}
                      </span>
                      {!isLast && (
                        <ArrowRight
                          className="hidden sm:inline-block h-3.5 w-3.5 shrink-0 text-[#607771] dark:text-slate-500 transition-transform duration-200 group-hover:translate-x-0.5"
                          strokeWidth={2}
                          aria-hidden="true"
                        />
                      )}
                    </div>

                    {isInitialLoading ? (
                      <div className="skeleton mt-1 h-8 w-12 rounded" />
                    ) : (
                      <div className="mt-0.5 text-[30px] xl:text-[32px] font-bold leading-tight tracking-tight tabular-nums text-[#172b27] dark:text-white">
                        {stage.count}
                      </div>
                    )}
                    <div className="text-[13px] text-[#5a6f6a] dark:text-slate-400">
                      {stage.caption}
                    </div>
                  </div>

                  <div
                    className={`mt-2 h-[6px] w-full rounded-full ${
                      stage.count > 0 ? stage.barColor : 'bg-slate-200/80 dark:bg-white/10'
                    }`}
                    aria-hidden="true"
                  />
                </button>
              );
            })}
          </div>
        </section>

        {/* Income against expenses */}
        <section
          className="lg:col-span-5 rounded-2xl border border-[#dce6e2] dark:border-white/10 bg-white dark:bg-[#1e2330] px-5 py-3 sm:px-6 sm:py-3.5 shadow-[0_1px_2px_rgba(6,60,50,0.03),0_4px_14px_-6px_rgba(6,60,50,0.06)] flex flex-col justify-between"
          aria-label="Income against expenses"
        >
          <div>
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2 min-w-0">
                <span
                  className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[#e3f5ee] text-brand-600 dark:bg-emerald-500/15 dark:text-emerald-300"
                  aria-hidden="true"
                >
                  <TrendingUp className="h-[18px] w-[18px]" strokeWidth={2.2} />
                </span>
                <h2 className="text-[16px] font-semibold text-[#172b27] dark:text-white truncate">
                  Income against expenses
                </h2>
              </div>

              {financialYears.length > 0 && (
                <select
                  aria-label="Select financial period"
                  value={activeFinancialYearId === 'all' ? 'all' : String(activeFinancialYear?.id ?? '')}
                  onChange={e => handlePeriodSelectChange(e.target.value)}
                  className="h-[34px] shrink-0 rounded-full border border-[#d6e2de] dark:border-white/15 bg-white dark:bg-[#151b26] px-3.5 text-[13px] font-medium text-[#172b27] dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-[#146b60]/40 cursor-pointer"
                >
                  {financialYears.map(fy => (
                    <option key={fy.id} value={String(fy.id)}>
                      {fy.isCurrent ? 'This year' : fy.code}
                    </option>
                  ))}
                  <option value="all">All years</option>
                </select>
              )}
            </div>

            <div className="mt-2.5 space-y-2">
              <div className="grid grid-cols-[78px_1fr_auto] items-center gap-4">
                <span className="text-sm font-medium text-[#425853] dark:text-slate-300">Income</span>
                <div className="h-3.5 w-full rounded-full bg-[#eef3f1] dark:bg-white/10 overflow-hidden" aria-hidden="true">
                  <div
                    className="h-full rounded-full bg-gradient-to-r from-[#0a6d51] to-[#118d67] transition-[width] duration-300"
                    style={{ width: `${incomeBarPct}%` }}
                  />
                </div>
                <span className="text-[14px] font-bold tabular-nums text-[#172b27] dark:text-white text-right min-w-[68px]">
                  {isInitialLoading ? '—' : formatWholeMoney(totalIncome, currency)}
                </span>
              </div>

              <div className="grid grid-cols-[78px_1fr_auto] items-center gap-4">
                <span className="text-sm font-medium text-[#425853] dark:text-slate-300">Expenses</span>
                <div className="h-3.5 w-full rounded-full bg-[#eef3f1] dark:bg-white/10 overflow-hidden" aria-hidden="true">
                  <div
                    className="h-full rounded-full bg-gradient-to-r from-[#d99521] to-[#f0b443] transition-[width] duration-300"
                    style={{ width: `${expensesBarPct}%` }}
                  />
                </div>
                <span className="text-[14px] font-bold tabular-nums text-[#172b27] dark:text-white text-right min-w-[68px]">
                  {isInitialLoading ? '—' : formatWholeMoney(totalExpenses, currency)}
                </span>
              </div>
            </div>

            {!isInitialLoading && totalIncome > 0 && (
              <div className="mt-2 flex items-center justify-between text-[13px] text-[#5e736e] dark:text-slate-400 tabular-nums">
                <span>Expense ratio</span>
                <span className="font-semibold text-[#314742] dark:text-slate-300">
                  {((totalExpenses / totalIncome) * 100).toFixed(1)}% of income
                </span>
              </div>
            )}
          </div>

          <div
            className={`mt-2.5 flex items-center gap-2 rounded-xl px-4 py-2 text-sm ${
              isInitialLoading || netBalance === 0
                ? 'bg-[#f2f6f5] text-[#465c57] dark:bg-white/5 dark:text-slate-300'
                : netBalance > 0
                  ? 'bg-[#eaf7f0] text-[#0c6c4a] dark:bg-emerald-500/15 dark:text-emerald-300'
                  : 'bg-[#fdecec] text-[#b42318] dark:bg-rose-500/15 dark:text-rose-300'
            }`}
          >
            {isInitialLoading || netBalance === 0 ? (
              <CheckCircle2 className="h-[18px] w-[18px] shrink-0 text-[#687f79] dark:text-slate-400" strokeWidth={2.2} aria-hidden="true" />
            ) : netBalance > 0 ? (
              <CheckCircle2 className="h-[18px] w-[18px] shrink-0 text-[#0f9d58] dark:text-emerald-400" strokeWidth={2.2} aria-hidden="true" />
            ) : (
              <AlertCircle className="h-[18px] w-[18px] shrink-0 text-[#d93025] dark:text-rose-400" strokeWidth={2.2} aria-hidden="true" />
            )}
            <p className="min-w-0 truncate">
              {netLabel}{' '}
              {isInitialLoading ? (
                <span className="font-bold">—</span>
              ) : netBalance > 0 ? (
                <span className="font-bold tabular-nums">
                  {formatWholeMoney(netBalance, currency)} ahead
                </span>
              ) : netBalance < 0 ? (
                <span className="font-bold tabular-nums">
                  {formatWholeMoney(Math.abs(netBalance), currency)} behind
                </span>
              ) : (
                <span className="font-bold">Break even</span>
              )}
            </p>
          </div>
        </section>
      </div>

      {/* Reminder send modal for overdue invoices */}
      <SendDocumentModal
        open={Boolean(reminderDoc)}
        onClose={() => setReminderDoc(null)}
        document={reminderDoc}
      />

      {/* Quick Create Purchase Order modal */}
      <NewPurchaseOrderModal
        open={isNewPoOpen}
        onClose={() => setIsNewPoOpen(false)}
        onCreated={() => {
          void loadDashboard();
        }}
      />
    </PageShell>
  );
};
