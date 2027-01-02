import React, { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Clock, RefreshCw, ShieldCheck, XCircle } from 'lucide-react';
import {
  PlatformClosureRequestRow,
  privacyApi,
  SensitiveExportRequestRow,
} from '../../services/privacyApi';
import { appDialog } from '../../design-system';
import { Button, EmptyState, Input, StatusBadge } from '../common/ui';

function exportStatusTone(status: SensitiveExportRequestRow['status']): 'warning' | 'success' | 'danger' | 'neutral' {
  if (status === 'pending') return 'warning';
  if (status === 'approved') return 'success';
  if (status === 'rejected') return 'danger';
  return 'neutral';
}

export const PrivacyApprovalsPanel: React.FC = () => {
  const [exportsList, setExportsList] = useState<SensitiveExportRequestRow[]>([]);
  const [closuresList, setClosuresList] = useState<PlatformClosureRequestRow[]>([]);
  const [defaultWindowDays, setDefaultWindowDays] = useState(30);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [notes, setNotes] = useState<Record<number, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [expRes, cloRes] = await Promise.all([
        privacyApi.getPlatformSensitiveExportRequests(),
        privacyApi.getPlatformClosureRequests(),
      ]);
      setExportsList(expRes.requests || []);
      setClosuresList(cloRes.requests || []);
      if (cloRes.defaultWindowDays) setDefaultWindowDays(cloRes.defaultWindowDays);
    } catch (err: any) {
      setError(err?.message || 'Could not load privacy approval queues.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleDecision = async (req: SensitiveExportRequestRow, decision: 'approve' | 'reject') => {
    const confirmed = await appDialog.confirm({
      title: decision === 'approve' ? 'Approve sensitive data export?' : 'Reject sensitive data export?',
      message:
        decision === 'approve'
          ? `This allows ${req.company_name || `Company #${req.company_id}`} to download one full sensitive export (payroll salaries, bank transactions, and audit history) within 7 days.`
          : `This declines the sensitive export request for ${req.company_name || `Company #${req.company_id}`}.`,
      confirmLabel: decision === 'approve' ? 'Approve export' : 'Reject request',
      destructive: decision === 'reject',
    });
    if (!confirmed) return;

    setBusyId(req.id);
    setError(null);
    setMessage(null);
    try {
      const note = (notes[req.id] || '').trim();
      if (decision === 'approve') {
        await privacyApi.approveSensitiveExportRequest(req.id, note);
        setMessage(`Approved sensitive export request #${req.id} (valid for 7 days, single download).`);
      } else {
        await privacyApi.rejectSensitiveExportRequest(req.id, note);
        setMessage(`Rejected sensitive export request #${req.id}.`);
      }
      await loadData();
    } catch (err: any) {
      setError(err?.message || `Could not ${decision} request.`);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-slate-900 dark:text-white">
            Privacy Approvals &amp; Account Closures
          </h2>
          <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
            Review sensitive tenant data export requests and monitor {defaultWindowDays}-day closure windows before any final deletion.
          </p>
        </div>
        <Button variant="secondary" size="sm" onClick={() => void loadData()} disabled={loading}>
          <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
          Refresh
        </Button>
      </div>

      {error && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-200"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

      {message && (
        <div
          role="status"
          className="flex items-start gap-2 rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-800 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-200"
        >
          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{message}</span>
        </div>
      )}

      <section className="surface space-y-4 p-5">
        <div className="flex items-center gap-2">
          <ShieldCheck className="h-4 w-4 text-brand-600 dark:text-brand-400" aria-hidden="true" />
          <h3 className="section-title">Sensitive Data Export Requests</h3>
        </div>
        <p className="text-xs text-slate-500 dark:text-slate-400">
          Covers full exports containing employee payroll salaries, bank transactions, and full audit logs. Approved exports allow one download within 7 days.
        </p>

        {loading ? (
          <p className="text-xs text-slate-500">Loading export requests...</p>
        ) : exportsList.length === 0 ? (
          <EmptyState
            title="No sensitive export requests"
            description="When a company administrator requests a full sensitive export, it will appear here for approval."
          />
        ) : (
          <div className="space-y-3">
            {exportsList.map(item => (
              <div
                key={item.id}
                className="rounded-xl border border-slate-200 bg-slate-50/60 p-4 dark:border-white/10 dark:bg-white/[0.03]"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="space-y-1 text-xs">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-slate-900 dark:text-white">
                        {item.company_name || `Company #${item.company_id}`}
                      </span>
                      <StatusBadge tone={exportStatusTone(item.status)}>
                        {item.status}
                      </StatusBadge>
                      <span className="text-slate-500 dark:text-slate-400">
                        Request #{item.id} · {new Date(item.requested_at).toLocaleString()}
                      </span>
                    </div>
                    <p className="text-slate-600 dark:text-slate-300">
                      Requested by: <strong>{item.requested_by_name || item.requested_by_email || `User #${item.requested_by_user_id}`}</strong>
                      {item.requested_by_email ? ` (${item.requested_by_email})` : ''}
                    </p>
                    {item.reason && (
                      <p className="text-slate-600 dark:text-slate-300">
                        Reason: {item.reason}
                      </p>
                    )}
                    {item.review_note && (
                      <p className="text-slate-500 dark:text-slate-400">
                        Review note: {item.review_note}
                      </p>
                    )}
                    {item.expires_at && item.status === 'approved' && (
                      <p className="text-emerald-700 dark:text-emerald-300">
                        Download window expires: {new Date(item.expires_at).toLocaleString()}
                      </p>
                    )}
                    {item.downloaded_at && (
                      <p className="text-slate-500 dark:text-slate-400">
                        Downloaded: {new Date(item.downloaded_at).toLocaleString()}
                      </p>
                    )}
                  </div>

                  {item.status === 'pending' && (
                    <div className="flex w-full flex-col gap-2 sm:w-auto sm:min-w-[260px]">
                      <Input
                        value={notes[item.id] || ''}
                        onChange={e => setNotes(prev => ({ ...prev, [item.id]: e.target.value }))}
                        placeholder="Optional review note..."
                        aria-label={`Review note for request ${item.id}`}
                      />
                      <div className="flex gap-2">
                        <Button
                          variant="primary"
                          size="sm"
                          disabled={busyId === item.id}
                          onClick={() => void handleDecision(item, 'approve')}
                        >
                          <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                          Approve
                        </Button>
                        <Button
                          variant="secondary"
                          size="sm"
                          disabled={busyId === item.id}
                          onClick={() => void handleDecision(item, 'reject')}
                        >
                          <XCircle className="h-3.5 w-3.5" aria-hidden="true" />
                          Reject
                        </Button>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="surface space-y-4 p-5">
        <div className="flex items-center gap-2">
          <Clock className="h-4 w-4 text-brand-600 dark:text-brand-400" aria-hidden="true" />
          <h3 className="section-title">Tenant Account Closure Queue ({defaultWindowDays}-day window)</h3>
        </div>
        <p className="text-xs text-slate-500 dark:text-slate-400">
          Closing requests never delete data automatically. Review export completion and statutory retention obligations before performing any final deletion.
        </p>

        {loading ? (
          <p className="text-xs text-slate-500">Loading closure requests...</p>
        ) : closuresList.length === 0 ? (
          <EmptyState
            title="No account closure requests"
            description="Pending and historical tenant closure requests appear here for manual review."
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[640px] text-left text-xs">
              <thead>
                <tr className="border-b border-slate-100 text-slate-500 dark:border-white/10 dark:text-slate-400">
                  <th className="py-2 pr-3 font-medium">Company</th>
                  <th className="py-2 pr-3 font-medium">Status</th>
                  <th className="py-2 pr-3 font-medium">Requested</th>
                  <th className="py-2 pr-3 font-medium">Export Window Ends</th>
                  <th className="py-2 pr-3 font-medium">Review Eligible After</th>
                  <th className="py-2 font-medium">Reason</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-white/5">
                {closuresList.map(c => (
                  <tr key={c.id}>
                    <td className="py-2.5 pr-3 font-medium text-slate-900 dark:text-white">
                      {c.company_name || `Company #${c.company_id}`}
                    </td>
                    <td className="py-2.5 pr-3">
                      <StatusBadge
                        tone={
                          c.status === 'cancelled'
                            ? 'neutral'
                            : c.status === 'completed'
                              ? 'success'
                              : 'warning'
                        }
                      >
                        {c.status.replace(/_/g, ' ')}
                      </StatusBadge>
                    </td>
                    <td className="py-2.5 pr-3 tabular-nums text-slate-600 dark:text-slate-300">
                      {new Date(c.requested_at).toLocaleDateString()}
                    </td>
                    <td className="py-2.5 pr-3 tabular-nums text-slate-600 dark:text-slate-300">
                      {c.export_window_ends_at ? new Date(c.export_window_ends_at).toLocaleDateString() : '—'}
                    </td>
                    <td className="py-2.5 pr-3 tabular-nums text-slate-600 dark:text-slate-300">
                      {c.scheduled_deletion_at ? new Date(c.scheduled_deletion_at).toLocaleDateString() : '—'}
                    </td>
                    <td className="py-2.5 text-slate-600 dark:text-slate-300">
                      {c.reason || '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
};
