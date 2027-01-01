import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';

const { setCurrentViewMock, triggerShortcutNoticeMock } = vi.hoisted(() => ({
  setCurrentViewMock: vi.fn(),
  triggerShortcutNoticeMock: vi.fn(),
}));

vi.mock('../../context/AccountingContext', () => ({
  useAccounting: () => ({
    companyProfile: { currency: 'ZMW' },
    openSettingsDestination: vi.fn(),
    setCurrentView: setCurrentViewMock,
    triggerShortcutNotice: triggerShortcutNoticeMock,
  }),
}));

vi.mock('../../context/AuthContext', () => ({
  useAuth: () => ({
    user: { id: 1, username: 'admin', displayName: 'Admin User' },
    hasPermission: () => true,
  }),
}));

vi.mock('../../context/EntitlementsContext', () => ({
  useEntitlements: () => ({
    loaded: true,
    periodCloseCapabilities: {
      canMonthlySoftClose: true,
      canControlledReopen: true,
      canConfigureChecklistPolicy: true,
    },
  }),
}));

vi.mock('../../services/financeControlsApi', () => ({
  financeControlsApi: {
    listPolicies: vi.fn().mockResolvedValue([]),
    listApprovals: vi.fn().mockResolvedValue([]),
    listPeriods: vi.fn().mockResolvedValue([]),
    getChecklist: vi.fn().mockResolvedValue({ tasks: [] }),
    dashboardAlerts: vi.fn().mockResolvedValue({ alerts: [], counts: {} }),
    listSchedules: vi.fn().mockResolvedValue({ schedules: [], availableReports: [] }),
    getReport: vi.fn().mockResolvedValue({ rows: [] }),
    getOperationalControlSummary: vi.fn().mockResolvedValue(null),
    approve: vi.fn(),
    reject: vi.fn(),
    cancelApproval: vi.fn(),
    createSchedule: vi.fn(),
    updateSchedule: vi.fn(),
    deleteSchedule: vi.fn(),
    runSchedule: vi.fn(),
    runDueSchedules: vi.fn().mockResolvedValue({ results: [] }),
  },
}));

vi.mock('../../services/commercialApi', () => ({
  commercialApi: {
    listExpenseClaims: vi.fn().mockResolvedValue([]),
    listBankAccounts: vi.fn().mockResolvedValue([]),
    listAccountingControlEvents: vi.fn().mockResolvedValue([]),
    getExpenseClaimWorkspace: vi.fn().mockResolvedValue({}),
    listStockCountLocations: vi.fn().mockResolvedValue([]),
  },
}));

vi.mock('../../services/accountingApi', () => ({
  accountingApi: {
    listAccounts: vi.fn().mockResolvedValue([]),
    softClosePeriod: vi.fn(),
    closePeriod: vi.fn(),
    reopenPeriod: vi.fn(),
  },
}));

import { FinanceControlsView } from './FinanceControlsView';

beforeEach(() => {
  vi.clearAllMocks();
});

describe('FinanceControlsView legacy tab redirects', () => {
  it('redirects ?tab=reports to reports?tab=operational', async () => {
    window.location.hash = '#/workspace/finance-controls?tab=reports';
    render(<FinanceControlsView />);
    await waitFor(() => {
      expect(setCurrentViewMock).toHaveBeenCalledWith('reports', { tab: 'operational' });
    });
  });

  it('redirects ?tab=schedules to reports?tab=schedules', async () => {
    window.location.hash = '#/workspace/finance-controls?tab=schedules';
    render(<FinanceControlsView />);
    await waitFor(() => {
      expect(setCurrentViewMock).toHaveBeenCalledWith('reports', { tab: 'schedules' });
    });
  });

  it('redirects ?tab=alerts to notifications?tab=alerts', async () => {
    window.location.hash = '#/workspace/finance-controls?tab=alerts';
    render(<FinanceControlsView />);
    await waitFor(() => {
      expect(setCurrentViewMock).toHaveBeenCalledWith('notifications', { tab: 'alerts' });
    });
  });

  it('redirects ?tab=expenses to expense-claims', async () => {
    window.location.hash = '#/workspace/finance-controls?tab=expenses';
    render(<FinanceControlsView />);
    await waitFor(() => {
      expect(setCurrentViewMock).toHaveBeenCalledWith('expense-claims');
    });
  });

  it('keeps Approvals, Period Close, and Accounting Controls as the only visible tabs', async () => {
    window.location.hash = '#/workspace/finance-controls?tab=periods';
    render(<FinanceControlsView />);
    expect(screen.getByRole('tab', { name: 'Approvals' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Period Close' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Accounting Controls' })).toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: /Operational Reports/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: /Expense Claims/i })).not.toBeInTheDocument();
  });
});
