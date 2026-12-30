import React, { useCallback, useEffect, useState } from 'react';
import { Eye, Mail, Play, RefreshCw, RotateCcw } from 'lucide-react';
import {
  platformSubscriptionsApi,
  type EmailProviderStatus,
  type NotificationSummaryCounts,
  type PlatformNotificationRow,
  type PlatformTestEmailResult,
} from '../../../services/platformSubscriptionsApi';
import {
  Button,
  EmptyState,
  ErrorState,
  InlineAlert,
  Input,
  LoadingState,
  ModalBody,
  ModalFooter,
  ModalHeader,
  ModalShell,
  Panel,
  Select,
  StatusBadge,
} from '../../common/ui';
import { Pagination } from '../../common/Pagination';
import { extractApiErrorInfo, formatDateTime } from './subscriptionUiHelpers';

interface PlatformNotificationsSectionProps {
  refreshTick: number;
  onStatusMessage?: (message: string) => void;
}

const STATUS_TONE: Record<
  PlatformNotificationRow['status'],
  'neutral' | 'info' | 'success' | 'warning' | 'danger'
> = {
  pending: 'info',
  processing: 'info',
  sent: 'success',
  failed_retryable: 'warning',
  failed_permanent: 'danger',
  skipped_unconfigured: 'warning',
  suppressed: 'neutral',
};

const STATUS_LABEL: Record<PlatformNotificationRow['status'], string> = {
  pending: 'Pending',
  processing: 'Processing',
  sent: 'Sent',
  failed_retryable: 'Retry scheduled',
  failed_permanent: 'Permanent failure',
  skipped_unconfigured: 'Unconfigured',
  suppressed: 'Suppressed',
};

export const PlatformNotificationsSection: React.FC<PlatformNotificationsSectionProps> = ({
  refreshTick,
  onStatusMessage,
}) => {
  const [rows, setRows] = useState<PlatformNotificationRow[]>([]);
  const [summary, setSummary] = useState<NotificationSummaryCounts | null>(null);
  const [provider, setProvider] = useState<EmailProviderStatus | null>(null);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);

  const [statusFilter, setStatusFilter] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [eventTypeInput, setEventTypeInput] = useState('');
  const [eventTypeFilter, setEventTypeFilter] = useState('');
  const [companyIdInput, setCompanyIdInput] = useState('');
  const [companyIdFilter, setCompanyIdFilter] = useState<number | undefined>(undefined);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [processing, setProcessing] = useState(false);
  const [retryingId, setRetryingId] = useState<number | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const [selected, setSelected] = useState<PlatformNotificationRow | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  const [testEmailTo, setTestEmailTo] = useState('');
  const [sendingTestEmail, setSendingTestEmail] = useState(false);
  const [testEmailResult, setTestEmailResult] = useState<PlatformTestEmailResult | null>(null);

  const loadNotifications = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await platformSubscriptionsApi.listNotifications({
        page,
        limit: 25,
        ...(statusFilter ? { status: statusFilter } : {}),
        ...(categoryFilter ? { category: categoryFilter } : {}),
        ...(eventTypeFilter ? { eventType: eventTypeFilter } : {}),
        ...(companyIdFilter ? { companyId: companyIdFilter } : {}),
      });
      setRows(res.notifications);
      setSummary(res.summary);
      setProvider(res.provider);
      setTotal(res.pagination.total);
    } catch (err) {
      setError(extractApiErrorInfo(err).message);
    } finally {
      setLoading(false);
    }
  }, [page, statusFilter, categoryFilter, eventTypeFilter, companyIdFilter]);

  useEffect(() => {
    void loadNotifications();
  }, [loadNotifications, refreshTick]);

  const handleApplyFilters = (e: React.FormEvent) => {
    e.preventDefault();
    const parsedId = Number(companyIdInput.trim());
    setCompanyIdFilter(
      companyIdInput.trim() && Number.isInteger(parsedId) && parsedId > 0 ? parsedId : undefined
    );
    setEventTypeFilter(eventTypeInput.trim());
    setPage(1);
  };

  const handleProcessNow = async () => {
    setProcessing(true);
    setActionError(null);
    try {
      const res = await platformSubscriptionsApi.processNotificationsNow();
      setSummary(res.summary);
      setProvider(res.provider);
      const r = res.result;
      const msg = `Processed ${r.claimed} notification(s): ${r.sent} sent, ${r.failedRetryable} retry scheduled, ${r.failedPermanent} permanent failure, ${r.skippedUnconfigured} unconfigured.`;
      onStatusMessage?.(msg);
      await loadNotifications();
    } catch (err) {
      setActionError(extractApiErrorInfo(err).message);
    } finally {
      setProcessing(false);
    }
  };

  const handleRetry = async (row: PlatformNotificationRow) => {
    setRetryingId(row.id);
    setActionError(null);
    try {
      const res = await platformSubscriptionsApi.retryNotification(row.id);
      onStatusMessage?.(`Notification #${row.id} (${row.eventType}) queued for retry.`);
      if (selected && selected.id === row.id) {
        setSelected(res.notification);
      }
      await loadNotifications();
    } catch (err) {
      setActionError(extractApiErrorInfo(err).message);
    } finally {
      setRetryingId(null);
    }
  };

  const handleInspect = async (row: PlatformNotificationRow) => {
    setSelected(row);
    setDetailLoading(true);
    try {
      const res = await platformSubscriptionsApi.getNotificationDetail(row.id);
      setSelected(res.notification);
    } catch (err) {
      setActionError(extractApiErrorInfo(err).message);
    } finally {
      setDetailLoading(false);
    }
  };

  const handleSendTestEmail = async (e: React.FormEvent) => {
    e.preventDefault();
    const target = testEmailTo.trim();
    if (!target) {
      setActionError('Enter a recipient email address to send a test email.');
      return;
    }
    setSendingTestEmail(true);
    setActionError(null);
    setTestEmailResult(null);
    try {
      const res = await platformSubscriptionsApi.sendTestEmail(target);
      setTestEmailResult(res);
      setProvider(res.provider);
      if (res.ok) {
        onStatusMessage?.(`SMTP test email sent to ${res.to}.`);
      }
    } catch (err) {
      setActionError(extractApiErrorInfo(err).message);
    } finally {
      setSendingTestEmail(false);
    }
  };

  const canRetry = (row: PlatformNotificationRow) =>
    row.status === 'failed_retryable' ||
    row.status === 'failed_permanent' ||
    row.status === 'skipped_unconfigured';

  return (
    <div className="space-y-4">
      {provider && !provider.configured && (
        <InlineAlert tone="warning">
          <strong className="font-semibold">Email provider is not configured.</strong>{' '}
          Notifications are persisted safely in the outbox and marked{' '}
          <span className="font-medium">Unconfigured</span> instead of being reported as sent.
          {provider.missingEnv.length > 0 && (
            <> Missing/invalid: {provider.missingEnv.join(', ')}.</>
          )}
        </InlineAlert>
      )}

      {actionError && (
        <InlineAlert tone="error" onDismiss={() => setActionError(null)}>
          {actionError}
        </InlineAlert>
      )}

      <Panel
        title="SMTP readiness test"
        description="Send a diagnostic email to verify outbound SMTP configuration without queuing billing notifications."
        bodyClassName="p-4"
      >
        <form onSubmit={e => void handleSendTestEmail(e)} className="flex flex-wrap items-center gap-2">
          <Input
            type="email"
            aria-label="Test email recipient"
            placeholder="you@example.com"
            value={testEmailTo}
            onChange={e => setTestEmailTo(e.target.value)}
            className="w-full sm:w-72"
            required
          />
          <Button
            type="submit"
            variant="secondary"
            size="sm"
            disabled={sendingTestEmail || !testEmailTo.trim()}
            icon={<Mail className="h-3.5 w-3.5" />}
          >
            {sendingTestEmail ? 'Sending…' : 'Send test email'}
          </Button>
          {testEmailResult && (
            <StatusBadge
              tone={
                testEmailResult.status === 'sent'
                  ? 'success'
                  : testEmailResult.status === 'unconfigured'
                    ? 'warning'
                    : 'danger'
              }
            >
              {testEmailResult.status === 'sent'
                ? 'Sent'
                : testEmailResult.status === 'unconfigured'
                  ? 'Unconfigured'
                  : 'Failed'}
            </StatusBadge>
          )}
        </form>
        {testEmailResult && (
          <p className="mt-2 text-xs text-slate-600 dark:text-slate-400">
            {testEmailResult.ok
              ? `Delivered test email to ${testEmailResult.to}${testEmailResult.providerMessageId ? ` (Message ID: ${testEmailResult.providerMessageId})` : ''}.`
              : testEmailResult.error || `Test email status: ${testEmailResult.status}.`}
          </p>
        )}
      </Panel>

      {summary && (
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
          <div className="surface px-3 py-2">
            <div className="text-caption text-slate-600 dark:text-slate-400">Pending</div>
            <div className="text-base font-semibold text-slate-900 dark:text-slate-100">
              {summary.pending}
            </div>
          </div>
          <div className="surface px-3 py-2">
            <div className="text-caption text-slate-600 dark:text-slate-400">Sent</div>
            <div className="text-base font-semibold text-emerald-700 dark:text-emerald-400">
              {summary.sent}
            </div>
          </div>
          <div className="surface px-3 py-2">
            <div className="text-caption text-slate-600 dark:text-slate-400">Retry scheduled</div>
            <div className="text-base font-semibold text-amber-700 dark:text-amber-400">
              {summary.failedRetryable}
            </div>
          </div>
          <div className="surface px-3 py-2">
            <div className="text-caption text-slate-600 dark:text-slate-400">Permanent failure</div>
            <div className="text-base font-semibold text-rose-700 dark:text-rose-400">
              {summary.failedPermanent}
            </div>
          </div>
          <div className="surface px-3 py-2">
            <div className="text-caption text-slate-600 dark:text-slate-400">Unconfigured</div>
            <div className="text-base font-semibold text-slate-700 dark:text-slate-300">
              {summary.skippedUnconfigured}
            </div>
          </div>
          <div className="surface px-3 py-2">
            <div className="text-caption text-slate-600 dark:text-slate-400">Suppressed</div>
            <div className="text-base font-semibold text-slate-600 dark:text-slate-400">
              {summary.suppressed}
            </div>
          </div>
        </div>
      )}

      <Panel
        title="Operational notification outbox"
        description="Transactional subscription, invoice, and payment notifications with idempotent deduplication, bounded retries, and delivery history."
        actions={
          <div className="flex items-center gap-2">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => void handleProcessNow()}
              disabled={processing || loading}
              icon={<Play className="h-3.5 w-3.5" />}
            >
              {processing ? 'Processing…' : 'Process due queue'}
            </Button>
            <Button
              variant="secondary"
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
        <form
          onSubmit={handleApplyFilters}
          className="flex flex-wrap items-center gap-2 border-b border-slate-200 px-4 py-3 dark:border-white/[0.08]"
        >
          <Select
            aria-label="Filter notifications by status"
            value={statusFilter}
            onChange={e => {
              setStatusFilter(e.target.value);
              setPage(1);
            }}
            className="w-auto min-w-[150px]"
          >
            <option value="">All statuses</option>
            <option value="pending">Pending</option>
            <option value="processing">Processing</option>
            <option value="sent">Sent</option>
            <option value="failed_retryable">Retry scheduled</option>
            <option value="failed_permanent">Permanent failure</option>
            <option value="skipped_unconfigured">Unconfigured</option>
            <option value="suppressed">Suppressed</option>
          </Select>
          <Select
            aria-label="Filter notifications by category"
            value={categoryFilter}
            onChange={e => {
              setCategoryFilter(e.target.value);
              setPage(1);
            }}
            className="w-auto min-w-[130px]"
          >
            <option value="">All categories</option>
            <option value="lifecycle">Lifecycle</option>
            <option value="payment">Payment</option>
            <option value="invoice">Invoice</option>
          </Select>
          <Input
            type="text"
            aria-label="Filter by notification event type"
            placeholder="Event type…"
            value={eventTypeInput}
            onChange={e => setEventTypeInput(e.target.value)}
            className="w-48"
          />
          <Input
            type="number"
            min={1}
            step={1}
            aria-label="Filter by company ID"
            placeholder="Company ID"
            value={companyIdInput}
            onChange={e => setCompanyIdInput(e.target.value)}
            className="w-28"
          />
          <Button type="submit" variant="secondary" size="sm">
            Apply
          </Button>
        </form>

        {loading && <LoadingState label="Loading notifications…" rows={5} />}
        {!loading && error && (
          <div className="p-4">
            <ErrorState message={error} onRetry={() => void loadNotifications()} />
          </div>
        )}
        {!loading && !error && rows.length === 0 && (
          <div className="p-6">
            <EmptyState
              title="No notifications match these filters"
              description="Notifications appear here automatically when subscription, invoice, or payment events commit."
            />
          </div>
        )}

        {!loading && !error && rows.length > 0 && (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-caption">
              <thead className="border-b border-slate-200 bg-slate-50 text-slate-600 dark:border-white/[0.08] dark:bg-white/[0.02] dark:text-slate-400">
                <tr className="h-8">
                  <th className="px-3 font-medium">Event</th>
                  <th className="px-3 font-medium">Recipient</th>
                  <th className="px-3 font-medium">Reference</th>
                  <th className="px-3 font-medium">Status</th>
                  <th className="px-3 font-medium">Attempts</th>
                  <th className="px-3 font-medium">Failure</th>
                  <th className="px-3 font-medium">Last / Next retry</th>
                  <th className="px-3 text-right font-medium">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-white/[0.06]">
                {rows.map(row => (
                  <tr key={row.id} className="h-9 hover:bg-slate-50/70 dark:hover:bg-white/[0.02]">
                    <td className="px-3 font-medium text-slate-900 dark:text-slate-100">
                      <div>{row.eventType}</div>
                      <div className="text-xs font-normal text-slate-500 dark:text-slate-400">
                        {row.companyName || `Company #${row.companyId}`}
                      </div>
                    </td>
                    <td className="px-3 text-slate-700 dark:text-slate-300">
                      {row.recipientEmail}
                    </td>
                    <td className="px-3 text-slate-700 dark:text-slate-300">
                      {row.eventRef || '—'}
                    </td>
                    <td className="px-3">
                      <StatusBadge tone={STATUS_TONE[row.status]}>
                        {STATUS_LABEL[row.status]}
                      </StatusBadge>
                    </td>
                    <td className="px-3 tabular-nums text-slate-700 dark:text-slate-300">
                      {row.attemptCount}/{row.maxAttempts}
                    </td>
                    <td className="px-3 text-slate-600 dark:text-slate-400">
                      {row.failureCategory || '—'}
                      {row.isPermanentFailure ? ' (perm)' : ''}
                    </td>
                    <td className="px-3 text-slate-600 dark:text-slate-400">
                      <div>{row.lastAttemptAt ? formatDateTime(row.lastAttemptAt) : '—'}</div>
                      {row.nextAttemptAt &&
                        (row.status === 'failed_retryable' || row.status === 'skipped_unconfigured') && (
                          <div className="text-xs">Next: {formatDateTime(row.nextAttemptAt)}</div>
                        )}
                    </td>
                    <td className="px-3 text-right">
                      <div className="inline-flex items-center gap-1">
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => void handleInspect(row)}
                          aria-label={`Inspect notification ${row.id}`}
                          icon={<Eye className="h-3.5 w-3.5" />}
                        >
                          Inspect
                        </Button>
                        {canRetry(row) && (
                          <Button
                            variant="secondary"
                            size="sm"
                            disabled={retryingId === row.id}
                            onClick={() => void handleRetry(row)}
                            aria-label={`Retry notification ${row.id}`}
                            icon={<RotateCcw className="h-3.5 w-3.5" />}
                          >
                            Retry
                          </Button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {total > 25 && (
          <div className="border-t border-slate-200 px-4 py-2 dark:border-white/[0.08]">
            <Pagination
              page={page}
              pageSize={25}
              total={total}
              onPageChange={setPage}
            />
          </div>
        )}
      </Panel>

      {selected && (
        <ModalShell open onClose={() => setSelected(null)} size="lg">
          <ModalHeader
            title={`Notification #${selected.id} — ${selected.eventType}`}
            onClose={() => setSelected(null)}
          />
          <ModalBody>
          {detailLoading ? (
            <LoadingState label="Loading delivery history…" rows={3} />
          ) : (
            <div className="space-y-3 text-caption">
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <span className="text-slate-500">Status:</span>{' '}
                  <StatusBadge tone={STATUS_TONE[selected.status]}>
                    {STATUS_LABEL[selected.status]}
                  </StatusBadge>
                </div>
                <div>
                  <span className="text-slate-500">Recipient:</span>{' '}
                  <span className="font-medium">{selected.recipientEmail}</span>
                </div>
                <div>
                  <span className="text-slate-500">Reference:</span>{' '}
                  <span>{selected.eventRef || '—'}</span>
                </div>
                <div>
                  <span className="text-slate-500">Attempts:</span>{' '}
                  <span>
                    {selected.attemptCount}/{selected.maxAttempts}
                  </span>
                </div>
                <div>
                  <span className="text-slate-500">Failure category:</span>{' '}
                  <span>{selected.failureCategory || '—'}</span>
                </div>
                <div>
                  <span className="text-slate-500">Provider msg ID:</span>{' '}
                  <span>{selected.providerMessageId || '—'}</span>
                </div>
              </div>

              {selected.lastError && (
                <InlineAlert tone={selected.isPermanentFailure ? 'error' : 'warning'}>
                  {selected.lastError}
                </InlineAlert>
              )}

              {selected.bodyText && (
                <div>
                  <div className="mb-1 font-medium text-slate-700 dark:text-slate-300">
                    Message preview
                  </div>
                  <pre className="max-h-40 overflow-auto whitespace-pre-wrap rounded border border-slate-200 bg-slate-50 p-2 text-xs text-slate-700 dark:border-white/[0.08] dark:bg-white/[0.02] dark:text-slate-300">
                    {selected.bodyText}
                  </pre>
                </div>
              )}

              <div>
                <div className="mb-1 font-medium text-slate-700 dark:text-slate-300">
                  Attempt history ({selected.attemptHistory.length})
                </div>
                {selected.attemptHistory.length === 0 ? (
                  <p className="text-slate-500">No delivery attempts recorded yet.</p>
                ) : (
                  <div className="max-h-48 overflow-auto rounded border border-slate-200 dark:border-white/[0.08]">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-slate-50 dark:bg-white/[0.02]">
                        <tr>
                          <th className="px-2 py-1 font-medium">#</th>
                          <th className="px-2 py-1 font-medium">At</th>
                          <th className="px-2 py-1 font-medium">Outcome</th>
                          <th className="px-2 py-1 font-medium">Detail</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200 dark:divide-white/[0.06]">
                        {selected.attemptHistory.map((h, i) => (
                          <tr key={i}>
                            <td className="px-2 py-1 tabular-nums">{h.attempt}</td>
                            <td className="px-2 py-1">{formatDateTime(h.at)}</td>
                            <td className="px-2 py-1">{h.outcome}</td>
                            <td className="px-2 py-1">{h.error || h.providerMessageId || '—'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

            </div>
          )}
          </ModalBody>
          {!detailLoading && (
            <ModalFooter
              right={
                <div className="flex justify-end gap-2">
                  {canRetry(selected) && (
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={retryingId === selected.id}
                      onClick={() => void handleRetry(selected)}
                      icon={<RotateCcw className="h-3.5 w-3.5" />}
                    >
                      Retry notification
                    </Button>
                  )}
                  <Button variant="primary" size="sm" onClick={() => setSelected(null)}>
                    Close
                  </Button>
                </div>
              }
            />
          )}
        </ModalShell>
      )}
    </div>
  );
};
