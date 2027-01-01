import React, { useCallback, useEffect, useState } from 'react';
import { useAuth } from '../../context/AuthContext';
import { useAccounting } from '../../context/AccountingContext';
import { useEntitlements } from '../../context/EntitlementsContext';
import { appDialog } from '../../design-system';
import {
  Ban,
  CheckCircle2,
  ClipboardCheck,
  FileText,
  Lock,
  RefreshCw,
  Settings,
  ShieldCheck,
  Unlock,
  XCircle,
} from 'lucide-react';
import {
  Button,
  CompactStatusPill,
  CompactTransactionCard,
  CompactTxnMeta,
  FormField,
  ModalBody,
  ModalFooter,
  ModalHeader,
  ModalShell,
  formatCompactTxnDate,
  MobileRecordCard,
  PageHeader,
  Tabs,
} from '../common/ui';
import { useResponsiveHeader } from '../../hooks/useResponsiveHeader';
import { accountingApi } from '../../services/accountingApi';
import {
  ApprovalPolicy,
  ApprovalRequest,
  PeriodChecklist,
  financeControlsApi,
} from '../../services/financeControlsApi';
import { commercialApi } from '../../services/commercialApi';
import {
  OPEN_VIEW_TAB_EVENT,
  consumePendingViewTabTarget,
  type ViewTabTarget,
} from '../../services/recordNavigation';
import { parseWorkspaceLocation } from '../../routing/workspaceRoutes';
import { ExpenseClaimsPanel } from '../expenses/ExpenseClaimsPanel';
import { OperationalReportsPanel } from '../reports/OperationalReportsPanel';
import { ScheduledReportsPanel } from '../reports/ScheduledReportsPanel';
import { OperationalAlertsPanel } from '../alerts/OperationalAlertsPanel';

type TabKey = 'approvals' | 'periods' | 'reports' | 'schedules' | 'alerts' | 'expenses' | 'accountingControls';

const TABS: Array<{ key: TabKey; label: string; icon: React.ElementType }> = [
  { key: 'approvals', label: 'Approvals', icon: ShieldCheck },
  { key: 'periods', label: 'Period Close', icon: ClipboardCheck },
  { key: 'accountingControls', label: 'Accounting Controls', icon: ShieldCheck },
];

function errText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function StatusBadge({ status }: { status: string }) {
  const tone =
    status === 'approved' || status === 'complete' || status === 'reimbursed'
      ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300'
      : status === 'rejected' || status === 'cancelled' || status === 'voided'
      ? 'bg-rose-100 text-rose-700 dark:bg-rose-900/40 dark:text-rose-300'
      : status === 'submitted'
      ? 'bg-blue-100 text-blue-700 dark:bg-blue-900/40 dark:text-blue-300'
      : status === 'waived'
      ? 'bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300'
      : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300';
  return (
    <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-semibold ${tone}`}>
      {status}
    </span>
  );
}

function panelClass(): string {
  return 'rounded-xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900';
}

export const FinanceControlsView: React.FC = () => {
  const { width } = useResponsiveHeader();
  const isMobileLayout = width < 1200;
  const { hasPermission, user } = useAuth();
  const { openSettingsDestination, setCurrentView, triggerShortcutNotice } = useAccounting();
  const { periodCloseCapabilities, loaded: entitlementsLoaded } = useEntitlements();
  const canDecideApprovals = hasPermission('approvals:decide');
  // Maker-checker: the requester can never approve their own request, so the
  // queue must not offer Approve/Reject to them.
  const isOwnApprovalRequest = (request: ApprovalRequest) => request.requested_by === user?.id;
  const canClosePeriods = hasPermission('periods:close');
  const canReopenPeriods = hasPermission('periods:reopen');
  const canSoftClose = !entitlementsLoaded || periodCloseCapabilities.canMonthlySoftClose;
  const canControlledReopen = !entitlementsLoaded || periodCloseCapabilities.canControlledReopen;
  const canReadReports = hasPermission('reports:read');
  const canReadExpenses = hasPermission('expenses:read');
  const [activeTab, setActiveTab] = useState<TabKey>(() => {
    const pending = consumePendingViewTabTarget('finance-controls');
    const urlQuery = typeof window !== 'undefined' ? parseWorkspaceLocation(window.location)?.query : undefined;
    const reqTab = pending?.tab ?? urlQuery?.tab;
    if (
      reqTab === 'approvals' ||
      reqTab === 'periods' ||
      reqTab === 'reports' ||
      reqTab === 'schedules' ||
      reqTab === 'alerts' ||
      reqTab === 'expenses' ||
      reqTab === 'accountingControls'
    ) {
      return reqTab;
    }
    return 'approvals';
  });

  useEffect(() => {
    const onTab = (e: Event) => {
      const detail = (e as CustomEvent<ViewTabTarget>).detail;
      if (!detail || detail.view !== 'finance-controls') return;
      if (
        detail.tab === 'approvals' ||
        detail.tab === 'periods' ||
        detail.tab === 'reports' ||
        detail.tab === 'schedules' ||
        detail.tab === 'alerts' ||
        detail.tab === 'expenses' ||
        detail.tab === 'accountingControls'
      ) {
        setActiveTab(detail.tab);
      }
    };
    window.addEventListener(OPEN_VIEW_TAB_EVENT, onTab);
    return () => window.removeEventListener(OPEN_VIEW_TAB_EVENT, onTab);
  }, []);

  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const [policies, setPolicies] = useState<ApprovalPolicy[]>([]);
  const [approvals, setApprovals] = useState<ApprovalRequest[]>([]);
  const [approvalStatus, setApprovalStatus] = useState('pending');

  const [periods, setPeriods] = useState<
    Array<{ id: number; period_name: string; start_date: string; end_date: string; status: string }>
  >([]);
  const [selectedPeriodId, setSelectedPeriodId] = useState<number | null>(null);
  const [checklist, setChecklist] = useState<PeriodChecklist | null>(null);
  const [closingTargetPeriod, setClosingTargetPeriod] = useState<{ id: number; period_name: string; start_date: string; end_date: string; status: string } | null>(null);
  const [generateClosingEntry, setGenerateClosingEntry] = useState(true);
  const [closingNotes, setClosingNotes] = useState('');
  const [reopenTargetPeriod, setReopenTargetPeriod] = useState<{ id: number; period_name: string; start_date: string; end_date: string; status: string } | null>(null);
  const [reopenReason, setReopenReason] = useState('');

  const [controlEvents, setControlEvents] = useState<any[]>([]);

  // Redirect legacy deep-links to their single-owner screens while preserving permissions.
  useEffect(() => {
    if (activeTab === 'expenses' && canReadExpenses) {
      setCurrentView('expense-claims');
    } else if (activeTab === 'reports' && canReadReports) {
      setCurrentView('reports', { tab: 'operational' });
    } else if (activeTab === 'schedules' && canReadReports) {
      setCurrentView('reports', { tab: 'schedules' });
    } else if (activeTab === 'alerts' && canReadReports) {
      setCurrentView('notifications', { tab: 'alerts' });
    }
  }, [activeTab, canReadExpenses, canReadReports, setCurrentView]);

  const run = useCallback(async (fn: () => Promise<void>) => {
    setLoading(true);
    setError(null);
    setNotice(null);
    try {
      await fn();
    } catch (err) {
      setError(errText(err));
    } finally {
      setLoading(false);
    }
  }, []);

  const loadApprovals = useCallback(async () => {
    const [p, q] = await Promise.all([
      financeControlsApi.listPolicies(),
      financeControlsApi.listApprovals(approvalStatus),
    ]);
    setPolicies(p);
    setApprovals(q);
  }, [approvalStatus]);
  const [showDisabledPolicies, setShowDisabledPolicies] = useState(false);

  useEffect(() => {
    if (activeTab === 'approvals') void run(async () => loadApprovals());
  }, [activeTab, run, loadApprovals]);

  useEffect(() => {
    if (activeTab === 'periods') {
      void run(async () => {
        const list = await financeControlsApi.listPeriods();
        setPeriods(list);
        if (!selectedPeriodId && list.length > 0) setSelectedPeriodId(list[0].id);
      });
    }
  }, [activeTab, run]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (activeTab === 'periods' && selectedPeriodId) {
      void run(async () => {
        setChecklist(await financeControlsApi.getChecklist(selectedPeriodId));
      });
    }
  }, [activeTab, run, selectedPeriodId]);

  useEffect(() => {
    if (activeTab === 'accountingControls') {
      void run(async () => setControlEvents(await commercialApi.listAccountingControlEvents(100)));
    }
  }, [activeTab, run]);

  const decide = async (request: ApprovalRequest, action: 'approve' | 'reject') => {
    const note = await appDialog.prompt({
      title: action === 'reject' ? `Reject Request #${request.id}` : `Approve Request #${request.id}`,
      message:
        action === 'reject'
          ? 'Enter a rejection note explaining why this approval request is declined.'
          : 'Enter an optional approval note.',
      label: action === 'reject' ? 'Rejection note' : 'Approval note (optional)',
      required: action === 'reject',
      destructive: action === 'reject',
      confirmLabel: action === 'reject' ? 'Reject Request' : 'Approve Request',
      multiline: true,
    });
    if (note === null) return;
    if (action === 'reject' && !note.trim()) return;
    await run(async () => {
      if (action === 'approve') await financeControlsApi.approve(request.id, note);
      else await financeControlsApi.reject(request.id, note);
      await loadApprovals();
      setNotice(`Request #${request.id} ${action}d.`);
    });
  };

  const cancelApproval = async (request: ApprovalRequest) => {
    const ok = await appDialog.confirm({
      title: `Cancel Approval Request #${request.id}`,
      message: `Cancel approval request #${request.id}? The requested transaction will not proceed.`,
      confirmLabel: 'Cancel Request',
      destructive: true,
    });
    if (!ok) return;
    await run(async () => {
      await financeControlsApi.cancelApproval(request.id);
      await loadApprovals();
      setNotice(`Request #${request.id} cancelled.`);
    });
  };

  const renderApprovals = () => {
    const sortedPolicies = [...policies].sort(
      (a, b) => Number(Boolean(b.is_enabled)) - Number(Boolean(a.is_enabled))
    );
    const enabledPolicies = sortedPolicies.filter(p => p.is_enabled);
    const disabledPolicies = sortedPolicies.filter(p => !p.is_enabled);
    const visiblePolicies = showDisabledPolicies ? sortedPolicies : enabledPolicies;

    return (
    <div className="space-y-4">
      <div className={panelClass()}>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-bold text-slate-900 dark:text-white">Approval rules</h3>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Amounts above the limit need a second person&apos;s approval.{' '}
              <button
                type="button"
                onClick={() => openSettingsDestination('approvals_workflows')}
                className="font-medium text-brand-700 underline hover:text-brand-800 dark:text-brand-400"
              >
                Edit approval limits
              </button>
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {disabledPolicies.length > 0 && (
              <button
                type="button"
                onClick={() => setShowDisabledPolicies(v => !v)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-300 dark:hover:bg-slate-800"
              >
                {showDisabledPolicies
                  ? 'Hide disabled rules'
                  : `Show ${disabledPolicies.length} disabled`}
              </button>
            )}
            <button
              type="button"
              onClick={() => openSettingsDestination('approvals_workflows')}
              className="inline-flex items-center gap-1.5 rounded-lg bg-brand-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-brand-700"
            >
              <Settings size={13} />
              Add approval rule
            </button>
          </div>
        </div>
        {isMobileLayout ? (
          <div className="space-y-2">
            {visiblePolicies.length === 0 ? (
              <p className="py-3 text-xs text-slate-500">
                No active approval rules yet. Select &ldquo;Add approval rule&rdquo; to set a limit.
              </p>
            ) : (
              visiblePolicies.map(p => (
                <MobileRecordCard
                  key={p.id}
                  title={p.action_type.replace(/_/g, ' ')}
                  badge={<StatusBadge status={p.is_enabled ? 'approved' : 'disabled'} />}
                  amount={Number(p.threshold_amount).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                  amountLabel="Limit"
                />
              ))
            )}
          </div>
        ) : (
          <div className="surface overflow-hidden">
            <div className="overflow-x-auto">
              <table className="data-table data-table-compact">
                <thead>
                  <tr>
                    <th>Action</th>
                    <th>Limit</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {visiblePolicies.map(p => (
                    <tr key={p.id}>
                      <td className="font-medium capitalize text-slate-700 dark:text-slate-200">
                        {p.action_type.replace(/_/g, ' ')}
                      </td>
                      <td className="numeric-cell font-mono tabular-nums text-slate-700 dark:text-slate-200">
                        {Number(p.threshold_amount).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                      </td>
                      <td>
                        <StatusBadge status={p.is_enabled ? 'approved' : 'disabled'} />
                      </td>
                    </tr>
                  ))}
                  {visiblePolicies.length === 0 && (
                    <tr>
                      <td className="text-slate-500" colSpan={3}>
                        No active approval rules yet. Select &ldquo;Add approval rule&rdquo; to set a limit.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>

      <div className={panelClass()}>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-bold text-slate-900 dark:text-white">Approval queue</h3>
          <div className="flex flex-wrap items-center gap-2 w-full min-[600px]:w-auto">
            <select
              className="rounded border border-slate-300 bg-white px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-950 flex-1 min-[600px]:flex-initial"
              value={approvalStatus}
              onChange={e => setApprovalStatus(e.target.value)}
            >
              <option value="pending">Pending</option>
              <option value="approved">Approved</option>
              <option value="rejected">Rejected</option>
              <option value="cancelled">Cancelled</option>
            </select>
            <button
              className="inline-flex items-center gap-1 rounded border border-slate-300 px-2 py-1 text-xs dark:border-slate-700"
              onClick={() => void run(async () => loadApprovals())}
            >
              <RefreshCw size={13} /> Refresh
            </button>
          </div>
        </div>
        {isMobileLayout ? (
          <div className="compact-txn-list">
            {approvals.length === 0 ? (
              <p className="py-4 text-xs text-slate-500">No approval requests in this status.</p>
            ) : (
              approvals.map(r => (
                <CompactTransactionCard
                  key={r.id}
                  muted={r.status === 'cancelled'}
                  primaryId={`#${r.id}`}
                  badge={
                    <CompactStatusPill
                      tone={
                        r.status === 'approved'
                          ? 'paid'
                          : r.status === 'pending'
                          ? 'open'
                          : r.status === 'rejected'
                          ? 'danger'
                          : 'neutral'
                      }
                    >
                      {r.status}
                    </CompactStatusPill>
                  }
                  amount={Number(r.amount).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                  amountTone={
                    r.status === 'approved' || r.status === 'cancelled'
                      ? 'paid'
                      : r.status === 'pending'
                      ? 'open'
                      : r.status === 'rejected'
                      ? 'danger'
                      : 'neutral'
                  }
                  subtitle={r.requested_by_name || r.requested_by}
                  meta={
                    <CompactTxnMeta
                      items={[formatCompactTxnDate(r.business_date), r.action_type.replace(/_/g, ' ')]}
                    />
                  }
                  actions={
                    r.status === 'pending' ? (
                      <div className="flex flex-wrap gap-2">
                        {isOwnApprovalRequest(r) ? (
                          <span className="text-xs text-slate-500 dark:text-slate-400">
                            Requested by you — awaiting another approver
                          </span>
                        ) : (
                          canDecideApprovals && (
                            <>
                              <button
                                className="inline-flex items-center gap-1 rounded bg-brand-600 px-2 py-1 text-xs font-semibold text-white"
                                onClick={() => void decide(r, 'approve')}
                              >
                                <CheckCircle2 size={12} /> Approve
                              </button>
                              <button
                                className="inline-flex items-center gap-1 rounded bg-rose-600 px-2 py-1 text-xs font-semibold text-white"
                                onClick={() => void decide(r, 'reject')}
                              >
                                <XCircle size={12} /> Reject
                              </button>
                            </>
                          )
                        )}
                        {isOwnApprovalRequest(r) && (
                          <button
                            className="inline-flex items-center gap-1 rounded border border-slate-300 px-2 py-1 text-xs font-semibold text-slate-700 dark:border-slate-700 dark:text-slate-200"
                            onClick={() => void cancelApproval(r)}
                            title="Cancel this approval request"
                          >
                            <Ban size={12} /> Cancel
                          </button>
                        )}
                      </div>
                    ) : undefined
                  }
                />
              ))
            )}
          </div>
        ) : (
          <div className="surface overflow-hidden">
            <div className="overflow-x-auto">
              <table className="data-table data-table-compact">
                <thead>
                  <tr>
                    <th>#</th>
                    <th>Action</th>
                    <th className="text-right">Amount</th>
                    <th>Requested by</th>
                    <th>Status</th>
                    <th>Date</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {approvals.map(r => (
                    <tr key={r.id}>
                      <td className="font-mono tabular-nums">{r.id}</td>
                      <td className="capitalize">{r.action_type.replace(/_/g, ' ')}</td>
                      <td className="text-right font-mono tabular-nums font-semibold">
                        {Number(r.amount).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                      </td>
                      <td>{r.requested_by_name || r.requested_by}</td>
                      <td><StatusBadge status={r.status} /></td>
                      <td className="font-mono tabular-nums">{r.business_date}</td>
                      <td className="text-right">
                        {r.status === 'pending' && (
                          <div className="flex justify-end gap-1">
                            {isOwnApprovalRequest(r) ? (
                              <span className="text-xs text-slate-500 dark:text-slate-400">
                                Requested by you — awaiting another approver
                              </span>
                            ) : (
                              canDecideApprovals && (
                                <>
                                  <button
                                    className="inline-flex items-center gap-1 rounded bg-brand-600 px-2 py-1 text-xs font-semibold text-white"
                                    onClick={() => void decide(r, 'approve')}
                                  >
                                    <CheckCircle2 size={12} /> Approve
                                  </button>
                                  <button
                                    className="inline-flex items-center gap-1 rounded bg-rose-600 px-2 py-1 text-xs font-semibold text-white"
                                    onClick={() => void decide(r, 'reject')}
                                  >
                                    <XCircle size={12} /> Reject
                                  </button>
                                </>
                              )
                            )}
                            {isOwnApprovalRequest(r) && (
                              <button
                                className="inline-flex items-center gap-1 rounded border border-slate-300 px-2 py-1 text-xs font-semibold text-slate-700 dark:border-slate-700 dark:text-slate-200"
                                onClick={() => void cancelApproval(r)}
                                title="Cancel this approval request"
                              >
                                <Ban size={12} /> Cancel
                              </button>
                            )}
                          </div>
                        )}
                      </td>
                    </tr>
                  ))}
                  {approvals.length === 0 && (
                    <tr>
                      <td className="text-slate-500" colSpan={7}>No approval requests in this status.</td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    </div>
    );
  };

  const renderPeriods = () => (
    <div className="space-y-4">
      <div className={panelClass()}>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-bold text-slate-900 dark:text-white">Period close checklist</h3>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Automatic tasks are derived from ledger evidence; manual tasks require sign-off.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 w-full min-[600px]:w-auto">
            <select
              className="rounded border border-slate-300 bg-white px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-950 flex-1 min-[600px]:flex-initial"
              value={selectedPeriodId ?? ''}
              onChange={e => setSelectedPeriodId(Number(e.target.value))}
            >
              <option value="">Select period</option>
              {periods.map(p => (
                <option key={p.id} value={p.id}>
                  {p.period_name} ({p.start_date} → {p.end_date})
                </option>
              ))}
            </select>
            <button
              className="inline-flex items-center gap-1 rounded border border-slate-300 px-2 py-1 text-xs dark:border-slate-700"
              disabled={!selectedPeriodId}
              onClick={() => {
                if (!selectedPeriodId) return;
                void run(async () => setChecklist(await financeControlsApi.getChecklist(selectedPeriodId)));
              }}
            >
              <RefreshCw size={13} /> Refresh
            </button>
          </div>
        </div>
        {checklist ? (
          <div className="space-y-3">
            {checklist.historicalReadOnly && (
              <div className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-700/60 dark:bg-amber-950/40 dark:text-amber-200">
                <strong>Historical Read-Only Mode:</strong> This checklist was saved before your subscription downgrade
                {checklist.downgradedAt ? ` on ${checklist.downgradedAt.slice(0, 10)}` : ''}. Pre-downgrade records remain viewable for audit purposes, but editing or completing tasks requires upgrading your plan.
              </div>
            )}
            <div className="flex flex-wrap items-center gap-3 text-xs">
              <StatusBadge status={checklist.period.status} />
              <span className={checklist.allRequiredComplete ? 'text-emerald-700' : 'text-amber-700'}>
                {checklist.allRequiredComplete ? 'All required tasks complete' : 'Required tasks incomplete'}
              </span>
              <span className="inline-flex items-center gap-2 text-slate-600 dark:text-slate-300">
                Close gate:
                <StatusBadge status={checklist.enforced ? 'complete' : 'waived'} />
                <span>{checklist.enforced ? 'Checklist enforced before close' : 'Checklist advisory only'}</span>
              </span>
              <button
                type="button"
                onClick={() => openSettingsDestination('financial_years')}
                className="inline-flex items-center gap-1 rounded border border-slate-300 px-2 py-0.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
              >
                <Settings size={11} />
                Configure period rules
              </button>
              {(() => {
                const selectedPeriod = periods.find(p => p.id === selectedPeriodId) ?? null;
                if (!selectedPeriod) return null;
                return (
                  <div className="ml-auto flex flex-wrap items-center gap-2">
                    {selectedPeriod.status === 'open' && canClosePeriods && canSoftClose && (
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => {
                          void run(async () => {
                            await accountingApi.softClosePeriod(selectedPeriod.id);
                            const [list, nextChecklist] = await Promise.all([
                              financeControlsApi.listPeriods(),
                              financeControlsApi.getChecklist(selectedPeriod.id),
                            ]);
                            setPeriods(list);
                            setChecklist(nextChecklist);
                            setNotice(`Soft-closed "${selectedPeriod.period_name}" (adjusting entries only).`);
                          });
                        }}
                      >
                        Soft-Close
                      </Button>
                    )}
                    {selectedPeriod.status !== 'closed' && canClosePeriods && (
                      <Button
                        variant="danger"
                        size="sm"
                        icon={<Lock className="h-3.5 w-3.5" />}
                        onClick={() => {
                          setGenerateClosingEntry(true);
                          setClosingNotes('');
                          setClosingTargetPeriod(selectedPeriod);
                        }}
                      >
                        Close &amp; Lock Period
                      </Button>
                    )}
                    {(selectedPeriod.status === 'closed' || selectedPeriod.status === 'soft_closed') &&
                      canReopenPeriods &&
                      canControlledReopen && (
                        <Button
                          variant="secondary"
                          size="sm"
                          icon={<Unlock className="h-3.5 w-3.5" />}
                          onClick={() => {
                            setReopenReason('');
                            setReopenTargetPeriod(selectedPeriod);
                          }}
                        >
                          Reopen Period
                        </Button>
                      )}
                  </div>
                );
              })()}
            </div>
            <div className="divide-y divide-slate-100 dark:divide-slate-800">
              {checklist.tasks.map(task => (
                <div key={task.task_key} className="flex flex-wrap items-start justify-between gap-3 py-3">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-semibold text-slate-800 dark:text-slate-100">{task.label}</span>
                      <StatusBadge status={task.status} />
                      {task.is_required && <span className="text-xs font-bold uppercase text-rose-500">Required</span>}
                      {task.is_manual && <span className="text-xs font-bold uppercase text-slate-500">Manual</span>}
                    </div>
                    {Object.keys(task.evidence_json || {}).length > 0 && (
                      <pre className="mt-1 max-w-full overflow-x-auto text-xs text-slate-500 dark:text-slate-400">
                        {JSON.stringify(task.evidence_json)}
                      </pre>
                    )}
                    {task.notes && <p className="mt-1 text-xs text-slate-500">{task.notes}</p>}
                  </div>
                  {!checklist.historicalReadOnly && task.is_manual && task.status === 'pending' && selectedPeriodId && canClosePeriods && (
                    <button
                      className="rounded bg-slate-900 px-3 py-1 text-xs font-semibold text-white dark:bg-slate-100 dark:text-slate-900"
                      onClick={() => {
                        void (async () => {
                          const notes = await appDialog.prompt({
                            title: `Complete Task — ${task.task_key}`,
                            message: 'Provide a completion note for the period-close audit record.',
                            label: 'Completion note',
                            required: true,
                            multiline: true,
                          });
                          if (!notes?.trim()) return;
                          await run(async () => {
                            const updated = await financeControlsApi.completeTask(selectedPeriodId, task.task_key, notes);
                            setChecklist({
                              ...checklist,
                              tasks: checklist.tasks.map(t => (t.task_key === updated.task_key ? updated : t)),
                            });
                            setNotice(`Task ${task.task_key} completed.`);
                          });
                        })();
                      }}
                    >
                      Complete
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>
        ) : (
          <p className="text-xs text-slate-500">Select a fiscal period to view its close checklist.</p>
        )}
      </div>
    </div>
  );

  const renderAccountingControls = () => (
    <div className={panelClass()}>
      <div className="mb-3 flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">Accounting Control Events</h3>
        <button className="btn-secondary px-2 py-1 text-xs" onClick={() => void run(async () => setControlEvents(await commercialApi.listAccountingControlEvents(100)))}>
          <RefreshCw size={12} className="inline mr-1" />Refresh
        </button>
      </div>
      {isMobileLayout ? (
        <div className="space-y-2 max-h-[460px] overflow-y-auto">
          {controlEvents.length === 0 ? (
            <div className="py-4 text-center text-xs text-slate-500">No control events.</div>
          ) : (
            controlEvents.map((e: any) => (
              <MobileRecordCard
                key={e.id}
                title={e.event_type || e.eventType}
                subtitle={`${String(e.created_at || e.createdAt || '').slice(0, 19).replace('T', ' ')} · ${e.actor_username || e.actorUsername || '-'}`}
                fields={[
                  { label: 'Entity', value: `${e.entity_type || e.entityType} #${e.entity_id || e.entityId || '-'}`, mono: true },
                  ...(e.note || e.reason ? [{ label: 'Note', value: e.note || e.reason, fullWidth: true }] : []),
                ]}
              />
            ))
          )}
        </div>
      ) : (
        <div className="surface overflow-hidden">
          <div className="overflow-auto max-h-[420px]">
            <table className="data-table data-table-compact">
              <thead className="sticky top-0 z-10">
                <tr>
                  <th>Time</th>
                  <th>Type</th>
                  <th>Entity</th>
                  <th>Actor</th>
                  <th>Note</th>
                </tr>
              </thead>
              <tbody>
                {controlEvents.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-4 text-center text-slate-500">No control events.</td>
                  </tr>
                ) : (
                  controlEvents.map((e: any) => (
                    <tr key={e.id}>
                      <td className="font-mono text-xs whitespace-nowrap">{String(e.created_at || e.createdAt || '').slice(0, 19).replace('T', ' ')}</td>
                      <td>{e.event_type || e.eventType}</td>
                      <td className="font-mono">{e.entity_type || e.entityType} #{e.entity_id || e.entityId || '-'}</td>
                      <td>{e.actor_username || e.actorUsername || '-'}</td>
                      <td className="text-slate-500">{e.note || e.reason || '-'}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );

  return (
    <div className="h-full overflow-y-auto p-4">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <PageHeader
          title="Approvals & Close"
          subtitle="Maker-checker approvals, period close evidence, and accounting control events."
          icon={<FileText className="h-5 w-5" />}
        />
        <div className="flex items-center gap-2">
          {loading && <RefreshCw className="animate-spin text-slate-500" size={16} />}
          <span className="text-xs text-slate-500">Company-scoped · server-enforced</span>
          <button
            type="button"
            onClick={() => openSettingsDestination('approvals_workflows')}
            className="btn btn-secondary btn-sm whitespace-nowrap shrink-0"
          >
            <Settings className="h-3.5 w-3.5" />
            Configure in Master Settings Centre
          </button>
        </div>
      </div>

      <div className="mb-4">
        <Tabs
          tabs={TABS.map(t => ({ id: t.key, label: t.label, icon: t.icon ? React.createElement(t.icon, { size: 14 }) : undefined }))}
          value={activeTab}
          onChange={setActiveTab}
        />
      </div>

      {error && (
        <div className="mb-3 rounded border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-300">
          {error}
        </div>
      )}
      {notice && (
        <div className="mb-3 rounded border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-700 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-300">
          {notice}
        </div>
      )}

      {activeTab === 'approvals' && renderApprovals()}
      {activeTab === 'periods' && renderPeriods()}
      {activeTab === 'reports' && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-600 dark:border-slate-800 dark:bg-slate-900/70 dark:text-slate-300">
            <span>Operational Reports now live under Analytics → Reports.</span>
            <button type="button" className="font-semibold text-brand-700 hover:underline dark:text-brand-300" onClick={() => setCurrentView('reports')}>
              Open Analytics → Reports
            </button>
          </div>
          {canReadReports ? <OperationalReportsPanel excludeKeys={['spoilage']} /> : <p className="text-xs text-slate-500">You need reports:read permission to view operational reports.</p>}
        </div>
      )}
      {activeTab === 'schedules' && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-600 dark:border-slate-800 dark:bg-slate-900/70 dark:text-slate-300">
            <span>Scheduled Reports now live under Analytics → Reports.</span>
            <button type="button" className="font-semibold text-brand-700 hover:underline dark:text-brand-300" onClick={() => setCurrentView('reports')}>
              Open Analytics → Reports
            </button>
          </div>
          {canReadReports ? <ScheduledReportsPanel /> : <p className="text-xs text-slate-500">You need reports:read permission to view scheduled reports.</p>}
        </div>
      )}
      {activeTab === 'alerts' && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-600 dark:border-slate-800 dark:bg-slate-900/70 dark:text-slate-300">
            <span>Operational Alerts now live under Communications → Alerts.</span>
            <button type="button" className="font-semibold text-brand-700 hover:underline dark:text-brand-300" onClick={() => setCurrentView('notifications', { tab: 'alerts' })}>
              Open Communications → Alerts
            </button>
          </div>
          {canReadReports ? <OperationalAlertsPanel /> : <p className="text-xs text-slate-500">You need reports:read permission to view operational alerts.</p>}
        </div>
      )}
      {activeTab === 'expenses' && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-600 dark:border-slate-800 dark:bg-slate-900/70 dark:text-slate-300">
            <span>Expense Claims now have their own screen under Procurement.</span>
            <button type="button" className="font-semibold text-brand-700 hover:underline dark:text-brand-300" onClick={() => setCurrentView('expense-claims')}>
              Open Expense Claims
            </button>
          </div>
          <ExpenseClaimsPanel />
        </div>
      )}
      {activeTab === 'accountingControls' && renderAccountingControls()}

      <ModalShell open={Boolean(closingTargetPeriod)} onClose={() => setClosingTargetPeriod(null)} size="md">
        <ModalHeader
          title={`Close Fiscal Period — ${closingTargetPeriod?.period_name ?? ''}`}
          icon={<Lock className="h-4 w-4" />}
          tone="rose"
          onClose={() => setClosingTargetPeriod(null)}
        />
        {closingTargetPeriod && (
          <form
            onSubmit={e => {
              e.preventDefault();
              void run(async () => {
                const res = await accountingApi.closePeriod(closingTargetPeriod.id, {
                  generateClosingEntry,
                  notes: closingNotes.trim() || undefined,
                });
                const [list, nextChecklist] = await Promise.all([
                  financeControlsApi.listPeriods(),
                  financeControlsApi.getChecklist(closingTargetPeriod.id),
                ]);
                setPeriods(list);
                setChecklist(nextChecklist);
                const msg = res.closingTransactionId
                  ? `Closed "${closingTargetPeriod.period_name}" & posted closing entry.`
                  : `Closed "${closingTargetPeriod.period_name}".`;
                setNotice(msg);
                triggerShortcutNotice(msg);
                setClosingTargetPeriod(null);
                setClosingNotes('');
              });
            }}
            className="flex min-h-0 flex-1 flex-col"
          >
            <ModalBody className="space-y-4 text-xs">
              <p className="text-slate-600 dark:text-slate-300">
                Closing permanently blocks all new journal entries and reversals dated between{' '}
                <strong className="font-mono">{closingTargetPeriod.start_date}</strong> and{' '}
                <strong className="font-mono">{closingTargetPeriod.end_date}</strong>.
              </p>
              <label className="flex cursor-pointer items-start gap-2 text-slate-700 dark:text-slate-300">
                <input
                  type="checkbox"
                  checked={generateClosingEntry}
                  onChange={e => setGenerateClosingEntry(e.target.checked)}
                  className="mt-0.5 rounded border-slate-300"
                />
                <span>
                  <strong>Generate Year-End Closing Journal Entry</strong> — transfer net Income/Expense balances in this period to Retained Earnings (3200).
                </span>
              </label>
              <FormField label="Closing Notes (Optional)">
                <input
                  type="text"
                  value={closingNotes}
                  onChange={e => setClosingNotes(e.target.value)}
                  placeholder="Sign-off note..."
                  className="app-input"
                />
              </FormField>
            </ModalBody>
            <ModalFooter
              right={
                <>
                  <Button variant="secondary" onClick={() => setClosingTargetPeriod(null)}>
                    Cancel
                  </Button>
                  <Button type="submit" variant="danger" disabled={loading}>
                    Close &amp; Lock Period
                  </Button>
                </>
              }
            />
          </form>
        )}
      </ModalShell>

      <ModalShell open={Boolean(reopenTargetPeriod)} onClose={() => setReopenTargetPeriod(null)} size="md">
        <ModalHeader
          title={`Reopen Fiscal Period — ${reopenTargetPeriod?.period_name ?? ''}`}
          icon={<Unlock className="h-4 w-4" />}
          tone="amber"
          onClose={() => setReopenTargetPeriod(null)}
        />
        {reopenTargetPeriod && (
          <form
            onSubmit={e => {
              e.preventDefault();
              const trimmed = reopenReason.trim();
              if (trimmed.length < 10) {
                setError('Please provide a meaningful reopening reason of at least 10 characters.');
                return;
              }
              void run(async () => {
                const res = await accountingApi.reopenPeriod(reopenTargetPeriod.id, trimmed);
                const [list, nextChecklist] = await Promise.all([
                  financeControlsApi.listPeriods(),
                  financeControlsApi.getChecklist(reopenTargetPeriod.id),
                ]);
                setPeriods(list);
                setChecklist(nextChecklist);
                const msg = res.approvalRequired
                  ? `Reopening request submitted for maker-checker approval ("${reopenTargetPeriod.period_name}").`
                  : `Reopened "${reopenTargetPeriod.period_name}".`;
                setNotice(msg);
                triggerShortcutNotice(msg, res.approvalRequired ? 'info' : 'success');
                setReopenTargetPeriod(null);
                setReopenReason('');
              });
            }}
            className="flex min-h-0 flex-1 flex-col"
          >
            <ModalBody className="space-y-4">
              <p className="text-xs text-slate-600 dark:text-slate-300">
                Original close records and notes are preserved permanently in the audit trail. This reopening event will record your account, timestamp, previous state, and reason.
              </p>
              <FormField label="Mandatory Audit Reason (min. 10 characters)" required>
                <input
                  type="text"
                  value={reopenReason}
                  onChange={e => setReopenReason(e.target.value)}
                  placeholder="Explain why this locked period is being reopened..."
                  className="app-input"
                  minLength={10}
                  required
                />
              </FormField>
            </ModalBody>
            <ModalFooter
              right={
                <>
                  <Button variant="secondary" onClick={() => setReopenTargetPeriod(null)}>
                    Cancel
                  </Button>
                  <Button type="submit" variant="secondary" disabled={loading}>
                    Reopen Period
                  </Button>
                </>
              }
            />
          </form>
        )}
      </ModalShell>
    </div>
  );
};