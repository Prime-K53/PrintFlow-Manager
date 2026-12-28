import React, { useCallback, useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import {
  platformSubscriptionsApi,
  type SubscriptionAuditEventRow,
} from '../../../services/platformSubscriptionsApi';
import {
  Button,
  EmptyState,
  ErrorState,
  Input,
  LoadingState,
  Panel,
  Select,
} from '../../common/ui';
import { Pagination } from '../../common/Pagination';
import { extractApiErrorInfo, formatDateTime } from './subscriptionUiHelpers';

interface PlatformAuditSectionProps {
  refreshTick: number;
  onInspectCompany: (companyId: number) => void;
}

export const PlatformAuditSection: React.FC<PlatformAuditSectionProps> = ({
  refreshTick,
  onInspectCompany,
}) => {
  const [events, setEvents] = useState<SubscriptionAuditEventRow[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [entityType, setEntityType] = useState('');
  const [eventTypeInput, setEventTypeInput] = useState('');
  const [eventTypeFilter, setEventTypeFilter] = useState('');
  const [companyIdInput, setCompanyIdInput] = useState('');
  const [companyIdFilter, setCompanyIdFilter] = useState<number | undefined>(undefined);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadAudit = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await platformSubscriptionsApi.listAuditEvents({
        page,
        limit: 25,
        ...(entityType ? { entityType } : {}),
        ...(eventTypeFilter ? { eventType: eventTypeFilter } : {}),
        ...(companyIdFilter ? { companyId: companyIdFilter } : {}),
      });
      setEvents(res.events);
      setTotal(res.pagination.total);
    } catch (err) {
      setError(extractApiErrorInfo(err).message);
    } finally {
      setLoading(false);
    }
  }, [page, entityType, eventTypeFilter, companyIdFilter]);

  useEffect(() => {
    void loadAudit();
  }, [loadAudit, refreshTick]);

  const handleApplyFilters = (e: React.FormEvent) => {
    e.preventDefault();
    const parsedId = Number(companyIdInput.trim());
    setCompanyIdFilter(
      companyIdInput.trim() && Number.isInteger(parsedId) && parsedId > 0 ? parsedId : undefined
    );
    setEventTypeFilter(eventTypeInput.trim());
    setPage(1);
  };

  return (
    <Panel
      title="Platform subscription audit log"
      description="Immutable record of lifecycle transitions, overrides, plan changes, and manual payment decisions."
      actions={
        <Button
          variant="secondary"
          size="sm"
          onClick={() => void loadAudit()}
          disabled={loading}
          icon={<RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />}
        >
          Refresh
        </Button>
      }
      bodyClassName="p-0"
    >
      <form
        onSubmit={handleApplyFilters}
        className="flex flex-wrap items-center gap-2 border-b border-slate-200 px-4 py-3 dark:border-white/[0.08]"
      >
        <Select
          aria-label="Filter audit log by entity type"
          value={entityType}
          onChange={e => {
            setEntityType(e.target.value);
            setPage(1);
          }}
          className="w-auto min-w-[150px]"
        >
          <option value="">All entities</option>
          <option value="subscription">Subscription</option>
          <option value="plan">Plan</option>
          <option value="payment_submission">Payment submission</option>
          <option value="invoice">Invoice</option>
        </Select>
        <Input
          type="text"
          aria-label="Filter by event type"
          placeholder="Event type (exact)…"
          value={eventTypeInput}
          onChange={e => setEventTypeInput(e.target.value)}
          className="w-48"
        />
        <Input
          type="number"
          min={1}
          step={1}
          mono
          aria-label="Filter by tenant ID"
          placeholder="Tenant ID"
          value={companyIdInput}
          onChange={e => setCompanyIdInput(e.target.value)}
          className="w-28"
        />
        <Button type="submit" variant="secondary" size="sm">
          Apply
        </Button>
        {(entityType || eventTypeFilter || companyIdFilter) && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => {
              setEntityType('');
              setEventTypeInput('');
              setEventTypeFilter('');
              setCompanyIdInput('');
              setCompanyIdFilter(undefined);
              setPage(1);
            }}
          >
            Clear
          </Button>
        )}
      </form>

      {loading && events.length === 0 ? (
        <LoadingState label="Loading subscription audit events…" rows={5} immediate />
      ) : error && events.length === 0 ? (
        <ErrorState
          title="Unable to load audit log"
          message={error}
          onRetry={() => void loadAudit()}
        />
      ) : events.length === 0 ? (
        <EmptyState
          title="No matching audit events"
          description="Try clearing the active filters or perform an administrative action to record events."
        />
      ) : (
        <>
          <div className="overflow-x-auto">
            <table className="data-table data-table-compact w-full">
              <thead>
                <tr>
                  <th className="text-left">Timestamp</th>
                  <th className="text-left">Event</th>
                  <th className="text-left">Tenant</th>
                  <th className="text-left">Actor</th>
                  <th className="text-left">Reason</th>
                </tr>
              </thead>
              <tbody>
                {events.map(ev => (
                  <tr key={ev.id}>
                    <td className="whitespace-nowrap font-mono text-2xs tabular-nums">
                      {formatDateTime(ev.created_at)}
                    </td>
                    <td>
                      <div className="font-mono text-2xs font-medium text-slate-900 dark:text-slate-100">
                        {ev.event_type}
                      </div>
                      <div className="text-2xs text-slate-500">
                        {ev.entity_type}
                        {ev.entity_id ? ` #${ev.entity_id}` : ''}
                      </div>
                    </td>
                    <td className="font-mono text-2xs tabular-nums">
                      {ev.company_id ? (
                        <button
                          type="button"
                          onClick={() => onInspectCompany(ev.company_id!)}
                          className="text-brand-600 hover:underline dark:text-brand-400"
                        >
                          Tenant #{ev.company_id}
                        </button>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td className="text-2xs">
                      <div>{ev.actor_username || 'system'}</div>
                      <div className="text-slate-500">{ev.actor_scope}</div>
                    </td>
                    <td className="text-xs text-slate-700 dark:text-slate-300">
                      {ev.reason || '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Pagination
            page={page}
            pageSize={25}
            total={total}
            onPageChange={setPage}
            label="audit events"
          />
        </>
      )}
    </Panel>
  );
};
