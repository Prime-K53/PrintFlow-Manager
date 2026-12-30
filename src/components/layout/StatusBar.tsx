import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useAccounting } from '../../context/AccountingContext';
import { useAuth } from '../../context/AuthContext';
import { useEntitlements } from '../../context/EntitlementsContext';
import {
  ACCOUNTING_UPDATED_EVENT,
  accountingApi,
} from '../../services/accountingApi';
import type { ApiTrialBalanceReport } from '../../services/accountingApi';
import { formatCurrency } from '../../utils/currency';
import { useOfflineSync } from '../../hooks/useOfflineSync';
import { OfflineSyncModal } from '../modals/OfflineSyncModal';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronUp,
  CloudOff,
  Loader2,
  RefreshCw,
  Rows3,
  ShieldCheck,
  WifiOff,
} from 'lucide-react';

type VerifyState = 'loading' | 'ready' | 'error' | 'restricted';

export const StatusBar: React.FC = () => {
  const {
    companyProfile,
    tableDensity,
    setTableDensity,
    triggerShortcutNotice,
    financialData,
    refreshFinancialData,
    activeFinancialYear,
    activeFinancialYearId,
  } = useAccounting();
  const { activeCompany, hasPermission, user, isOfflineSession } = useAuth();
  const { loaded: entitlementsLoaded, hasEntitlement } = useEntitlements();
  const currency = companyProfile.currency || 'K';
  const canVerify = hasPermission('reports:read');

  const [state, setState] = useState<VerifyState>(canVerify ? 'loading' : 'restricted');
  const [trialBalance, setTrialBalance] = useState<ApiTrialBalanceReport | null>(null);
  const [syncModalOpen, setSyncModalOpen] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const popoverRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  const syncStatus = useOfflineSync(
    activeCompany?.id ?? null,
    user?.id ?? null,
    Boolean(activeCompany?.id) && entitlementsLoaded && hasEntitlement('sales.orders_pod')
  );

  const loadVerification = useCallback(async () => {
    if (!canVerify) {
      setState('restricted');
      setTrialBalance(null);
      return;
    }
    setState(prev => (prev === 'ready' ? prev : 'loading'));
    const today = new Date().toISOString().slice(0, 10);
    const startDate =
      activeFinancialYearId === 'all'
        ? '2000-01-01'
        : activeFinancialYear?.startDate ?? `${new Date().getFullYear()}-01-01`;
    const endDate =
      activeFinancialYearId === 'all'
        ? today
        : activeFinancialYear?.endDate ?? today;
    try {
      const report = await accountingApi.getTrialBalance({ startDate, endDate });
      setTrialBalance(report);
      setState('ready');
    } catch {
      setState('error');
      setTrialBalance(null);
    }
  }, [canVerify, activeFinancialYear?.startDate, activeFinancialYear?.endDate, activeFinancialYearId]);

  useEffect(() => {
    loadVerification();
  }, [loadVerification, activeCompany?.id]);

  useEffect(() => {
    const handler = () => {
      loadVerification();
    };
    window.addEventListener(ACCOUNTING_UPDATED_EVENT, handler);
    return () => window.removeEventListener(ACCOUNTING_UPDATED_EVENT, handler);
  }, [loadVerification]);

  useEffect(() => {
    if (!detailsOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (popoverRef.current?.contains(target) || triggerRef.current?.contains(target)) return;
      setDetailsOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setDetailsOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [detailsOpen]);

  const ar = (trialBalance?.rows || [])
    .filter(r => r.accountType === 'AccountsReceivable')
    .reduce((sum, r) => sum + r.netBalanceNum, 0);
  const ap = (trialBalance?.rows || [])
    .filter(r => r.accountType === 'AccountsPayable')
    .reduce((sum, r) => sum + Math.abs(r.netBalanceNum), 0);
  const cash = (trialBalance?.rows || [])
    .filter(r => r.accountType === 'Bank')
    .reduce((sum, r) => sum + r.netBalanceNum, 0);

  const financialStates = Object.values(financialData);
  const hasUnavailable = financialStates.some(d => d.status === 'error');
  const hasStale = financialStates.some(d => d.stale);
  const isInitialLoading = financialStates.some(d => d.status === 'loading');
  const lastLoadedAt = financialStates.reduce<string | null>((acc, d) => {
    if (!d.loadedAt) return acc;
    return !acc || d.loadedAt > acc ? d.loadedAt : acc;
  }, null);
  const financialFreshness: 'loading' | 'unavailable' | 'stale' | 'current' = hasUnavailable
    ? 'unavailable'
    : hasStale
      ? 'stale'
      : isInitialLoading
        ? 'loading'
        : 'current';
  const retryFinancialData = () => {
    refreshFinancialData();
    triggerShortcutNotice('Retrying the server financial load…', 'info');
  };

  const renderSyncLabel = () => {
    if (syncStatus.state === 'syncing') {
      return (
        <>
          <Loader2 className="h-3 w-3 shrink-0 animate-spin text-brand-700 dark:text-brand-300" />
          <span className="font-medium text-brand-700 dark:text-brand-300">Syncing…</span>
        </>
      );
    }
    if (syncStatus.state === 'offline') {
      return (
        <>
          <CloudOff className="h-3 w-3 shrink-0 text-amber-700 dark:text-amber-400" />
          <span className="font-medium text-amber-700 dark:text-amber-300">
            Offline{syncStatus.pendingCount > 0 ? ` · ${syncStatus.pendingCount} pending` : ''}
          </span>
        </>
      );
    }
    if (syncStatus.state === 'conflict') {
      return (
        <>
          <AlertTriangle className="h-3 w-3 shrink-0 text-amber-700 dark:text-amber-400" />
          <span className="font-medium text-amber-700 dark:text-amber-300">
            {syncStatus.conflictCount} conflict{syncStatus.conflictCount === 1 ? '' : 's'}
          </span>
        </>
      );
    }
    if (syncStatus.state === 'error') {
      return (
        <>
          <AlertTriangle className="h-3 w-3 shrink-0 text-rose-500" />
          <span className="font-medium text-rose-600 dark:text-rose-400">
            Sync error ({syncStatus.failedCount + syncStatus.deadLetterCount})
          </span>
        </>
      );
    }
    if (syncStatus.state === 'pending') {
      return (
        <>
          <RefreshCw className="h-3 w-3 shrink-0 text-amber-700 dark:text-amber-400" />
          <span className="font-medium text-amber-700 dark:text-amber-300">
            Pending ({syncStatus.pendingCount})
          </span>
        </>
      );
    }
    if (financialFreshness === 'unavailable') {
      return (
        <>
          <WifiOff className="h-3 w-3 shrink-0 text-rose-500" />
          <span className="font-medium text-rose-600 dark:text-rose-400">Data unavailable</span>
        </>
      );
    }
    if (financialFreshness === 'stale') {
      return (
        <>
          <AlertTriangle className="h-3 w-3 shrink-0 text-amber-500" />
          <span className="font-medium text-amber-700 dark:text-amber-300">Data stale</span>
        </>
      );
    }
    if (financialFreshness === 'loading') {
      return (
        <>
          <Loader2 className="h-3 w-3 shrink-0 animate-spin text-slate-500" />
          <span>Syncing…</span>
        </>
      );
    }
    return (
      <>
        <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-500" aria-hidden="true" />
        <span className="text-slate-600 dark:text-slate-300">
          {syncStatus.state === 'synced' ? 'Synced' : 'Synced'}
          {lastLoadedAt && (
            <span className="ml-1 hidden tabular-nums text-slate-500 sm:inline">
              · {new Date(lastLoadedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
            </span>
          )}
        </span>
      </>
    );
  };

  return (
    <footer className="statusbar no-print relative" data-freshness={financialFreshness}>
      {/* Single quiet sync-state trigger; ledger totals open on click */}
      <div aria-live="polite" className="flex min-w-0 items-center">
        <button
          ref={triggerRef}
          type="button"
          onClick={() => setDetailsOpen(prev => !prev)}
          aria-expanded={detailsOpen}
          aria-controls="statusbar-ledger-popover"
          className="inline-flex min-w-0 items-center gap-1 whitespace-nowrap rounded px-1.5 py-0.5 transition-colors hover:bg-slate-100 dark:hover:bg-white/10"
          title="Click to view ledger totals and sync details"
        >
          {renderSyncLabel()}
          <ChevronUp
            className={`h-3 w-3 shrink-0 text-slate-500 transition-transform ${detailsOpen ? 'rotate-180' : ''}`}
            aria-hidden="true"
          />
        </button>
      </div>

      {financialFreshness === 'unavailable' && (
        <button
          type="button"
          onClick={retryFinancialData}
          className="ml-2 text-rose-600 hover:underline dark:text-rose-400 font-semibold"
        >
          Retry
        </button>
      )}
      {financialFreshness === 'stale' && (
        <button
          type="button"
          onClick={retryFinancialData}
          className="ml-2 text-amber-700 hover:underline dark:text-amber-300 font-semibold"
        >
          Retry
        </button>
      )}

      {detailsOpen && (
        <div
          ref={popoverRef}
          id="statusbar-ledger-popover"
          role="dialog"
          aria-label="Ledger totals and sync details"
          className="fixed bottom-9 left-3 z-50 w-72 rounded-xl border border-slate-200 bg-white p-4 text-xs shadow-pop dark:border-white/10 dark:bg-slate-900"
        >
          <div className="mb-2.5 flex items-center justify-between gap-2 border-b border-slate-100 pb-2 dark:border-white/10">
            <div className="flex items-center gap-2 font-semibold text-slate-900 dark:text-white">
              {state === 'loading' && (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-slate-500" />
                  <span>Verifying ledger…</span>
                </>
              )}
              {state === 'ready' && trialBalance?.isBalanced && (
                <>
                  <CheckCircle2 className="h-3.5 w-3.5 text-emerald-700 dark:text-emerald-400" />
                  <span className="text-emerald-700 dark:text-emerald-400">Ledger balanced (ΣD = ΣC)</span>
                </>
              )}
              {state === 'ready' && trialBalance && !trialBalance.isBalanced && (
                <>
                  <AlertTriangle className="h-3.5 w-3.5 text-amber-500" />
                  <span className="text-amber-700 dark:text-amber-400">
                    Differs by {formatCurrency(Number(trialBalance.difference || 0), currency)}
                  </span>
                </>
              )}
              {state === 'restricted' && (
                <>
                  <ShieldCheck className="h-3.5 w-3.5 text-slate-500" />
                  <span className="font-normal text-slate-500">Ledger requires reports access</span>
                </>
              )}
              {state === 'error' && (
                <>
                  <WifiOff className="h-3.5 w-3.5 text-rose-500" />
                  <button
                    type="button"
                    onClick={loadVerification}
                    className="text-rose-600 hover:underline dark:text-rose-400"
                  >
                    Ledger unavailable — retry
                  </button>
                </>
              )}
            </div>
          </div>

          {state === 'ready' && (
            <dl className="mb-3 space-y-1.5 tabular-nums">
              <div className="flex items-center justify-between">
                <dt className="text-slate-500 dark:text-slate-400">GL Cash</dt>
                <dd className="font-semibold text-slate-900 dark:text-slate-100">
                  {formatCurrency(cash, currency)}
                </dd>
              </div>
              <div className="flex items-center justify-between">
                <dt className="text-slate-500 dark:text-slate-400">GL A/R</dt>
                <dd className="font-semibold text-brand-700 dark:text-brand-300">
                  {formatCurrency(ar, currency)}
                </dd>
              </div>
              <div className="flex items-center justify-between">
                <dt className="text-slate-500 dark:text-slate-400">GL A/P</dt>
                <dd className="font-semibold text-rose-600 dark:text-rose-400">
                  {formatCurrency(ap, currency)}
                </dd>
              </div>
            </dl>
          )}

          <div className="flex items-center justify-between gap-2 border-t border-slate-100 pt-2.5 dark:border-white/10">
            <button
              type="button"
              onClick={() => {
                const next = tableDensity === 'compact' ? 'comfortable' : 'compact';
                setTableDensity(next);
                triggerShortcutNotice(`Ledger density set to ${next}`);
              }}
              className="inline-flex items-center gap-2 rounded-md px-2 py-1 text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-white/10"
            >
              <Rows3 className="h-3.5 w-3.5" />
              <span className="capitalize">{tableDensity} rows</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setDetailsOpen(false);
                setSyncModalOpen(true);
              }}
              className="inline-flex items-center gap-1 rounded-md px-2 py-1 font-medium text-brand-700 transition-colors hover:bg-brand-50 dark:text-brand-300 dark:hover:bg-brand-500/10"
              title={syncStatus.message}
            >
              <RefreshCw className="h-3 w-3" />
              <span>Sync status</span>
            </button>
          </div>
        </div>
      )}

      {activeCompany && (
        <OfflineSyncModal
          open={syncModalOpen}
          onClose={() => setSyncModalOpen(false)}
          companyId={activeCompany.id}
          companyName={activeCompany.name}
          userId={user?.id ?? null}
          isOfflineSession={Boolean(isOfflineSession)}
          syncStatus={syncStatus}
        />
      )}
    </footer>
  );
};
