import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BillingAdminsPanel } from './BillingAdminsPanel';
import { tenantSubscriptionsApi } from '../../services/tenantSubscriptionsApi';

vi.mock('../../services/tenantSubscriptionsApi', () => ({
  tenantSubscriptionsApi: {
    listBillingAdminCandidates: vi.fn(),
    grantBillingAdmin: vi.fn(),
    revokeBillingAdmin: vi.fn(),
  },
}));

const api = vi.mocked(tenantSubscriptionsApi);
const admin = {
  id: 1, company_id: 1, user_id: 7, username: 'bk', display_name: 'Book Keeper',
  email: null, is_active: true, granted_at: '2026-12-01T00:00:00.000Z',
};

describe('BillingAdminsPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.listBillingAdminCandidates.mockResolvedValue({
      candidates: [{ user_id: 9, username: 'acc', display_name: 'Accountant', email: null }],
    });
    api.grantBillingAdmin.mockResolvedValue({ billingAdmin: {} });
    api.revokeBillingAdmin.mockResolvedValue({ billingAdmin: {} });
  });

  it('grants access to the selected member', async () => {
    const onChanged = vi.fn();
    render(<BillingAdminsPanel admins={[]} canDelegate onChanged={onChanged} />);
    await screen.findByRole('option', { name: 'Accountant' });
    fireEvent.change(screen.getByLabelText('Team member'), { target: { value: '9' } });
    fireEvent.click(screen.getByRole('button', { name: 'Grant access' }));
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    expect(api.grantBillingAdmin).toHaveBeenCalledWith(9);
  });

  it('revokes only after confirmation', async () => {
    render(<BillingAdminsPanel admins={[admin]} canDelegate onChanged={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Revoke' }));
    expect(api.revokeBillingAdmin).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm revoke' }));
    await waitFor(() => expect(api.revokeBillingAdmin).toHaveBeenCalledWith(7));
  });

  it('is read-only without delegation authority', () => {
    render(<BillingAdminsPanel admins={[admin]} canDelegate={false} onChanged={vi.fn()} />);
    expect(screen.queryByRole('button')).toBeNull();
    expect(api.listBillingAdminCandidates).not.toHaveBeenCalled();
  });
});
