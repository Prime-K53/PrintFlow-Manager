import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { SidebarNavigator } from './SidebarNavigator';
import { SIDEBAR_CUSTOMIZATION_STORAGE_KEY } from '../../hooks/useSidebarCustomization';

const accountingState = {
  currentView: 'dashboard',
  setCurrentView: vi.fn(),
  invoices: [
    { status: 'overdue', dueDate: '2025-01-01', balanceDue: 500 },
    { status: 'paid', dueDate: '2025-02-01', balanceDue: 0 },
  ],
  bills: [{ status: 'open' }],
  inventoryItems: [{ type: 'stationery', onHand: 1, reorderPoint: 5 }],
  quickPrintJobs: [{}],
  examPapers: [{ status: 'completed' }],
  printingContracts: [{ status: 'active' }],
  financialYears: [
    {
      id: 1,
      yearNumber: 2,
      code: 'FY26',
      label: 'Financial Year 2026',
      startDate: '2026-01-01',
      endDate: '2026-12-31',
      isCurrent: true,
      status: 'open',
      stats: { invoiceCount: 10, revenueTotal: 10000 },
    },
  ],
  activeFinancialYear: {
    id: 1,
    yearNumber: 2,
    code: 'FY26',
    label: 'Financial Year 2026',
    startDate: '2026-01-01',
    endDate: '2026-12-31',
    isCurrent: true,
    status: 'open',
    stats: { invoiceCount: 10, revenueTotal: 10000 },
  },
  activeFinancialYearId: 1,
  setActiveFinancialYearId: vi.fn(),
  openSettingsDestination: vi.fn(),
  companyProfile: { currency: 'K' },
  triggerShortcutNotice: vi.fn(),
  setIsNewInvoiceOpen: vi.fn(),
  setIsReceivePaymentOpen: vi.fn(),
  setIsEnterBillOpen: vi.fn(),
  setIsWriteCheckOpen: vi.fn(),
  setIsPosModalOpen: vi.fn(),
  isSidebarCollapsed: false,
  setIsSidebarCollapsed: vi.fn(),
  isMobileDrawerOpen: false,
  setIsMobileDrawerOpen: vi.fn(),
};

let authState: {
  permissions: string[];
  activeCompany: { id: number; name: string; role: string } | undefined;
  companies: Array<{ id: number; name: string; role: string }>;
  switchCompany: ReturnType<typeof vi.fn>;
  user: { username: string } | undefined;
} = {
  permissions: [],
  activeCompany: { id: 1, name: 'Prime Printing Ltd', role: 'Admin' },
  companies: [{ id: 1, name: 'Prime Printing Ltd', role: 'Admin' }],
  switchCompany: vi.fn(),
  user: { username: 'admin' },
};

vi.mock('../../context/AccountingContext', () => ({
  useAccounting: () => accountingState,
}));

vi.mock('../../context/AuthContext', () => ({
  useAuth: () => authState,
}));

vi.mock('../../hooks/useCompanyIdentity', () => ({
  useCompanyIdentity: () => ({
    company: authState.activeCompany
      ? { name: authState.activeCompany.name, baseCurrency: 'MWK' }
      : null,
    loading: false,
    error: null,
    reload: vi.fn(),
  }),
}));

beforeEach(() => {
  vi.clearAllMocks();
  accountingState.currentView = 'dashboard';
  accountingState.isSidebarCollapsed = false;
  accountingState.isMobileDrawerOpen = false;
  authState = {
    permissions: [],
    activeCompany: { id: 1, name: 'Prime Printing Ltd', role: 'Admin' },
    companies: [{ id: 1, name: 'Prime Printing Ltd', role: 'Admin' }],
    switchCompany: vi.fn(),
    user: { username: 'admin' },
  };
  window.localStorage.clear();
  window.location.hash = '#/workspace/dashboard';
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({ ok: false, json: async () => ({}) }))
  );
});

const navIds = (root: HTMLElement): Array<string | undefined> =>
  Array.from(root.querySelectorAll<HTMLElement>('[data-nav-id]')).map(el => el.dataset.navId);

const storedCustomization = () =>
  JSON.parse(
    window.localStorage.getItem(SIDEBAR_CUSTOMIZATION_STORAGE_KEY) ?? '{}'
  ) as Record<string, unknown>;

describe('SidebarNavigator (12-hub navigation)', () => {
  it('renders Pinned defaults, Global Workspace (Dashboard, All Documents), and all 12 Business Hubs', () => {
    render(<SidebarNavigator />);

    const pinnedGroup = screen.getByRole('group', { name: 'Pinned' });
    expect(navIds(pinnedGroup)).toEqual(['quick-print', 'invoices', 'contracts']);

    const globalGroup = screen.getByRole('group', { name: 'Global Workspace' });
    expect(navIds(globalGroup)).toEqual(['dashboard', 'documents']);

    const hubsGroup = screen.getByRole('group', { name: 'Business Hubs' });
    expect(navIds(hubsGroup)).toEqual([
      'hub-customers-sales',
      'hub-customers',
      'hub-purchasing-suppliers',
      'hub-inventory-materials',
      'hub-production-printing',
      'hub-fulfilment',
      'hub-finance-accounting',
      'hub-people-compliance',
      'hub-operations',
      'hub-communications',
      'hub-analytics-reports',
      'hub-administration',
    ]);

    // Expanding Customers reveals Customers, Statements, and Online Portal (Suppliers moved to Procurement)
    fireEvent.click(screen.getByRole('button', { name: 'Expand Customers modules' }));
    const customersModules = screen.getByRole('group', { name: 'Customers modules' });
    expect(within(customersModules).getByRole('link', { name: /^Customers$/ })).toBeInTheDocument();
    expect(within(customersModules).getByRole('link', { name: /^Statements$/ })).toBeInTheDocument();
    expect(within(customersModules).getByRole('link', { name: /^Online Portal$/ })).toBeInTheDocument();
    expect(within(customersModules).queryByRole('link', { name: /^Suppliers$/ })).toBeNull();

    // Suppliers and Expense Claims live under Procurement
    fireEvent.click(screen.getByRole('button', { name: 'Expand Procurement modules' }));
    const procurementModules = screen.getByRole('group', { name: 'Procurement modules' });
    expect(within(procurementModules).getByRole('link', { name: /^Suppliers$/ })).toBeInTheDocument();
    expect(within(procurementModules).getByRole('link', { name: /^Expense Claims$/ })).toBeInTheDocument();

    // Assistant moved to the top bar, out of Administration
    fireEvent.click(screen.getByRole('button', { name: 'Expand Administration modules' }));
    const adminModules = screen.getByRole('group', { name: 'Administration modules' });
    expect(within(adminModules).queryByRole('link', { name: /^Assistant$/ })).toBeNull();
  });

  it('opens hub landing pages when clicking hubs and highlights active parent hub', () => {
    accountingState.currentView = 'invoices';
    render(<SidebarNavigator />);

    const salesHub = document.querySelector<HTMLElement>('[data-nav-id="hub-customers-sales"]');
    expect(salesHub).not.toBeNull();
    expect(salesHub).toHaveAttribute('data-hub-active', 'true');

    fireEvent.click(screen.getByRole('link', { name: /^Inventory/ }));
    expect(accountingState.setCurrentView).toHaveBeenCalledWith('hub-inventory-materials', undefined);

    fireEvent.click(screen.getByRole('link', { name: /^Procurement/ }));
    expect(accountingState.setCurrentView).toHaveBeenCalledWith('hub-purchasing-suppliers', undefined);

    fireEvent.click(screen.getByRole('link', { name: /^Customers/ }));
    expect(accountingState.setCurrentView).toHaveBeenCalledWith('hub-customers', undefined);

    fireEvent.click(screen.getByRole('link', { name: /^Administration/ }));
    expect(accountingState.setCurrentView).toHaveBeenCalledWith('hub-administration', undefined);
  });

  it('expands a hub accordion on chevron toggle without navigating and opens module with query params', () => {
    render(<SidebarNavigator />);

    const procurementToggle = screen.getByRole('button', { name: 'Expand Procurement modules' });
    expect(procurementToggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('link', { name: /^Bills\b/ })).toBeNull();

    fireEvent.click(procurementToggle);
    expect(procurementToggle).toHaveAttribute('aria-expanded', 'true');
    expect(accountingState.setCurrentView).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('link', { name: /^Bills\b/ }));
    expect(accountingState.setCurrentView).toHaveBeenCalledWith('bills', {
      tab: 'bills',
      filter: 'open',
    });
  });

  it('filters hubs strictly by user permissions', () => {
    authState.permissions = ['invoices:read'];
    render(<SidebarNavigator />);

    expect(screen.getByRole('link', { name: /^Sales/ })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /^Production/ })).toBeNull();
    expect(screen.queryByRole('link', { name: /^Inventory/ })).toBeNull();
  });

  it('renders badge counts on hubs and supports collapsed rail flyout preview', () => {
    const { rerender } = render(<SidebarNavigator />);

    const procurementHub = screen.getByRole('link', { name: /Procurement: 1 items needing attention/ });
    expect(procurementHub.querySelector('.nav-count-warning')?.textContent).toBe('1');

    accountingState.isSidebarCollapsed = true;
    rerender(<SidebarNavigator />);

    const aside = document.getElementById('app-navigation-sidebar');
    expect(aside?.className).toContain('w-[68px]');

    const collapsedProcurement = screen.getByRole('link', { name: /Procurement: 1 items needing attention/ });
    expect(collapsedProcurement.querySelector('.nav-count-dot')).not.toBeNull();

    fireEvent.mouseEnter(collapsedProcurement);
    const flyout = screen.getByRole('menu', { name: 'Procurement' });
    expect(flyout.className).toContain('sidebar-flyout');
    fireEvent.click(screen.getByRole('link', { name: /^Bills\b/ }));
    expect(accountingState.setCurrentView).toHaveBeenCalledWith('bills', {
      tab: 'bills',
      filter: 'open',
    });
  });

  it('allows pinning and unpinning via right-click and persists to localStorage', () => {
    const { unmount } = render(<SidebarNavigator />);

    fireEvent.click(screen.getByRole('button', { name: 'Expand Procurement modules' }));
    const billsLink = screen.getByRole('link', { name: /^Bills\b/ });
    fireEvent.contextMenu(billsLink);

    const menu = screen.getByRole('menu', { name: 'Bills actions' });
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Pin' }));

    const pinnedGroup = screen.getByRole('group', { name: 'Pinned' });
    expect(navIds(pinnedGroup)).toEqual(['quick-print', 'invoices', 'contracts', 'bills']);
    expect(storedCustomization().pinned).toContainEqual({
      kind: 'module',
      id: 'bills',
      hubId: 'hub-purchasing-suppliers',
    });

    unmount();
    render(<SidebarNavigator />);
    const remountedPinned = screen.getByRole('group', { name: 'Pinned' });
    expect(within(remountedPinned).getByRole('link', { name: /^Bills\b/ })).toBeInTheDocument();

    fireEvent.contextMenu(within(remountedPinned).getByRole('link', { name: /^Bills\b/ }));
    fireEvent.click(within(screen.getByRole('menu', { name: 'Bills actions' })).getByRole('menuitem', { name: 'Unpin' }));
    expect(navIds(screen.getByRole('group', { name: 'Pinned' }))).toEqual([
      'quick-print',
      'invoices',
      'contracts',
    ]);
  });

  it('renames Dashboard via dialog and restores default when cleared', () => {
    render(<SidebarNavigator />);

    fireEvent.contextMenu(screen.getByRole('link', { name: 'Dashboard' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Rename' }));

    const dialog = screen.getByRole('dialog', { name: 'Rename item' });
    const input = within(dialog).getByLabelText(/Name for/);
    expect(input).toHaveValue('Dashboard');

    fireEvent.change(input, { target: { value: 'Home Base' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(screen.getByRole('link', { name: 'Home Base' })).toBeInTheDocument();

    fireEvent.contextMenu(screen.getByRole('link', { name: 'Home Base' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Rename' }));
    fireEvent.change(within(screen.getByRole('dialog', { name: 'Rename item' })).getByLabelText(/Name for/), {
      target: { value: '' },
    });
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Rename item' })).getByRole('button', { name: 'Save' }));
    expect(screen.getByRole('link', { name: 'Dashboard' })).toBeInTheDocument();
  });

  it('reorders hubs up/down via context menu', () => {
    render(<SidebarNavigator />);
    const hubsGroup = screen.getByRole('group', { name: 'Business Hubs' });

    fireEvent.contextMenu(screen.getByRole('link', { name: /^Customers/ }));
    fireEvent.click(within(screen.getByRole('menu', { name: 'Customers actions' })).getByRole('menuitem', { name: 'Move up' }));
    expect(navIds(hubsGroup).slice(0, 2)).toEqual(['hub-customers', 'hub-customers-sales']);
  });
});
