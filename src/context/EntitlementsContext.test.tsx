import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { EntitlementsProvider, useEntitlements } from './EntitlementsContext';
import { AccountingProvider, useAccounting } from './AccountingContext';
import type { TenantCurrentSubscriptionResponse } from '../services/tenantSubscriptionsApi';

const mockGetCurrent = vi.fn();
const mockListContracts = vi.fn();
const mockListExamPapers = vi.fn();
const mockListRuns = vi.fn();
const mockListEmployees = vi.fn();

vi.mock('../services/tenantSubscriptionsApi', () => ({
  tenantSubscriptionsApi: {
    getCurrentSubscription: (...args: unknown[]) => mockGetCurrent(...args),
  },
}));

vi.mock('../services/printingApi', () => ({
  printingApi: {
    listContracts: (...args: unknown[]) => mockListContracts(...args),
    listExamPapers: (...args: unknown[]) => mockListExamPapers(...args),
    listQuickPrintJobs: vi.fn().mockResolvedValue([]),
  },
}));

vi.mock('../services/payrollApi', () => ({
  payrollApi: {
    listEmployees: (...args: unknown[]) => mockListEmployees(...args),
    listRuns: (...args: unknown[]) => mockListRuns(...args),
  },
}));

vi.mock('../services/accountingApi', () => ({
  ACCOUNTING_UPDATED_EVENT: 'prime:accounting-updated',
  accountingApi: {
    listAccounts: vi.fn().mockResolvedValue([]),
    listJournals: vi.fn().mockResolvedValue([]),
  },
}));

vi.mock('../services/commercialApi', () => ({
  commercialApi: {
    listCustomers: vi.fn().mockResolvedValue([]),
    listVendors: vi.fn().mockResolvedValue([]),
    listInventory: vi.fn().mockResolvedValue([]),
    listInvoices: vi.fn().mockResolvedValue([]),
    listBills: vi.fn().mockResolvedValue([]),
    listBankTransactions: vi.fn().mockResolvedValue([]),
    listReconciliations: vi.fn().mockResolvedValue([]),
  },
}));

vi.mock('../services/settingsApi', () => ({
  settingsApi: {
    getAll: vi.fn().mockResolvedValue({
      settings: {
        organization: {},
        financialYears: {},
        currencies: {},
        chartOfAccounts: {},
        discountsTax: {},
        production: {},
        appearance: {},
      },
    }),
  },
}));

vi.mock('../services/financialYearApi', () => ({
  financialYearApi: {
    list: vi.fn().mockResolvedValue([]),
  },
}));

function makeSubscription(features: string[], status = 'active'): TenantCurrentSubscriptionResponse {
  return {
    classification: 'production',
    isTestDemo: false,
    status: status as any,
    isWritable: true,
    isReadOnly: false,
    planSlug: status === 'trial' ? 'gold' : 'silver',
    planDisplayName: status === 'trial' ? 'Gold — Professional' : 'Silver — Essential',
    trialEndsAt: null,
    currentPeriodEnd: null,
    graceEndsAt: null,
    allowances: {},
    features,
    activeAddons: [],
    subscription: null,
    planTransitions: [],
    authority: {
      isOwner: true,
      isBillingAdmin: false,
      isPlatformAdmin: false,
      canManageBilling: true,
      canCancelOrDelegate: true,
    },
    usage: {
      activeSeats: 1,
      warehouses: 0,
      presses: 0,
      openPosShifts: 0,
      vehicles: 0,
      storageBytes: 0,
      primeAiPeriod: '2026-12',
      primeAiUsedTokens: 0,
      primeAiReservedTokens: 0,
      primeAiTotalTokens: 0,
    },
  };
}

const Probe: React.FC = () => {
  const {
    loaded,
    hasEntitlement,
    periodCloseCapabilities,
    isHistoricalReadOnly,
    getHistoricalEntitlement,
  } = useEntitlements();
  const { financialData } = useAccounting();
  return (
    <div>
      <span data-testid="loaded">{String(loaded)}</span>
      <span data-testid="contracts-status">{financialData.printingContracts.status}</span>
      <span data-testid="exams-status">{financialData.examPapers.status}</span>
      <span data-testid="payroll-status">{financialData.payrollRuns.status}</span>
      <span data-testid="has-exams">{String(hasEntitlement('printing.exams.basic'))}</span>
      <span data-testid="monthly-soft">{String(periodCloseCapabilities?.canMonthlySoftClose ?? false)}</span>
      <span data-testid="year-end-lock">{String(periodCloseCapabilities?.canYearEndLock ?? false)}</span>
      <span data-testid="hist-budgets">{String(isHistoricalReadOnly('finance.budgets'))}</span>
      <span data-testid="hist-prev-plan">{getHistoricalEntitlement('finance.budgets')?.previousPlanSlug ?? ''}</span>
    </div>
  );
};

describe('EntitlementsContext shell fetch gating', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockListContracts.mockResolvedValue([]);
    mockListExamPapers.mockResolvedValue([]);
    mockListRuns.mockResolvedValue([]);
    mockListEmployees.mockResolvedValue([]);
  });

  it('skips exam-papers on Trial (Gold preview) while loading entitled contracts and payroll runs', async () => {
    mockGetCurrent.mockResolvedValue(
      makeSubscription(['printing.contracts', 'payroll.malawi', 'sales.orders_pod', 'finance.budgets'], 'trial')
    );

    render(
      <EntitlementsProvider companyId={10}>
        <AccountingProvider>
          <Probe />
        </AccountingProvider>
      </EntitlementsProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId('loaded')).toHaveTextContent('true');
      expect(screen.getByTestId('contracts-status')).toHaveTextContent('ready');
      expect(screen.getByTestId('exams-status')).toHaveTextContent('ready');
      expect(screen.getByTestId('payroll-status')).toHaveTextContent('ready');
    });

    expect(mockListContracts).toHaveBeenCalledTimes(1);
    expect(mockListRuns).toHaveBeenCalledTimes(1);
    expect(mockListExamPapers).not.toHaveBeenCalled();
  });

  it('skips contracts, exam-papers, and payroll runs on Silver while marking domains ready', async () => {
    mockGetCurrent.mockResolvedValue(
      makeSubscription(['sales.core', 'printing.core', 'finance.core', 'pos.core'], 'active')
    );

    render(
      <EntitlementsProvider companyId={11}>
        <AccountingProvider>
          <Probe />
        </AccountingProvider>
      </EntitlementsProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId('loaded')).toHaveTextContent('true');
      expect(screen.getByTestId('contracts-status')).toHaveTextContent('ready');
      expect(screen.getByTestId('exams-status')).toHaveTextContent('ready');
      expect(screen.getByTestId('payroll-status')).toHaveTextContent('ready');
    });

    expect(mockListContracts).not.toHaveBeenCalled();
    expect(mockListExamPapers).not.toHaveBeenCalled();
    expect(mockListRuns).not.toHaveBeenCalled();
  });

  it('fails closed when GET /subscriptions/current fails', async () => {
    mockGetCurrent.mockRejectedValue(new Error('Network down'));

    render(
      <EntitlementsProvider companyId={12}>
        <AccountingProvider>
          <Probe />
        </AccountingProvider>
      </EntitlementsProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId('loaded')).toHaveTextContent('true');
    });

    expect(mockListContracts).not.toHaveBeenCalled();
    expect(mockListExamPapers).not.toHaveBeenCalled();
    expect(mockListRuns).not.toHaveBeenCalled();
  });

  it('exposes periodCloseCapabilities and historicalEntitlements after downgrade', async () => {
    const sub = makeSubscription(['finance.core'], 'active');
    sub.periodCloseCapabilities = {
      canYearEndLock: true,
      canMonthlyPeriodCreate: false,
      canMonthlySoftClose: false,
      canMonthlyHardClose: false,
      canControlledReopen: false,
      canUseAdvancedChecklist: false,
      canConfigureChecklistPolicy: false,
      canUseReopenApprovalWorkflow: false,
    };
    sub.historicalEntitlements = [
      {
        feature: 'finance.budgets',
        downgradedAt: '2026-12-20T00:00:00.000Z',
        previousPlanSlug: 'gold',
      },
    ];
    mockGetCurrent.mockResolvedValue(sub);

    render(
      <EntitlementsProvider companyId={13}>
        <AccountingProvider>
          <Probe />
        </AccountingProvider>
      </EntitlementsProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId('loaded')).toHaveTextContent('true');
      expect(screen.getByTestId('year-end-lock')).toHaveTextContent('true');
      expect(screen.getByTestId('monthly-soft')).toHaveTextContent('false');
      expect(screen.getByTestId('hist-budgets')).toHaveTextContent('true');
      expect(screen.getByTestId('hist-prev-plan')).toHaveTextContent('gold');
    });
  });
});
