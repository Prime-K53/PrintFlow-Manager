import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { DashboardView } from './DashboardView';
import { WORKSPACE_READY_EVENT } from '../../services/workspaceEvents';

const setCurrentViewMock = vi.fn();
const setIsNewInvoiceOpenMock = vi.fn();
const setIsReceivePaymentOpenMock = vi.fn();
const getAnalyticsOverviewMock = vi.fn();
const dashboardAlertsMock = vi.fn();

const mockCompanyState = vi.hoisted(() => ({ id: 1, name: 'Prime Educational Press' }));
const mockFinancialYears = vi.hoisted(() => ({
  items: [] as Array<{
    id: number;
    code: string;
    label: string;
    startDate: string;
    endDate: string;
    isCurrent: boolean;
  }>,
}));

const mockPrintingContracts = vi.hoisted(() => ({
  items: [] as Array<{
    id: string;
    status: 'draft' | 'active' | 'suspended' | 'completed' | 'exhausted' | 'cancelled' | 'voided';
    remainingBalance: number;
  }>,
}));

vi.mock('../../context/AccountingContext', () => ({
  useAccounting: () => ({
    companyProfile: { name: 'Prime Educational Press', currency: 'ZMW' },
    setCurrentView: setCurrentViewMock,
    setIsNewInvoiceOpen: setIsNewInvoiceOpenMock,
    setIsReceivePaymentOpen: setIsReceivePaymentOpenMock,
    activeFinancialYear: {
      id: 7,
      code: 'FY-2026',
      label: 'Year 7',
      startDate: '2026-01-01',
      endDate: '2026-12-31',
      isCurrent: true,
    },
    activeFinancialYearId: 7,
    financialYears: mockFinancialYears.items,
    setActiveFinancialYearId: vi.fn(),
    openSettingsDestination: vi.fn(),
    printingContracts: mockPrintingContracts.items,
    financialData: {},
  }),
}));

vi.mock('../../context/AuthContext', () => ({
  useAuth: () => ({
    user: { id: 9, username: 'mutinta', displayName: 'Mutinta Banda' },
    activeCompany: { id: mockCompanyState.id, name: mockCompanyState.name },
    hasPermission: () => true,
  }),
}));

vi.mock('../../context/EntitlementsContext', () => ({
  useEntitlements: () => ({
    loaded: true,
    hasEntitlement: () => true,
  }),
}));

vi.mock('../../services/commercialApi', () => ({
  commercialApi: {
    getAnalyticsOverview: (...args: unknown[]) => getAnalyticsOverviewMock(...args),
  },
}));

vi.mock('../../services/financeControlsApi', () => ({
  financeControlsApi: {
    dashboardAlerts: (...args: unknown[]) => dashboardAlertsMock(...args),
  },
}));

vi.mock('../../services/accountingApi', () => ({
  ACCOUNTING_UPDATED_EVENT: 'pms:accounting-updated',
}));

vi.mock('../modals/SendDocumentModal', () => ({
  SendDocumentModal: ({ open, document }: { open: boolean; document: { documentNumber?: string } | null }) =>
    open ? <div data-testid="send-document-modal">Reminder for {document?.documentNumber}</div> : null,
}));

vi.mock('../modals/NewPurchaseOrderModal', () => ({
  NewPurchaseOrderModal: ({ open }: { open: boolean }) =>
    open ? <div data-testid="new-po-modal">Create Purchase Order</div> : null,
}));

const sampleOverview = {
  ledgerBalanced: true,
  kpis: {
    ytdRevenue: 5400,
    ytdCogs: 2150,
    ytdExpenses: 5200,
    ytdNetIncome: -1950,
    totalBankCash: 86150,
    totalArOutstanding: 5400,
    totalApOutstanding: 0,
  },
  pipeline: {
    quoted: 3,
    inProduction: 2,
    delivered: 7,
    quotesAwaiting: 1,
    jobsOnPress: 4,
    readyToDeliver: 2,
    deliveredToInvoice: 3,
  },
  monthOverMonth: {
    cash: { delta: 4100, pct: 5, direction: 'up' as const },
    ar: { delta: 400, pct: 8, direction: 'up' as const },
    ap: { delta: 0, pct: 0, direction: 'flat' as const },
  },
  needsYouToday: {
    overdueInvoices: [
      {
        id: 101,
        invoiceNumber: 'INV-PEP-1001',
        customerId: 12,
        customerName: 'Lusaka Boys Secondary School',
        dueDate: '2026-12-01',
        daysOverdue: 27,
        balanceDue: 5400,
      },
    ],
    dueSoonJobs: [
      {
        id: 202,
        source: 'work_order',
        jobNumber: 'WO-202',
        title: 'Grade 12 Exam Booklets',
        dueDate: '2026-12-30',
        stage: 'in_production',
      },
    ],
  },
};

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockCompanyState.id = 1;
  mockCompanyState.name = 'Prime Educational Press';
  mockFinancialYears.items = [];
  mockPrintingContracts.items = [
    { id: 'c1', status: 'active', remainingBalance: 3000 },
    { id: 'c2', status: 'completed', remainingBalance: 0 },
  ];
  getAnalyticsOverviewMock.mockReset();
  dashboardAlertsMock.mockReset();
  getAnalyticsOverviewMock.mockResolvedValue(sampleOverview);
  dashboardAlertsMock.mockResolvedValue({ alerts: [] });
});

describe('DashboardView', () => {
  it('signals workspace-ready once the initial load settles', async () => {
    const onWorkspaceReady = vi.fn();
    window.addEventListener(WORKSPACE_READY_EVENT, onWorkspaceReady);
    try {
      render(<DashboardView />);
      expect(await screen.findByText(/Mutinta/)).toBeInTheDocument();
      await waitFor(() => {
        expect(onWorkspaceReady).toHaveBeenCalledTimes(1);
      });
    } finally {
      window.removeEventListener(WORKSPACE_READY_EVENT, onWorkspaceReady);
    }
  });

  it('renders header greeting, company metadata, and quick action buttons', async () => {
    render(<DashboardView />);
    expect(await screen.findByText(/Mutinta/)).toBeInTheDocument();
    expect(screen.queryByText(/Chanda/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Prime Educational Press · FY-2026/)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Receive payment' }));
    expect(setIsReceivePaymentOpenMock).toHaveBeenCalledWith(true);

    fireEvent.click(screen.getByRole('button', { name: 'New order' }));
    expect(await screen.findByTestId('new-po-modal')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'New invoice' }));
    expect(setIsNewInvoiceOpenMock).toHaveBeenCalledWith(true);
  });

  it('renders cash hero card, AR/AP balances, and the 3+1 KPI cards with exact live figures', async () => {
    const { container } = render(<DashboardView />);
    expect(await screen.findByText('Cash in bank and on hand')).toBeInTheDocument();
    expect(container.textContent).toContain('K86,150.00');
    expect(container.textContent).toContain('ledger balanced');
    expect(container.textContent).toContain('K5,400.00');
    expect(container.textContent).toContain('K0.00');
    const periodSelect = screen.getByLabelText('Business Performance period') as HTMLSelectElement;
    expect(periodSelect.value).toBe('this_month');
    expect(screen.getByText('Business Performance')).toBeInTheDocument();
    const revenueCard = screen.getByRole('button', { name: 'Revenue, This Month: K5,400.00' });
    expect(revenueCard).toHaveTextContent('Revenue');
    fireEvent.change(periodSelect, { target: { value: 'this_year' } });
    expect(screen.getByRole('button', { name: 'Revenue, FY-2026: K5,400.00' })).toBeInTheDocument();
    expect(screen.getByText('Gross Profit')).toBeInTheDocument();
    expect(screen.getByText('60.2% margin')).toBeInTheDocument();
    expect(screen.getAllByText('Expenses')).toHaveLength(2);
    expect(screen.getByText('Active print contracts')).toBeInTheDocument();
    expect(screen.getByText('K3k prepaid')).toBeInTheDocument();
  });

  it('renders Needs you today rows and opens reminder modal and production schedule', async () => {
    render(<DashboardView />);
    expect(await screen.findByText('Needs you today')).toBeInTheDocument();
    expect(screen.getByText('Lusaka Boys Secondary School')).toBeInTheDocument();
    expect(screen.getByText(/INV-PEP-1001/)).toBeInTheDocument();
    expect(screen.getByText('Grade 12 Exam Booklets')).toBeInTheDocument();
    expect(screen.getByText(/30 Dec 2026 · In production/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Send reminder' }));
    expect(await screen.findByTestId('send-document-modal')).toHaveTextContent('INV-PEP-1001');

    fireEvent.click(screen.getByRole('button', { name: 'Open job' }));
    expect(setCurrentViewMock).toHaveBeenCalledWith('production-schedule');
  });

  it('includes non-duplicate operational alerts in Needs you today and routes All tasks to notifications', async () => {
    dashboardAlertsMock.mockResolvedValue({
      alerts: [
        {
          key: 'overdue_receivables',
          severity: 'critical',
          title: 'Overdue customer invoices',
          count: 1,
          amount: 5400,
        },
        {
          key: 'low_stock',
          severity: 'warning',
          title: 'Raw materials at or below reorder point',
          count: 2,
          detail: 'Bond paper A4 and Gloss card need restocking.',
        },
      ],
    });

    render(<DashboardView />);
    expect(await screen.findByText('Needs you today')).toBeInTheDocument();
    expect(screen.getByText('Lusaka Boys Secondary School')).toBeInTheDocument();
    expect(screen.getByText('Raw materials at or below reorder point')).toBeInTheDocument();
    expect(screen.queryByText('Overdue customer invoices')).not.toBeInTheDocument();
    expect(screen.getByLabelText('3 items needing attention')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'All tasks' }));
    expect(setCurrentViewMock).toHaveBeenCalledWith('notifications');
  });

  it('renders 4-stage Print pipeline and Income against expenses summary', async () => {
    const { container } = render(<DashboardView />);
    expect(await screen.findByText('Print pipeline')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Quotes: 1 awaiting approval/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /In production: 4 jobs on press/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Ready: 2 to deliver/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Delivered: 3 to invoice/ })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Quotes: 1 awaiting approval/ }));
    expect(setCurrentViewMock).toHaveBeenCalledWith('quotes');

    expect(screen.getByText('Income against expenses')).toBeInTheDocument();
    expect(container.textContent).toContain('K200 ahead');
  });

  it('ignores stale responses after a company switch', async () => {
    const companyA = deferred<typeof sampleOverview>();
    const companyB = deferred<typeof sampleOverview>();
    getAnalyticsOverviewMock.mockImplementation(() =>
      mockCompanyState.id === 1 ? companyA.promise : companyB.promise
    );

    const { rerender, container } = render(<DashboardView />);
    mockCompanyState.id = 2;
    rerender(<DashboardView />);
    companyB.resolve({
      ...sampleOverview,
      kpis: { ...sampleOverview.kpis, totalBankCash: 888000 },
    });
    expect(await screen.findByText('K888,000.00')).toBeInTheDocument();

    companyA.resolve(sampleOverview);
    await waitFor(() => {
      expect(container.textContent).not.toContain('K86,150.00');
    });
    expect(container.textContent).toContain('K888,000.00');
  });

  it('compares current financial year KPIs against prior financial year', async () => {
    mockFinancialYears.items = [
      { id: 6, code: 'FY-2025', label: 'Year 6', startDate: '2025-01-01', endDate: '2025-12-31', isCurrent: false },
      { id: 7, code: 'FY-2026', label: 'Year 7', startDate: '2026-01-01', endDate: '2026-12-31', isCurrent: true },
    ];
    getAnalyticsOverviewMock.mockImplementation((params?: { startDate?: string }) =>
      params?.startDate === '2025-01-01'
        ? Promise.resolve({
            ...sampleOverview,
            kpis: { ...sampleOverview.kpis, ytdRevenue: 4500, ytdCogs: 1000, ytdExpenses: 4000 },
          })
        : Promise.resolve(sampleOverview)
    );

    render(<DashboardView />);
    const periodSelect = await screen.findByLabelText('Business Performance period');
    fireEvent.change(periodSelect, { target: { value: 'this_year' } });
    const revenueCard = await screen.findByRole('button', { name: 'Revenue, FY-2026: K5,400.00' });
    await waitFor(() => {
      expect(revenueCard).toHaveTextContent('20%');
    });
    expect(revenueCard).toHaveTextContent('vs FY-2025');
    expect(screen.getAllByText('vs FY-2025').length).toBeGreaterThan(0);
    expect(screen.queryByText('vs FY-2025 to date')).not.toBeInTheDocument();
  });

  it('falls back to last month comparison instead of vs FY-2025 when prior year figure is zero', async () => {
    // Mirror the component's reference month: the FY end month once today is
    // past it, otherwise the current month.
    const fyEndDate = '2026-12-31';
    const todayYm = new Date().toISOString().slice(0, 7);
    const currYm = fyEndDate < `${todayYm}-01` ? fyEndDate.slice(0, 7) : todayYm;
    const [refYear, refMonth] = currYm.split('-').map(Number);
    const prevDate = new Date(Date.UTC(refYear, refMonth - 2, 1));
    const expectedPrevMonth = prevDate
      .toLocaleDateString('en-US', { month: 'short', timeZone: 'UTC' })
      .toUpperCase();
    const prevYm = prevDate.toISOString().slice(0, 7);

    mockFinancialYears.items = [
      { id: 6, code: 'FY-2025', label: 'Year 6', startDate: '2025-01-01', endDate: '2025-12-31', isCurrent: false },
      { id: 7, code: 'FY-2026', label: 'Year 7', startDate: '2026-01-01', endDate: '2026-12-31', isCurrent: true },
    ];
    getAnalyticsOverviewMock.mockImplementation((params?: { startDate?: string }) =>
      params?.startDate === '2025-01-01'
        ? Promise.resolve({
            ...sampleOverview,
            kpis: { ...sampleOverview.kpis, ytdRevenue: 0, ytdCogs: 0, ytdExpenses: 0 },
          })
        : Promise.resolve({
            ...sampleOverview,
            monthlyTrend: [
              { month: prevYm, revenue: 4000, cogs: 1500, expenses: 2000 },
              { month: currYm, revenue: 5000, cogs: 2000, expenses: 2500 },
            ],
          })
    );

    render(<DashboardView />);
    const periodSelect = await screen.findByLabelText('Business Performance period');
    fireEvent.change(periodSelect, { target: { value: 'this_year' } });
    expect((await screen.findAllByText(`vs ${expectedPrevMonth}`)).length).toBeGreaterThanOrEqual(2);
    expect(screen.queryByText('vs FY-2025')).not.toBeInTheDocument();
    expect(screen.getAllByText('+25%').length).toBe(2);
  });

  it('shows No prior data vs last month when both prior year and prior month are zero', async () => {
    const fyEndDate = '2026-12-31';
    const todayYm = new Date().toISOString().slice(0, 7);
    const currYm = fyEndDate < `${todayYm}-01` ? fyEndDate.slice(0, 7) : todayYm;
    const [refYear, refMonth] = currYm.split('-').map(Number);
    const prevDate = new Date(Date.UTC(refYear, refMonth - 2, 1));
    const expectedPrevMonth = prevDate
      .toLocaleDateString('en-US', { month: 'short', timeZone: 'UTC' })
      .toUpperCase();

    mockFinancialYears.items = [
      { id: 6, code: 'FY-2025', label: 'Year 6', startDate: '2025-01-01', endDate: '2025-12-31', isCurrent: false },
      { id: 7, code: 'FY-2026', label: 'Year 7', startDate: '2026-01-01', endDate: '2026-12-31', isCurrent: true },
    ];
    getAnalyticsOverviewMock.mockImplementation((params?: { startDate?: string }) =>
      params?.startDate === '2025-01-01'
        ? Promise.resolve({
            ...sampleOverview,
            kpis: { ...sampleOverview.kpis, ytdRevenue: 0, ytdCogs: 0, ytdExpenses: 0 },
          })
        : Promise.resolve({
            ...sampleOverview,
            monthlyTrend: [{ month: currYm, revenue: 5400, cogs: 2150, expenses: 5200 }],
          })
    );

    render(<DashboardView />);
    const periodSelect = await screen.findByLabelText('Business Performance period');
    fireEvent.change(periodSelect, { target: { value: 'this_year' } });
    expect((await screen.findAllByText('No prior data')).length).toBe(3);
    expect(screen.queryByText('vs FY-2025')).not.toBeInTheDocument();
    expect(screen.getAllByText(`vs ${expectedPrevMonth}`).length).toBeGreaterThanOrEqual(2);
  });

  it('shows plain empty hints instead of change pills when all KPIs are zero', async () => {
    getAnalyticsOverviewMock.mockResolvedValue({
      ...sampleOverview,
      kpis: { ...sampleOverview.kpis, ytdRevenue: 0, ytdCogs: 0, ytdExpenses: 0 },
    });

    render(<DashboardView />);
    const panel = await screen.findByLabelText('Business Performance');
    await waitFor(() => {
      expect(within(panel).getByText('No revenue')).toBeInTheDocument();
    });
    expect(within(panel).getByText('No margin')).toBeInTheDocument();
    expect(within(panel).getByText('No expenses')).toBeInTheDocument();
    expect(panel.textContent).not.toContain('No change');
    expect(panel.textContent).not.toContain('No prior data');
    expect(within(panel).getAllByText('K0.00')).toHaveLength(3);
  });
});
