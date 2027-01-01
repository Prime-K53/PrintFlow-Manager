import React, { useCallback, useEffect, useState } from 'react';
import { History, Lock, LockOpen, ShieldCheck } from 'lucide-react';
import {
  platformSubscriptionsApi,
  type PlatformAccountingPeriodRow,
  type PlatformPeriodReopenAuditRow,
} from '../../../services/platformSubscriptionsApi';
import {
  Button,
  EmptyState,
  FormField,
  InlineAlert,
  LoadingState,
  ModalBody,
  ModalFooter,
  ModalHeader,
  ModalShell,
  Panel,
  StatusBadge,
  Textarea,
} from '../../common/ui';
import { formatShortDate } from '../../subscription/tenantSubscriptionHelpers';
import { extractApiErrorInfo } from './subscriptionUiHelpers';

interface PlatformClosedPeriodsSectionProps {
  refreshTick: number;
  onStatusMessage: (message: string) => void;
}

const MIN_JUSTIFICATION = 20;

export const PlatformClosedPeriodsSection: React.FC<PlatformClosedPeriodsSectionProps> = ({
  refreshTick,
  onStatusMessage,
}) => {
  const [periods, setPeriods] = useState<PlatformAccountingPeriodRow[]>([]);
  const [audit, setAudit] = useState<PlatformPeriodReopenAuditRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [modalAction, setModalAction] = useState<'reopen' | 'reclose' | null>(null);
  const [targetPeriod, setTargetPeriod] = useState<PlatformAccountingPeriodRow | null>(null);
  const [justification, setJustification] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [pRes, aRes] = await Promise.all([
        platformSubscriptionsApi.listAccountingPeriods(),
        platformSubscriptionsApi.listPeriodReopenAudit(),
      ]);
      setPeriods(pRes.periods);
      setAudit(aRes.audit);
    } catch (err) {
      setError(extractApiErrorInfo(err).message || 'Could not load accounting periods.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll, refreshTick]);

  const openActionModal = (period: PlatformAccountingPeriodRow, action: 'reopen' | 'reclose') => {
    setTargetPeriod(period);
    setModalAction(action);
    setJustification('');
    setConfirmed(false);
    setFormError(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!targetPeriod || !modalAction) return;
    if (justification.trim().length < MIN_JUSTIFICATION) {
      setFormError(`Please enter a written justification of at least ${MIN_JUSTIFICATION} characters.`);
      return;
    }
    if (!confirmed) {
      setFormError('Explicit confirmation is required before proceeding.');
      return;
    }
    setSubmitting(true);
    setFormError(null);
    try {
      if (modalAction === 'reopen') {
        const res = await platformSubscriptionsApi.reopenAccountingPeriod(targetPeriod.id, {
          companyId: targetPeriod.companyId,
          justification: justification.trim(),
          confirmReopen: true,
        });
        onStatusMessage(
          `Reopened ${targetPeriod.periodName} for ${targetPeriod.companyName} (audit #${res.audit.id}; balanced: ${res.reconciliation.isBalanced ? 'yes' : 'no'}).`
        );
      } else {
        const res = await platformSubscriptionsApi.recloseAccountingPeriod(targetPeriod.id, {
          companyId: targetPeriod.companyId,
          justification: justification.trim(),
          confirmReclose: true,
        });
        onStatusMessage(
          `Reclosed ${targetPeriod.periodName} for ${targetPeriod.companyName} (audit #${res.audit.id}).`
        );
      }
      setTargetPeriod(null);
      setModalAction(null);
      await loadAll();
    } catch (err) {
      setFormError(extractApiErrorInfo(err).message || 'Period control action failed.');
    } finally {
      setSubmitting(false);
    }
  };

  const statusTone = (status: PlatformAccountingPeriodRow['status']) => {
    if (status === 'closed') return 'neutral' as const;
    if (status === 'soft_closed') return 'warning' as const;
    return 'success' as const;
  };

  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
          Closed Accounting Periods
        </h2>
        <p className="text-xs text-slate-500 dark:text-slate-400">
          Closed periods remain locked by default. Prefer correcting entries in the current open period. Exceptional reopening and explicit reclosure are restricted to the platform superuser only — no monetary auto-reopen thresholds exist.
        </p>
      </div>

      {error && <InlineAlert tone="error">{error}</InlineAlert>}

      {loading ? (
        <LoadingState message="Loading tenant accounting periods..." />
      ) : (
        <>
          <Panel
            title="Tenant Accounting Periods"
            description="Select a closed period for exceptional reopening with justification, or explicitly reclose an open period after reconciliation."
          >
            {periods.length === 0 ? (
              <EmptyState
                icon={<Lock className="h-5 w-5" />}
                title="No accounting periods recorded"
                description="Tenant fiscal periods will appear here once created."
              />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 text-slate-500 dark:border-white/[0.08] dark:text-slate-400">
                      <th className="py-2 pr-3 font-medium">Tenant</th>
                      <th className="py-2 pr-3 font-medium">Period</th>
                      <th className="py-2 pr-3 font-medium">Date Range</th>
                      <th className="py-2 pr-3 font-medium">Status</th>
                      <th className="py-2 pr-3 font-medium">Last Change</th>
                      <th className="py-2 text-right font-medium">Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {periods.map(p => (
                      <tr key={p.id} className="border-b border-slate-100 dark:border-white/[0.05]">
                        <td className="py-2 pr-3 font-medium">{p.companyName}</td>
                        <td className="py-2 pr-3">{p.periodName}</td>
                        <td className="py-2 pr-3 font-mono text-[11px] tabular-nums">
                          {p.startDate} – {p.endDate}
                        </td>
                        <td className="py-2 pr-3">
                          <StatusBadge tone={statusTone(p.status)}>
                            {p.status === 'soft_closed' ? 'Soft closed' : p.status === 'closed' ? 'Closed' : 'Open'}
                          </StatusBadge>
                        </td>
                        <td className="py-2 pr-3 text-slate-500">
                          {p.reopenedAt
                            ? `Reopened ${formatShortDate(p.reopenedAt)}`
                            : p.closedAt
                              ? `Closed ${formatShortDate(p.closedAt)}`
                              : '—'}
                        </td>
                        <td className="py-2 text-right">
                          {p.status === 'open' ? (
                            <Button
                              variant="secondary"
                              size="sm"
                              icon={<Lock className="h-3 w-3" />}
                              onClick={() => openActionModal(p, 'reclose')}
                            >
                              Explicit reclose
                            </Button>
                          ) : (
                            <Button
                              variant="secondary"
                              size="sm"
                              icon={<LockOpen className="h-3 w-3" />}
                              onClick={() => openActionModal(p, 'reopen')}
                            >
                              Exceptional reopen
                            </Button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Panel>

          <Panel
            title="Append-Only Reopen & Reclose Audit History"
            description="Complete before-and-after state snapshots and GL reconciliation totals captured on every exceptional period action."
          >
            {audit.length === 0 ? (
              <EmptyState
                icon={<History className="h-5 w-5" />}
                title="No reopen or reclose events"
                description="Exceptional period reopening and explicit reclosure records will appear here permanently."
              />
            ) : (
              <div className="space-y-2">
                {audit.map(row => (
                  <div
                    key={row.id}
                    className="rounded border border-slate-200 p-3 text-xs dark:border-white/[0.08]"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <StatusBadge tone={row.action === 'reopen' ? 'warning' : 'success'}>
                          {row.action === 'reopen' ? 'Reopened' : 'Reclosed'}
                        </StatusBadge>
                        <span className="font-semibold text-slate-900 dark:text-slate-100">
                          {row.companyName || `Company #${row.companyId}`} · {row.periodLabel}
                        </span>
                        <span className="font-mono text-[11px] text-slate-500">
                          Audit #{row.id}
                        </span>
                      </div>
                      <div className="text-[11px] text-slate-500">
                        {row.superuserUsername} (#{row.superuserUserId}) · {formatShortDate(row.createdAt)}
                      </div>
                    </div>
                    <p className="mt-1.5 text-slate-700 dark:text-slate-300">
                      <strong className="font-medium">Justification:</strong> {row.justification}
                    </p>
                    <div className="mt-2 flex flex-wrap items-center gap-3 text-[11px] text-slate-600 dark:text-slate-400">
                      <span>
                        State: <strong>{String(row.beforeState.status ?? '—')}</strong> →{' '}
                        <strong>{String(row.afterState.status ?? '—')}</strong>
                      </span>
                      <span className="font-mono tabular-nums">
                        Txns: {row.reconciliationSnapshot.transactionCount}
                      </span>
                      <span className="font-mono tabular-nums">
                        DR: {row.reconciliationSnapshot.totalDebits}
                      </span>
                      <span className="font-mono tabular-nums">
                        CR: {row.reconciliationSnapshot.totalCredits}
                      </span>
                      <StatusBadge tone={row.reconciliationSnapshot.isBalanced ? 'success' : 'danger'}>
                        <ShieldCheck className="mr-1 inline h-3 w-3" />
                        {row.reconciliationSnapshot.isBalanced ? 'Reconciled' : `Out of balance (${row.reconciliationSnapshot.difference})`}
                      </StatusBadge>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </Panel>
        </>
      )}

      {targetPeriod && modalAction && (
        <ModalShell
          open={Boolean(targetPeriod)}
          onClose={() => !submitting && setTargetPeriod(null)}
          size="md"
        >
          <form onSubmit={handleSubmit}>
            <ModalHeader
              title={
                modalAction === 'reopen'
                  ? `Exceptional reopen — ${targetPeriod.periodName}`
                  : `Explicit reclose — ${targetPeriod.periodName}`
              }
              subtitle={`${targetPeriod.companyName} · ${targetPeriod.startDate} to ${targetPeriod.endDate}`}
              tone={modalAction === 'reopen' ? 'amber' : 'emerald'}
              onClose={() => !submitting && setTargetPeriod(null)}
            />
            <ModalBody>
              <div className="space-y-3 text-xs">
                <InlineAlert tone="warning">
                  {modalAction === 'reopen'
                    ? 'Prefer posting a correcting entry in the current open period where accounting policy permits. Reopening preserves all historical transactions (any closing entry is reversed with a compensating entry) and writes an immutable audit snapshot.'
                    : 'Reclosing verifies posted debits equal credits, locks the period against further postings, and writes an immutable reconciliation audit snapshot.'}
                </InlineAlert>
                {formError && <InlineAlert tone="error">{formError}</InlineAlert>}
                <FormField
                  label="Written justification"
                  required
                  hint={`Minimum ${MIN_JUSTIFICATION} characters required`}
                >
                  <Textarea
                    rows={3}
                    required
                    minLength={MIN_JUSTIFICATION}
                    value={justification}
                    onChange={e => setJustification(e.target.value)}
                    placeholder={
                      modalAction === 'reopen'
                        ? 'Document the exceptional accounting reason and reference ticket/audit note...'
                        : 'Confirm adjustments and reconciliation completed prior to explicit reclosure...'
                    }
                  />
                </FormField>
                <label className="flex items-start gap-2 rounded border border-amber-300 bg-amber-50 p-2.5 dark:border-amber-500/30 dark:bg-amber-500/10">
                  <input
                    type="checkbox"
                    className="mt-0.5"
                    required
                    checked={confirmed}
                    onChange={e => setConfirmed(e.target.checked)}
                  />
                  <span className="font-medium text-amber-950 dark:text-amber-100">
                    I confirm as the platform superuser that I intend to{' '}
                    {modalAction === 'reopen' ? 'reopen' : 'reclose'} {targetPeriod.periodName} ({targetPeriod.startDate} – {targetPeriod.endDate}) for {targetPeriod.companyName}.
                  </span>
                </label>
              </div>
            </ModalBody>
            <ModalFooter
              right={
                <>
                  <Button
                    variant="secondary"
                    type="button"
                    disabled={submitting}
                    onClick={() => setTargetPeriod(null)}
                  >
                    Cancel
                  </Button>
                  <Button
                    variant={modalAction === 'reopen' ? 'danger' : 'primary'}
                    type="submit"
                    disabled={submitting || !confirmed || justification.trim().length < MIN_JUSTIFICATION}
                  >
                    {submitting
                      ? 'Processing...'
                      : modalAction === 'reopen'
                        ? 'Confirm & reopen period'
                        : 'Confirm & reclose period'}
                  </Button>
                </>
              }
            />
          </form>
        </ModalShell>
      )}
    </div>
  );
};
