import React, { useCallback, useEffect, useState } from 'react';
import {
  tenantSubscriptionsApi,
  type TenantBillingAdminCandidate,
  type TenantBillingAdminRow,
} from '../../services/tenantSubscriptionsApi';
import { Button, InlineAlert, Panel, Select } from '../common/ui';
import { extractTenantApiError, formatShortDate } from './tenantSubscriptionHelpers';

interface Props {
  admins: TenantBillingAdminRow[];
  canDelegate: boolean;
  onChanged: () => void | Promise<void>;
}

export const BillingAdminsPanel: React.FC<Props> = ({ admins, canDelegate, onChanged }) => {
  const [candidates, setCandidates] = useState<TenantBillingAdminCandidate[]>([]);
  const [selected, setSelected] = useState('');
  const [confirmRevoke, setConfirmRevoke] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadCandidates = useCallback(async () => {
    if (!canDelegate) return;
    try {
      const res = await tenantSubscriptionsApi.listBillingAdminCandidates();
      setCandidates(res?.candidates ?? []);
    } catch (err) {
      setError(extractTenantApiError(err).message);
    }
  }, [canDelegate]);

  useEffect(() => {
    void loadCandidates();
  }, [loadCandidates, admins]);

  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
      setSelected('');
      setConfirmRevoke(null);
      await onChanged();
    } catch (err) {
      setError(extractTenantApiError(err).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Panel
      title="Authorized billing administrators"
      description="Users who can manage invoices and payments for this company."
      bodyClassName="p-0"
    >
      {error && (
        <div className="px-4 pt-3">
          <InlineAlert tone="error">{error}</InlineAlert>
        </div>
      )}
      {canDelegate && (
        <div className="flex flex-wrap items-center gap-2 px-4 py-3">
          <Select
            aria-label="Team member"
            value={selected}
            disabled={busy || candidates.length === 0}
            onChange={e => setSelected(e.target.value)}
          >
            <option value="">
              {candidates.length === 0 ? 'No eligible team members' : 'Select a team member'}
            </option>
            {candidates.map(c => (
              <option key={c.user_id} value={c.user_id}>
                {c.display_name || c.username}
              </option>
            ))}
          </Select>
          <Button
            disabled={busy || !selected}
            onClick={() => run(() => tenantSubscriptionsApi.grantBillingAdmin(Number(selected)))}
          >
            Grant access
          </Button>
        </div>
      )}
      {admins.length === 0 ? (
        <div className="px-4 py-6 text-center text-caption text-slate-500">
          No delegated billing administrators recorded. The Business Owner holds billing authority.
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="data-table data-table-compact w-full">
            <thead>
              <tr>
                <th className="text-left">User</th>
                <th className="text-left">Email</th>
                <th className="text-left">Granted</th>
                {canDelegate && <th className="text-right">Action</th>}
              </tr>
            </thead>
            <tbody>
              {admins.map(ba => (
                <tr key={ba.id}>
                  <td className="text-xs font-medium text-slate-900 dark:text-slate-100">
                    {ba.display_name || ba.username}
                  </td>
                  <td className="text-2xs text-slate-600 dark:text-slate-400">{ba.email || '—'}</td>
                  <td className="font-mono text-2xs tabular-nums">{formatShortDate(ba.granted_at)}</td>
                  {canDelegate && (
                    <td className="text-right">
                      <Button
                        variant={confirmRevoke === ba.user_id ? 'danger' : 'secondary'}
                        disabled={busy}
                        onClick={() =>
                          confirmRevoke === ba.user_id
                            ? run(() => tenantSubscriptionsApi.revokeBillingAdmin(ba.user_id))
                            : setConfirmRevoke(ba.user_id)
                        }
                      >
                        {confirmRevoke === ba.user_id ? 'Confirm revoke' : 'Revoke'}
                      </Button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
  );
};
