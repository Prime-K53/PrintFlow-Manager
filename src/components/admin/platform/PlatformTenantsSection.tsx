import React, { useCallback, useEffect, useState } from 'react';
import { RefreshCw, Search } from 'lucide-react';
import {
  platformSubscriptionsApi,
  type PlatformCompanyRow,
  type PlatformPlan,
} from '../../../services/platformSubscriptionsApi';
import {
  ResponsiveTable,
  type ResponsiveTableColumn,
  type ResponsiveSortDirection,
} from '../../../design-system';
import {
  Button,
  EmptyState,
  ErrorState,
  Input,
  Select,
  StatusBadge,
} from '../../common/ui';
import { Pagination } from '../../common/Pagination';
import {
  extractApiErrorInfo,
  formatActivationSource,
  formatShortDate,
  getPermittedLifecycleActions,
  getStatusMeta,
  LIFECYCLE_ACTION_META,
  type LifecycleAction,
} from './subscriptionUiHelpers';

interface PlatformTenantsSectionProps {
  plans: PlatformPlan[];
  initialStatusFilter?: string;
  refreshTick: number;
  onOpenCompanyDetail: (companyId: number, initialAction?: LifecycleAction | null) => void;
}

type CompanySortBy = 'id' | 'name' | 'createdAt' | 'periodEnd' | 'trialEnd' | 'status';

export const PlatformTenantsSection: React.FC<PlatformTenantsSectionProps> = ({
  plans,
  initialStatusFilter = '',
  refreshTick,
  onOpenCompanyDetail,
}) => {
  const [rows, setRows] = useState<PlatformCompanyRow[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [limit, setLimit] = useState(25);
  const [searchInput, setSearchInput] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState(initialStatusFilter);
  const [classificationFilter, setClassificationFilter] = useState('');
  const [planSlugFilter, setPlanSlugFilter] = useState('');
  const [sortBy, setSortBy] = useState<CompanySortBy>('id');
  const [sortDir, setSortDir] = useState<ResponsiveSortDirection>('asc');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setStatusFilter(initialStatusFilter);
    setPage(1);
  }, [initialStatusFilter]);

  const loadCompanies = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await platformSubscriptionsApi.listCompanies({
        page,
        limit,
        ...(statusFilter ? { status: statusFilter } : {}),
        ...(classificationFilter ? { classification: classificationFilter } : {}),
        ...(planSlugFilter ? { planSlug: planSlugFilter } : {}),
        ...(searchQuery ? { search: searchQuery } : {}),
        sortBy,
        sortDir,
      });
      setRows(res.companies);
      setTotal(res.pagination.total);
    } catch (err) {
      setError(extractApiErrorInfo(err).message);
    } finally {
      setLoading(false);
    }
  }, [page, limit, statusFilter, classificationFilter, planSlugFilter, searchQuery, sortBy, sortDir]);

  useEffect(() => {
    void loadCompanies();
  }, [loadCompanies, refreshTick]);

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setPage(1);
    setSearchQuery(searchInput.trim());
  };

  const handleResetFilters = () => {
    setSearchInput('');
    setSearchQuery('');
    setStatusFilter('');
    setClassificationFilter('');
    setPlanSlugFilter('');
    setPage(1);
  };

  const handleSortChange = (nextKey: string, nextDir: ResponsiveSortDirection) => {
    setSortBy(nextKey as CompanySortBy);
    setSortDir(nextDir);
    setPage(1);
  };

  const columns: ResponsiveTableColumn<PlatformCompanyRow>[] = [
    {
      id: 'name',
      header: 'Company',
      priority: 'identity',
      sortKey: 'name',
      renderCell: row => (
        <div className="min-w-0">
          <button
            type="button"
            onClick={e => {
              e.stopPropagation();
              onOpenCompanyDetail(row.id);
            }}
            className="text-left font-semibold text-slate-900 hover:text-brand-600 hover:underline dark:text-slate-100 dark:hover:text-brand-400"
          >
            {row.name}
          </button>
          <div className="text-2xs text-slate-500 dark:text-slate-400">
            {row.slug} · #{row.id}
            {row.account_classification === 'test_demo' ? ' · Test / Demo' : ''}
          </div>
        </div>
      ),
    },
    {
      id: 'plan',
      header: 'Current plan',
      priority: 'secondary',
      renderCell: row => (
        <div className="text-xs">
          <div className="font-medium text-slate-900 dark:text-slate-100">
            {row.plan_display_name || (row.account_classification === 'test_demo' ? 'Test / Demo' : 'None')}
          </div>
          {row.billing_cycle && (
            <div className="text-2xs capitalize text-slate-500 dark:text-slate-400">
              {row.billing_cycle}
            </div>
          )}
        </div>
      ),
    },
    {
      id: 'status',
      header: 'Status',
      priority: 'state',
      sortKey: 'status',
      renderCell: row => {
        const displayStatus = row.effective_status ?? row.subscription_status;
        const overrideEffective = row.admin_override_is_effective ?? Boolean(row.admin_override_active);
        const meta = getStatusMeta(
          displayStatus ?? (row.account_classification === 'test_demo' ? 'test_demo' : 'missing')
        );
        return (
          <div className="space-y-0.5">
            <StatusBadge tone={meta.tone} showIcon>
              {meta.label}
            </StatusBadge>
            {overrideEffective && (
              <div className="text-2xs font-medium text-amber-700 dark:text-amber-400">
                Override active
              </div>
            )}
            {row.cancel_at_period_end && displayStatus !== 'cancelled' && (
              <div className="text-2xs text-slate-500 dark:text-slate-400">
                Cancels at period end
              </div>
            )}
          </div>
        );
      },
    },
    {
      id: 'created',
      header: 'Created',
      priority: 'secondary',
      sortKey: 'createdAt',
      renderCell: row => (
        <span className="whitespace-nowrap font-mono text-2xs tabular-nums text-slate-700 dark:text-slate-300">
          {formatShortDate(row.created_at)}
        </span>
      ),
    },
    {
      id: 'expires',
      header: 'Expiration',
      priority: 'secondary',
      sortKey: 'periodEnd',
      renderCell: row => {
        const endDate =
          row.subscription_status === 'trial'
            ? row.trial_ends_at
            : row.current_period_end ?? row.trial_ends_at;
        return (
          <span className="whitespace-nowrap font-mono text-2xs tabular-nums text-slate-700 dark:text-slate-300">
            {formatShortDate(endDate)}
          </span>
        );
      },
    },
    {
      id: 'source',
      header: 'Access source',
      priority: 'secondary',
      renderCell: row => (
        <span className="text-xs text-slate-700 dark:text-slate-300">
          {formatActivationSource(row.last_activation_source)}
        </span>
      ),
    },
    {
      id: 'actions',
      header: 'Actions',
      priority: 'value',
      align: 'right',
      renderCell: row => {
        const permitted = getPermittedLifecycleActions(
          row.subscription_status,
          Boolean(row.subscription_id)
        );
        const primaryAction = permitted.includes('activate')
          ? 'activate'
          : permitted.includes('reactivate')
            ? 'reactivate'
            : permitted.includes('renew')
              ? 'renew'
              : null;
        return (
          <div
            className="flex flex-wrap items-center justify-end gap-1.5"
            onClick={e => e.stopPropagation()}
          >
            <Button
              variant="secondary"
              size="sm"
              onClick={() => onOpenCompanyDetail(row.id)}
            >
              Details
            </Button>
            {primaryAction && (
              <Button
                variant="primary"
                size="sm"
                onClick={() => onOpenCompanyDetail(row.id, primaryAction)}
              >
                {LIFECYCLE_ACTION_META[primaryAction].label}
              </Button>
            )}
          </div>
        );
      },
    },
  ];

  const toolbar = (
    <div className="flex flex-col gap-3 border-b border-slate-200 px-4 py-3 lg:flex-row lg:items-center lg:justify-between dark:border-white/[0.08]">
      <form onSubmit={handleSearchSubmit} className="flex w-full max-w-sm items-center gap-2">
        <div className="relative flex-1">
          <Search
            className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400"
            aria-hidden="true"
          />
          <Input
            type="search"
            aria-label="Search companies by name or slug"
            placeholder="Search company name or slug…"
            value={searchInput}
            onChange={e => setSearchInput(e.target.value)}
            className="pl-8"
          />
        </div>
        <Button type="submit" variant="secondary" size="sm">
          Search
        </Button>
      </form>

      <div className="flex flex-wrap items-center gap-2">
        <Select
          aria-label="Filter by subscription status"
          value={statusFilter}
          onChange={e => {
            setStatusFilter(e.target.value);
            setPage(1);
          }}
          className="w-auto min-w-[148px]"
        >
          <option value="">All statuses</option>
          <option value="active">Active</option>
          <option value="trial">Trial</option>
          <option value="grace">Grace period</option>
          <option value="read_only">Expired (Read-only)</option>
          <option value="pending_payment">Pending payment</option>
          <option value="suspended">Suspended</option>
          <option value="cancelled">Cancelled</option>
          <option value="missing">No subscription</option>
        </Select>

        <Select
          aria-label="Filter by classification"
          value={classificationFilter}
          onChange={e => {
            setClassificationFilter(e.target.value);
            setPage(1);
          }}
          className="w-auto min-w-[138px]"
        >
          <option value="">All classifications</option>
          <option value="production">Production</option>
          <option value="test_demo">Test / Demo</option>
        </Select>

        <Select
          aria-label="Filter by plan"
          value={planSlugFilter}
          onChange={e => {
            setPlanSlugFilter(e.target.value);
            setPage(1);
          }}
          className="w-auto min-w-[132px]"
        >
          <option value="">All plans</option>
          {plans.map(p => (
            <option key={p.id} value={p.slug}>
              {p.displayName}
            </option>
          ))}
        </Select>

        <Button
          variant="ghost"
          size="sm"
          onClick={() => void loadCompanies()}
          disabled={loading}
          icon={<RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />}
        >
          Refresh
        </Button>
      </div>
    </div>
  );

  if (error && rows.length === 0) {
    return (
      <div className="space-y-4">
        <div className="surface overflow-hidden">{toolbar}</div>
        <ErrorState
          title="Unable to load tenant subscriptions"
          message={error}
          onRetry={() => void loadCompanies()}
        />
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {error && (
        <ErrorState
          title="Refresh failed — showing previous results"
          message={error}
          onRetry={() => void loadCompanies()}
        />
      )}

      <ResponsiveTable<PlatformCompanyRow>
        data={rows}
        getRowKey={r => r.id}
        columns={columns}
        compact
        loading={loading}
        toolbar={toolbar}
        sortKey={sortBy}
        sortDir={sortDir}
        onSortChange={handleSortChange}
        sortLabel="Sort tenants"
        sortOptions={[
          { value: 'id', label: 'Tenant ID', defaultDir: 'asc' },
          { value: 'name', label: 'Company Name', defaultDir: 'asc' },
          { value: 'status', label: 'Status', defaultDir: 'asc' },
          { value: 'createdAt', label: 'Created Date', defaultDir: 'desc' },
          { value: 'periodEnd', label: 'Expiration Date', defaultDir: 'asc' },
        ]}
        onRowClick={row => onOpenCompanyDetail(row.id)}
        cardTitle={row => row.name}
        cardStatus={row => {
          const displayStatus = row.effective_status ?? row.subscription_status;
          const meta = getStatusMeta(
            displayStatus ?? (row.account_classification === 'test_demo' ? 'test_demo' : 'missing')
          );
          return (
            <StatusBadge tone={meta.tone} showIcon>
              {meta.label}
            </StatusBadge>
          );
        }}
        cardMeta={row =>
          `${row.plan_display_name || 'No plan'} · Ends ${formatShortDate(row.current_period_end ?? row.trial_ends_at)}`
        }
        getDetails={row => ({
          title: row.name,
          subtitle: `${row.slug} · Tenant #${row.id}`,
          fields: [
            { label: 'Plan', value: row.plan_display_name || 'None' },
            { label: 'Access source', value: formatActivationSource(row.last_activation_source) },
            { label: 'Created', value: formatShortDate(row.created_at), mono: true },
            {
              label: 'Expiration',
              value: formatShortDate(row.current_period_end ?? row.trial_ends_at),
              mono: true,
            },
          ],
          onOpenFull: () => onOpenCompanyDetail(row.id),
          openFullLabel: 'Open subscription details',
        })}
        emptyMessage={
          <EmptyState
            title="No matching tenants found"
            description="Adjust your search term or clear the active status, classification, or plan filters."
            action={
              (searchQuery || statusFilter || classificationFilter || planSlugFilter) ? (
                <Button variant="secondary" size="sm" onClick={handleResetFilters}>
                  Clear filters
                </Button>
              ) : undefined
            }
          />
        }
        footer={
          <Pagination
            page={page}
            pageSize={limit}
            total={total}
            onPageChange={setPage}
            onPageSizeChange={size => {
              setLimit(size);
              setPage(1);
            }}
            pageSizeOptions={[10, 25, 50, 100]}
            label="tenants"
          />
        }
      />

      <p className="text-2xs text-slate-500 dark:text-slate-400">
        Note: The list endpoint exposes company creation date and last access source; open <strong>Details</strong> to inspect exact subscription start date, invoice status, and payment history.
      </p>
    </div>
  );
};
