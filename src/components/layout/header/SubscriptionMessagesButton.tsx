import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Loader2,
  Mail,
  MessageSquare,
  RotateCw,
  WifiOff,
} from 'lucide-react';
import { useAccounting } from '../../../context/AccountingContext';
import { useAuth } from '../../../context/AuthContext';
import {
  platformSubscriptionsApi,
  type NotificationSummaryCounts,
  type PlatformNotificationRow,
} from '../../../services/platformSubscriptionsApi';
import { DropdownPanel } from './DropdownPanel';

interface SubscriptionMessagesButtonProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

type StatusFilter = 'all' | 'failed' | 'pending' | 'sent';

function timeAgo(iso: string): string {
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return '';
  const seconds = Math.max(0, Math.floor((Date.now() - then) / 1000));
  if (seconds < 60) return 'just now';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d ago`;
  return new Date(then).toLocaleDateString();
}

function formatEventLabel(eventType: string): string {
  return String(eventType || 'notification')
    .replace(/[._-]+/g, ' ')
    .replace(/\b\w/g, ch => ch.toUpperCase());
}

function statusMeta(status: PlatformNotificationRow['status']): {
  label: string;
  tileClass: string;
  badgeClass: string;
  Icon: React.ElementType;
} {
  switch (status) {
    case 'sent':
      return {
        label: 'Sent',
        tileClass: 'bg-emerald-50 text-emerald-600 dark:bg-emerald-500/15 dark:text-emerald-300',
        badgeClass: 'text-emerald-700 bg-emerald-50 dark:text-emerald-300 dark:bg-emerald-500/15',
        Icon: CheckCircle2,
      };
    case 'failed_permanent':
    case 'failed_retryable':
      return {
        label: status === 'failed_permanent' ? 'Failed' : 'Retrying',
        tileClass: 'bg-rose-50 text-rose-600 dark:bg-rose-500/15 dark:text-rose-300',
        badgeClass: 'text-rose-700 bg-rose-50 dark:text-rose-300 dark:bg-rose-500/15',
        Icon: AlertTriangle,
      };
    case 'pending':
    case 'processing':
      return {
        label: status === 'processing' ? 'Sending' : 'Pending',
        tileClass: 'bg-amber-50 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300',
        badgeClass: 'text-amber-700 bg-amber-50 dark:text-amber-300 dark:bg-amber-500/15',
        Icon: Clock,
      };
    default:
      return {
        label: status.replace(/_/g, ' '),
        tileClass: 'bg-slate-100 text-slate-600 dark:bg-white/10 dark:text-slate-300',
        badgeClass: 'text-slate-600 bg-slate-100 dark:text-slate-300 dark:bg-white/10',
        Icon: Mail,
      };
  }
}

const EMPTY_SUMMARY: NotificationSummaryCounts = {
  total: 0,
  pending: 0,
  processing: 0,
  sent: 0,
  failedRetryable: 0,
  failedPermanent: 0,
  skippedUnconfigured: 0,
  suppressed: 0,
};

/**
 * Super Admin topbar message control showing all platform subscription
 * notifications (lifecycle, invoices, payments, delivery failures).
 * Strictly hidden for non-platform-admin users.
 */
export const SubscriptionMessagesButton: React.FC<SubscriptionMessagesButtonProps> = ({
  open,
  onOpenChange,
}) => {
  const { setCurrentView } = useAccounting();
  const { user } = useAuth();
  const isPlatformAdmin = Boolean(user?.isPlatformAdmin);

  const [summary, setSummary] = useState<NotificationSummaryCounts>(EMPTY_SUMMARY);
  const [items, setItems] = useState<PlatformNotificationRow[]>([]);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [retryingId, setRetryingId] = useState<number | null>(null);

  const triggerRef = useRef<HTMLButtonElement>(null);
  const buttonId = 'hdr-sub-messages-button';
  const panelId = 'hdr-sub-messages-menu';

  const loadNotifications = useCallback(
    async (filter: StatusFilter, showSpinner: boolean) => {
      if (!isPlatformAdmin) return;
      if (showSpinner) setLoading(true);
      try {
        const res = await platformSubscriptionsApi.listNotifications({
          limit: 30,
          status:
            filter === 'pending'
              ? 'pending'
              : filter === 'sent'
                ? 'sent'
                : undefined,
        });
        setSummary(res.summary ?? EMPTY_SUMMARY);
        const rows = res.notifications ?? [];
        setItems(
          filter === 'failed'
            ? rows.filter(
                n => n.status === 'failed_permanent' || n.status === 'failed_retryable'
              )
            : rows
        );
        setError(null);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Unable to load subscription messages');
      } finally {
        if (showSpinner) setLoading(false);
      }
    },
    [isPlatformAdmin]
  );

  // Fetch lightweight summary on mount for the badge count.
  useEffect(() => {
    if (!isPlatformAdmin) return;
    let cancelled = false;
    platformSubscriptionsApi
      .listNotifications({ limit: 1 })
      .then(res => {
        if (!cancelled) setSummary(res.summary ?? EMPTY_SUMMARY);
      })
      .catch(() => {
        // Silently ignore background count failure; the open panel surfaces errors inline.
      });
    return () => {
      cancelled = true;
    };
  }, [isPlatformAdmin]);

  useEffect(() => {
    if (!open || !isPlatformAdmin) return;
    void loadNotifications(statusFilter, true);
  }, [open, isPlatformAdmin, statusFilter, loadNotifications]);

  if (!isPlatformAdmin) return null;

  const failedCount = summary.failedPermanent + summary.failedRetryable;
  const attentionCount = failedCount + summary.pending;
  const badgeCount = attentionCount > 0 ? attentionCount : summary.total;

  const buttonLabel =
    failedCount > 0
      ? `Subscription messages, ${failedCount} failed, ${summary.total} total`
      : summary.pending > 0
        ? `Subscription messages, ${summary.pending} pending, ${summary.total} total`
        : summary.total > 0
          ? `Subscription messages, ${summary.total} total`
          : 'Subscription messages';

  const handleRetry = async (id: number) => {
    setRetryingId(id);
    try {
      await platformSubscriptionsApi.retryNotification(id, 'Retried from Super Admin topbar');
      await loadNotifications(statusFilter, false);
    } catch {
      // Leave item failed so admin can retry again or inspect in System Admin.
    } finally {
      setRetryingId(null);
    }
  };

  const handleOpenConsole = () => {
    onOpenChange(false);
    setCurrentView('system-admin');
    window.setTimeout(() => triggerRef.current?.focus(), 0);
  };

  const filterTabs: Array<{ id: StatusFilter; label: string; count?: number }> = [
    { id: 'all', label: 'All', count: summary.total },
    { id: 'failed', label: 'Failed', count: failedCount },
    { id: 'pending', label: 'Pending', count: summary.pending },
    { id: 'sent', label: 'Sent', count: summary.sent },
  ];

  return (
    <>
      <button
        ref={triggerRef}
        id={buttonId}
        type="button"
        className="hdr-icon-btn hdr-bell"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={panelId}
        aria-label={buttonLabel}
        title="Subscription notifications"
        data-superadmin-sub-messages=""
        onClick={() => onOpenChange(!open)}
      >
        <MessageSquare aria-hidden="true" className="h-[18px] w-[18px]" strokeWidth={1.75} />
        {badgeCount > 0 && (
          <span
            className={`hdr-bell-badge ${failedCount > 0 ? 'bg-rose-600' : ''}`}
            aria-hidden="true"
          >
            {badgeCount > 99 ? '99+' : badgeCount}
          </span>
        )}
      </button>

      <DropdownPanel
        id={panelId}
        open={open}
        onClose={() => onOpenChange(false)}
        anchorRef={triggerRef}
        labelledBy={buttonId}
        align="end"
        className="hdr-bell-panel"
      >
        <div className="hdr-bell-heading">
          <span>Subscription Messages</span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              className="inline-flex h-6 w-6 items-center justify-center rounded text-slate-500 hover:bg-slate-100 hover:text-slate-800 dark:text-slate-400 dark:hover:bg-white/10"
              aria-label="Refresh subscription messages"
              title="Refresh"
              disabled={loading}
              onClick={() => void loadNotifications(statusFilter, true)}
            >
              <RotateCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
            </button>
            <span className="hdr-bell-count">
              {failedCount > 0
                ? `${failedCount} failed`
                : summary.pending > 0
                  ? `${summary.pending} pending`
                  : `${summary.total} total`}
            </span>
          </div>
        </div>

        <div className="hdr-bell-chiprow" role="group" aria-label="Filter subscription messages">
          {filterTabs.map(tab => (
            <button
              key={tab.id}
              type="button"
              className="hdr-bell-chip"
              aria-pressed={statusFilter === tab.id}
              onClick={() => setStatusFilter(tab.id)}
            >
              {tab.label}
              {tab.count != null && tab.count > 0 && (
                <span className="hdr-bell-tab-count" aria-hidden="true">
                  {tab.count > 99 ? '99+' : tab.count}
                </span>
              )}
            </button>
          ))}
        </div>

        <div className="hdr-bell-list">
          {error && items.length === 0 && (
            <div className="hdr-bell-empty flex flex-col items-center gap-2">
              <WifiOff className="h-4 w-4 text-rose-500" aria-hidden="true" />
              <span>{error}</span>
              <button
                type="button"
                data-menu-item
                className="hdr-menu-item"
                onClick={() => void loadNotifications(statusFilter, true)}
              >
                <span className="hdr-menu-item-label">Retry</span>
              </button>
            </div>
          )}

          {loading && items.length === 0 && !error && (
            <div className="flex items-center justify-center gap-2 py-8 text-xs text-slate-500 dark:text-slate-400">
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              <span>Loading subscription messages…</span>
            </div>
          )}

          {!loading && !error && items.length === 0 && (
            <div className="hdr-bell-empty">
              {statusFilter === 'all'
                ? 'No subscription notifications yet.'
                : `No ${statusFilter} subscription notifications.`}
            </div>
          )}

          {items.map(item => {
            const meta = statusMeta(item.status);
            const Icon = meta.Icon;
            const canRetry =
              item.status === 'failed_permanent' || item.status === 'failed_retryable';
            const busy = retryingId === item.id;
            return (
              <div
                key={`plat-msg-${item.id}`}
                className={`hdr-bell-item ${canRetry || item.status === 'pending' ? 'is-unread' : ''}`}
              >
                <button
                  type="button"
                  data-menu-item
                  className="hdr-bell-main"
                  onClick={handleOpenConsole}
                >
                  <span className={`hdr-bell-tile ${meta.tileClass}`}>
                    <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                  </span>
                  <span className="hdr-bell-body">
                    <span className="hdr-bell-title">
                      {item.subject || formatEventLabel(item.eventType)}
                    </span>
                    <span className="hdr-bell-message">
                      {[item.companyName || `Company #${item.companyId}`, item.recipientEmail]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                    <span className="hdr-bell-meta">
                      <span className={`mr-1.5 inline-block rounded px-1.5 py-0.5 text-[10px] font-medium ${meta.badgeClass}`}>
                        {meta.label}
                      </span>
                      {[item.category, formatEventLabel(item.eventType), timeAgo(item.createdAt)]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                  </span>
                </button>
                {canRetry && (
                  <span className="hdr-bell-actions">
                    <button
                      type="button"
                      data-menu-item
                      className="hdr-bell-action"
                      aria-label={`Retry subscription message: ${item.subject}`}
                      title="Retry delivery"
                      disabled={busy}
                      onClick={() => void handleRetry(item.id)}
                    >
                      {busy ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                      ) : (
                        <RotateCw className="h-3.5 w-3.5" aria-hidden="true" />
                      )}
                    </button>
                  </span>
                )}
              </div>
            );
          })}
        </div>

        <div className="border-t border-slate-100 p-1.5 dark:border-white/10">
          <button
            type="button"
            data-menu-item
            className="hdr-menu-item justify-center text-brand-600 dark:text-brand-400"
            onClick={handleOpenConsole}
          >
            <span className="hdr-menu-item-label font-medium">
              Open Subscription Notifications Console
              {failedCount > 0 ? ` (${failedCount} failed)` : ''}
            </span>
          </button>
        </div>
      </DropdownPanel>
    </>
  );
};
