import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Download, RefreshCw } from 'lucide-react';
import { useAuth } from '../../../context/AuthContext';
import {
  platformSubscriptionsApi,
  type PlatformInvoiceRow,
  type PlatformPaymentRow,
  type PlatformRefundRow,
  type PlatformReversalRow,
  type SubscriptionAuditEventRow,
} from '../../../services/platformSubscriptionsApi';
import {
  InvoiceAdjustmentModal,
  RecordPayoutModal,
  RequestRefundModal,
  RequestReversalModal,
  SettlementDecisionModal,
  type SettlementDecisionTarget,
} from './PlatformSettlementModals';
import {
  Button,
  EmptyState,
  ErrorState,
  FormField,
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
  Tabs,
  Textarea,
} from '../../common/ui';
import { Pagination } from '../../common/Pagination';
import {
  extractApiErrorInfo,
  formatDateTime,
  formatMoneyString,
  moneyEqual,
} from './subscriptionUiHelpers';

export type PaymentTab = 'pending' | 'history' | 'invoices' | 'reversals' | 'refunds';

const REJECTION_REASON_PRESETS = [
  'Reference not found on bank/mobile-money statement',
  'Amount does not match invoice total',
  'Unreadable or invalid payment receipt',
  'Duplicate payment reference already used',
  'Invoice is no longer eligible for activation',
];

const PAYMENT_METHOD_OPTIONS = [
  { value: '', label: 'All methods' },
  { value: 'bank_transfer', label: 'Bank transfer' },
  { value: 'airtel_money', label: 'Airtel Money' },
  { value: 'tnm_mpamba', label: 'TNM Mpamba' },
  { value: 'cash_deposit', label: 'Cash deposit' },
  { value: 'cheque', label: 'Cheque' },
  { value: 'other', label: 'Other' },
];

interface PlatformPaymentsSectionProps {
  refreshTick: number;
  initialSubTab?: PaymentTab;
  initialInvoiceEligibility?: 'all' | 'ineligible';
  jumpNonce?: number;
  onPaymentDecided: (message: string) => void;
}

function invoiceStatusTone(status: string): 'success' | 'warning' | 'danger' | 'info' | 'neutral' {
  switch (status) {
    case 'paid':
      return 'success';
    case 'open':
      return 'info';
    case 'partially_paid':
    case 'pending_verification':
      return 'warning';
    case 'reversed':
    case 'rejected':
      return 'danger';
    case 'void':
    case 'cancelled':
    default:
      return 'neutral';
  }
}

function reversalTone(status: string): 'success' | 'warning' | 'danger' | 'info' | 'neutral' {
  if (status === 'approved') return 'danger';
  if (status === 'pending_approval') return 'warning';
  return 'neutral';
}

function refundTone(status: string): 'success' | 'warning' | 'danger' | 'info' | 'neutral' {
  if (status === 'paid') return 'success';
  if (status === 'approved') return 'info';
  if (status === 'requested') return 'warning';
  return 'neutral';
}

export const PlatformPaymentsSection: React.FC<PlatformPaymentsSectionProps> = ({
  refreshTick,
  initialSubTab = 'pending',
  initialInvoiceEligibility = 'all',
  jumpNonce = 0,
  onPaymentDecided,
}) => {
  const { user } = useAuth();
  const [subTab, setSubTab] = useState<PaymentTab>(initialSubTab);

  // Pending payments state & filters
  const [pendingRows, setPendingRows] = useState<PlatformPaymentRow[]>([]);
  const [pendingTotal, setPendingTotal] = useState(0);
  const [pendingPage, setPendingPage] = useState(1);
  const [pendingSearch, setPendingSearch] = useState('');
  const [pendingMethod, setPendingMethod] = useState('');
  const [pendingMismatchOnly, setPendingMismatchOnly] = useState(false);
  const [pendingLoading, setPendingLoading] = useState(true);
  const [pendingError, setPendingError] = useState<string | null>(null);

  // Verification history state & filters
  const [historyRows, setHistoryRows] = useState<PlatformPaymentRow[]>([]);
  const [historyTotal, setHistoryTotal] = useState(0);
  const [historyPage, setHistoryPage] = useState(1);
  const [historyStatusFilter, setHistoryStatusFilter] = useState<'approved' | 'rejected' | ''>('');
  const [historyMethod, setHistoryMethod] = useState('');
  const [historySearch, setHistorySearch] = useState('');
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);

  // Invoices audit & void state & filters
  const [invoiceRows, setInvoiceRows] = useState<PlatformInvoiceRow[]>([]);
  const [invoiceTotal, setInvoiceTotal] = useState(0);
  const [invoicePage, setInvoicePage] = useState(1);
  const [invoiceStatusFilter, setInvoiceStatusFilter] = useState('actionable');
  const [invoiceTypeFilter, setInvoiceTypeFilter] = useState('');
  const [invoiceEligibilityFilter, setInvoiceEligibilityFilter] = useState<'all' | 'eligible' | 'ineligible'>(
    initialInvoiceEligibility
  );
  const [invoiceSearch, setInvoiceSearch] = useState('');
  const [ineligibleOpenCount, setIneligibleOpenCount] = useState(0);
  const [invoicesLoading, setInvoicesLoading] = useState(false);
  const [invoicesError, setInvoicesError] = useState<string | null>(null);
  const [downloadingInvoicePdfId, setDownloadingInvoicePdfId] = useState<number | null>(null);
  const [invoicePdfError, setInvoicePdfError] = useState<string | null>(null);

  // Reversals & refunds queues
  const [reversals, setReversals] = useState<PlatformReversalRow[]>([]);
  const [reversalsStatusFilter, setReversalsStatusFilter] = useState('');
  const [reversalsLoading, setReversalsLoading] = useState(false);
  const [reversalsError, setReversalsError] = useState<string | null>(null);

  const [refunds, setRefunds] = useState<PlatformRefundRow[]>([]);
  const [refundsStatusFilter, setRefundsStatusFilter] = useState('');
  const [refundsLoading, setRefundsLoading] = useState(false);
  const [refundsError, setRefundsError] = useState<string | null>(null);

  // Settlement modals
  const [reversalRequestPayment, setReversalRequestPayment] = useState<PlatformPaymentRow | null>(null);
  const [refundRequestPayment, setRefundRequestPayment] = useState<PlatformPaymentRow | null>(null);
  const [payoutTarget, setPayoutTarget] = useState<PlatformRefundRow | null>(null);
  const [settlementDecision, setSettlementDecision] = useState<SettlementDecisionTarget | null>(null);
  const [adjustInvoice, setAdjustInvoice] = useState<PlatformInvoiceRow | null>(null);
  const [downloadingReceiptId, setDownloadingReceiptId] = useState<number | null>(null);

  // Payment detail & verification modal
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [detail, setDetail] = useState<{
    payment: PlatformPaymentRow;
    auditEvents: SubscriptionAuditEventRow[];
    reversals?: PlatformReversalRow[];
    refunds?: PlatformRefundRow[];
  } | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [evidenceError, setEvidenceError] = useState<string | null>(null);
  const [downloadingEvidence, setDownloadingEvidence] = useState(false);

  // Verification decision modal
  const [decisionMode, setDecisionMode] = useState<'approve' | 'reject' | null>(null);
  const [decisionConfirmed, setDecisionConfirmed] = useState(false);
  const [rejectionReason, setRejectionReason] = useState('');
  const [decisionError, setDecisionError] = useState<string | null>(null);
  const [decisionBusy, setDecisionBusy] = useState(false);
  const decisionInFlightRef = useRef(false);

  // Void invoice modal
  const [voidTarget, setVoidTarget] = useState<PlatformInvoiceRow | null>(null);
  const [voidReason, setVoidReason] = useState('');
  const [voidConfirmed, setVoidConfirmed] = useState(false);
  const [voidError, setVoidError] = useState<string | null>(null);
  const [voidBusy, setVoidBusy] = useState(false);
  const [voidIdempotencyKey, setVoidIdempotencyKey] = useState('');
  const voidInFlightRef = useRef(false);

  const detailTitleId = useId();
  const decisionTitleId = useId();
  const voidTitleId = useId();

  useEffect(() => {
    setSubTab(initialSubTab);
    if (initialSubTab === 'invoices') {
      setInvoiceEligibilityFilter(initialInvoiceEligibility);
      setInvoiceStatusFilter('actionable');
      setInvoicePage(1);
    }
  }, [initialSubTab, initialInvoiceEligibility, jumpNonce]);

  const loadPending = useCallback(async () => {
    setPendingLoading(true);
    setPendingError(null);
    try {
      const res = await platformSubscriptionsApi.listPayments({
        status: 'pending_verification',
        page: pendingPage,
        limit: 25,
        sortDir: 'asc',
        paymentMethod: pendingMethod || undefined,
        search: pendingSearch.trim() || undefined,
        amountMismatch: pendingMismatchOnly || undefined,
      });
      setPendingRows(res.payments);
      setPendingTotal(res.pagination.total);
    } catch (err) {
      setPendingError(extractApiErrorInfo(err).message);
    } finally {
      setPendingLoading(false);
    }
  }, [pendingPage, pendingMethod, pendingSearch, pendingMismatchOnly]);

  const loadHistory = useCallback(async () => {
    setHistoryLoading(true);
    setHistoryError(null);
    try {
      const res = await platformSubscriptionsApi.getPaymentHistory({
        page: historyPage,
        limit: 25,
        status: historyStatusFilter,
        paymentMethod: historyMethod || undefined,
        search: historySearch.trim() || undefined,
      });
      setHistoryRows(res.history);
      setHistoryTotal(res.pagination.total);
    } catch (err) {
      setHistoryError(extractApiErrorInfo(err).message);
    } finally {
      setHistoryLoading(false);
    }
  }, [historyPage, historyStatusFilter, historyMethod, historySearch]);

  const loadInvoices = useCallback(async () => {
    setInvoicesLoading(true);
    setInvoicesError(null);
    try {
      const res = await platformSubscriptionsApi.listInvoices({
        page: invoicePage,
        limit: 25,
        status: invoiceStatusFilter || undefined,
        invoiceType: invoiceTypeFilter || undefined,
        eligibility: invoiceEligibilityFilter,
        search: invoiceSearch.trim() || undefined,
      });
      setInvoiceRows(res.invoices);
      setInvoiceTotal(res.pagination.total);
      setIneligibleOpenCount(res.ineligibleOpenCount ?? 0);
    } catch (err) {
      setInvoicesError(extractApiErrorInfo(err).message);
    } finally {
      setInvoicesLoading(false);
    }
  }, [invoicePage, invoiceStatusFilter, invoiceTypeFilter, invoiceEligibilityFilter, invoiceSearch]);

  const loadReversals = useCallback(async () => {
    setReversalsLoading(true);
    setReversalsError(null);
    try {
      const res = await platformSubscriptionsApi.listReversals({
        status: reversalsStatusFilter || undefined,
      });
      setReversals(Array.isArray(res.reversals) ? res.reversals : []);
    } catch (err) {
      setReversalsError(extractApiErrorInfo(err).message);
    } finally {
      setReversalsLoading(false);
    }
  }, [reversalsStatusFilter]);

  const loadRefunds = useCallback(async () => {
    setRefundsLoading(true);
    setRefundsError(null);
    try {
      const res = await platformSubscriptionsApi.listRefunds({
        status: refundsStatusFilter || undefined,
      });
      setRefunds(Array.isArray(res.refunds) ? res.refunds : []);
    } catch (err) {
      setRefundsError(extractApiErrorInfo(err).message);
    } finally {
      setRefundsLoading(false);
    }
  }, [refundsStatusFilter]);

  useEffect(() => {
    void loadPending();
  }, [loadPending, refreshTick]);

  useEffect(() => {
    if (subTab === 'history') {
      void loadHistory();
    }
  }, [subTab, loadHistory, refreshTick]);

  useEffect(() => {
    void loadInvoices();
  }, [loadInvoices, refreshTick]);

  useEffect(() => {
    if (subTab === 'reversals') {
      void loadReversals();
    }
  }, [subTab, loadReversals, refreshTick]);

  useEffect(() => {
    if (subTab === 'refunds') {
      void loadRefunds();
    }
  }, [subTab, loadRefunds, refreshTick]);

  const openPaymentDetail = async (submissionId: number) => {
    setSelectedId(submissionId);
    setDetail(null);
    setDetailError(null);
    setEvidenceError(null);
    setDetailLoading(true);
    try {
      const res = await platformSubscriptionsApi.getPaymentDetail(submissionId);
      setDetail(res);
    } catch (err) {
      setDetailError(extractApiErrorInfo(err).message);
    } finally {
      setDetailLoading(false);
    }
  };

  const handleDownloadEvidence = async () => {
    if (!detail?.payment) return;
    setDownloadingEvidence(true);
    setEvidenceError(null);
    try {
      await platformSubscriptionsApi.downloadPaymentEvidence(
        detail.payment.id,
        `payment-evidence-${detail.payment.normalized_reference || detail.payment.id}`
      );
    } catch (err) {
      setEvidenceError(extractApiErrorInfo(err).message);
    } finally {
      setDownloadingEvidence(false);
    }
  };

  const handleDownloadInvoicePdf = async (inv: PlatformInvoiceRow) => {
    setDownloadingInvoicePdfId(inv.id);
    setInvoicePdfError(null);
    try {
      await platformSubscriptionsApi.downloadInvoicePdf(inv.id, inv.invoice_number);
    } catch (err) {
      setInvoicePdfError(extractApiErrorInfo(err).message);
    } finally {
      setDownloadingInvoicePdfId(null);
    }
  };

  const handleDownloadReceiptPdf = async (payment: PlatformPaymentRow) => {
    setDownloadingReceiptId(payment.id);
    setEvidenceError(null);
    try {
      if (payment.receipt_id) {
        await platformSubscriptionsApi.downloadReceiptPdf(
          payment.receipt_id,
          payment.receipt_number || undefined
        );
      } else {
        await platformSubscriptionsApi.downloadPaymentReceiptPdf(
          payment.id,
          payment.receipt_number || undefined
        );
      }
    } catch (err) {
      setEvidenceError(extractApiErrorInfo(err).message);
    } finally {
      setDownloadingReceiptId(null);
    }
  };

  const handleSettlementSuccess = (message: string) => {
    onPaymentDecided(message);
    void loadPending();
    void loadInvoices();
    if (subTab === 'history') void loadHistory();
    if (subTab === 'reversals') void loadReversals();
    if (subTab === 'refunds') void loadRefunds();
    if (selectedId) void openPaymentDetail(selectedId);
  };

  const openDecision = (mode: 'approve' | 'reject') => {
    setDecisionMode(mode);
    setDecisionConfirmed(false);
    setRejectionReason('');
    setDecisionError(null);
  };

  const handleSubmitDecision = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detail?.payment || !decisionMode || decisionInFlightRef.current || decisionBusy) return;

    if (!decisionConfirmed) {
      setDecisionError('Please confirm that you have verified this payment decision.');
      return;
    }
    if (decisionMode === 'reject' && rejectionReason.trim().length < 3) {
      setDecisionError('A rejection reason of at least 3 characters is required.');
      return;
    }

    decisionInFlightRef.current = true;
    setDecisionBusy(true);
    setDecisionError(null);

    try {
      const res = await platformSubscriptionsApi.verifyPayment(
        detail.payment.id,
        decisionMode === 'approve'
          ? { decision: 'approve' }
          : { decision: 'reject', rejectionReason: rejectionReason.trim() }
      );
      const msg =
        decisionMode === 'approve'
          ? `Payment #${detail.payment.id} approved and invoice ${detail.payment.invoice_number} settled${res.idempotentReplay ? ' (idempotent replay)' : ''}.`
          : `Payment #${detail.payment.id} rejected${res.idempotentReplay ? ' (idempotent replay)' : ''}.`;
      setDecisionMode(null);
      setSelectedId(null);
      onPaymentDecided(msg);
      void loadPending();
      void loadInvoices();
      if (subTab === 'history') void loadHistory();
    } catch (err) {
      const info = extractApiErrorInfo(err);
      setDecisionError(info.code ? `${info.message} (${info.code})` : info.message);
    } finally {
      decisionInFlightRef.current = false;
      setDecisionBusy(false);
    }
  };

  const openVoidModal = (inv: PlatformInvoiceRow) => {
    setVoidTarget(inv);
    setVoidReason(
      inv.eligibility && !inv.eligibility.allowed
        ? `Voided ineligible invoice: ${inv.eligibility.reason || inv.eligibility.code || 'Not eligible for activation'}`
        : ''
    );
    setVoidConfirmed(false);
    setVoidError(null);
    setVoidIdempotencyKey(
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? `void-${inv.id}-${crypto.randomUUID()}`
        : `void-${inv.id}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
    );
    voidInFlightRef.current = false;
  };

  const handleConfirmVoid = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!voidTarget || voidInFlightRef.current || voidBusy) return;
    if (voidReason.trim().length < 3) {
      setVoidError('Provide a void reason of at least 3 characters.');
      return;
    }
    if (!voidConfirmed) {
      setVoidError('Please confirm that you want to void this invoice.');
      return;
    }

    voidInFlightRef.current = true;
    setVoidBusy(true);
    setVoidError(null);
    try {
      const res = await platformSubscriptionsApi.voidInvoice(
        voidTarget.id,
        { reason: voidReason.trim() },
        voidIdempotencyKey || undefined
      );
      const msg = `Invoice ${voidTarget.invoice_number} voided${res.idempotentReplay ? ' (already void)' : ''}.`;
      setVoidTarget(null);
      onPaymentDecided(msg);
      void loadInvoices();
    } catch (err) {
      const info = extractApiErrorInfo(err);
      setVoidError(info.code ? `${info.message} (${info.code})` : info.message);
    } finally {
      voidInFlightRef.current = false;
      setVoidBusy(false);
    }
  };

  const amountMismatch =
    detail?.payment && !moneyEqual(detail.payment.amount_paid, detail.payment.invoice_total);
  const isSuspendedSub = detail?.payment.subscription_status === 'suspended';

  const hasPendingFilters = Boolean(pendingSearch.trim() || pendingMethod || pendingMismatchOnly);
  const hasHistoryFilters = Boolean(historySearch.trim() || historyMethod || historyStatusFilter);
  const hasInvoiceFilters = Boolean(
    invoiceSearch.trim() ||
      invoiceTypeFilter ||
      invoiceEligibilityFilter !== 'all' ||
      invoiceStatusFilter !== 'actionable'
  );

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Tabs<PaymentTab>
          ariaLabel="Manual payment verification sections"
          value={subTab}
          onChange={setSubTab}
          tabs={[
            { id: 'pending', label: 'Pending verification', badge: pendingTotal || undefined },
            { id: 'history', label: 'Verification history' },
            { id: 'invoices', label: 'Invoices', badge: ineligibleOpenCount > 0 ? ineligibleOpenCount : undefined },
            {
              id: 'reversals',
              label: 'Reversals',
              badge: reversals.filter(r => r.status === 'pending_approval').length || undefined,
            },
            {
              id: 'refunds',
              label: 'Refunds',
              badge: refunds.filter(r => r.status === 'requested' || r.status === 'approved').length || undefined,
            },
          ]}
        />
        <Button
          variant="secondary"
          size="sm"
          onClick={() => {
            if (subTab === 'pending') void loadPending();
            else if (subTab === 'history') void loadHistory();
            else if (subTab === 'reversals') void loadReversals();
            else if (subTab === 'refunds') void loadRefunds();
            else void loadInvoices();
          }}
          icon={
            <RefreshCw
              className={`h-3.5 w-3.5 ${(pendingLoading || historyLoading || invoicesLoading || reversalsLoading || refundsLoading) ? 'animate-spin' : ''}`}
            />
          }
        >
          Refresh
        </Button>
      </div>

      {subTab === 'pending' && (
        <Panel
          title="Pending manual payments"
          description="Verify bank transfer and offline references against exact invoice totals before activating subscriptions."
          bodyClassName="p-0"
        >
          <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 px-4 py-3 dark:border-white/[0.06]">
            <Input
              aria-label="Search pending payments"
              placeholder="Search company, invoice #, or reference…"
              value={pendingSearch}
              onChange={e => {
                setPendingSearch(e.target.value);
                setPendingPage(1);
              }}
              className="w-full sm:w-64"
            />
            <Select
              aria-label="Filter pending payments by method"
              value={pendingMethod}
              onChange={e => {
                setPendingMethod(e.target.value);
                setPendingPage(1);
              }}
              className="w-auto min-w-[140px]"
            >
              {PAYMENT_METHOD_OPTIONS.map(opt => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </Select>
            <label className="flex items-center gap-2 px-1 text-caption text-slate-700 dark:text-slate-300">
              <input
                type="checkbox"
                checked={pendingMismatchOnly}
                onChange={e => {
                  setPendingMismatchOnly(e.target.checked);
                  setPendingPage(1);
                }}
                className="h-4 w-4 rounded border-slate-300 text-brand-600"
              />
              Amount mismatch only
            </label>
            {hasPendingFilters && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  setPendingSearch('');
                  setPendingMethod('');
                  setPendingMismatchOnly(false);
                  setPendingPage(1);
                }}
              >
                Clear filters
              </Button>
            )}
          </div>

          {pendingLoading && pendingRows.length === 0 ? (
            <LoadingState label="Loading pending payment submissions…" rows={4} immediate />
          ) : pendingError && pendingRows.length === 0 ? (
            <ErrorState
              title="Unable to load pending payments"
              message={pendingError}
              onRetry={() => void loadPending()}
            />
          ) : pendingRows.length === 0 ? (
            <EmptyState
              title={hasPendingFilters ? 'No matching pending payments' : 'No payments awaiting verification'}
              description={
                hasPendingFilters
                  ? 'Try adjusting or clearing your search and payment filters.'
                  : 'Submitted offline payment proofs will appear here for manual review.'
              }
            />
          ) : (
            <>
              <div className="overflow-x-auto">
                <table className="data-table data-table-compact w-full">
                  <thead>
                    <tr>
                      <th className="text-left">Tenant / Invoice</th>
                      <th className="text-left">Reference &amp; Method</th>
                      <th className="text-right">Submitted amount</th>
                      <th className="text-right">Invoice total</th>
                      <th className="text-left">Submitted</th>
                      <th className="text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {pendingRows.map(row => {
                      const mismatch = !moneyEqual(row.amount_paid, row.invoice_total);
                      return (
                        <tr key={row.id}>
                          <td>
                            <div className="font-semibold text-slate-900 dark:text-slate-100">
                              {row.company_name || `Tenant #${row.company_id}`}
                            </div>
                            <div className="font-mono text-xs text-slate-500">
                              {row.invoice_number} · {row.plan_display_name || row.plan_slug || row.invoice_type}
                            </div>
                          </td>
                          <td>
                            <div className="font-mono text-xs text-slate-900 dark:text-slate-100">
                              {row.normalized_reference || row.payment_reference || '—'}
                            </div>
                            <div className="text-xs capitalize text-slate-500">
                              {row.payment_method.replace(/_/g, ' ')}
                            </div>
                          </td>
                          <td className={`numeric-cell font-mono tabular-nums ${mismatch ? 'font-semibold text-rose-700 dark:text-rose-400' : ''}`}>
                            {formatMoneyString(row.amount_paid, row.currency)}
                            {mismatch && <div className="text-xs">Amount mismatch</div>}
                          </td>
                          <td className="numeric-cell font-mono tabular-nums">
                            {formatMoneyString(row.invoice_total, row.currency)}
                          </td>
                          <td className="whitespace-nowrap font-mono text-xs tabular-nums">
                            {formatDateTime(row.submitted_at)}
                          </td>
                          <td className="text-right">
                            <Button
                              variant="primary"
                              size="sm"
                              onClick={() => void openPaymentDetail(row.id)}
                            >
                              Review
                            </Button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <Pagination
                page={pendingPage}
                pageSize={25}
                total={pendingTotal}
                onPageChange={setPendingPage}
                label="pending payments"
              />
            </>
          )}
        </Panel>
      )}

      {subTab === 'history' && (
        <Panel
          title="Verification history"
          description="Completed manual payment approvals and rejections."
          bodyClassName="p-0"
        >
          <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 px-4 py-3 dark:border-white/[0.06]">
            <Input
              aria-label="Search verification history"
              placeholder="Search company, invoice #, ref, or reason…"
              value={historySearch}
              onChange={e => {
                setHistorySearch(e.target.value);
                setHistoryPage(1);
              }}
              className="w-full sm:w-64"
            />
            <Select
              aria-label="Filter payment history by decision"
              value={historyStatusFilter}
              onChange={e => {
                setHistoryStatusFilter(e.target.value as 'approved' | 'rejected' | '');
                setHistoryPage(1);
              }}
              className="w-auto min-w-[140px]"
            >
              <option value="">All decisions</option>
              <option value="approved">Approved</option>
              <option value="rejected">Rejected</option>
            </Select>
            <Select
              aria-label="Filter payment history by method"
              value={historyMethod}
              onChange={e => {
                setHistoryMethod(e.target.value);
                setHistoryPage(1);
              }}
              className="w-auto min-w-[140px]"
            >
              {PAYMENT_METHOD_OPTIONS.map(opt => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </Select>
            {hasHistoryFilters && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  setHistorySearch('');
                  setHistoryStatusFilter('');
                  setHistoryMethod('');
                  setHistoryPage(1);
                }}
              >
                Clear filters
              </Button>
            )}
          </div>

          {historyLoading && historyRows.length === 0 ? (
            <LoadingState label="Loading payment verification history…" rows={4} immediate />
          ) : historyError && historyRows.length === 0 ? (
            <ErrorState
              title="Unable to load verification history"
              message={historyError}
              onRetry={() => void loadHistory()}
            />
          ) : historyRows.length === 0 ? (
            <EmptyState
              title={hasHistoryFilters ? 'No matching verification records' : 'No verification decisions recorded'}
              description={
                hasHistoryFilters
                  ? 'Try adjusting or clearing your history filters.'
                  : 'Approved and rejected manual payments will be listed here.'
              }
            />
          ) : (
            <>
              <div className="overflow-x-auto">
                <table className="data-table data-table-compact w-full">
                  <thead>
                    <tr>
                      <th className="text-left">Tenant / Invoice</th>
                      <th className="text-left">Reference</th>
                      <th className="text-left">Decision</th>
                      <th className="text-right">Amount</th>
                      <th className="text-left">Verified by</th>
                      <th className="text-left">Receipt / Notes</th>
                      <th className="text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {historyRows.map(row => {
                      const hasReceipt = Boolean(row.receipt_id || row.receipt_number);
                      const hasReversal = Number(row.reversed_amount || 0) > 0;
                      const hasRefund = Number(row.refunded_amount || 0) > 0;
                      return (
                        <tr key={row.id}>
                          <td>
                            <div className="font-semibold text-slate-900 dark:text-slate-100">
                              {row.company_name || `Tenant #${row.company_id}`}
                            </div>
                            <div className="font-mono text-xs text-slate-500">{row.invoice_number}</div>
                          </td>
                          <td className="font-mono text-xs">{row.normalized_reference || '—'}</td>
                          <td>
                            <StatusBadge tone={row.status === 'approved' ? 'success' : 'danger'} showIcon>
                              {row.status === 'approved' ? 'Approved' : 'Rejected'}
                            </StatusBadge>
                            {hasReversal && (
                              <div className="mt-0.5 text-xs text-rose-700 dark:text-rose-300">
                                Reversed: {formatMoneyString(row.reversed_amount!, row.currency)}
                              </div>
                            )}
                            {hasRefund && (
                              <div className="mt-0.5 text-xs text-amber-700 dark:text-amber-300">
                                Refunded: {formatMoneyString(row.refunded_amount!, row.currency)}
                              </div>
                            )}
                          </td>
                          <td className="numeric-cell font-mono tabular-nums">
                            {formatMoneyString(row.amount_paid, row.currency)}
                          </td>
                          <td className="text-xs">
                            <div>{row.verified_by_username || '—'}</div>
                            <div className="font-mono text-slate-500 tabular-nums">
                              {formatDateTime(row.verified_at)}
                            </div>
                          </td>
                          <td className="text-xs text-slate-700 dark:text-slate-300">
                            {row.receipt_number ? (
                              <div className="font-mono text-slate-900 dark:text-slate-100">
                                {row.receipt_number}
                              </div>
                            ) : null}
                            <div>{row.rejection_reason || '—'}</div>
                          </td>
                          <td className="text-right">
                            <div className="flex flex-wrap items-center justify-end gap-1.5">
                              {hasReceipt && (
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  loading={downloadingReceiptId === row.id}
                                  icon={<Download className="h-3.5 w-3.5" />}
                                  onClick={() => void handleDownloadReceiptPdf(row)}
                                >
                                  Receipt
                                </Button>
                              )}
                              <Button
                                variant="secondary"
                                size="sm"
                                onClick={() => void openPaymentDetail(row.id)}
                              >
                                Manage
                              </Button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <Pagination
                page={historyPage}
                pageSize={25}
                total={historyTotal}
                onPageChange={setHistoryPage}
                label="decisions"
              />
            </>
          )}
        </Panel>
      )}

      {subTab === 'invoices' && (
        <Panel
          title="Subscription invoices"
          description="Audit open, rejected, and pending invoices using the shared eligibility check. Void stale or ineligible invoices cleanly with an audit trail."
          bodyClassName="p-0"
        >
          {ineligibleOpenCount > 0 && (
            <div className="border-b border-slate-100 px-4 pt-3 dark:border-white/[0.06]">
              <InlineAlert tone="warning">
                <strong>{ineligibleOpenCount} actionable invoice{ineligibleOpenCount === 1 ? '' : 's'}</strong> are currently ineligible for activation. Void stale invoices without pending payments so tenants are not blocked or confused.
              </InlineAlert>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 px-4 py-3 dark:border-white/[0.06]">
            <Input
              aria-label="Search invoices"
              placeholder="Search company or invoice #…"
              value={invoiceSearch}
              onChange={e => {
                setInvoiceSearch(e.target.value);
                setInvoicePage(1);
              }}
              className="w-full sm:w-56"
            />
            <Select
              aria-label="Filter invoices by status"
              value={invoiceStatusFilter}
              onChange={e => {
                setInvoiceStatusFilter(e.target.value);
                setInvoicePage(1);
              }}
              className="w-auto min-w-[150px]"
            >
              <option value="actionable">Actionable (open/pending/rejected)</option>
              <option value="">All statuses</option>
              <option value="open">Open</option>
              <option value="partially_paid">Partially paid</option>
              <option value="pending_verification">Pending verification</option>
              <option value="rejected">Rejected</option>
              <option value="paid">Paid</option>
              <option value="reversed">Reversed</option>
              <option value="void">Void</option>
              <option value="cancelled">Cancelled</option>
            </Select>
            <Select
              aria-label="Filter invoices by type"
              value={invoiceTypeFilter}
              onChange={e => {
                setInvoiceTypeFilter(e.target.value);
                setInvoicePage(1);
              }}
              className="w-auto min-w-[140px]"
            >
              <option value="">All types</option>
              <option value="new">New subscription</option>
              <option value="renewal">Renewal</option>
              <option value="upgrade_proration">Upgrade proration</option>
            </Select>
            <Select
              aria-label="Filter invoices by eligibility"
              value={invoiceEligibilityFilter}
              onChange={e => {
                setInvoiceEligibilityFilter(e.target.value as 'all' | 'eligible' | 'ineligible');
                setInvoicePage(1);
              }}
              className="w-auto min-w-[150px]"
            >
              <option value="all">All eligibility</option>
              <option value="ineligible">Ineligible only</option>
              <option value="eligible">Eligible only</option>
            </Select>
            {hasInvoiceFilters && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  setInvoiceSearch('');
                  setInvoiceStatusFilter('actionable');
                  setInvoiceTypeFilter('');
                  setInvoiceEligibilityFilter('all');
                  setInvoicePage(1);
                }}
              >
                Clear filters
              </Button>
            )}
          </div>

          {invoicePdfError && (
            <div className="border-b border-slate-100 p-3 dark:border-white/[0.06]">
              <InlineAlert tone="error">{invoicePdfError}</InlineAlert>
            </div>
          )}

          {invoicesLoading && invoiceRows.length === 0 ? (
            <LoadingState label="Loading subscription invoices…" rows={4} immediate />
          ) : invoicesError && invoiceRows.length === 0 ? (
            <ErrorState
              title="Unable to load subscription invoices"
              message={invoicesError}
              onRetry={() => void loadInvoices()}
            />
          ) : invoiceRows.length === 0 ? (
            <EmptyState
              title="No matching invoices found"
              description={
                invoiceEligibilityFilter === 'ineligible'
                  ? 'No open or rejected invoices are currently flagged as ineligible.'
                  : 'Try adjusting or clearing your invoice filters.'
              }
            />
          ) : (
            <>
              <div className="overflow-x-auto">
                <table className="data-table data-table-compact w-full">
                  <thead>
                    <tr>
                      <th className="text-left">Tenant / Invoice</th>
                      <th className="text-left">Plan / Type</th>
                      <th className="text-left">Status</th>
                      <th className="text-left">Eligibility</th>
                      <th className="text-right">Total</th>
                      <th className="text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {invoiceRows.map(inv => {
                      const isActionable = ['open', 'pending_verification', 'rejected'].includes(inv.status);
                      const isIneligible = isActionable && inv.eligibility && !inv.eligibility.allowed;
                      const pendingCount = inv.pending_payment_count ?? 0;
                      const canVoid = (inv.status === 'open' || inv.status === 'rejected') && pendingCount === 0;
                      return (
                        <tr key={inv.id}>
                          <td>
                            <div className="font-semibold text-slate-900 dark:text-slate-100">
                              {inv.company_name || `Tenant #${inv.company_id}`}
                            </div>
                            <div className="font-mono text-xs text-slate-500">
                              {inv.invoice_number}
                              {inv.subscription_status ? ` · Sub: ${inv.subscription_status}` : ''}
                            </div>
                          </td>
                          <td className="text-xs">
                            <div className="font-medium text-slate-800 dark:text-slate-200">
                              {inv.plan_display_name || inv.plan_slug || '—'}
                              {inv.billing_cycle ? ` (${inv.billing_cycle})` : ''}
                            </div>
                            <div className="text-xs capitalize text-slate-500">
                              {inv.invoice_type.replace(/_/g, ' ')}
                            </div>
                          </td>
                          <td>
                            <StatusBadge tone={invoiceStatusTone(inv.status)} showIcon>
                              {inv.status.replace(/_/g, ' ')}
                            </StatusBadge>
                            {pendingCount > 0 && (
                              <div className="mt-0.5 text-xs text-amber-700 dark:text-amber-400">
                                {pendingCount} pending payment{pendingCount === 1 ? '' : 's'}
                              </div>
                            )}
                          </td>
                          <td className="max-w-[260px] text-xs">
                            {isIneligible ? (
                              <div>
                                <StatusBadge tone="danger" showIcon>
                                  Ineligible
                                </StatusBadge>
                                <div className="mt-1 text-xs text-rose-700 dark:text-rose-300">
                                  {inv.eligibility?.reason || inv.eligibility?.code || 'Not eligible for activation'}
                                </div>
                              </div>
                            ) : isActionable ? (
                              <StatusBadge tone="success" showIcon>
                                Eligible
                              </StatusBadge>
                            ) : (
                              <span className="text-xs text-slate-500">—</span>
                            )}
                          </td>
                          <td className="numeric-cell font-mono tabular-nums">
                            {formatMoneyString(inv.total_amount, inv.currency)}
                          </td>
                          <td className="text-right">
                            <div className="flex flex-wrap items-center justify-end gap-2">
                              <Button
                                variant="ghost"
                                size="sm"
                                icon={<Download className="h-3.5 w-3.5" />}
                                loading={downloadingInvoicePdfId === inv.id}
                                disabled={downloadingInvoicePdfId === inv.id}
                                onClick={() => void handleDownloadInvoicePdf(inv)}
                                aria-label={`Download PDF for invoice ${inv.invoice_number}`}
                              >
                                PDF
                              </Button>
                              {(inv.status === 'open' || inv.status === 'partially_paid' || inv.status === 'rejected') && (
                                <Button
                                  variant="secondary"
                                  size="sm"
                                  onClick={() => setAdjustInvoice(inv)}
                                >
                                  Adjust / credit
                                </Button>
                              )}
                              {(inv.status === 'open' || inv.status === 'rejected') && (
                                <Button
                                  variant="danger"
                                  size="sm"
                                  disabled={!canVoid}
                                  title={
                                    pendingCount > 0
                                      ? 'Reject or resolve pending payment submissions before voiding'
                                      : 'Void this invoice with an audit reason'
                                  }
                                  onClick={() => openVoidModal(inv)}
                                >
                                  Void invoice
                                </Button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <Pagination
                page={invoicePage}
                pageSize={25}
                total={invoiceTotal}
                onPageChange={setInvoicePage}
                label="invoices"
              />
            </>
          )}
        </Panel>
      )}

      {subTab === 'reversals' && (
        <Panel
          title="Payment reversals"
          description="Maker-checker queue for reversing approved payments. A second platform admin must approve or reject each request."
          bodyClassName="p-0"
        >
          <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 px-4 py-3 dark:border-white/[0.06]">
            <Select
              aria-label="Filter reversals by status"
              value={reversalsStatusFilter}
              onChange={e => setReversalsStatusFilter(e.target.value)}
              className="w-auto min-w-[160px]"
            >
              <option value="">All statuses</option>
              <option value="pending_approval">Pending approval</option>
              <option value="approved">Approved (reversed)</option>
              <option value="rejected">Rejected</option>
            </Select>
          </div>
          {reversalsLoading && reversals.length === 0 ? (
            <LoadingState label="Loading payment reversals…" rows={4} immediate />
          ) : reversalsError && reversals.length === 0 ? (
            <ErrorState
              title="Unable to load payment reversals"
              message={reversalsError}
              onRetry={() => void loadReversals()}
            />
          ) : reversals.length === 0 ? (
            <EmptyState
              title="No payment reversal requests"
              description="Open an approved payment from Verification history to request a reversal."
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="data-table data-table-compact w-full">
                <thead>
                  <tr>
                    <th className="text-left">Tenant / Invoice</th>
                    <th className="text-left">Receipt / Ref</th>
                    <th className="text-left">Status</th>
                    <th className="text-right">Amount</th>
                    <th className="text-left">Reason &amp; Actors</th>
                    <th className="text-right">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {reversals.map(rv => {
                    const isSelf = user && Number(rv.requested_by) === Number(user.id);
                    return (
                      <tr key={rv.id}>
                        <td>
                          <div className="font-semibold text-slate-900 dark:text-slate-100">
                            {rv.company_name || `Tenant #${rv.company_id}`}
                          </div>
                          <div className="font-mono text-xs text-slate-500">
                            {rv.invoice_number || `Invoice #${rv.invoice_id}`}
                          </div>
                        </td>
                        <td className="font-mono text-xs">
                          <div>{rv.receipt_number || '—'}</div>
                          <div className="text-slate-500">{rv.payment_reference || `#${rv.payment_submission_id}`}</div>
                        </td>
                        <td>
                          <StatusBadge tone={reversalTone(rv.status)} showIcon>
                            {rv.status.replace(/_/g, ' ')}
                          </StatusBadge>
                          {rv.reversal_mode && (
                            <div className="mt-0.5 text-xs text-slate-500">
                              {rv.reversal_mode.replace(/_/g, ' ')}
                            </div>
                          )}
                        </td>
                        <td className="numeric-cell font-mono tabular-nums">
                          {formatMoneyString(rv.reversed_amount, rv.currency)}
                        </td>
                        <td className="text-xs">
                          <div className="font-medium capitalize">{rv.reversal_reason_code.replace(/_/g, ' ')}</div>
                          <div className="text-slate-600 dark:text-slate-400">{rv.reason}</div>
                          <div className="mt-0.5 text-slate-500">
                            Req: {rv.requested_by_username || `#${rv.requested_by}`}
                            {rv.approved_by_username ? ` · Dec: ${rv.approved_by_username}` : ''}
                          </div>
                        </td>
                        <td className="text-right">
                          {rv.status === 'pending_approval' ? (
                            <div className="flex flex-wrap items-center justify-end gap-1.5">
                              <Button
                                variant="danger"
                                size="sm"
                                disabled={Boolean(isSelf)}
                                title={isSelf ? 'A different platform admin must decide this request' : undefined}
                                onClick={() =>
                                  setSettlementDecision({ kind: 'reversal', decision: 'reject', item: rv })
                                }
                              >
                                Reject
                              </Button>
                              <Button
                                variant="emerald"
                                size="sm"
                                disabled={Boolean(isSelf)}
                                title={isSelf ? 'A different platform admin must approve this request' : undefined}
                                onClick={() =>
                                  setSettlementDecision({ kind: 'reversal', decision: 'approve', item: rv })
                                }
                              >
                                Approve
                              </Button>
                            </div>
                          ) : (
                            <span className="text-xs text-slate-500">—</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
      )}

      {subTab === 'refunds' && (
        <Panel
          title="Manual refunds"
          description="Request, approve (maker-checker), and record manual bank or mobile-money refund payouts."
          bodyClassName="p-0"
        >
          <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 px-4 py-3 dark:border-white/[0.06]">
            <Select
              aria-label="Filter refunds by status"
              value={refundsStatusFilter}
              onChange={e => setRefundsStatusFilter(e.target.value)}
              className="w-auto min-w-[160px]"
            >
              <option value="">All statuses</option>
              <option value="requested">Requested</option>
              <option value="approved">Approved (awaiting payout)</option>
              <option value="paid">Paid</option>
              <option value="rejected">Rejected</option>
            </Select>
          </div>
          {refundsLoading && refunds.length === 0 ? (
            <LoadingState label="Loading manual refunds…" rows={4} immediate />
          ) : refundsError && refunds.length === 0 ? (
            <ErrorState
              title="Unable to load manual refunds"
              message={refundsError}
              onRetry={() => void loadRefunds()}
            />
          ) : refunds.length === 0 ? (
            <EmptyState
              title="No refund requests"
              description="Request refunds from an approved payment or from tenant credit under Invoices → Adjust / credit."
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="data-table data-table-compact w-full">
                <thead>
                  <tr>
                    <th className="text-left">Tenant / Source</th>
                    <th className="text-left">Status</th>
                    <th className="text-right">Amount</th>
                    <th className="text-left">Reason &amp; Payout</th>
                    <th className="text-left">Actors</th>
                    <th className="text-right">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {refunds.map(rf => {
                    const isSelf = user && Number(rf.requested_by) === Number(user.id);
                    return (
                      <tr key={rf.id}>
                        <td>
                          <div className="font-semibold text-slate-900 dark:text-slate-100">
                            {rf.company_name || `Tenant #${rf.company_id}`}
                          </div>
                          <div className="font-mono text-xs text-slate-500">
                            {rf.refund_source === 'tenant_credit' ? 'Tenant credit' : rf.invoice_number || `Payment #${rf.payment_submission_id}`}
                          </div>
                        </td>
                        <td>
                          <StatusBadge tone={refundTone(rf.status)} showIcon>
                            {rf.status.replace(/_/g, ' ')}
                          </StatusBadge>
                        </td>
                        <td className="numeric-cell font-mono tabular-nums">
                          {formatMoneyString(rf.amount, rf.currency)}
                        </td>
                        <td className="text-xs">
                          <div>{rf.reason}</div>
                          {rf.status === 'paid' && rf.payout_reference && (
                            <div className="mt-0.5 font-mono text-emerald-700 dark:text-emerald-400">
                              {(rf.payout_method || '').replace(/_/g, ' ')} · {rf.payout_reference}
                            </div>
                          )}
                        </td>
                        <td className="text-xs text-slate-500">
                          <div>Req: {rf.requested_by_username || `#${rf.requested_by}`}</div>
                          {rf.approved_by_username && <div>App: {rf.approved_by_username}</div>}
                          {rf.paid_by_username && <div>Paid: {rf.paid_by_username}</div>}
                        </td>
                        <td className="text-right">
                          {rf.status === 'requested' ? (
                            <div className="flex flex-wrap items-center justify-end gap-1.5">
                              <Button
                                variant="danger"
                                size="sm"
                                disabled={Boolean(isSelf)}
                                title={isSelf ? 'A different platform admin must decide this request' : undefined}
                                onClick={() =>
                                  setSettlementDecision({ kind: 'refund', decision: 'reject', item: rf })
                                }
                              >
                                Reject
                              </Button>
                              <Button
                                variant="emerald"
                                size="sm"
                                disabled={Boolean(isSelf)}
                                title={isSelf ? 'A different platform admin must approve this request' : undefined}
                                onClick={() =>
                                  setSettlementDecision({ kind: 'refund', decision: 'approve', item: rf })
                                }
                              >
                                Approve
                              </Button>
                            </div>
                          ) : rf.status === 'approved' ? (
                            <Button
                              variant="primary"
                              size="sm"
                              onClick={() => setPayoutTarget(rf)}
                            >
                              Record payout
                            </Button>
                          ) : (
                            <span className="text-xs text-slate-500">—</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
      )}

      {/* Payment Review Detail Modal */}
      <ModalShell
        open={Boolean(selectedId)}
        onClose={() => setSelectedId(null)}
        titleId={detailTitleId}
        size="3xl"
        overlayZIndex={65}
      >
        <ModalHeader
          titleId={detailTitleId}
          title={detail ? `Payment submission #${detail.payment.id}` : 'Payment submission'}
          subtitle={detail ? `${detail.payment.company_name} · ${detail.payment.invoice_number}` : undefined}
          onClose={() => setSelectedId(null)}
        />
        <ModalBody>
          {detailLoading ? (
            <LoadingState label="Loading payment submission details…" rows={4} immediate />
          ) : detailError ? (
            <ErrorState
              title="Unable to load payment submission"
              message={detailError}
              onRetry={() => selectedId && void openPaymentDetail(selectedId)}
            />
          ) : detail ? (
            <div className="space-y-4">
              {amountMismatch && (
                <InlineAlert tone="error">
                  <strong>Exact amount mismatch:</strong> Submitted amount ({formatMoneyString(detail.payment.amount_paid, detail.payment.currency)}) does not match invoice total ({formatMoneyString(detail.payment.invoice_total, detail.payment.currency)}). Approval will be rejected by the server.
                </InlineAlert>
              )}
              {isSuspendedSub && (
                <InlineAlert tone="warning">
                  <strong>Tenant is suspended:</strong> Payment approval cannot bypass suspension. Reactivate the tenant first or reject this submission with instructions.
                </InlineAlert>
              )}
              {evidenceError && <InlineAlert tone="error">{evidenceError}</InlineAlert>}

              <dl className="grid grid-cols-1 gap-3 rounded-lg border border-slate-200 p-4 text-xs sm:grid-cols-2 lg:grid-cols-3 dark:border-white/10">
                <div>
                  <dt className="text-xs text-slate-500">Status</dt>
                  <dd className="mt-1">
                    <StatusBadge
                      tone={
                        detail.payment.status === 'approved'
                          ? 'success'
                          : detail.payment.status === 'rejected'
                            ? 'danger'
                            : 'warning'
                      }
                      showIcon
                    >
                      {detail.payment.status.replace(/_/g, ' ')}
                    </StatusBadge>
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-slate-500">Amount paid</dt>
                  <dd className="mt-1 font-mono font-semibold tabular-nums">
                    {formatMoneyString(detail.payment.amount_paid, detail.payment.currency)}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-slate-500">Invoice total</dt>
                  <dd className="mt-1 font-mono font-semibold tabular-nums">
                    {formatMoneyString(detail.payment.invoice_total, detail.payment.currency)}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-slate-500">Normalized reference</dt>
                  <dd className="mt-1 font-mono">
                    {detail.payment.normalized_reference || detail.payment.payment_reference || '—'}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-slate-500">Method</dt>
                  <dd className="mt-1 capitalize">{detail.payment.payment_method.replace(/_/g, ' ')}</dd>
                </div>
                <div>
                  <dt className="text-xs text-slate-500">Plan / Subscription status</dt>
                  <dd className="mt-1">
                    {detail.payment.plan_display_name || detail.payment.plan_slug || '—'} · {detail.payment.subscription_status || '—'}
                  </dd>
                </div>
                {detail.payment.notes && (
                  <div className="sm:col-span-2 lg:col-span-3">
                    <dt className="text-xs text-slate-500">Submission notes</dt>
                    <dd className="mt-1 text-slate-700 dark:text-slate-300">{detail.payment.notes}</dd>
                  </div>
                )}
              </dl>

              {(detail.payment.receipt_id || detail.payment.receipt_number) && (
                <div className="flex items-center justify-between rounded-lg border border-slate-200 px-3.5 py-2.5 text-xs dark:border-white/10">
                  <span>
                    Numbered payment receipt:{' '}
                    <strong className="font-mono">{detail.payment.receipt_number || `#${detail.payment.receipt_id}`}</strong>
                  </span>
                  <Button
                    variant="secondary"
                    size="sm"
                    loading={downloadingReceiptId === detail.payment.id}
                    onClick={() => void handleDownloadReceiptPdf(detail.payment)}
                    icon={<Download className="h-3.5 w-3.5" />}
                  >
                    Download receipt PDF
                  </Button>
                </div>
              )}

              {detail.payment.status === 'approved' && (
                <div className="rounded-lg border border-slate-200 p-3.5 text-xs dark:border-white/10">
                  <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                    <div className="font-semibold text-slate-800 dark:text-slate-200">
                      Net paid &amp; refundable balance
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={Number(detail.payment.available_to_refund ?? 0) <= 0}
                        onClick={() => setRefundRequestPayment(detail.payment)}
                      >
                        Request refund
                      </Button>
                      <Button
                        variant="danger"
                        size="sm"
                        disabled={Number(detail.payment.net_paid ?? 0) <= 0}
                        onClick={() => setReversalRequestPayment(detail.payment)}
                      >
                        Request reversal
                      </Button>
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                    <div>
                      <div className="text-slate-500">Reversed</div>
                      <div className="font-mono tabular-nums">
                        {formatMoneyString(detail.payment.reversed_amount || '0.00', detail.payment.currency)}
                      </div>
                    </div>
                    <div>
                      <div className="text-slate-500">Refunded (paid)</div>
                      <div className="font-mono tabular-nums">
                        {formatMoneyString(detail.payment.refunded_amount || '0.00', detail.payment.currency)}
                      </div>
                    </div>
                    <div>
                      <div className="text-slate-500">Net paid</div>
                      <div className="font-mono font-semibold tabular-nums">
                        {formatMoneyString(detail.payment.net_paid || detail.payment.amount_paid, detail.payment.currency)}
                      </div>
                    </div>
                    <div>
                      <div className="text-slate-500">Available to refund</div>
                      <div className="font-mono font-semibold tabular-nums text-brand-700 dark:text-brand-400">
                        {formatMoneyString(detail.payment.available_to_refund || '0.00', detail.payment.currency)}
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {detail.payment.evidence_stored_file_id && (
                <div className="flex items-center justify-between rounded-lg border border-slate-200 px-3.5 py-2.5 text-xs dark:border-white/10">
                  <span>Customer payment proof file attached (integrity-checked on download).</span>
                  <Button
                    variant="secondary"
                    size="sm"
                    loading={downloadingEvidence}
                    onClick={() => void handleDownloadEvidence()}
                    icon={<Download className="h-3.5 w-3.5" />}
                  >
                    Download payment proof
                  </Button>
                </div>
              )}

              {detail.reversals && detail.reversals.length > 0 && (
                <div>
                  <div className="mb-1.5 text-caption font-semibold">Reversal records</div>
                  <div className="space-y-1.5">
                    {detail.reversals.map(rv => {
                      const isSelf = user && Number(rv.requested_by) === Number(user.id);
                      return (
                        <div
                          key={rv.id}
                          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 px-3 py-2 text-xs dark:border-white/10"
                        >
                          <div>
                            <StatusBadge tone={reversalTone(rv.status)} showIcon>
                              {rv.status.replace(/_/g, ' ')}
                            </StatusBadge>{' '}
                            <span className="ml-1 font-medium capitalize">{rv.reversal_reason_code.replace(/_/g, ' ')}</span>
                            <span className="ml-1 text-slate-500">— {rv.reason}</span>
                          </div>
                          {rv.status === 'pending_approval' && (
                            <div className="flex gap-1.5">
                              <Button
                                variant="danger"
                                size="sm"
                                disabled={Boolean(isSelf)}
                                onClick={() => setSettlementDecision({ kind: 'reversal', decision: 'reject', item: rv })}
                              >
                                Reject
                              </Button>
                              <Button
                                variant="emerald"
                                size="sm"
                                disabled={Boolean(isSelf)}
                                onClick={() => setSettlementDecision({ kind: 'reversal', decision: 'approve', item: rv })}
                              >
                                Approve
                              </Button>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {detail.refunds && detail.refunds.length > 0 && (
                <div>
                  <div className="mb-1.5 text-caption font-semibold">Refund records</div>
                  <div className="space-y-1.5">
                    {detail.refunds.map(rf => {
                      const isSelf = user && Number(rf.requested_by) === Number(user.id);
                      return (
                        <div
                          key={rf.id}
                          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 px-3 py-2 text-xs dark:border-white/10"
                        >
                          <div>
                            <StatusBadge tone={refundTone(rf.status)} showIcon>
                              {rf.status.replace(/_/g, ' ')}
                            </StatusBadge>{' '}
                            <span className="ml-1 font-mono font-semibold">
                              {formatMoneyString(rf.amount, rf.currency)}
                            </span>
                            <span className="ml-1 text-slate-500">— {rf.reason}</span>
                            {rf.payout_reference && (
                              <span className="ml-1 font-mono text-emerald-700 dark:text-emerald-400">
                                ({rf.payout_method} · {rf.payout_reference})
                              </span>
                            )}
                          </div>
                          {rf.status === 'requested' && (
                            <div className="flex gap-1.5">
                              <Button
                                variant="danger"
                                size="sm"
                                disabled={Boolean(isSelf)}
                                onClick={() => setSettlementDecision({ kind: 'refund', decision: 'reject', item: rf })}
                              >
                                Reject
                              </Button>
                              <Button
                                variant="emerald"
                                size="sm"
                                disabled={Boolean(isSelf)}
                                onClick={() => setSettlementDecision({ kind: 'refund', decision: 'approve', item: rf })}
                              >
                                Approve
                              </Button>
                            </div>
                          )}
                          {rf.status === 'approved' && (
                            <Button variant="primary" size="sm" onClick={() => setPayoutTarget(rf)}>
                              Record payout
                            </Button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {detail.payment.status === 'pending_verification' && (
                <div className="flex flex-wrap items-center justify-end gap-2 border-t border-slate-200 pt-3 dark:border-white/10">
                  <Button variant="danger" size="sm" onClick={() => openDecision('reject')}>
                    Reject payment
                  </Button>
                  <Button
                    variant="emerald"
                    size="sm"
                    disabled={Boolean(isSuspendedSub)}
                    onClick={() => openDecision('approve')}
                  >
                    Approve &amp; verify payment
                  </Button>
                </div>
              )}

              {detail.auditEvents.length > 0 && (
                <div>
                  <div className="mb-1.5 text-caption font-semibold">Submission audit trail</div>
                  <div className="overflow-x-auto rounded-lg border border-slate-200 dark:border-white/10">
                    <table className="data-table data-table-compact w-full">
                      <thead>
                        <tr>
                          <th className="text-left">Timestamp</th>
                          <th className="text-left">Event</th>
                          <th className="text-left">Actor</th>
                          <th className="text-left">Reason</th>
                        </tr>
                      </thead>
                      <tbody>
                        {detail.auditEvents.map(ev => (
                          <tr key={ev.id}>
                            <td className="whitespace-nowrap font-mono text-xs tabular-nums">
                              {formatDateTime(ev.created_at)}
                            </td>
                            <td className="font-mono text-xs">{ev.event_type}</td>
                            <td className="text-xs">{ev.actor_username || 'system'}</td>
                            <td className="text-xs">{ev.reason || '—'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>
          ) : null}
        </ModalBody>
      </ModalShell>

      {/* Approve / Reject Explicit Confirmation Modal */}
      <ModalShell
        open={Boolean(decisionMode && detail)}
        onClose={() => {
          if (!decisionBusy) setDecisionMode(null);
        }}
        titleId={decisionTitleId}
        size="md"
        overlayZIndex={80}
      >
        <ModalHeader
          titleId={decisionTitleId}
          title={decisionMode === 'approve' ? 'Confirm payment approval' : 'Reject payment submission'}
          subtitle={
            detail
              ? `${detail.payment.company_name} · ${formatMoneyString(detail.payment.amount_paid, detail.payment.currency)}`
              : undefined
          }
          tone={decisionMode === 'approve' ? 'emerald' : 'rose'}
          onClose={() => {
            if (!decisionBusy) setDecisionMode(null);
          }}
        />
        <form onSubmit={handleSubmitDecision} className="flex flex-col">
          <ModalBody>
            <InlineAlert tone={decisionMode === 'approve' ? 'warning' : 'error'}>
              {decisionMode === 'approve'
                ? `Approving marks invoice ${detail?.payment.invoice_number} as paid and activates or renews the tenant subscription immediately. Only approve after confirming funds cleared with your bank or mobile-money statement.`
                : 'Rejecting marks this submission as rejected and leaves the invoice unpaid. Provide a clear reason so the tenant can correct and resubmit.'}
            </InlineAlert>
            {decisionError && <InlineAlert tone="error">{decisionError}</InlineAlert>}
            {decisionMode === 'reject' && (
              <div className="space-y-2">
                <div className="text-xs font-medium text-slate-600 dark:text-slate-400">
                  Quick-select reason
                </div>
                <div className="flex flex-wrap gap-2">
                  {REJECTION_REASON_PRESETS.map(preset => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => setRejectionReason(preset)}
                      className="rounded-md border border-slate-200 bg-slate-50 px-2 py-1 text-left text-xs text-slate-700 transition-colors hover:border-brand-400 hover:bg-brand-50 dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-300 dark:hover:border-brand-500/50 dark:hover:bg-brand-500/10"
                    >
                      {preset}
                    </button>
                  ))}
                </div>
                <FormField label="Rejection reason" required hint="Required (at least 3 characters)">
                  <Textarea
                    rows={3}
                    required
                    value={rejectionReason}
                    onChange={e => setRejectionReason(e.target.value)}
                    placeholder="e.g. Reference not found on bank statement or amount mismatch…"
                  />
                </FormField>
              </div>
            )}
            <label className="flex items-start gap-2 text-caption text-slate-800 dark:text-slate-200">
              <input
                type="checkbox"
                checked={decisionConfirmed}
                onChange={e => setDecisionConfirmed(e.target.checked)}
                className="mt-0.5 h-4 w-4 rounded border-slate-300 text-brand-600"
              />
              <span>
                {decisionMode === 'approve'
                  ? 'I confirm I have independently verified receipt of the exact payment amount.'
                  : 'I confirm I want to reject this payment submission.'}
              </span>
            </label>
          </ModalBody>
          <ModalFooter
            onCancel={() => {
              if (!decisionBusy) setDecisionMode(null);
            }}
            submitLabel={decisionMode === 'approve' ? 'Confirm approval' : 'Confirm rejection'}
            tone={decisionMode === 'approve' ? 'emerald' : 'rose'}
            busy={decisionBusy}
            disabled={
              decisionBusy ||
              !decisionConfirmed ||
              (decisionMode === 'reject' && rejectionReason.trim().length < 3)
            }
          />
        </form>
      </ModalShell>

      {/* Void Invoice Confirmation Modal */}
      <ModalShell
        open={Boolean(voidTarget)}
        onClose={() => {
          if (!voidBusy) setVoidTarget(null);
        }}
        titleId={voidTitleId}
        size="md"
        overlayZIndex={80}
      >
        <ModalHeader
          titleId={voidTitleId}
          title="Void subscription invoice"
          subtitle={
            voidTarget
              ? `${voidTarget.company_name || `Tenant #${voidTarget.company_id}`} · ${voidTarget.invoice_number}`
              : undefined
          }
          tone="rose"
          onClose={() => {
            if (!voidBusy) setVoidTarget(null);
          }}
        />
        <form onSubmit={handleConfirmVoid} className="flex flex-col">
          <ModalBody>
            <InlineAlert tone="warning">
              Voiding marks invoice <strong>{voidTarget?.invoice_number}</strong> as <strong>void</strong> without deleting it from the audit ledger. Tenants will no longer be able to submit payments against it.
            </InlineAlert>
            {voidError && <InlineAlert tone="error">{voidError}</InlineAlert>}
            <FormField label="Void reason" required hint="Required (at least 3 characters)">
              <Textarea
                rows={3}
                required
                value={voidReason}
                onChange={e => setVoidReason(e.target.value)}
                placeholder="Explain why this invoice is being voided…"
              />
            </FormField>
            <label className="flex items-start gap-2 text-caption text-slate-800 dark:text-slate-200">
              <input
                type="checkbox"
                checked={voidConfirmed}
                onChange={e => setVoidConfirmed(e.target.checked)}
                className="mt-0.5 h-4 w-4 rounded border-slate-300 text-rose-600"
              />
              <span>
                I confirm I want to void this invoice and record this reason in the audit log.
              </span>
            </label>
          </ModalBody>
          <ModalFooter
            onCancel={() => {
              if (!voidBusy) setVoidTarget(null);
            }}
            submitLabel="Confirm void"
            tone="rose"
            busy={voidBusy}
            disabled={voidBusy || !voidConfirmed || voidReason.trim().length < 3}
          />
        </form>
      </ModalShell>

      <RequestReversalModal
        payment={reversalRequestPayment}
        onClose={() => setReversalRequestPayment(null)}
        onSuccess={handleSettlementSuccess}
      />
      <RequestRefundModal
        payment={refundRequestPayment}
        onClose={() => setRefundRequestPayment(null)}
        onSuccess={handleSettlementSuccess}
      />
      <RecordPayoutModal
        refund={payoutTarget}
        onClose={() => setPayoutTarget(null)}
        onSuccess={handleSettlementSuccess}
      />
      <SettlementDecisionModal
        target={settlementDecision}
        currentUserId={user?.id}
        onClose={() => setSettlementDecision(null)}
        onSuccess={handleSettlementSuccess}
      />
      <InvoiceAdjustmentModal
        invoice={adjustInvoice}
        onClose={() => setAdjustInvoice(null)}
        onSuccess={handleSettlementSuccess}
      />
    </div>
  );
};
