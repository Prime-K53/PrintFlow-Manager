import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Banknote, Plus, Receipt, RefreshCw, Search } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { useAccounting } from '../../context/AccountingContext';
import { appDialog } from '../../design-system';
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
} from '../common/ui';
import {
  FinancialAccountSelector,
  classifyFinancialAccountCategory,
} from '../common/FinancialAccountSelector';
import { ExpenseDetailsWorkspace } from '../documents/ExpenseDetailsWorkspace';
import { useResponsiveHeader } from '../../hooks/useResponsiveHeader';
import { ApiBankAccount, commercialApi } from '../../services/commercialApi';
import { accountingApi, ApiAccount } from '../../services/accountingApi';
import { formatCurrency } from '../../utils/currency';

function errText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function panelClass(): string {
  return 'rounded-xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900';
}

function ClaimStatusBadge({ status }: { status: string }) {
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

export const ExpenseClaimsPanel: React.FC = () => {
  const { width } = useResponsiveHeader();
  const isMobileLayout = width < 1200;
  const { hasPermission, user } = useAuth();
  const { companyProfile } = useAccounting();
  const currency = companyProfile.currency || 'MWK';
  const canWriteExpenses = hasPermission('expenses:write');
  const canReimburseExpenses = hasPermission('expenses:reimburse');

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [expenseClaims, setExpenseClaims] = useState<any[]>([]);
  const [expenseSearch, setExpenseSearch] = useState('');
  const [expenseStatusFilter, setExpenseStatusFilter] = useState<string>('all');
  const [expenseAccounts, setExpenseAccounts] = useState<ApiAccount[]>([]);
  const [bankAccounts, setBankAccounts] = useState<ApiBankAccount[]>([]);
  const [isNewClaimOpen, setIsNewClaimOpen] = useState(false);
  const [newClaimantName, setNewClaimantName] = useState('');
  const [newClaimDate, setNewClaimDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [newClaimCategory, setNewClaimCategory] = useState('general');
  const [newClaimAccountId, setNewClaimAccountId] = useState('');
  const [newClaimAmount, setNewClaimAmount] = useState('');
  const [newClaimDescription, setNewClaimDescription] = useState('');
  const [newClaimNotes, setNewClaimNotes] = useState('');
  const [reimburseTarget, setReimburseTarget] = useState<any | null>(null);
  const [reimburseBankGlId, setReimburseBankGlId] = useState('');
  const [reimburseExpenseAcctId, setReimburseExpenseAcctId] = useState('');
  const [reimburseDate, setReimburseDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [reimburseMethod, setReimburseMethod] = useState('bank_transfer');
  const [reimburseRef, setReimburseRef] = useState('');
  const [expenseOpenId, setExpenseOpenId] = useState<number | null>(null);
  const [expenseWorkspace, setExpenseWorkspace] = useState<any | null>(null);
  const [expenseWorkspaceLoading, setExpenseWorkspaceLoading] = useState(false);
  const [expenseWorkspaceError, setExpenseWorkspaceError] = useState<string | null>(null);
  const expenseClickGuardRef = useRef<{ id: number; at: number } | null>(null);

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

  const openExpenseWorkspace = useCallback(async (claimId: number, force = false) => {
    const now = Date.now();
    if (
      !force &&
      expenseClickGuardRef.current &&
      expenseClickGuardRef.current.id === claimId &&
      now - expenseClickGuardRef.current.at < 450
    ) {
      return;
    }
    expenseClickGuardRef.current = { id: claimId, at: now };
    setExpenseOpenId(claimId);
    setExpenseWorkspaceLoading(true);
    setExpenseWorkspaceError(null);
    try {
      const ws = await commercialApi.getExpenseClaimWorkspace(claimId);
      setExpenseWorkspace(ws);
    } catch (err) {
      setExpenseWorkspaceError(errText(err));
    } finally {
      setExpenseWorkspaceLoading(false);
    }
  }, []);

  const loadExpenseClaimsData = useCallback(async () => {
    const [claims, accts, banks] = await Promise.all([
      commercialApi.listExpenseClaims(),
      accountingApi.listAccounts(true).catch(() => [] as ApiAccount[]),
      commercialApi.listBankAccounts().catch(() => [] as ApiBankAccount[]),
    ]);
    setExpenseClaims(claims);
    const expOnly = accts.filter(a => ['Expense', 'CostOfGoodsSold', 'OtherExpense'].includes(a.account_type));
    setExpenseAccounts(expOnly);
    setBankAccounts(banks);
    if (expOnly.length > 0) {
      setNewClaimAccountId(prev => prev || String(expOnly[0].id));
    }
  }, []);

  useEffect(() => {
    void run(async () => loadExpenseClaimsData());
  }, [run, loadExpenseClaimsData]);

  const openNewClaimModal = () => {
    setNewClaimantName(user?.username || '');
    setNewClaimDate(new Date().toISOString().slice(0, 10));
    setNewClaimCategory('general');
    setNewClaimAmount('');
    setNewClaimDescription('');
    setNewClaimNotes('');
    if (!newClaimAccountId && expenseAccounts.length > 0) {
      setNewClaimAccountId(String(expenseAccounts[0].id));
    }
    setIsNewClaimOpen(true);
  };

  const openReimburseModal = (claim: any) => {
    setReimburseTarget(claim);
    setReimburseDate(new Date().toISOString().slice(0, 10));
    setReimburseMethod('bank_transfer');
    setReimburseRef(claim.claimNumber || claim.claim_number || '');
    setReimburseExpenseAcctId(
      claim.expenseAccountId
        ? String(claim.expenseAccountId)
        : expenseAccounts[0]
          ? String(expenseAccounts[0].id)
          : ''
    );
    setReimburseBankGlId('');
  };

  const feedback = (
    <>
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
    </>
  );

  if (expenseOpenId != null) {
    return (
      <>
        {feedback}
        <ExpenseDetailsWorkspace
          workspace={expenseWorkspace}
          loading={expenseWorkspaceLoading}
          error={expenseWorkspaceError}
          onBack={() => {
            setExpenseOpenId(null);
            setExpenseWorkspace(null);
            setExpenseWorkspaceError(null);
          }}
          onRefresh={() => void openExpenseWorkspace(expenseOpenId, true)}
          onSubmit={(id) =>
            void run(async () => {
              await commercialApi.submitExpenseClaim(id);
              setExpenseClaims(await commercialApi.listExpenseClaims());
              await openExpenseWorkspace(id, true);
              setNotice('Claim submitted for approval');
            })
          }
          onApprove={(id) =>
            void run(async () => {
              const fallbackAcct = expenseWorkspace?.expense?.expenseAccountId ?? (expenseAccounts[0]?.id || undefined);
              await commercialApi.approveExpenseClaim(id, fallbackAcct ? { expenseAccountId: Number(fallbackAcct) } : {});
              setExpenseClaims(await commercialApi.listExpenseClaims());
              await openExpenseWorkspace(id, true);
              setNotice('Claim approved');
            })
          }
          onReject={(id) =>
            void run(async () => {
              const reason = await appDialog.prompt({
                title: `Reject Claim ${expenseWorkspace?.expense?.claimNumber || id}`,
                message: 'Provide a reason for rejecting this expense claim.',
                label: 'Rejection reason',
                defaultValue: 'Rejected',
                required: true,
                destructive: true,
              });
              if (!reason) return;
              await commercialApi.rejectExpenseClaim(id, reason);
              setExpenseClaims(await commercialApi.listExpenseClaims());
              await openExpenseWorkspace(id, true);
              setNotice('Claim rejected');
            })
          }
          onReimburse={() => {
            if (expenseWorkspace?.expense) {
              openReimburseModal(expenseWorkspace.expense);
            }
          }}
        />
        <ModalShell
          open={Boolean(reimburseTarget)}
          onClose={() => setReimburseTarget(null)}
          size="md"
          titleId="reimburse-claim-title"
        >
          <ModalHeader
            titleId="reimburse-claim-title"
            title={`Reimburse ${reimburseTarget?.claimNumber || reimburseTarget?.claim_number || 'Expense Claim'}`}
            subtitle={
              reimburseTarget
                ? `${reimburseTarget.claimantName || reimburseTarget.claimant_name || 'Employee'} · ${formatCurrency(Number(reimburseTarget.amount ?? 0), reimburseTarget.currencyCode || currency)}`
                : undefined
            }
            icon={<Banknote className="h-4 w-4" />}
            tone="emerald"
            onClose={() => setReimburseTarget(null)}
          />
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!reimburseTarget || !reimburseBankGlId || !reimburseExpenseAcctId) return;
              const claimId = Number(reimburseTarget.id);
              void run(async () => {
                await commercialApi.reimburseExpenseClaim(claimId, {
                  bankAccountId: Number(reimburseBankGlId),
                  expenseAccountId: Number(reimburseExpenseAcctId),
                  paymentDate: reimburseDate,
                  method: reimburseMethod,
                  reference: reimburseRef.trim() || undefined,
                  idempotencyKey: `reimburse-${claimId}-${Date.now()}`,
                });
                setReimburseTarget(null);
                setExpenseClaims(await commercialApi.listExpenseClaims());
                if (expenseOpenId === claimId) {
                  await openExpenseWorkspace(claimId, true);
                }
                setNotice('Expense claim reimbursed and synced to General Ledger & Check Register.');
              });
            }}
            className="flex min-h-0 flex-1 flex-col"
          >
            <ModalBody className="space-y-4">
              <FormField label="Payment Method" required>
                <FinancialAccountSelector
                  accounts={bankAccounts}
                  value={reimburseBankGlId}
                  onChange={val => {
                    setReimburseBankGlId(val);
                    const acct = bankAccounts.find(b => String(b.glAccountId) === val);
                    const cat = acct
                      ? classifyFinancialAccountCategory({
                          code: acct.accountCode,
                          name: acct.accountName,
                          accountType: acct.accountType,
                          detailType: acct.detailType,
                          bankKind: acct.bankKind,
                          accountCategory: acct.accountCategory,
                        })
                      : null;
                    if (cat === 'cash' || cat === 'undeposited') setReimburseMethod('cash');
                    else if (cat === 'mobile_money') setReimburseMethod('mobile_money');
                    else setReimburseMethod('bank_transfer');
                  }}
                  includeCreditCard
                  className="app-input"
                  ariaLabel="Payment Method"
                  required
                />
              </FormField>
              <FormField label="Debit Expense Account (GL)" required>
                <select
                  value={reimburseExpenseAcctId}
                  onChange={e => setReimburseExpenseAcctId(e.target.value)}
                  className="app-input"
                  required
                >
                  {expenseAccounts.map(a => (
                    <option key={a.id} value={a.id}>
                      {a.code} · {a.name}
                    </option>
                  ))}
                </select>
              </FormField>
              <div className="grid grid-cols-1 gap-3 min-[600px]:grid-cols-2">
                <FormField label="Payment Date" required>
                  <input
                    type="date"
                    value={reimburseDate}
                    onChange={e => setReimburseDate(e.target.value)}
                    className="app-input font-mono"
                    required
                  />
                </FormField>
                <FormField label="Payment Reference">
                  <input
                    type="text"
                    value={reimburseRef}
                    onChange={e => setReimburseRef(e.target.value)}
                    className="app-input font-mono"
                    placeholder="Voucher / transfer reference"
                  />
                </FormField>
              </div>
            </ModalBody>
            <ModalFooter
              onCancel={() => setReimburseTarget(null)}
              submitLabel="Post Reimbursement"
              disabled={loading || !reimburseBankGlId || !reimburseExpenseAcctId}
              busy={loading}
              tone="emerald"
            />
          </form>
        </ModalShell>
      </>
    );
  }

  const q = expenseSearch.trim().toLowerCase();
  const filteredClaims = expenseClaims.filter((c: any) => {
    if (expenseStatusFilter !== 'all' && c.status !== expenseStatusFilter) return false;
    if (!q) return true;
    const num = String(c.claimNumber || c.claim_number || c.id || '').toLowerCase();
    const claimant = String(c.claimantName || c.claimant_name || '').toLowerCase();
    const cat = String(c.category || '').toLowerCase();
    const desc = String(c.description || '').toLowerCase();
    const acct = String(c.expenseAccountName || '').toLowerCase();
    return num.includes(q) || claimant.includes(q) || cat.includes(q) || desc.includes(q) || acct.includes(q);
  });

  const pendingTotal = expenseClaims
    .filter((c: any) => c.status === 'submitted' || c.status === 'approved')
    .reduce((s: number, c: any) => s + Number(c.amount ?? c.total_amount ?? 0), 0);
  const reimbursedTotal = expenseClaims
    .filter((c: any) => c.status === 'reimbursed')
    .reduce((s: number, c: any) => s + Number(c.amount ?? c.total_amount ?? 0), 0);

  return (
    <>
      {feedback}
      <div className={panelClass()}>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
              Staff Expense Claims &amp; Reimbursements
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Pending settlement:{' '}
              <span className="font-mono tabular-nums font-semibold">
                {formatCurrency(pendingTotal, currency)}
              </span>
              {' · '}
              Reimbursed:{' '}
              <span className="font-mono tabular-nums font-semibold">
                {formatCurrency(reimbursedTotal, currency)}
              </span>
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={loading}
              onClick={() => void run(async () => loadExpenseClaimsData())}
              icon={<RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />}
            >
              Refresh
            </Button>
            {canWriteExpenses && (
              <Button size="sm" variant="primary" onClick={openNewClaimModal} icon={<Plus className="h-3.5 w-3.5" />}>
                New Expense Claim
              </Button>
            )}
          </div>
        </div>

        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="relative min-w-[220px] flex-1 max-w-sm">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
            <input
              type="search"
              value={expenseSearch}
              onChange={e => setExpenseSearch(e.target.value)}
              placeholder="Search claim #, claimant, category, account…"
              aria-label="Search expense claims"
              className="app-input h-8 pl-8 text-xs"
            />
          </div>
          <div className="flex flex-wrap items-center gap-1 rounded-lg bg-slate-100 p-1 dark:bg-slate-800/80">
            {(['all', 'draft', 'submitted', 'approved', 'reimbursed', 'rejected'] as const).map(st => (
              <button
                key={st}
                type="button"
                onClick={() => setExpenseStatusFilter(st)}
                className={`rounded-md px-2.5 py-1 text-xs font-medium capitalize transition-colors whitespace-nowrap ${
                  expenseStatusFilter === st
                    ? 'bg-white text-slate-900 shadow-sm dark:bg-slate-900 dark:text-white'
                    : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white'
                }`}
              >
                {st}
              </button>
            ))}
          </div>
        </div>

        {isMobileLayout ? (
          <div className="compact-txn-list">
            {filteredClaims.length === 0 ? (
              <div className="py-6 text-center text-xs text-slate-500">
                {expenseClaims.length === 0
                  ? 'No expense claims submitted yet. Create a new claim to get started.'
                  : 'No expense claims match your current filter.'}
              </div>
            ) : (
              filteredClaims.map((c: any) => {
                const claimNo = c.claimNumber || c.claim_number || `#${c.id}`;
                const claimant = c.claimantName || c.claimant_name || '-';
                const dateVal = String(c.claimDate || c.claim_date || '').slice(0, 10) || '—';
                const amt = Number(c.amount ?? c.total_amount ?? c.totalAmount ?? 0);
                const expAccountLabel = c.expenseAccountCode
                  ? `${c.expenseAccountCode} · ${c.expenseAccountName}`
                  : c.expenseAccountName || 'Unassigned';
                return (
                  <CompactTransactionCard
                    key={c.id}
                    muted={c.status === 'cancelled'}
                    onClick={() => void openExpenseWorkspace(Number(c.id))}
                    primaryId={claimNo}
                    badge={
                      <CompactStatusPill
                        tone={
                          c.status === 'approved' || c.status === 'reimbursed'
                            ? 'paid'
                            : c.status === 'submitted'
                              ? 'info'
                              : c.status === 'rejected'
                                ? 'danger'
                                : c.status === 'cancelled'
                                  ? 'neutral'
                                  : 'open'
                        }
                      >
                        {c.status || 'draft'}
                      </CompactStatusPill>
                    }
                    currencyTag={c.currencyCode && c.currencyCode !== currency ? c.currencyCode : null}
                    amount={formatCurrency(amt, c.currencyCode || currency)}
                    amountTone={
                      c.status === 'approved' || c.status === 'reimbursed' || c.status === 'cancelled'
                        ? 'paid'
                        : c.status === 'rejected'
                          ? 'danger'
                          : 'open'
                    }
                    subtitle={claimant}
                    meta={
                      <CompactTxnMeta
                        items={[
                          formatCompactTxnDate(dateVal),
                          `${c.category || 'general'} (${expAccountLabel})`,
                          c.description
                            ? c.description.length > 48
                              ? `${c.description.slice(0, 47)}…`
                              : c.description
                            : null,
                        ]}
                      />
                    }
                    actions={
                      <div className="flex flex-wrap gap-2">
                        {c.status === 'draft' && canWriteExpenses && (
                          <Button
                            variant="secondary"
                            size="sm"
                            onClick={() =>
                              void run(async () => {
                                await commercialApi.submitExpenseClaim(Number(c.id));
                                setExpenseClaims(await commercialApi.listExpenseClaims());
                                setNotice(`Claim ${claimNo} submitted`);
                              })
                            }
                          >
                            Submit
                          </Button>
                        )}
                        {c.status === 'submitted' && canWriteExpenses && (
                          <>
                            <Button
                              variant="emerald"
                              size="sm"
                              onClick={() =>
                                void run(async () => {
                                  const acctId = c.expenseAccountId || expenseAccounts[0]?.id;
                                  await commercialApi.approveExpenseClaim(
                                    Number(c.id),
                                    acctId ? { expenseAccountId: Number(acctId) } : {}
                                  );
                                  setExpenseClaims(await commercialApi.listExpenseClaims());
                                  setNotice(`Claim ${claimNo} approved`);
                                })
                              }
                            >
                              Approve
                            </Button>
                            <Button
                              variant="danger"
                              size="sm"
                              onClick={() =>
                                void run(async () => {
                                  const reason = await appDialog.prompt({
                                    title: `Reject Claim ${claimNo}`,
                                    message: 'Provide a reason for rejecting this expense claim.',
                                    label: 'Rejection reason',
                                    defaultValue: 'Rejected',
                                    required: true,
                                    destructive: true,
                                  });
                                  if (!reason) return;
                                  await commercialApi.rejectExpenseClaim(Number(c.id), reason);
                                  setExpenseClaims(await commercialApi.listExpenseClaims());
                                  setNotice(`Claim ${claimNo} rejected`);
                                })
                              }
                            >
                              Reject
                            </Button>
                          </>
                        )}
                        {c.status === 'approved' && canReimburseExpenses && (
                          <Button variant="primary" size="sm" onClick={() => openReimburseModal(c)}>
                            Reimburse
                          </Button>
                        )}
                      </div>
                    }
                  />
                );
              })
            )}
          </div>
        ) : (
          <div className="surface overflow-hidden">
            <div className="overflow-x-auto">
              <table className="data-table data-table-compact">
                <thead>
                  <tr>
                    <th>Claim #</th>
                    <th>Date</th>
                    <th>Claimant</th>
                    <th>Category &amp; Account</th>
                    <th>Description</th>
                    <th>Status</th>
                    <th className="text-right">Amount</th>
                    <th className="text-right">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredClaims.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="py-6 text-center text-slate-500">
                        {expenseClaims.length === 0
                          ? 'No expense claims submitted yet. Create a new claim to get started.'
                          : 'No expense claims match your current filter.'}
                      </td>
                    </tr>
                  ) : (
                    filteredClaims.map((c: any) => {
                      const claimNo = c.claimNumber || c.claim_number || `#${c.id}`;
                      const claimant = c.claimantName || c.claimant_name || '-';
                      const dateVal = String(c.claimDate || c.claim_date || '').slice(0, 10) || '—';
                      const amt = Number(c.amount ?? c.total_amount ?? c.totalAmount ?? 0);
                      const expAccountLabel = c.expenseAccountCode
                        ? `${c.expenseAccountCode} · ${c.expenseAccountName}`
                        : c.expenseAccountName || 'Unassigned';
                      return (
                        <tr
                          key={c.id}
                          onClick={() => void openExpenseWorkspace(Number(c.id))}
                          className="cursor-pointer"
                        >
                          <td className="font-mono font-semibold text-brand-700 hover:underline dark:text-brand-300 whitespace-nowrap">
                            {claimNo}
                          </td>
                          <td className="font-mono tabular-nums text-slate-600 dark:text-slate-300 whitespace-nowrap">
                            {dateVal}
                          </td>
                          <td className="font-medium text-slate-900 dark:text-slate-100">{claimant}</td>
                          <td>
                            <div className="capitalize text-slate-800 dark:text-slate-200">{c.category || 'general'}</div>
                            <div className="text-xs text-slate-500 dark:text-slate-400">{expAccountLabel}</div>
                          </td>
                          <td className="max-w-[220px] truncate text-slate-600 dark:text-slate-300" title={c.description || ''}>
                            {c.description || '—'}
                          </td>
                          <td><ClaimStatusBadge status={c.status || 'draft'} /></td>
                          <td className="text-right font-mono tabular-nums font-semibold text-slate-900 dark:text-white whitespace-nowrap">
                            {formatCurrency(amt, c.currencyCode || currency)}
                          </td>
                          <td className="text-right space-x-2 whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                            {c.status === 'draft' && canWriteExpenses && (
                              <button
                                type="button"
                                className="text-xs font-semibold text-brand-600 hover:underline dark:text-brand-400"
                                onClick={() =>
                                  void run(async () => {
                                    await commercialApi.submitExpenseClaim(Number(c.id));
                                    setExpenseClaims(await commercialApi.listExpenseClaims());
                                    setNotice(`Claim ${claimNo} submitted`);
                                  })
                                }
                              >
                                Submit
                              </button>
                            )}
                            {c.status === 'submitted' && canWriteExpenses && (
                              <>
                                <button
                                  type="button"
                                  className="text-xs font-semibold text-emerald-700 hover:underline dark:text-emerald-400"
                                  onClick={() =>
                                    void run(async () => {
                                      const acctId = c.expenseAccountId || expenseAccounts[0]?.id;
                                      await commercialApi.approveExpenseClaim(
                                        Number(c.id),
                                        acctId ? { expenseAccountId: Number(acctId) } : {}
                                      );
                                      setExpenseClaims(await commercialApi.listExpenseClaims());
                                      setNotice(`Claim ${claimNo} approved`);
                                    })
                                  }
                                >
                                  Approve
                                </button>
                                <button
                                  type="button"
                                  className="text-xs font-semibold text-rose-600 hover:underline dark:text-rose-400"
                                  onClick={() =>
                                    void run(async () => {
                                      const reason = await appDialog.prompt({
                                        title: `Reject Claim ${claimNo}`,
                                        message: 'Provide a reason for rejecting this expense claim.',
                                        label: 'Rejection reason',
                                        defaultValue: 'Rejected',
                                        required: true,
                                        destructive: true,
                                      });
                                      if (!reason) return;
                                      await commercialApi.rejectExpenseClaim(Number(c.id), reason);
                                      setExpenseClaims(await commercialApi.listExpenseClaims());
                                      setNotice(`Claim ${claimNo} rejected`);
                                    })
                                  }
                                >
                                  Reject
                                </button>
                              </>
                            )}
                            {c.status === 'approved' && canReimburseExpenses && (
                              <button
                                type="button"
                                className="text-xs font-semibold text-brand-600 hover:underline dark:text-brand-400"
                                onClick={() => openReimburseModal(c)}
                              >
                                Reimburse
                              </button>
                            )}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>

      {/* New Expense Claim Modal */}
      <ModalShell
        open={isNewClaimOpen}
        onClose={() => setIsNewClaimOpen(false)}
        size="lg"
        titleId="new-expense-claim-title"
      >
        <ModalHeader
          titleId="new-expense-claim-title"
          title="New Expense Claim"
          subtitle="Record an out-of-pocket staff expense claim for approval and reimbursement"
          icon={<Receipt className="h-4 w-4" />}
          tone="brand"
          onClose={() => setIsNewClaimOpen(false)}
        />
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const parsedAmt = parseFloat(newClaimAmount);
            if (!Number.isFinite(parsedAmt) || parsedAmt <= 0) {
              setError('Please enter a claim amount greater than zero.');
              return;
            }
            void run(async () => {
              const created = await commercialApi.createExpenseClaim({
                claimantName: newClaimantName.trim() || user?.username || 'Staff',
                claimDate: newClaimDate,
                category: newClaimCategory,
                expenseAccountId: newClaimAccountId ? Number(newClaimAccountId) : undefined,
                amount: parsedAmt,
                description: newClaimDescription.trim(),
                notes: newClaimNotes.trim() || undefined,
              });
              setIsNewClaimOpen(false);
              setExpenseClaims(await commercialApi.listExpenseClaims());
              setNotice(`Expense claim ${created.claimNumber} created as draft.`);
            });
          }}
          className="flex min-h-0 flex-1 flex-col"
        >
          <ModalBody className="space-y-4">
            <div className="grid grid-cols-1 gap-3 min-[600px]:grid-cols-2">
              <FormField label="Claimant Name" required>
                <input
                  type="text"
                  value={newClaimantName}
                  onChange={e => setNewClaimantName(e.target.value)}
                  className="app-input"
                  placeholder="Employee name"
                  required
                />
              </FormField>
              <FormField label="Claim Date" required>
                <input
                  type="date"
                  value={newClaimDate}
                  onChange={e => setNewClaimDate(e.target.value)}
                  className="app-input font-mono"
                  required
                />
              </FormField>
            </div>
            <div className="grid grid-cols-1 gap-3 min-[600px]:grid-cols-2">
              <FormField label="Category" required>
                <select
                  value={newClaimCategory}
                  onChange={e => setNewClaimCategory(e.target.value)}
                  className="app-input"
                >
                  <option value="general">General Operating</option>
                  <option value="travel">Travel &amp; Fuel</option>
                  <option value="supplies">Office &amp; Print Supplies</option>
                  <option value="courier">Courier &amp; Delivery</option>
                  <option value="utilities">Utilities &amp; Telecom</option>
                  <option value="maintenance">Press Maintenance</option>
                  <option value="meals">Staff Meals</option>
                </select>
              </FormField>
              <FormField label="Expense Account (GL)" required>
                <select
                  value={newClaimAccountId}
                  onChange={e => setNewClaimAccountId(e.target.value)}
                  className="app-input"
                  required
                >
                  {expenseAccounts.map(a => (
                    <option key={a.id} value={a.id}>
                      {a.code} · {a.name}
                    </option>
                  ))}
                </select>
              </FormField>
            </div>
            <FormField label={`Amount (${currency})`} required>
              <input
                type="number"
                step="0.01"
                min="0.01"
                value={newClaimAmount}
                onChange={e => setNewClaimAmount(e.target.value)}
                className="app-input font-mono tabular-nums"
                placeholder="0.00"
                required
              />
            </FormField>
            <FormField label="Description" required>
              <input
                type="text"
                value={newClaimDescription}
                onChange={e => setNewClaimDescription(e.target.value)}
                className="app-input"
                placeholder="e.g. Emergency toner purchase or delivery fuel"
                required
              />
            </FormField>
            <FormField label="Notes (optional)">
              <textarea
                rows={2}
                value={newClaimNotes}
                onChange={e => setNewClaimNotes(e.target.value)}
                className="app-input"
                placeholder="Receipt reference or approval context"
              />
            </FormField>
          </ModalBody>
          <ModalFooter
            onCancel={() => setIsNewClaimOpen(false)}
            submitLabel="Save Draft Claim"
            disabled={loading}
            busy={loading}
            tone="brand"
          />
        </form>
      </ModalShell>

      {/* Reimburse Expense Claim Modal */}
      <ModalShell
        open={Boolean(reimburseTarget)}
        onClose={() => setReimburseTarget(null)}
        size="md"
        titleId="reimburse-claim-title"
      >
        <ModalHeader
          titleId="reimburse-claim-title"
          title={`Reimburse ${reimburseTarget?.claimNumber || reimburseTarget?.claim_number || 'Expense Claim'}`}
          subtitle={
            reimburseTarget
              ? `${reimburseTarget.claimantName || reimburseTarget.claimant_name || 'Employee'} · ${formatCurrency(Number(reimburseTarget.amount ?? 0), reimburseTarget.currencyCode || currency)}`
              : undefined
          }
          icon={<Banknote className="h-4 w-4" />}
          tone="emerald"
          onClose={() => setReimburseTarget(null)}
        />
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!reimburseTarget || !reimburseBankGlId || !reimburseExpenseAcctId) return;
            const claimId = Number(reimburseTarget.id);
            void run(async () => {
              await commercialApi.reimburseExpenseClaim(claimId, {
                bankAccountId: Number(reimburseBankGlId),
                expenseAccountId: Number(reimburseExpenseAcctId),
                paymentDate: reimburseDate,
                method: reimburseMethod,
                reference: reimburseRef.trim() || undefined,
                idempotencyKey: `reimburse-${claimId}-${Date.now()}`,
              });
              setReimburseTarget(null);
              setExpenseClaims(await commercialApi.listExpenseClaims());
              setNotice('Expense claim reimbursed and synced to General Ledger & Check Register.');
            });
          }}
          className="flex min-h-0 flex-1 flex-col"
        >
          <ModalBody className="space-y-4">
            <FormField label="Payment Method" required>
              <FinancialAccountSelector
                accounts={bankAccounts}
                value={reimburseBankGlId}
                onChange={val => {
                  setReimburseBankGlId(val);
                  const acct = bankAccounts.find(b => String(b.glAccountId) === val);
                  const cat = acct
                    ? classifyFinancialAccountCategory({
                        code: acct.accountCode,
                        name: acct.accountName,
                        accountType: acct.accountType,
                        detailType: acct.detailType,
                        bankKind: acct.bankKind,
                        accountCategory: acct.accountCategory,
                      })
                    : null;
                  if (cat === 'cash' || cat === 'undeposited') setReimburseMethod('cash');
                  else if (cat === 'mobile_money') setReimburseMethod('mobile_money');
                  else setReimburseMethod('bank_transfer');
                }}
                includeCreditCard
                className="app-input"
                ariaLabel="Payment Method"
                required
              />
            </FormField>
            <FormField label="Debit Expense Account (GL)" required>
              <select
                value={reimburseExpenseAcctId}
                onChange={e => setReimburseExpenseAcctId(e.target.value)}
                className="app-input"
                required
              >
                {expenseAccounts.map(a => (
                  <option key={a.id} value={a.id}>
                    {a.code} · {a.name}
                  </option>
                ))}
              </select>
            </FormField>
            <div className="grid grid-cols-1 gap-3 min-[600px]:grid-cols-2">
              <FormField label="Payment Date" required>
                <input
                  type="date"
                  value={reimburseDate}
                  onChange={e => setReimburseDate(e.target.value)}
                  className="app-input font-mono"
                  required
                />
              </FormField>
              <FormField label="Payment Reference">
                <input
                  type="text"
                  value={reimburseRef}
                  onChange={e => setReimburseRef(e.target.value)}
                  className="app-input font-mono"
                  placeholder="Voucher / transfer reference"
                />
              </FormField>
            </div>
          </ModalBody>
          <ModalFooter
            onCancel={() => setReimburseTarget(null)}
            submitLabel="Post Reimbursement"
            disabled={loading || !reimburseBankGlId || !reimburseExpenseAcctId}
            busy={loading}
            tone="emerald"
          />
        </form>
      </ModalShell>
    </>
  );
};
