import React, { useCallback, useEffect, useState } from 'react';
import { Monitor, RefreshCw, LogOut, AlertTriangle } from 'lucide-react';
import { requestJsonRaw } from '../../services/http';
import { appDialog } from '../../design-system';
import { useAccounting } from '../../context/AccountingContext';

interface ActiveSessionRow {
  id: number;
  isCurrent: boolean;
  ipAddress: string | null;
  userAgent: string | null;
  issuedAt: string;
  lastSeenAt: string;
  expiresAt: string;
}

function summarizeDevice(ua: string | null): string {
  if (!ua) return 'Unknown device';
  const browser = /Edg\//.test(ua)
    ? 'Edge'
    : /Chrome\//.test(ua)
      ? 'Chrome'
      : /Firefox\//.test(ua)
        ? 'Firefox'
        : /Safari\//.test(ua)
          ? 'Safari'
          : 'Browser';
  const os = /Windows/.test(ua)
    ? 'Windows'
    : /Mac OS X/.test(ua)
      ? 'macOS'
      : /Android/.test(ua)
        ? 'Android'
        : /iPhone|iPad/.test(ua)
          ? 'iOS'
          : /Linux/.test(ua)
            ? 'Linux'
            : 'Device';
  return `${browser} on ${os}`;
}

export const ActiveSessionsPanel: React.FC = () => {
  const { triggerShortcutNotice } = useAccounting();
  const [sessions, setSessions] = useState<ActiveSessionRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<number | 'others' | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadSessions = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const { ok, data } = await requestJsonRaw<{ sessions?: ActiveSessionRow[]; error?: string }>('/api/auth/sessions');
      if (!ok) {
        setError(data?.error || 'Could not load active sessions');
        return;
      }
      setSessions(Array.isArray(data?.sessions) ? data.sessions : []);
    } catch {
      setError('Could not load active sessions');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadSessions();
  }, [loadSessions]);

  const handleRevokeOne = async (session: ActiveSessionRow) => {
    const confirmed = await appDialog.confirm({
      title: session.isCurrent ? 'Sign out this device?' : 'Sign out device?',
      message: `End the active session for ${summarizeDevice(session.userAgent)}${session.ipAddress ? ` (${session.ipAddress})` : ''}?`,
      confirmLabel: 'Sign out',
      destructive: true,
    });
    if (!confirmed) return;
    setBusyId(session.id);
    try {
      const { ok, data } = await requestJsonRaw<{ ok?: boolean; revokedCurrent?: boolean; error?: string }>(
        `/api/auth/sessions/${session.id}`,
        { method: 'DELETE' }
      );
      if (!ok) {
        triggerShortcutNotice?.(data?.error || 'Failed to revoke session');
        return;
      }
      if (data?.revokedCurrent) {
        window.location.reload();
        return;
      }
      triggerShortcutNotice?.('Device signed out');
      await loadSessions();
    } finally {
      setBusyId(null);
    }
  };

  const handleRevokeOthers = async () => {
    const otherCount = sessions.filter(s => !s.isCurrent).length;
    if (otherCount === 0) return;
    const confirmed = await appDialog.confirm({
      title: 'Sign out all other devices?',
      message: `This will immediately sign out ${otherCount} other active ${otherCount === 1 ? 'session' : 'sessions'}. Your current device stays signed in.`,
      confirmLabel: 'Sign out others',
      destructive: true,
    });
    if (!confirmed) return;
    setBusyId('others');
    try {
      const { ok, data } = await requestJsonRaw<{ revokedCount?: number; error?: string }>(
        '/api/auth/sessions/revoke-others',
        { method: 'POST' }
      );
      if (!ok) {
        triggerShortcutNotice?.(data?.error || 'Failed to sign out other devices');
        return;
      }
      triggerShortcutNotice?.(`Signed out ${Number(data?.revokedCount ?? 0)} other device(s)`);
      await loadSessions();
    } finally {
      setBusyId(null);
    }
  };

  const otherCount = sessions.filter(s => !s.isCurrent).length;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-slate-600 dark:text-slate-400">
          Review devices currently signed in to your account and sign out any you do not recognize.
        </p>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void loadSessions()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-white/15 bg-white dark:bg-slate-900 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          {otherCount > 0 && (
            <button
              type="button"
              onClick={() => void handleRevokeOthers()}
              disabled={busyId !== null}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-rose-600 text-white text-xs font-medium hover:bg-rose-700 disabled:opacity-60"
            >
              <LogOut className="w-3.5 h-3.5" />
              Sign out other devices ({otherCount})
            </button>
          )}
        </div>
      </div>

      {error && (
        <div className="flex items-center gap-2 rounded-lg border border-rose-200 dark:border-rose-500/30 bg-rose-50 dark:bg-rose-500/10 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {loading && sessions.length === 0 ? (
        <p className="text-xs text-slate-500 dark:text-slate-400 py-3">Loading active sessions…</p>
      ) : sessions.length === 0 ? (
        <p className="text-xs text-slate-500 dark:text-slate-400 py-3">No active device sessions found.</p>
      ) : (
        <div className="divide-y divide-slate-200 dark:divide-white/10 rounded-lg border border-slate-200 dark:border-white/10 bg-white dark:bg-slate-900">
          {sessions.map(session => (
            <div key={session.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
              <div className="flex items-start gap-3 min-w-0">
                <Monitor className="w-4 h-4 text-slate-500 mt-0.5 shrink-0" />
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-medium text-slate-900 dark:text-slate-100">
                      {summarizeDevice(session.userAgent)}
                    </span>
                    {session.isCurrent && (
                      <span className="text-[11px] font-semibold px-1.5 py-0.5 rounded bg-emerald-50 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300">
                        This device
                      </span>
                    )}
                  </div>
                  <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    {session.ipAddress ? `${session.ipAddress} · ` : ''}
                    Last active {new Date(session.lastSeenAt).toLocaleString()}
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => void handleRevokeOne(session)}
                disabled={busyId !== null}
                className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-white/15 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-rose-50 hover:text-rose-700 hover:border-rose-200 dark:hover:bg-rose-500/10 dark:hover:text-rose-300 disabled:opacity-60"
              >
                {busyId === session.id ? 'Signing out…' : 'Sign out'}
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
