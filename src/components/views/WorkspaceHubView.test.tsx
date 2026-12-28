import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { WorkspaceHubView } from './WorkspaceHubView';

const accountingState = {
  setCurrentView: vi.fn(),
  invoices: [
    { status: 'overdue', dueDate: '2025-01-01', balanceDue: 400 },
    { status: 'sent', dueDate: '2099-01-01', balanceDue: 250 },
  ],
  bills: [{ status: 'open' }],
  inventoryItems: [{ type: 'raw_material', onHand: 2, reorderPoint: 10 }],
  quickPrintJobs: [],
  examPapers: [],
  printingContracts: [],
};

let authPermissions: string[] = [];

vi.mock('../../context/AccountingContext', () => ({
  useAccounting: () => accountingState,
}));

vi.mock('../../context/AuthContext', () => ({
  useAuth: () => ({ permissions: authPermissions }),
}));

beforeEach(() => {
  vi.clearAllMocks();
  authPermissions = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({ ok: false, json: async () => ({}) }))
  );
});

describe('WorkspaceHubView', () => {
  it('renders plain title without Command or Operational Neural Link wording', () => {
    render(<WorkspaceHubView hubId="hub-customers-sales" />);

    expect(screen.getByRole('heading', { name: 'Sales' })).toBeInTheDocument();
    expect(screen.queryByText(/Command/)).toBeNull();
    expect(screen.queryByText(/Operational Neural Link/)).toBeNull();

    expect(screen.getByLabelText('Hub activity summary')).toHaveTextContent('Invoices: 1 overdue');

    fireEvent.click(screen.getByRole('button', { name: 'Home' }));
    expect(accountingState.setCurrentView).toHaveBeenCalledWith('dashboard');

    fireEvent.click(screen.getByRole('button', { name: /^Quotes/ }));
    expect(accountingState.setCurrentView).toHaveBeenCalledWith('quotes', undefined);

    fireEvent.click(screen.getByRole('button', { name: 'View 1 overdue invoices in Invoices' }));
    expect(accountingState.setCurrentView).toHaveBeenCalledWith('invoices', {
      tab: 'invoices',
      filter: 'overdue',
    });
  });

  it('hides unauthorized tiles strictly by permissions', () => {
    authPermissions = ['invoices:read'];
    render(<WorkspaceHubView hubId="hub-customers-sales" />);

    expect(screen.getByRole('button', { name: /^Invoices/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Sales Orders/ })).toBeNull();
  });
});
