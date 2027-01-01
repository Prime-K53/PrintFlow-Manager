import React, { useCallback, useEffect, useState } from 'react';
import { Bell, CheckCheck, ExternalLink, RefreshCw } from 'lucide-react';
import {
  tenantSubscriptionsApi,
  type BillingNotificationItem,
} from '../../services/tenantSubscriptionsApi';
import {
  Button,
  EmptyState,
  ErrorState,
  LoadingState,
  Panel,
  StatusBadge,
} from '../common/ui';
import { extractTenantApiError, formatDateTime } from './tenantSubscriptionHelpers';

interface BillingNotificationsPanelProps {
  refreshTick: number;
  onUnreadCountChange?: (count: number) => void;
  onNavigateLink: (item: BillingNotificationItem) => void;
}

const SEVERITY_TONE: Record<
  BillingNotificationItem['severity'],
  'info' | 'success' | 'warning' | 'danger'
> = {
  info: 'info',
  success: 'success',
  warning: 'warning',
  danger: 'danger',
};

const CATEGORY_LABEL: Record<BillingNotificationItem['category'], string> = {
  invoice: 'Invoice',
  renewal: 'Renewal',
  payment: 'Payment',
  lifecycle: 'Subscription',
  refund: 'Refund',
  reversal: 'Reversal',
  quote: 'Quote',
};

export const BillingNotificationsPanel: React.FC<BillingNotificationsPanelProps> = ({
  refreshTick,
  onUnreadCountChange,
  onNavigateLink,
}) => {
  const [items, setItems] = useState<BillingNotificationItem[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [markingAll, setMarkingAll] = useState(false);

  const loadNotifications = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await tenantSubscriptionsApi.listBillingNotifications({
        unreadOnly,
        limit: 50,
      });
      setItems(Array.isArray(res.notifications) ? res.notifications : []);
      setUnreadCount(Number(res.unreadCount ?? 0));
      onUnreadCountChange?.(Number(res.unreadCount ?? 0));
    } catch (err) {
      const info = extractTenantApiError(err);
      setError(info.code ? `${info.message} (${info.code})` : info.message);
    } finally {
      setLoading(false);
    }
  }, [unreadOnly, onUnreadCountChange]);

  useEffect(() => {
    void loadNotifications();
  }, [loadNotifications, refreshTick]);

  const handleMarkRead = async (item: BillingNotificationItem) => {
    if (item.isRead) return;
    setBusyId(item.id);
    try {
      const res = await tenantSubscriptionsApi.markBillingNotificationRead(item.id);
      setItems(prev =>
        prev.map(row =>
          row.id === item.id
            ? { ...row, isRead: true, readAt: new Date().toISOString() }
            : row
        )
      );
      setUnreadCount(res.unreadCount);
      onUnreadCountChange?.(res.unreadCount);
    } catch (err) {
      setError(extractTenantApiError(err).message);
    } finally {
      setBusyId(null);
    }
  };

  const handleOpenItem = async (item: BillingNotificationItem) => {
    if (!item.isRead) {
      void handleMarkRead(item);
    }
    onNavigateLink(item);
  };

  const handleMarkAllRead = async () => {
    if (unreadCount <= 0) return;
    setMarkingAll(true);
    try {
      await tenantSubscriptionsApi.markAllBillingNotificationsRead();
      setItems(prev =>
        prev.map(row => ({ ...row, isRead: true, readAt: row.readAt ?? new Date().toISOString() }))
      );
      setUnreadCount(0);
      onUnreadCountChange?.(0);
    } catch (err) {
      setError(extractTenantApiError(err).message);
    } finally {
      setMarkingAll(false);
    }
  };

  return (
    <Panel
      title="Billing notifications"
      description="Invoices issued, upcoming renewals, payment approvals or rejections, grace period notices, suspensions, refunds, and reversals."
      actions={
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant={unreadOnly ? 'primary' : 'secondary'}
            size="sm"
            onClick={() => setUnreadOnly(prev => !prev)}
          >
            {unreadOnly ? 'Showing unread' : 'Unread only'}
          </Button>
          <Button
            variant="secondary"
            size="sm"
            onClick={handleMarkAllRead}
            disabled={markingAll || unreadCount === 0}
            icon={<CheckCheck className="h-3.5 w-3.5" />}
          >
            Mark all read
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => void loadNotifications()}
            disabled={loading}
            icon={<RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />}
          >
            Refresh
          </Button>
        </div>
      }
      bodyClassName="p-0"
    >
      {error && (
        <div className="p-3">
          <ErrorState title="Unable to load billing notifications" message={error} onRetry={loadNotifications} />
        </div>
      )}
      {!error && loading && items.length === 0 ? (
        <div className="p-4">
          <LoadingState label="Loading billing notifications…" rows={3} immediate />
        </div>
      ) : !error && items.length === 0 ? (
        <EmptyState
          title={unreadOnly ? 'No unread billing notifications' : 'No billing notifications yet'}
          description={
            unreadOnly
              ? 'All current billing alerts have been reviewed.'
              : 'Invoices, renewals, payment decisions, and refund updates will appear here.'
          }
        />
      ) : (
        <ul className="divide-y divide-slate-100 dark:divide-white/[0.06]">
          {items.map(item => (
            <li
              key={item.id}
              className={`flex flex-col gap-2 px-4 py-3 text-xs sm:flex-row sm:items-start sm:justify-between ${
                item.isRead
                  ? 'bg-transparent'
                  : 'bg-brand-50/40 dark:bg-brand-500/[0.06]'
              }`}
            >
              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  {!item.isRead && (
                    <span
                      className="inline-block h-2 w-2 shrink-0 rounded-full bg-brand-600 dark:bg-brand-400"
                      aria-label="Unread"
                    />
                  )}
                  <StatusBadge tone={SEVERITY_TONE[item.severity]}>
                    {CATEGORY_LABEL[item.category]}
                  </StatusBadge>
                  <span className="font-semibold text-slate-900 dark:text-slate-100">
                    {item.title}
                  </span>
                  <span className="text-[11px] text-slate-500 tabular-nums dark:text-slate-400">
                    {formatDateTime(item.createdAt)}
                  </span>
                </div>
                <p className="text-slate-600 dark:text-slate-300">{item.body}</p>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                {!item.isRead && (
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={busyId === item.id}
                    onClick={() => void handleMarkRead(item)}
                  >
                    Mark read
                  </Button>
                )}
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => void handleOpenItem(item)}
                  icon={<ExternalLink className="h-3.5 w-3.5" />}
                >
                  Open record
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
};

export const BillingUnreadBellChip: React.FC<{
  count: number;
  onClick: () => void;
}> = ({ count, onClick }) => (
  <button
    type="button"
    onClick={onClick}
    className="inline-flex h-8 items-center gap-1.5 rounded-md border border-slate-200 bg-white px-2.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-white/15 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-white/10"
  >
    <Bell className="h-3.5 w-3.5" aria-hidden="true" />
    <span>Notifications</span>
    {count > 0 && (
      <span className="rounded bg-brand-600 px-1.5 py-0.5 text-[10px] font-semibold leading-none text-white tabular-nums">
        {count > 99 ? '99+' : count}
      </span>
    )}
  </button>
);
