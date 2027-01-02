import React, { useState } from 'react';
import { AlertTriangle, CheckCircle2, Lock, Plus, UserCheck } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { Avatar } from '../../design-system';
import { CompanyBranchesPanel } from './CompanyBranchesPanel';

export const CompaniesSettingsPanel: React.FC = () => {
  const { user, activeCompany, companies, switchCompany, createCompany, hasPermission, authError } = useAuth();
  const isPlatformSuperAdmin = Boolean(user?.isPlatformAdmin);
  const reachedTenantCompanyLimit = !isPlatformSuperAdmin && companies.length >= 1;
  const canCreateCompany = hasPermission('companies:create') && !reachedTenantCompanyLimit;

  const [newCompName, setNewCompName] = useState('');
  const [newCompEin, setNewCompEin] = useState('');
  const [statusMsg, setStatusMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const handleCreateCompany = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newCompName.trim() || reachedTenantCompanyLimit) return;
    const ok = await createCompany({
      name: newCompName.trim(),
      ein: newCompEin.trim() || undefined,
    });
    if (ok) {
      setStatusMsg({ type: 'ok', text: `Created and switched to "${newCompName.trim()}".` });
      setNewCompName('');
      setNewCompEin('');
    } else {
      setStatusMsg({
        type: 'err',
        text:
          authError ||
          'Each subscription covers one company only. Register a separate business account and subscription to create an additional company.',
      });
    }
  };

  return (
    <div className="space-y-4">
      {statusMsg && (
        <div
          role="status"
          className={`flex items-center gap-2 rounded border p-3 text-xs ${
            statusMsg.type === 'ok'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900/60 dark:bg-emerald-950/30 dark:text-emerald-300'
              : 'border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/30 dark:text-rose-300'
          }`}
        >
          {statusMsg.type === 'ok' ? (
            <CheckCircle2 className="h-4 w-4 shrink-0" />
          ) : (
            <AlertTriangle className="h-4 w-4 shrink-0" />
          )}
          <span>{statusMsg.text}</span>
        </div>
      )}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <div className="overflow-hidden rounded-lg border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900 lg:col-span-2">
          <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3 dark:border-slate-800">
            <h2 className="text-sm font-bold text-slate-900 dark:text-white">Your Authorized Companies</h2>
            <span className="font-mono text-xs tabular-nums text-slate-500">
              {companies.length} {companies.length === 1 ? 'company' : 'companies'}
              {!isPlatformSuperAdmin ? ' · 1 max per subscription' : ''}
            </span>
          </div>
          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {companies.map(c => {
              const isActive = c.id === activeCompany?.id;
              return (
                <div key={c.id} className="flex items-center justify-between gap-4 px-4 py-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <Avatar
                        name={c.name}
                        shape="square"
                        size={32}
                        status={isActive ? 'online' : undefined}
                      />
                      <span className="truncate text-sm font-semibold text-slate-900 dark:text-white">{c.name}</span>
                    </div>
                    <div className="mt-0.5 flex items-center gap-2 text-xs text-slate-500">
                      <span className="font-mono">{c.slug}</span>
                      <span aria-hidden="true">·</span>
                      <span>Role: {c.role}</span>
                      <span aria-hidden="true">·</span>
                      <span>Currency: {c.currencySymbol || 'K'} ({c.baseCurrency || 'MWK'})</span>
                    </div>
                  </div>
                  {isActive ? (
                    <span className="flex shrink-0 items-center gap-1 whitespace-nowrap text-xs font-semibold text-emerald-700 dark:text-emerald-400">
                      <UserCheck className="h-3.5 w-3.5" /> Active Context
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={async () => {
                        const ok = await switchCompany(c.id);
                        if (ok) setStatusMsg({ type: 'ok', text: `Switched active context to ${c.name}.` });
                      }}
                      className="btn btn-primary btn-sm shrink-0 whitespace-nowrap"
                    >
                      Switch Company
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        <div className="space-y-4 self-start rounded-lg border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
          <h2 className="text-sm font-bold text-slate-900 dark:text-white">
            {reachedTenantCompanyLimit ? 'One Company per Subscription' : 'Create New Isolated Company'}
          </h2>
          {reachedTenantCompanyLimit ? (
            <div className="space-y-2.5 text-xs text-slate-600 dark:text-slate-300">
              <div className="flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 p-3 text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-300">
                <Lock className="mt-0.5 h-4 w-4 shrink-0" />
                <span>
                  Each subscription supports <strong>1 tenant and 1 company</strong>. Additional companies cannot be created under this subscription.
                </span>
              </div>
              <p className="text-slate-500 dark:text-slate-400">
                To manage a separate business, sign out and register a new business account with its own subscription.
              </p>
            </div>
          ) : !canCreateCompany ? (
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Only a Platform Super Administrator can provision an additional isolated company book.
            </p>
          ) : (
            <form onSubmit={handleCreateCompany} className="space-y-3">
              <div>
                <label htmlFor="new-company-name" className="mb-1 block text-xs font-medium">Company Name</label>
                <input
                  id="new-company-name"
                  aria-label="Company Name"
                  type="text"
                  required
                  value={newCompName}
                  onChange={e => setNewCompName(e.target.value)}
                  placeholder="Kitwe Educational Publishers"
                  className="w-full rounded border border-slate-300 bg-white px-3 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
              <div>
                <label htmlFor="new-company-tpin" className="mb-1 block text-xs font-medium">TPIN / Tax ID</label>
                <input
                  id="new-company-tpin"
                  aria-label="TPIN / Tax ID"
                  type="text"
                  value={newCompEin}
                  onChange={e => setNewCompEin(e.target.value)}
                  placeholder="TPIN-300441920"
                  className="w-full rounded border border-slate-300 bg-white px-3 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
              <button
                type="submit"
                className="btn btn-primary w-full justify-center"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>Create &amp; Switch Company</span>
              </button>
            </form>
          )}
        </div>
      </div>

      <CompanyBranchesPanel />
    </div>
  );
};
