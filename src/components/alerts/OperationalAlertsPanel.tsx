import React, { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, Bell, RefreshCw, XCircle } from 'lucide-react';
import { Button } from '../common/ui';
import { DashboardAlerts, financeControlsApi } from '../../services/financeControlsApi';

function panelClass(): string {
  return 'rounded-xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900';
}

export const OperationalAlertsPanel: React.FC = () => {
  const [alerts, setAlerts] = useState<DashboardAlerts | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadAlerts = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setAlerts(await financeControlsApi.dashboardAlerts());
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAlerts();
  }, [loadAlerts]);

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs text-slate-500 dark:text-slate-400">
          Operational control exceptions, overdue balances, and reconciliation warnings.
        </p>
        <Button
          variant="secondary"
          size="sm"
          disabled={loading}
          onClick={() => void loadAlerts()}
          icon={<RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />}
        >
          Refresh
        </Button>
      </div>

      {error && (
        <div className="rounded border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-300">
          {error}
        </div>
      )}

      {!alerts && !error && <p className="text-xs text-slate-500">Loading alerts…</p>}

      {alerts && alerts.alerts.length === 0 && (
        <div className={panelClass()}>
          <p className="text-sm font-semibold text-emerald-700 dark:text-emerald-400">No active alerts.</p>
        </div>
      )}

      {alerts?.alerts.map(a => (
        <div key={a.key} className={panelClass()}>
          <div className="flex items-start gap-3">
            {a.severity === 'critical' ? (
              <XCircle className="mt-0.5 text-rose-500 shrink-0" size={20} />
            ) : a.severity === 'warning' ? (
              <AlertTriangle className="mt-0.5 text-amber-500 shrink-0" size={20} />
            ) : (
              <Bell className="mt-0.5 text-brand-600 shrink-0" size={20} />
            )}
            <div className="min-w-0 flex-1">
              <p className="text-sm font-bold text-slate-900 dark:text-white">{a.title}</p>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {a.count !== undefined ? `${a.count} item(s)` : ''}
                {a.amount ? ` · ${Number(a.amount).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : ''}
                {a.detail ? ` · ${a.detail}` : ''}
              </p>
              {Array.isArray(a.items) && a.items.length > 0 && (
                <pre className="mt-2 max-h-40 overflow-auto rounded bg-slate-50 p-2 text-xs text-slate-600 dark:bg-slate-950 dark:text-slate-300">
                  {JSON.stringify(a.items, null, 2)}
                </pre>
              )}
            </div>
          </div>
        </div>
      ))}
    </div>
  );
};
