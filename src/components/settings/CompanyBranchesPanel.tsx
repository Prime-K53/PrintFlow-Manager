import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowRightLeft,
  Building2,
  CheckCircle2,
  Plus,
  RefreshCw,
} from 'lucide-react';
import { requestJson } from '../../services/http';
import { useAuth } from '../../context/AuthContext';
import { Button, Input, Select } from '../common/ui';

interface CompanyBranch {
  id: number;
  branchCode: string;
  name: string;
  isHeadOffice: boolean;
  isActive: boolean;
  address: string | null;
  cityStateZip: string | null;
  phone: string | null;
  email: string | null;
}

interface BranchFinancialRow {
  branchId: number | null;
  branchCode: string;
  branchName: string;
  isHeadOffice: boolean;
  isActive: boolean;
  revenue: number;
  cogs: number;
  operatingExpenses: number;
  netIncome: number;
  interBranchClearingBalance: number;
}

interface BranchFinancialReport {
  currencyCode: string;
  currencySymbol: string;
  branches: BranchFinancialRow[];
  unassignedHistorical: BranchFinancialRow;
  consolidated: {
    revenue: number;
    cogs: number;
    operatingExpenses: number;
    netIncome: number;
    interBranchClearingBalance: number;
  };
  reconciliation: {
    revenueVariance: number;
    expensesVariance: number;
    netIncomeVariance: number;
    interBranchEliminationNet: number;
    isReconciled: boolean;
  };
}

export const CompanyBranchesPanel: React.FC = () => {
  const { activeCompany, hasPermission } = useAuth();
  const canManage = hasPermission('companies:settings:write');
  const canTransfer = hasPermission('journals:write');
  const canReport = hasPermission('reports:read');

  const [branches, setBranches] = useState<CompanyBranch[]>([]);
  const [report, setReport] = useState<BranchFinancialReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Create branch form
  const [branchCode, setBranchCode] = useState('');
  const [branchName, setBranchName] = useState('');
  const [branchCity, setBranchCity] = useState('');
  const [branchPhone, setBranchPhone] = useState('');

  // Inter-branch transfer form
  const [fromBranchId, setFromBranchId] = useState('');
  const [toBranchId, setToBranchId] = useState('');
  const [transferAmount, setTransferAmount] = useState('');
  const [transferMemo, setTransferMemo] = useState('');

  const loadData = useCallback(async () => {
    if (!activeCompany?.id) return;
    setLoading(true);
    try {
      const res = await requestJson<{ branches: CompanyBranch[] }>('/api/company-branches?includeInactive=true');
      const list = res.branches || [];
      setBranches(list);
      const activeList = list.filter(b => b.isActive);
      if (activeList.length >= 2 && !fromBranchId && !toBranchId) {
        setFromBranchId(String(activeList[0].id));
        setToBranchId(String(activeList[1].id));
      }
      if (canReport) {
        const rep = await requestJson<BranchFinancialReport>('/api/company-branches/reports/financials');
        setReport(rep);
      }
    } catch (err: any) {
      setNotice({ type: 'err', text: err?.message || 'Could not load company branches.' });
    } finally {
      setLoading(false);
    }
  }, [activeCompany?.id, canReport]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleCreateBranch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!branchCode.trim() || !branchName.trim()) return;
    setBusy(true);
    setNotice(null);
    try {
      await requestJson('/api/company-branches', {
        method: 'POST',
        body: JSON.stringify({
          branchCode: branchCode.trim().toUpperCase(),
          name: branchName.trim(),
          cityStateZip: branchCity.trim() || null,
          phone: branchPhone.trim() || null,
        }),
      });
      setBranchCode('');
      setBranchName('');
      setBranchCity('');
      setBranchPhone('');
      setNotice({ type: 'ok', text: 'Company branch created.' });
      await loadData();
    } catch (err: any) {
      setNotice({ type: 'err', text: err?.message || 'Could not create branch.' });
    } finally {
      setBusy(false);
    }
  };

  const handleToggleActive = async (branch: CompanyBranch) => {
    setBusy(true);
    setNotice(null);
    try {
      const action = branch.isActive ? 'deactivate' : 'activate';
      await requestJson(`/api/company-branches/${branch.id}/${action}`, { method: 'POST' });
      setNotice({
        type: 'ok',
        text: `${branch.name} ${branch.isActive ? 'deactivated (history preserved)' : 'reactivated'}.`,
      });
      await loadData();
    } catch (err: any) {
      setNotice({ type: 'err', text: err?.message || 'Could not update branch status.' });
    } finally {
      setBusy(false);
    }
  };

  const handleTransfer = async (e: React.FormEvent) => {
    e.preventDefault();
    const amt = Number(transferAmount);
    if (!fromBranchId || !toBranchId || !Number.isFinite(amt) || amt <= 0) return;
    setBusy(true);
    setNotice(null);
    try {
      await requestJson('/api/company-branches/transfers', {
        method: 'POST',
        body: JSON.stringify({
          fromBranchId: Number(fromBranchId),
          toBranchId: Number(toBranchId),
          amount: amt,
          transferDate: new Date().toISOString().slice(0, 10),
          memo: transferMemo.trim() || null,
        }),
      });
      setTransferAmount('');
      setTransferMemo('');
      setNotice({ type: 'ok', text: 'Balanced inter-branch transfer posted to General Ledger.' });
      await loadData();
    } catch (err: any) {
      setNotice({ type: 'err', text: err?.message || 'Could not post inter-branch transfer.' });
    } finally {
      setBusy(false);
    }
  };

  const sym = report?.currencySymbol || activeCompany?.currencySymbol || 'K';
  const fmt = (n: number) => `${sym} ${Number(n || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const activeBranches = branches.filter(b => b.isActive);

  return (
    <div className="space-y-4 rounded-lg border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3 dark:border-slate-800">
        <div>
          <h2 className="flex items-center gap-2 text-sm font-bold text-slate-900 dark:text-white">
            <Building2 className="h-4 w-4 text-brand-700 dark:text-brand-300" aria-hidden="true" />
            Company Branches (Internal Operating Locations)
          </h2>
          <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
            Separate from customer delivery sites. Historical transactions remain preserved if a branch is deactivated.
          </p>
        </div>
        <Button variant="ghost" size="sm" disabled={loading} onClick={() => void loadData()}>
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
          Refresh
        </Button>
      </div>

      {notice && (
        <div
          role="status"
          className={`flex items-center gap-2 rounded border p-2.5 text-xs ${
            notice.type === 'ok'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900/60 dark:bg-emerald-950/30 dark:text-emerald-300'
              : 'border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/30 dark:text-rose-300'
          }`}
        >
          {notice.type === 'ok' ? <CheckCircle2 className="h-4 w-4 shrink-0" /> : <AlertTriangle className="h-4 w-4 shrink-0" />}
          <span>{notice.text}</span>
        </div>
      )}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <div className="space-y-2 lg:col-span-2">
          {branches.length === 0 ? (
            <p className="text-xs text-slate-500">Loading company branches…</p>
          ) : (
            <div className="divide-y divide-slate-100 rounded-md border border-slate-200 dark:divide-slate-800 dark:border-slate-700">
              {branches.map(b => (
                <div key={b.id} className="flex flex-wrap items-center justify-between gap-3 px-3 py-2.5 text-xs">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-[11px] font-bold text-slate-600 dark:text-slate-300">{b.branchCode}</span>
                      <span className="font-semibold text-slate-900 dark:text-white">{b.name}</span>
                      {b.isHeadOffice && (
                        <span className="rounded-full bg-brand-50 px-2 py-0.5 text-[10px] font-semibold text-brand-700 dark:bg-brand-500/15 dark:text-brand-300">
                          Head Office
                        </span>
                      )}
                      {!b.isActive && (
                        <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-semibold text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                          Inactive
                        </span>
                      )}
                    </div>
                    {(b.cityStateZip || b.phone) && (
                      <div className="mt-0.5 text-[11px] text-slate-500">
                        {[b.cityStateZip, b.phone].filter(Boolean).join(' · ')}
                      </div>
                    )}
                  </div>
                  {canManage && !b.isHeadOffice && (
                    <Button variant="ghost" size="sm" disabled={busy} onClick={() => void handleToggleActive(b)}>
                      {b.isActive ? 'Deactivate' : 'Activate'}
                    </Button>
                  )}
                </div>
              ))}
            </div>
          )}

          {canReport && report && (
            <div className="mt-4 overflow-x-auto rounded-md border border-slate-200 dark:border-slate-700">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 text-[11px] text-slate-600 dark:bg-slate-800/60 dark:text-slate-300">
                  <tr>
                    <th className="px-3 py-2 font-semibold">Branch</th>
                    <th className="px-3 py-2 text-right font-semibold">Revenue</th>
                    <th className="px-3 py-2 text-right font-semibold">Expenses</th>
                    <th className="px-3 py-2 text-right font-semibold">Net Income</th>
                    <th className="px-3 py-2 text-right font-semibold">Inter-Branch (1350)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {report.branches.map(row => (
                    <tr key={String(row.branchId)}>
                      <td className="px-3 py-2 font-medium text-slate-900 dark:text-white">
                        {row.branchCode} — {row.branchName}
                      </td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums">{fmt(row.revenue)}</td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums">{fmt(row.cogs + row.operatingExpenses)}</td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums">{fmt(row.netIncome)}</td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums">{fmt(row.interBranchClearingBalance)}</td>
                    </tr>
                  ))}
                  <tr className="bg-slate-50/50 text-slate-600 dark:bg-slate-800/30 dark:text-slate-300">
                    <td className="px-3 py-2">{report.unassignedHistorical.branchName}</td>
                    <td className="px-3 py-2 text-right font-mono tabular-nums">{fmt(report.unassignedHistorical.revenue)}</td>
                    <td className="px-3 py-2 text-right font-mono tabular-nums">{fmt(report.unassignedHistorical.cogs + report.unassignedHistorical.operatingExpenses)}</td>
                    <td className="px-3 py-2 text-right font-mono tabular-nums">{fmt(report.unassignedHistorical.netIncome)}</td>
                    <td className="px-3 py-2 text-right font-mono tabular-nums">{fmt(report.unassignedHistorical.interBranchClearingBalance)}</td>
                  </tr>
                  <tr className="bg-brand-50/40 font-bold text-slate-900 dark:bg-brand-500/10 dark:text-white">
                    <td className="px-3 py-2">
                      Consolidated ({report.reconciliation.isReconciled ? 'Reconciled' : 'Variance'})
                    </td>
                    <td className="px-3 py-2 text-right font-mono tabular-nums">{fmt(report.consolidated.revenue)}</td>
                    <td className="px-3 py-2 text-right font-mono tabular-nums">{fmt(report.consolidated.cogs + report.consolidated.operatingExpenses)}</td>
                    <td className="px-3 py-2 text-right font-mono tabular-nums">{fmt(report.consolidated.netIncome)}</td>
                    <td className="px-3 py-2 text-right font-mono tabular-nums">{fmt(report.consolidated.interBranchClearingBalance)}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="space-y-4">
          {canManage && (
            <form onSubmit={handleCreateBranch} className="space-y-2.5 rounded-md border border-slate-200 p-3 dark:border-slate-700">
              <h3 className="flex items-center gap-1.5 text-xs font-bold text-slate-900 dark:text-white">
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                Add Company Branch
              </h3>
              <Input
                value={branchCode}
                onChange={e => setBranchCode(e.target.value)}
                placeholder="Code (e.g. BTZ)"
                aria-label="Branch code"
                required
              />
              <Input
                value={branchName}
                onChange={e => setBranchName(e.target.value)}
                placeholder="Branch name (e.g. Blantyre Branch)"
                aria-label="Branch name"
                required
              />
              <Input
                value={branchCity}
                onChange={e => setBranchCity(e.target.value)}
                placeholder="City / location (optional)"
                aria-label="Branch city"
              />
              <Input
                value={branchPhone}
                onChange={e => setBranchPhone(e.target.value)}
                placeholder="Phone (optional)"
                aria-label="Branch phone"
              />
              <Button type="submit" variant="primary" size="sm" disabled={busy} className="w-full">
                Create Branch
              </Button>
            </form>
          )}

          {canTransfer && activeBranches.length >= 2 && (
            <form onSubmit={handleTransfer} className="space-y-2.5 rounded-md border border-slate-200 p-3 dark:border-slate-700">
              <h3 className="flex items-center gap-1.5 text-xs font-bold text-slate-900 dark:text-white">
                <ArrowRightLeft className="h-3.5 w-3.5" aria-hidden="true" />
                Inter-Branch Transfer
              </h3>
              <Select value={fromBranchId} onChange={e => setFromBranchId(e.target.value)} aria-label="From branch">
                {activeBranches.map(b => (
                  <option key={b.id} value={b.id}>From: {b.branchCode} — {b.name}</option>
                ))}
              </Select>
              <Select value={toBranchId} onChange={e => setToBranchId(e.target.value)} aria-label="To branch">
                {activeBranches.map(b => (
                  <option key={b.id} value={b.id}>To: {b.branchCode} — {b.name}</option>
                ))}
              </Select>
              <Input
                type="number"
                min="0.01"
                step="0.01"
                value={transferAmount}
                onChange={e => setTransferAmount(e.target.value)}
                placeholder={`Amount (${sym})`}
                aria-label="Transfer amount"
                required
              />
              <Input
                value={transferMemo}
                onChange={e => setTransferMemo(e.target.value)}
                placeholder="Memo (optional)"
                aria-label="Transfer memo"
              />
              <Button type="submit" variant="secondary" size="sm" disabled={busy} className="w-full">
                Post Transfer
              </Button>
            </form>
          )}
        </div>
      </div>
    </div>
  );
};
