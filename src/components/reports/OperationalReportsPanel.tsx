import React, { useCallback, useEffect, useState } from 'react';
import { Download, Printer, RefreshCw } from 'lucide-react';
import { useAccounting } from '../../context/AccountingContext';
import { financeControlsApi } from '../../services/financeControlsApi';
import { formatCurrency } from '../../utils/currency';
import { useResponsiveHeader } from '../../hooks/useResponsiveHeader';
import { MobileRecordCard } from '../common/ui';
import { OperationalControlSummaryPanel } from './OperationalControlSummaryPanel';
import {
  openInventoryRecord,
  openInvoiceRecord,
  openJobRecord,
  openQuoteRecord,
} from '../../services/recordNavigation';

export const OPERATIONAL_REPORT_OPTIONS = [
  { key: 'operationalControlSummary', label: 'Operational Control Summary' },
  { key: 'jobProfitability', label: 'Printing Job Profitability' },
  { key: 'wipAging', label: 'WIP Aging' },
  { key: 'spoilage', label: 'Printing Spoilage' },
  { key: 'estimateVsActual', label: 'Estimate vs Actual' },
  { key: 'inventoryValuation', label: 'Inventory Valuation' },
  { key: 'cogsReconciliation', label: 'COGS Reconciliation' },
] as const;

export const SCHEDULE_KEY_BY_REPORT: Record<string, string> = {
  jobProfitability: 'job_profitability',
  wipAging: 'wip_aging',
  spoilage: 'printing_spoilage',
  estimateVsActual: 'estimate_vs_actual',
  inventoryValuation: 'inventory_valuation',
  cogsReconciliation: 'cogs_reconciliation',
};

type ReportColumnFormat = 'money' | 'pct' | 'text';
interface ReportColumnDef {
  key: string;
  label: string;
  format?: ReportColumnFormat;
}

const REPORT_COLUMNS: Record<string, ReportColumnDef[]> = {
  jobProfitability: [
    { key: 'jobNumber', label: 'Job' },
    { key: 'customerName', label: 'Customer' },
    { key: 'status', label: 'Status' },
    { key: 'jobDate', label: 'Date' },
    { key: 'invoicedRevenue', label: 'Revenue', format: 'money' },
    { key: 'actualCost', label: 'Actual cost', format: 'money' },
    { key: 'realizedProfit', label: 'Profit', format: 'money' },
    { key: 'realizedMarginPct', label: 'Margin %', format: 'pct' },
    { key: 'budgetVariance', label: 'Budget variance', format: 'money' },
    { key: 'quotedPrice', label: 'Quoted', format: 'money' },
    { key: 'actualMaterialCost', label: 'Material', format: 'money' },
    { key: 'actualLabourCost', label: 'Labour', format: 'money' },
    { key: 'actualMachineCost', label: 'Machine', format: 'money' },
    { key: 'actualWasteCost', label: 'Waste', format: 'money' },
    { key: 'invoiceNumber', label: 'Invoice' },
    { key: 'orderedQty', label: 'Ordered' },
    { key: 'invoicedQty', label: 'Invoiced qty' },
    { key: 'deliveredQty', label: 'Delivered' },
  ],
  wipAging: [
    { key: 'jobNumber', label: 'Job' },
    { key: 'customerName', label: 'Customer' },
    { key: 'status', label: 'Status' },
    { key: 'jobDate', label: 'Date' },
    { key: 'ageDays', label: 'Age (days)' },
    { key: 'wipBalance', label: 'WIP balance', format: 'money' },
    { key: 'wipAccumulated', label: 'Accumulated', format: 'money' },
    { key: 'wipRelieved', label: 'Relieved', format: 'money' },
    { key: 'title', label: 'Title' },
  ],
  spoilage: [
    { key: 'jobNumber', label: 'Job' },
    { key: 'status', label: 'Status' },
    { key: 'spoilagePct', label: 'Spoilage %', format: 'pct' },
    { key: 'totalSpoilageCost', label: 'Spoilage cost', format: 'money' },
    { key: 'spoilageMaterialCost', label: 'Material cost', format: 'money' },
    { key: 'machineClickCost', label: 'Click cost', format: 'money' },
    { key: 'wasteCost', label: 'Waste cost', format: 'money' },
    { key: 'paperCost', label: 'Paper cost', format: 'money' },
    { key: 'spoilageSheets', label: 'Spoilage sheets' },
    { key: 'goodSheets', label: 'Good sheets' },
    { key: 'wasteUsageQty', label: 'Waste qty' },
    { key: 'sheetsUsed', label: 'Sheets used' },
  ],
  estimateVsActual: [
    { key: 'estimateNumber', label: 'Estimate' },
    { key: 'title', label: 'Customer / title' },
    { key: 'estimateStatus', label: 'Status' },
    { key: 'jobNumber', label: 'Job' },
    { key: 'estimatedCost', label: 'Estimated', format: 'money' },
    { key: 'actualCost', label: 'Actual', format: 'money' },
    { key: 'costVariance', label: 'Variance', format: 'money' },
    { key: 'estimatedProfit', label: 'Est. profit', format: 'money' },
    { key: 'actualProfit', label: 'Actual profit', format: 'money' },
    { key: 'quotedPrice', label: 'Quoted', format: 'money' },
    { key: 'invoicedRevenue', label: 'Invoiced', format: 'money' },
    { key: 'invoiceNumber', label: 'Invoice' },
    { key: 'estimateDate', label: 'Date' },
  ],
  inventoryValuation: [
    { key: 'sku', label: 'SKU' },
    { key: 'name', label: 'Name' },
    { key: 'itemType', label: 'Type' },
    { key: 'onHand', label: 'On hand' },
    { key: 'reservedQty', label: 'Reserved' },
    { key: 'avgCost', label: 'Unit cost', format: 'money' },
    { key: 'value', label: 'Value', format: 'money' },
    { key: 'openLotCount', label: 'Open lots' },
    { key: 'oldestOpenLotCost', label: 'Oldest lot cost', format: 'money' },
    { key: 'assetAccountCode', label: 'GL account' },
  ],
  cogsReconciliation: [],
};

function humanizeReportKey(key: string): string {
  return key
    .replace(/([A-Z])/g, ' $1')
    .replace(/[_-]+/g, ' ')
    .replace(/^./, c => c.toUpperCase())
    .trim();
}

function panelClass(): string {
  return 'rounded-xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900';
}

export interface OperationalReportsPanelProps {
  /** Initial report key to open. */
  initialReportKey?: string;
  /** When set, locks the panel to a single report (e.g. Printing Spoilage in Production). */
  fixedReportKey?: string;
  /** Exclude specific report keys from the selector (e.g. hide spoilage when moved to Production). */
  excludeKeys?: string[];
}

export const OperationalReportsPanel: React.FC<OperationalReportsPanelProps> = ({
  initialReportKey,
  fixedReportKey,
  excludeKeys,
}) => {
  const { width } = useResponsiveHeader();
  const isMobileLayout = width < 1200;
  const { companyProfile, setCurrentView } = useAccounting();
  const currency = companyProfile.currency || 'MWK';

  const options = fixedReportKey
    ? OPERATIONAL_REPORT_OPTIONS.filter(o => o.key === fixedReportKey)
    : OPERATIONAL_REPORT_OPTIONS.filter(o => !(excludeKeys ?? []).includes(o.key));

  const defaultKey = fixedReportKey ?? initialReportKey ?? options[0]?.key ?? 'operationalControlSummary';
  const [reportKey, setReportKey] = useState<string>(defaultKey);
  const [report, setReport] = useState<any>(null);
  const [reportStartDate, setReportStartDate] = useState('');
  const [reportEndDate, setReportEndDate] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadReport = useCallback(
    async (key: string, startDate?: string, endDate?: string) => {
      setReportKey(key);
      if (key === 'operationalControlSummary') {
        setReport(null);
        setError(null);
        return;
      }
      setLoading(true);
      setError(null);
      try {
        const res = await financeControlsApi.getReport(key, {
          startDate: (startDate ?? reportStartDate) || undefined,
          endDate: (endDate ?? reportEndDate) || undefined,
        });
        setReport(res);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setLoading(false);
      }
    },
    [reportEndDate, reportStartDate]
  );

  useEffect(() => {
    if (defaultKey !== 'operationalControlSummary') {
      void loadReport(defaultKey);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [defaultKey]);

  const formatReportValue = (col: ReportColumnDef, value: unknown): string => {
    if (value === null || value === undefined || value === '') return '—';
    if (col.format === 'money') {
      const n = Number(value);
      return Number.isFinite(n) ? formatCurrency(n, currency) : String(value);
    }
    if (col.format === 'pct') {
      const n = Number(value);
      return Number.isFinite(n) ? `${n.toFixed(1)}%` : String(value);
    }
    return typeof value === 'object' ? JSON.stringify(value) : String(value);
  };

  const formatTotalValue = (key: string, value: unknown): string => {
    if (typeof value === 'boolean') return value ? 'Yes' : 'No';
    if (value === null || value === undefined) return '—';
    if (/Pct$/.test(key)) {
      const n = Number(value);
      return Number.isFinite(n) ? `${n.toFixed(1)}%` : String(value);
    }
    if (/Count$/.test(key) || key === 'movementCount') {
      const n = Number(value);
      return Number.isFinite(n) ? n.toLocaleString() : String(value);
    }
    const n = Number(value);
    return Number.isFinite(n) ? formatCurrency(n, currency) : String(value);
  };

  const renderReportDrill = (colKey: string, row: any, display: string): React.ReactNode => {
    const linkClass = 'font-semibold text-brand-700 hover:underline dark:text-brand-300';
    if ((reportKey === 'jobProfitability' || reportKey === 'wipAging' || reportKey === 'spoilage') && colKey === 'jobNumber' && row.jobNumber) {
      return (
        <button
          type="button"
          className={linkClass}
          onClick={() => {
            openJobRecord({ recordId: Number(row.jobId) || undefined, recordNumber: String(row.jobNumber) });
            setCurrentView('production-schedule');
          }}
        >
          {display}
        </button>
      );
    }
    if (reportKey === 'estimateVsActual' && colKey === 'estimateNumber' && row.estimateNumber) {
      return (
        <button
          type="button"
          className={linkClass}
          onClick={() => {
            openQuoteRecord({ recordId: Number(row.estimateId) || undefined, recordNumber: String(row.estimateNumber) });
            setCurrentView('quotes');
          }}
        >
          {display}
        </button>
      );
    }
    if (reportKey === 'estimateVsActual' && colKey === 'jobNumber' && row.jobNumber) {
      return (
        <button
          type="button"
          className={linkClass}
          onClick={() => {
            openJobRecord({ recordNumber: String(row.jobNumber) });
            setCurrentView('production-schedule');
          }}
        >
          {display}
        </button>
      );
    }
    if (reportKey === 'inventoryValuation' && colKey === 'sku' && row.sku) {
      return (
        <button
          type="button"
          className={linkClass}
          onClick={() => {
            openInventoryRecord({ recordId: Number(row.itemId) || undefined, recordNumber: String(row.sku) });
            setCurrentView('inventory');
          }}
        >
          {display}
        </button>
      );
    }
    if (colKey === 'invoiceNumber' && row.invoiceNumber) {
      return (
        <button
          type="button"
          className={linkClass}
          onClick={() => {
            openInvoiceRecord({ invoiceNumber: String(row.invoiceNumber), tab: 'invoices', mode: 'highlight' });
            setCurrentView('invoices');
          }}
        >
          {display}
        </button>
      );
    }
    return display;
  };

  const rows: any[] = Array.isArray(report?.rows) ? report.rows : [];
  const configuredColumns = REPORT_COLUMNS[reportKey] ?? [];
  const columns: ReportColumnDef[] =
    configuredColumns.length > 0
      ? configuredColumns
      : rows.length > 0
        ? Object.keys(rows[0]).slice(0, 12).map(k => ({ key: k, label: humanizeReportKey(k) }))
        : [];

  const exportReportCsv = () => {
    if (!report) return;
    const escape = (v: unknown) => {
      const s = v === null || v === undefined ? '' : String(v);
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    let csv = '';
    if (reportKey === 'cogsReconciliation' && Array.isArray(report.lines)) {
      csv =
        'Account,Code,COGS,Spoilage5100\n' +
        report.lines
          .map((l: any) =>
            [escape(l.accountName), escape(l.accountCode ?? ''), escape(l.cogs), escape(l.isSpoilage5100 ? 'Yes' : 'No')].join(',')
          )
          .join('\n');
    } else {
      const cols = REPORT_COLUMNS[reportKey] ?? [];
      csv =
        cols.map(c => escape(c.label)).join(',') +
        '\n' +
        rows.map((row: any) => cols.map(c => escape(row[c.key] ?? '')).join(',')).join('\n');
    }
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `operational-report-${reportKey}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-4">
      <div className={panelClass()}>
        {!fixedReportKey && (
          <div className="flex flex-wrap gap-2">
            {options.map(opt => (
              <button
                key={opt.key}
                type="button"
                className={`rounded-full px-3 py-1 text-xs font-semibold ${
                  reportKey === opt.key
                    ? 'bg-brand-700 text-white dark:bg-brand-500 dark:text-slate-950'
                    : 'border border-slate-300 text-slate-600 dark:border-slate-700 dark:text-slate-300'
                }`}
                onClick={() => void loadReport(opt.key)}
              >
                {opt.label}
              </button>
            ))}
          </div>
        )}
        {reportKey !== 'operationalControlSummary' && (
          <div className={`${fixedReportKey ? '' : 'mt-3 '}flex flex-wrap items-end gap-2`}>
            <label className="text-xs font-medium text-slate-600 dark:text-slate-300">
              From
              <input
                type="date"
                value={reportStartDate}
                onChange={e => setReportStartDate(e.target.value)}
                className="ml-1.5 rounded border border-slate-300 px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-950"
                aria-label="Report start date"
              />
            </label>
            <label className="text-xs font-medium text-slate-600 dark:text-slate-300">
              To
              <input
                type="date"
                value={reportEndDate}
                onChange={e => setReportEndDate(e.target.value)}
                className="ml-1.5 rounded border border-slate-300 px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-950"
                aria-label="Report end date"
              />
            </label>
            <button
              type="button"
              className="rounded border border-slate-300 px-2.5 py-1 text-xs font-semibold dark:border-slate-700"
              onClick={() => void loadReport(reportKey)}
            >
              Apply range
            </button>
            <span className="text-xs text-slate-500">
              Blank = current year to date. WIP aging &amp; inventory valuation are as-of today.
            </span>
          </div>
        )}
      </div>

      {error && (
        <div className="rounded border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-300">
          {error}
        </div>
      )}

      {reportKey === 'operationalControlSummary' && (
        <OperationalControlSummaryPanel
          initialStartDate={reportStartDate}
          initialEndDate={reportEndDate}
        />
      )}

      {reportKey !== 'operationalControlSummary' && loading && !report && (
        <div className={`${panelClass()} text-xs text-slate-500`}>Loading report…</div>
      )}

      {reportKey !== 'operationalControlSummary' && report && (
        <div className={panelClass()}>
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <h3 className="flex flex-wrap items-center gap-2 text-sm font-bold text-slate-900 dark:text-white">
              {OPERATIONAL_REPORT_OPTIONS.find(o => o.key === reportKey)?.label}
              {report.totals && report.totals.reconciled !== undefined && (
                <span
                  className={`rounded-full px-2 py-0.5 text-xs font-bold ${
                    report.totals.reconciled
                      ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300'
                      : 'bg-rose-100 text-rose-700 dark:bg-rose-900/40 dark:text-rose-300'
                  }`}
                >
                  {report.totals.reconciled ? 'Reconciled' : 'Out of balance'}
                </span>
              )}
            </h3>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                className="inline-flex items-center gap-1 rounded border border-slate-300 px-2 py-1 text-xs dark:border-slate-700"
                onClick={exportReportCsv}
                aria-label="Export CSV"
              >
                <Download size={13} /> Export CSV
              </button>
              <button
                type="button"
                className="inline-flex items-center gap-1 rounded border border-slate-300 px-2 py-1 text-xs dark:border-slate-700"
                onClick={() => window.print()}
                aria-label="Print report"
              >
                <Printer size={13} /> Print
              </button>
              <button
                type="button"
                className="inline-flex items-center gap-1 rounded border border-slate-300 px-2 py-1 text-xs dark:border-slate-700"
                onClick={() => void loadReport(reportKey)}
              >
                <RefreshCw size={13} /> Refresh
              </button>
            </div>
          </div>

          {report.totals && (
            <div className="mb-3 grid grid-cols-2 gap-2 min-[600px]:grid-cols-4" aria-label="Report totals">
              {Object.entries(report.totals).map(([k, v]) => (
                <div key={k} className="rounded-lg bg-slate-50 px-3 py-2 dark:bg-slate-950">
                  <div className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                    {humanizeReportKey(k)}
                  </div>
                  <div
                    className={`font-mono text-sm font-semibold tabular-nums ${
                      k === 'reconciled' || k.startsWith('reconciled')
                        ? v
                          ? 'text-emerald-700 dark:text-emerald-300'
                          : 'text-rose-700 dark:text-rose-300'
                        : 'text-slate-900 dark:text-white'
                    }`}
                  >
                    {formatTotalValue(k, v)}
                  </div>
                </div>
              ))}
            </div>
          )}

          {report.buckets && (
            <div className="mb-3 grid grid-cols-2 gap-2 min-[600px]:grid-cols-5" aria-label="WIP aging buckets">
              {Object.entries(report.buckets).map(([bucket, amount]) => (
                <div key={bucket} className="rounded-lg bg-slate-50 px-3 py-2 dark:bg-slate-950">
                  <div className="text-xs font-semibold uppercase tracking-wide text-slate-500">{bucket} days</div>
                  <div className="font-mono text-sm font-semibold tabular-nums text-slate-900 dark:text-white">
                    {formatCurrency(Number(amount), currency)}
                  </div>
                </div>
              ))}
              {report.totalWip !== undefined && (
                <div className="rounded-lg bg-slate-50 px-3 py-2 dark:bg-slate-950">
                  <div className="text-xs font-semibold uppercase tracking-wide text-slate-500">Total WIP</div>
                  <div className="font-mono text-sm font-semibold tabular-nums text-slate-900 dark:text-white">
                    {formatCurrency(Number(report.totalWip), currency)}
                  </div>
                </div>
              )}
            </div>
          )}

          {Array.isArray(report.lines) && report.lines.length > 0 && (
            <div className="mb-3 surface overflow-hidden">
              <div className="overflow-x-auto">
                <table className="data-table data-table-compact">
                  <thead>
                    <tr>
                      <th>Account</th>
                      <th>Code</th>
                      <th className="text-right">COGS</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.lines.map((line: any, i: number) => (
                      <tr key={i}>
                        <td className="font-medium text-slate-800 dark:text-slate-100">
                          {line.accountName}
                          {line.isSpoilage5100 ? ' (spoilage)' : ''}
                        </td>
                        <td className="font-mono tabular-nums">{line.accountCode ?? ''}</td>
                        <td className="text-right font-mono tabular-nums">
                          {formatCurrency(Number(line.cogs), currency)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {rows.length > 0 ? (
            <>
              <p className="mb-2 text-xs text-slate-500">
                {rows.length} row{rows.length === 1 ? '' : 's'}
                {report.startDate && report.endDate ? ` · ${report.startDate} to ${report.endDate}` : ''}
              </p>
              {isMobileLayout ? (
                <div className="space-y-2">
                  {rows.map((row, i) => (
                    <MobileRecordCard
                      key={i}
                      title={renderReportDrill(
                        columns[0]?.key ?? '',
                        row,
                        columns[0] ? formatReportValue(columns[0], row[columns[0].key]) : `Row #${i + 1}`
                      )}
                      fields={columns.slice(1).map(c => ({
                        label: c.label,
                        value: formatReportValue(c, row[c.key]),
                      }))}
                    />
                  ))}
                </div>
              ) : (
                <div className="surface overflow-hidden">
                  <div className="max-h-[520px] overflow-auto">
                    <table className="data-table data-table-compact">
                      <thead className="sticky top-0 z-10">
                        <tr>
                          {columns.map(c => <th key={c.key}>{c.label}</th>)}
                        </tr>
                      </thead>
                      <tbody>
                        {rows.map((row, i) => (
                          <tr key={i}>
                            {columns.map(c => (
                              <td key={c.key}>
                                {renderReportDrill(c.key, row, formatReportValue(c, row[c.key]))}
                              </td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </>
          ) : (
            <p className="text-xs text-slate-500">No rows returned for this range.</p>
          )}
        </div>
      )}
    </div>
  );
};
