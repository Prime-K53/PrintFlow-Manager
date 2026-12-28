import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Download, Lock, RefreshCw, Upload } from 'lucide-react';
import {
  generateTenantIdempotencyKey,
  tenantSubscriptionsApi,
  type TenantAuditEventRow,
  type TenantBillingAdminRow,
  type TenantCurrentSubscriptionResponse,
  type TenantInvoiceRow,
  type TenantPaymentRow,
} from '../../services/tenantSubscriptionsApi';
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
  Textarea,
} from '../common/ui';
import {
  extractTenantApiError,
  fileToBase64,
  formatDateTime,
  formatInvoiceTypeLabel,
  formatMoneyCentsStrict,
  formatMoneyStrict,
  formatPaymentMethodLabel,
  formatShortDate,
  getInvoiceStatusMeta,
  getPaymentSubmissionStatusMeta,
  isMonthlyToAnnualSwitchDisabled,
  moneyEqualStrict,
  MONTHLY_TO_ANNUAL_DISABLED_REASON,
  parseMoneyCentsSafe,
  validateEvidenceFile,
} from './tenantSubscriptionHelpers';
import { BillingAdminsPanel } from './BillingAdminsPanel';

export interface TenantBillingAlertSummary {
  openCount: number;
  rejectedCount: number;
  pendingVerificationCount: number;
  ineligibleOpenCount: number;
  latestRejectionReason: string | null;
}

interface TenantBillingWorkspaceSectionProps {
  current: TenantCurrentSubscriptionResponse;
  refreshTick: number;
  onPaymentSubmitted: (message: string) => void;
  onBillingSummary?: (summary: TenantBillingAlertSummary) => void;
}

export const TenantBillingWorkspaceSection: React.FC<TenantBillingWorkspaceSectionProps> = ({
  current,
  refreshTick,
  onPaymentSubmitted,
  onBillingSummary,
}) => {
  const canManage = current.authority.canManageBilling;

  const [invoices, setInvoices] = useState<TenantInvoiceRow[]>([]);
  const [payments, setPayments] = useState<TenantPaymentRow[]>([]);
  const [billingAdmins, setBillingAdmins] = useState<TenantBillingAdminRow[]>([]);
  const [auditEvents, setAuditEvents] = useState<TenantAuditEventRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [selectedInvoice, setSelectedInvoice] = useState<TenantInvoiceRow | null>(null);
  const [paymentModalInvoice, setPaymentModalInvoice] = useState<TenantInvoiceRow | null>(null);

  // Manual payment form state
  const [paymentMethod, setPaymentMethod] = useState('bank_transfer');
  const [paymentReference, setPaymentReference] = useState('');
  const [amountPaid, setAmountPaid] = useState('');
  const [paidOn, setPaidOn] = useState('');
  const [notes, setNotes] = useState('');
  const [evidenceFile, setEvidenceFile] = useState<File | null>(null);
  const [evidenceError, setEvidenceError] = useState<string | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [idempotencyKey, setIdempotencyKey] = useState('');
  const [submitBusy, setSubmitBusy] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [downloadingEvidenceId, setDownloadingEvidenceId] = useState<number | null>(null);
  const [evidenceDownloadError, setEvidenceDownloadError] = useState<string | null>(null);
  const [downloadingInvoicePdfId, setDownloadingInvoicePdfId] = useState<number | null>(null);
  const [invoicePdfError, setInvoicePdfError] = useState<string | null>(null);
  const inFlightRef = useRef(false);

  const invoiceModalTitleId = useId();
  const paymentModalTitleId = useId();
  const confirmCheckId = useId();

  const loadBilling = useCallback(async () => {
    if (!canManage) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const [invRes, payRes, adminRes, auditRes] = await Promise.all([
        tenantSubscriptionsApi.listInvoices(),
        tenantSubscriptionsApi.listPayments(),
        tenantSubscriptionsApi.listBillingAdmins().catch(() => ({ billingAdmins: [] })),
        tenantSubscriptionsApi.listAuditEvents(50).catch(() => ({ events: [] })),
      ]);
      setInvoices(invRes.invoices);
      setPayments(payRes.payments);
      setBillingAdmins(adminRes.billingAdmins);
      setAuditEvents(auditRes.events);
    } catch (err) {
      const info = extractTenantApiError(err);
      setError(info.code ? `${info.message} (${info.code})` : info.message);
    } finally {
      setLoading(false);
    }
  }, [canManage]);

  useEffect(() => {
    void loadBilling();
  }, [loadBilling, refreshTick]);

  const invoiceById = useMemo(() => {
    const map = new Map<number, TenantInvoiceRow>();
    for (const inv of invoices) map.set(inv.id, inv);
    return map;
  }, [invoices]);

  const latestRejectionByInvoiceId = useMemo(() => {
    const map = new Map<number, TenantPaymentRow>();
    const sorted = [...payments]
      .filter(p => p.status === 'rejected')
      .sort((a, b) => {
        const at = new Date(a.verified_at || a.submitted_at || 0).getTime();
        const bt = new Date(b.verified_at || b.submitted_at || 0).getTime();
        if (bt !== at) return bt - at;
        return b.id - a.id;
      });
    for (const p of sorted) {
      if (!map.has(p.invoice_id)) {
        map.set(p.invoice_id, p);
      }
    }
    return map;
  }, [payments]);

  const summary = useMemo(() => {
    let outstandingCents = 0n;
    let pendingVerificationCount = 0;
    let paidCount = 0;
    let openCount = 0;
    let rejectedCount = 0;
    let ineligibleOpenCount = 0;
    let latestRejectionReason: string | null = null;
    const currency = invoices[0]?.currency || 'MWK';

    for (const inv of invoices) {
      if (inv.status === 'open') {
        openCount += 1;
        outstandingCents += parseMoneyCentsSafe(inv.total_amount) ?? 0n;
        if (inv.paymentEligibility && !inv.paymentEligibility.allowed) ineligibleOpenCount += 1;
      } else if (inv.status === 'rejected') {
        rejectedCount += 1;
        outstandingCents += parseMoneyCentsSafe(inv.total_amount) ?? 0n;
        if (inv.paymentEligibility && !inv.paymentEligibility.allowed) ineligibleOpenCount += 1;
        if (!latestRejectionReason) {
          const rej = latestRejectionByInvoiceId.get(inv.id);
          if (rej?.rejection_reason) latestRejectionReason = rej.rejection_reason;
        }
      } else if (inv.status === 'pending_verification') {
        pendingVerificationCount += 1;
        outstandingCents += parseMoneyCentsSafe(inv.total_amount) ?? 0n;
      } else if (inv.status === 'paid') {
        paidCount += 1;
      }
    }

    return {
      currency,
      outstandingText: formatMoneyCentsStrict(outstandingCents, currency),
      pendingVerificationCount,
      openCount,
      rejectedCount,
      ineligibleOpenCount,
      latestRejectionReason,
      paidCount,
    };
  }, [invoices, latestRejectionByInvoiceId]);

  useEffect(() => {
    if (!canManage || loading || !onBillingSummary) return;
    onBillingSummary({
      openCount: summary.openCount,
      rejectedCount: summary.rejectedCount,
      pendingVerificationCount: summary.pendingVerificationCount,
      ineligibleOpenCount: summary.ineligibleOpenCount,
      latestRejectionReason: summary.latestRejectionReason,
    });
  }, [canManage, loading, onBillingSummary, summary]);

  const openPaymentSubmission = (invoice: TenantInvoiceRow) => {
    setPaymentModalInvoice(invoice);
    setPaymentMethod('bank_transfer');
    setPaymentReference('');
    setAmountPaid(invoice.total_amount);
    setPaidOn(new Date().toISOString().slice(0, 10));
    setNotes('');
    setEvidenceFile(null);
    setEvidenceError(null);
    setConfirmed(false);
    setSubmitError(null);
    setIdempotencyKey(generateTenantIdempotencyKey('manual-pay', invoice.id));
    inFlightRef.current = false;
  };

  const handleEvidenceChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0] ?? null;
    setEvidenceError(null);
    if (!file) {
      setEvidenceFile(null);
      return;
    }
    const validationErr = validateEvidenceFile(file);
    if (validationErr) {
      setEvidenceError(validationErr);
      setEvidenceFile(null);
      e.target.value = '';
      return;
    }
    setEvidenceFile(file);
  };

  const handleSubmitPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!paymentModalInvoice || inFlightRef.current || submitBusy) return;

    const cleanRef = paymentReference.trim();
    if (cleanRef.replace(/[^a-zA-Z0-9]/g, '').length < 4) {
      setSubmitError('Enter a valid payment reference (at least 4 letters or digits).');
      return;
    }
    const amtCents = parseMoneyCentsSafe(amountPaid);
    if (amtCents === null || amtCents <= 0n) {
      setSubmitError('Enter a positive payment amount with up to 2 decimal places.');
      return;
    }
    if (!confirmed) {
      setSubmitError('Please confirm the payment details before submitting.');
      return;
    }

    inFlightRef.current = true;
    setSubmitBusy(true);
    setSubmitError(null);

    try {
      let evidenceStoredFileId: number | null = null;
      if (evidenceFile) {
        const contentBase64 = await fileToBase64(evidenceFile);
        const uploaded = await tenantSubscriptionsApi.uploadPaymentEvidence({
          originalName: evidenceFile.name,
          contentType: evidenceFile.type,
          contentBase64,
        });
        evidenceStoredFileId = uploaded.evidence.id;
      }

      const res = await tenantSubscriptionsApi.submitManualPayment(
        {
          invoiceId: paymentModalInvoice.id,
          paymentMethod,
          paymentReference: cleanRef,
          amountPaid: amountPaid.trim(),
          paidOn: paidOn || null,
          evidenceStoredFileId,
          notes: notes.trim() || null,
        },
        idempotencyKey
      );

      setPaymentModalInvoice(null);
      setSelectedInvoice(null);
      const replayNote = res.payment.idempotentReplay ? ' (duplicate prevented — existing submission returned)' : '';
      onPaymentSubmitted(
        `Payment submitted for verification for invoice ${paymentModalInvoice.invoice_number}${replayNote}. Paid access activates only after independent verification.`
      );
      void loadBilling();
    } catch (err) {
      const info = extractTenantApiError(err);
      setSubmitError(info.code ? `${info.message} (${info.code})` : info.message);
    } finally {
      inFlightRef.current = false;
      setSubmitBusy(false);
    }
  };

  const handleDownloadInvoicePdf = async (invoice: TenantInvoiceRow) => {
    setDownloadingInvoicePdfId(invoice.id);
    setInvoicePdfError(null);
    try {
      await tenantSubscriptionsApi.downloadInvoicePdf(invoice.id, invoice.invoice_number);
    } catch (err) {
      setInvoicePdfError(
        err instanceof Error ? err.message : 'Unable to download invoice PDF.'
      );
    } finally {
      setDownloadingInvoicePdfId(null);
    }
  };

  const handleDownloadEvidence = async (payment: TenantPaymentRow) => {
    setDownloadingEvidenceId(payment.id);
    setEvidenceDownloadError(null);
    try {
      const url = tenantSubscriptionsApi.getPaymentEvidenceUrl(payment.id);
      const response = await fetch(url, { credentials: 'include' });
      if (!response.ok) {
        const body = await response.json().catch(() => null);
        const msg =
          body && typeof body.error === 'string'
            ? body.error
            : `Could not download receipt (${response.status}).`;
        throw new Error(msg);
      }
      const blob = await response.blob();
      const objectUrl = URL.createObjectURL(blob);
      const disposition = response.headers.get('content-disposition') || '';
      const nameMatch = disposition.match(/filename="([^"]+)"/i);
      const safeName =
        (nameMatch?.[1] || `payment-receipt-${payment.id}`).replace(/[^a-zA-Z0-9._-]/g, '_');
      const link = document.createElement('a');
      link.href = objectUrl;
      link.download = safeName;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
    } catch (err) {
      setEvidenceDownloadError(
        err instanceof Error ? err.message : 'Unable to download payment receipt.'
      );
    } finally {
      setDownloadingEvidenceId(null);
    }
  };

  if (!canManage) {
    return (
      <div
        role="alert"
        className="surface flex flex-col items-center justify-center px-6 py-12 text-center"
      >
        <div
          className="mb-3 flex h-11 w-11 items-center justify-center rounded-xl bg-slate-100 text-slate-600 dark:bg-white/10 dark:text-slate-300"
          aria-hidden="true"
        >
          <Lock className="h-5 w-5" strokeWidth={1.75} />
        </div>
        <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
          Billing authority required
        </h3>
        <p className="mt-1.5 max-w-md text-body text-slate-600 dark:text-slate-400">
          Only your company&apos;s Business Owner or an active delegated Billing Administrator can view subscription invoices, payment history, or submit manual payment proof.
        </p>
      </div>
    );
  }

  if (loading && invoices.length === 0 && payments.length === 0) {
    return <LoadingState label="Loading subscription invoices and payments…" rows={5} immediate />;
  }

  if (error && invoices.length === 0 && payments.length === 0) {
    return (
      <ErrorState
        title="Unable to load billing workspace"
        message={error}
        onRetry={() => void loadBilling()}
      />
    );
  }

  const amountMismatch =
    paymentModalInvoice !== null &&
    amountPaid.trim() !== '' &&
    !moneyEqualStrict(amountPaid, paymentModalInvoice.total_amount);

  const getInvoicePaymentBlock = (inv: TenantInvoiceRow): { blocked: boolean; reason?: string; code?: string } => {
    if (inv.paymentEligibility) {
      return {
        blocked: !inv.paymentEligibility.allowed,
        reason: inv.paymentEligibility.reason,
        code: inv.paymentEligibility.code,
      };
    }
    const fallbackBlocked =
      ['new', 'renewal', 'upgrade_proration'].includes(inv.invoice_type) &&
      isMonthlyToAnnualSwitchDisabled({
        status: current.status,
        currentBillingCycle: current.subscription?.billingCycle,
        targetBillingCycle: inv.billing_cycle,
        invoiceType: inv.invoice_type,
      });
    return {
      blocked: fallbackBlocked,
      reason: fallbackBlocked ? MONTHLY_TO_ANNUAL_DISABLED_REASON : undefined,
      code: fallbackBlocked ? 'BILLING_CYCLE_SWITCH_DISABLED' : undefined,
    };
  };

  return (
    <div className="space-y-4">
      {error && (
        <ErrorState
          title="Refresh failed — showing last loaded records"
          message={error}
          onRetry={() => void loadBilling()}
        />
      )}

      {/* Financial Summary Strip */}
      <div className="grid grid-cols-1 gap-px overflow-hidden rounded-xl border border-slate-200 bg-slate-200 sm:grid-cols-3 dark:border-white/10 dark:bg-white/10">
        <div className="bg-white px-4 py-3.5 dark:bg-slate-900">
          <div className="text-caption font-medium text-slate-600 dark:text-slate-400">
            Outstanding amount
          </div>
          <div className="mt-1 font-mono text-xl font-semibold tabular-nums text-slate-900 dark:text-slate-50">
            {summary.outstandingText}
          </div>
          <div className="mt-0.5 text-2xs tabular-nums text-slate-500 dark:text-slate-400">
            {summary.openCount} pending payment
            {summary.rejectedCount > 0 ? ` · ${summary.rejectedCount} rejected` : ''} ·{' '}
            {summary.pendingVerificationCount} awaiting verification
          </div>
        </div>
        <div className="bg-white px-4 py-3.5 dark:bg-slate-900">
          <div className="text-caption font-medium text-slate-600 dark:text-slate-400">
            Pending verification
          </div>
          <div className="mt-1 font-mono text-xl font-semibold tabular-nums text-brand-700 dark:text-brand-400">
            {summary.pendingVerificationCount}
          </div>
          <div className="mt-0.5 text-2xs text-slate-500 dark:text-slate-400">
            Verified independently by platform team
          </div>
        </div>
        <div className="bg-white px-4 py-3.5 dark:bg-slate-900">
          <div className="text-caption font-medium text-slate-600 dark:text-slate-400">
            Paid invoices
          </div>
          <div className="mt-1 font-mono text-xl font-semibold tabular-nums text-emerald-700 dark:text-emerald-400">
            {summary.paidCount}
          </div>
          <div className="mt-0.5 text-2xs text-slate-500 dark:text-slate-400">
            Total recorded: {invoices.length}
          </div>
        </div>
      </div>

      {/* Invoices Table */}
      <Panel
        title="Subscription invoices"
        description="Pending invoices, renewals, upgrade proration invoices, and settled receipts."
        actions={
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void loadBilling()}
            disabled={loading}
            icon={<RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />}
          >
            Refresh
          </Button>
        }
        bodyClassName="p-0"
      >
        {invoicePdfError && (
          <div className="border-b border-slate-100 p-3 dark:border-white/[0.06]">
            <InlineAlert tone="error">{invoicePdfError}</InlineAlert>
          </div>
        )}
        {invoices.length === 0 ? (
          <EmptyState
            title="No subscription invoices yet"
            description="Renewal, new subscription, and upgrade proration invoices will appear here."
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="data-table data-table-compact w-full">
              <thead>
                <tr>
                  <th className="text-left">Invoice #</th>
                  <th className="text-left">Type / Plan</th>
                  <th className="text-left">Status</th>
                  <th className="text-right">Total</th>
                  <th className="text-left">Created / Due</th>
                  <th className="text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {invoices.map(inv => {
                  const meta = getInvoiceStatusMeta(inv.status);
                  const paymentBlock = getInvoicePaymentBlock(inv);
                  const canSubmitPayment =
                    (inv.status === 'open' || inv.status === 'rejected') &&
                    current.status !== 'suspended' &&
                    !paymentBlock.blocked;
                  return (
                    <tr key={inv.id}>
                      <td className="font-mono text-xs font-medium text-slate-900 dark:text-slate-100">
                        {inv.invoice_number}
                      </td>
                      <td className="text-xs">
                        <div className="font-medium text-slate-800 dark:text-slate-200">
                          {formatInvoiceTypeLabel(inv.invoice_type)}
                        </div>
                        <div className="text-2xs text-slate-500">
                          {inv.plan_display_name || inv.plan_slug || '—'}
                          {inv.billing_cycle ? ` · ${inv.billing_cycle}` : ''}
                        </div>
                      </td>
                      <td>
                        <StatusBadge tone={meta.tone} showIcon>
                          {meta.label}
                        </StatusBadge>
                        {inv.status === 'rejected' && latestRejectionByInvoiceId.get(inv.id)?.rejection_reason && (
                          <div className="mt-1 max-w-[240px] text-2xs text-rose-700 dark:text-rose-300">
                            Reason: {latestRejectionByInvoiceId.get(inv.id)?.rejection_reason}
                          </div>
                        )}
                      </td>
                      <td className="numeric-cell font-mono tabular-nums">
                        {formatMoneyStrict(inv.total_amount, inv.currency)}
                      </td>
                      <td className="whitespace-nowrap font-mono text-2xs tabular-nums text-slate-600 dark:text-slate-400">
                        <div>{formatShortDate(inv.created_at)}</div>
                        {inv.paid_at ? (
                          <div className="text-emerald-700 dark:text-emerald-400">
                            Paid {formatShortDate(inv.paid_at)}
                          </div>
                        ) : inv.due_at ? (
                          <div>Due {formatShortDate(inv.due_at)}</div>
                        ) : null}
                      </td>
                      <td className="text-right">
                        <div className="flex flex-wrap items-center justify-end gap-1.5">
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
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => setSelectedInvoice(inv)}
                          >
                            Details
                          </Button>
                          {canSubmitPayment && (
                            <Button
                              variant="primary"
                              size="sm"
                              onClick={() => openPaymentSubmission(inv)}
                            >
                              {inv.status === 'rejected' ? 'Resubmit payment' : 'Submit payment'}
                            </Button>
                          )}
                          {(inv.status === 'open' || inv.status === 'rejected') &&
                            paymentBlock.blocked && (
                              <span
                                className="text-2xs text-amber-700 dark:text-amber-400"
                                title={paymentBlock.reason}
                              >
                                {paymentBlock.code === 'BILLING_CYCLE_SWITCH_DISABLED'
                                  ? current.subscription?.billingCycle === 'annual' &&
                                    inv.billing_cycle === 'monthly'
                                    ? 'Annual-to-monthly disabled'
                                    : 'Monthly-to-annual disabled'
                                  : 'Not eligible'}
                              </span>
                            )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Panel>

      {/* Manual Payment Submissions Table */}
      <Panel
        title="Payment history & verification status"
        description="Submitted offline payments are verified independently by the platform team. Tenants cannot verify their own payments."
        bodyClassName="p-0"
      >
        {evidenceDownloadError && (
          <div className="border-b border-slate-100 p-3 dark:border-white/[0.06]">
            <InlineAlert tone="error">{evidenceDownloadError}</InlineAlert>
          </div>
        )}
        {payments.length === 0 ? (
          <EmptyState
            title="No payment submissions yet"
            description="After paying an invoice, submit the transfer reference and optional receipt here for verification."
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="data-table data-table-compact w-full">
              <thead>
                <tr>
                  <th className="text-left">Reference &amp; Method</th>
                  <th className="text-left">Invoice</th>
                  <th className="text-left">Verification status</th>
                  <th className="text-right">Amount</th>
                  <th className="text-left">Submitted</th>
                  <th className="text-left">Verified / Reason</th>
                  <th className="text-right">Receipt</th>
                </tr>
              </thead>
              <tbody>
                {payments.map(pay => {
                  const meta = getPaymentSubmissionStatusMeta(pay.status);
                  const linkedInv = invoiceById.get(pay.invoice_id);
                  return (
                    <tr key={pay.id}>
                      <td>
                        <div className="font-mono text-xs font-medium text-slate-900 dark:text-slate-100">
                          {pay.normalized_reference || pay.payment_reference || `#${pay.id}`}
                        </div>
                        <div className="text-2xs text-slate-500">
                          {formatPaymentMethodLabel(pay.payment_method)}
                        </div>
                      </td>
                      <td className="font-mono text-2xs">
                        {pay.invoice_number || linkedInv?.invoice_number || `Invoice #${pay.invoice_id}`}
                      </td>
                      <td>
                        <StatusBadge tone={meta.tone} showIcon>
                          {meta.label}
                        </StatusBadge>
                      </td>
                      <td className="numeric-cell font-mono tabular-nums">
                        {formatMoneyStrict(pay.amount_paid, pay.currency)}
                      </td>
                      <td className="whitespace-nowrap font-mono text-2xs tabular-nums">
                        {formatDateTime(pay.submitted_at)}
                      </td>
                      <td className="text-xs text-slate-700 dark:text-slate-300">
                        {pay.status === 'approved'
                          ? formatDateTime(pay.verified_at)
                          : pay.status === 'rejected'
                            ? pay.rejection_reason || 'Rejected'
                            : 'Awaiting independent review'}
                      </td>
                      <td className="text-right">
                        {pay.evidence_stored_file_id ? (
                          <Button
                            variant="ghost"
                            size="sm"
                            disabled={downloadingEvidenceId === pay.id}
                            onClick={() => void handleDownloadEvidence(pay)}
                            icon={<Download className="h-3.5 w-3.5" />}
                          >
                            {downloadingEvidenceId === pay.id ? 'Loading…' : 'Receipt'}
                          </Button>
                        ) : (
                          <span className="text-2xs text-slate-400">—</span>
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

      {/* Delegated Billing Admins & Tenant Audit Trail */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        <BillingAdminsPanel
          admins={billingAdmins}
          canDelegate={current.authority.canCancelOrDelegate}
          onChanged={loadBilling}
        />

        <Panel
          title="Recent subscription activity"
          description="Audit events recorded for your company's subscription."
          bodyClassName="p-0"
        >
          {auditEvents.length === 0 ? (
            <div className="px-4 py-6 text-center text-caption text-slate-500">
              No subscription events recorded yet.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="data-table data-table-compact w-full">
                <thead>
                  <tr>
                    <th className="text-left">Date</th>
                    <th className="text-left">Event</th>
                    <th className="text-left">Details</th>
                  </tr>
                </thead>
                <tbody>
                  {auditEvents.slice(0, 12).map(ev => (
                    <tr key={ev.id}>
                      <td className="whitespace-nowrap font-mono text-2xs tabular-nums">
                        {formatShortDate(ev.created_at)}
                      </td>
                      <td className="font-mono text-2xs">{ev.event_type}</td>
                      <td className="text-2xs text-slate-600 dark:text-slate-400">
                        {ev.reason || ev.actor_username || '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
      </div>

      {/* Invoice Detail Modal */}
      <ModalShell
        open={Boolean(selectedInvoice)}
        onClose={() => setSelectedInvoice(null)}
        titleId={invoiceModalTitleId}
        size="lg"
        overlayZIndex={65}
      >
        {selectedInvoice && (
          <>
            <ModalHeader
              titleId={invoiceModalTitleId}
              title={`Invoice ${selectedInvoice.invoice_number}`}
              subtitle={formatInvoiceTypeLabel(selectedInvoice.invoice_type)}
              onClose={() => setSelectedInvoice(null)}
            />
            <ModalBody>
              <dl className="grid grid-cols-2 gap-3 rounded-lg border border-slate-200 p-4 text-xs dark:border-white/10">
                <div>
                  <dt className="text-2xs text-slate-500">Status</dt>
                  <dd className="mt-1">
                    <StatusBadge
                      tone={getInvoiceStatusMeta(selectedInvoice.status).tone}
                      showIcon
                    >
                      {getInvoiceStatusMeta(selectedInvoice.status).label}
                    </StatusBadge>
                  </dd>
                </div>
                <div>
                  <dt className="text-2xs text-slate-500">Plan / Cycle</dt>
                  <dd className="mt-1 font-medium capitalize">
                    {selectedInvoice.plan_display_name || selectedInvoice.plan_slug || '—'}
                    {selectedInvoice.billing_cycle ? ` · ${selectedInvoice.billing_cycle}` : ''}
                  </dd>
                </div>
                <div>
                  <dt className="text-2xs text-slate-500">Subtotal</dt>
                  <dd className="mt-0.5 font-mono tabular-nums">
                    {formatMoneyStrict(selectedInvoice.subtotal, selectedInvoice.currency)}
                  </dd>
                </div>
                <div>
                  <dt className="text-2xs text-slate-500">Proration credit</dt>
                  <dd className="mt-0.5 font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
                    -{formatMoneyStrict(selectedInvoice.proration_credit, selectedInvoice.currency)}
                  </dd>
                </div>
                <div>
                  <dt className="text-2xs text-slate-500">Total amount</dt>
                  <dd className="mt-0.5 font-mono text-sm font-semibold tabular-nums">
                    {formatMoneyStrict(selectedInvoice.total_amount, selectedInvoice.currency)}
                  </dd>
                </div>
                <div>
                  <dt className="text-2xs text-slate-500">Due / Paid</dt>
                  <dd className="mt-0.5 font-mono text-2xs tabular-nums">
                    {selectedInvoice.paid_at
                      ? `Paid ${formatShortDate(selectedInvoice.paid_at)}`
                      : `Due ${formatShortDate(selectedInvoice.due_at)}`}
                  </dd>
                </div>
              </dl>

              {selectedInvoice.status === 'rejected' && latestRejectionByInvoiceId.get(selectedInvoice.id) && (
                <InlineAlert tone="error">
                  <strong>Previous payment rejected:</strong>{' '}
                  {latestRejectionByInvoiceId.get(selectedInvoice.id)?.rejection_reason || 'No reason provided.'}
                  {latestRejectionByInvoiceId.get(selectedInvoice.id)?.normalized_reference
                    ? ` (Reference: ${latestRejectionByInvoiceId.get(selectedInvoice.id)?.normalized_reference})`
                    : ''}
                </InlineAlert>
              )}

              {(selectedInvoice.status === 'open' || selectedInvoice.status === 'rejected') &&
                current.status !== 'suspended' &&
                getInvoicePaymentBlock(selectedInvoice).blocked && (
                  <InlineAlert tone="warning">
                    {getInvoicePaymentBlock(selectedInvoice).reason ||
                      MONTHLY_TO_ANNUAL_DISABLED_REASON}
                  </InlineAlert>
                )}

              <div className="flex flex-wrap items-center justify-end gap-2">
                <Button
                  variant="secondary"
                  size="sm"
                  icon={<Download className="h-3.5 w-3.5" />}
                  loading={downloadingInvoicePdfId === selectedInvoice.id}
                  disabled={downloadingInvoicePdfId === selectedInvoice.id}
                  onClick={() => void handleDownloadInvoicePdf(selectedInvoice)}
                >
                  Download PDF
                </Button>
                {(selectedInvoice.status === 'open' || selectedInvoice.status === 'rejected') &&
                  current.status !== 'suspended' &&
                  !getInvoicePaymentBlock(selectedInvoice).blocked && (
                    <Button
                      variant="primary"
                      size="sm"
                      onClick={() => openPaymentSubmission(selectedInvoice)}
                    >
                      {selectedInvoice.status === 'rejected'
                        ? 'Resubmit manual payment'
                        : 'Submit manual payment'}
                    </Button>
                  )}
              </div>
            </ModalBody>
          </>
        )}
      </ModalShell>

      {/* Manual Payment Submission Modal */}
      <ModalShell
        open={Boolean(paymentModalInvoice)}
        onClose={() => {
          if (!submitBusy) setPaymentModalInvoice(null);
        }}
        titleId={paymentModalTitleId}
        size="lg"
        overlayZIndex={75}
      >
        {paymentModalInvoice && (
          <>
            <ModalHeader
              titleId={paymentModalTitleId}
              title="Submit manual payment proof"
              subtitle={`Invoice ${paymentModalInvoice.invoice_number} · Due ${formatMoneyStrict(paymentModalInvoice.total_amount, paymentModalInvoice.currency)}`}
              onClose={() => {
                if (!submitBusy) setPaymentModalInvoice(null);
              }}
            />
            <form onSubmit={handleSubmitPayment} className="flex min-h-0 flex-1 flex-col">
              <ModalBody>
                {paymentModalInvoice.status === 'rejected' && (() => {
                  const prevRejection = latestRejectionByInvoiceId.get(paymentModalInvoice.id);
                  return (
                    <InlineAlert tone="error">
                      <div>
                        <strong>Resubmitting after rejection</strong>
                        {prevRejection?.normalized_reference || prevRejection?.payment_reference
                          ? ` — previous reference: ${prevRejection.normalized_reference || prevRejection.payment_reference}`
                          : ''}
                      </div>
                      <div className="mt-0.5">
                        Reason: {prevRejection?.rejection_reason || 'Previous submission was rejected. Please verify your payment reference and amount before resubmitting.'}
                      </div>
                    </InlineAlert>
                  );
                })()}

                <InlineAlert tone="info">
                  Submitting payment details records your claim for <strong>independent verification</strong>. Your subscription will remain unchanged until verified by the platform team.
                </InlineAlert>

                {amountMismatch && (
                  <InlineAlert tone="warning">
                    Amount entered ({formatMoneyStrict(amountPaid, paymentModalInvoice.currency)}) differs from invoice total ({formatMoneyStrict(paymentModalInvoice.total_amount, paymentModalInvoice.currency)}). Exact match is required for approval.
                  </InlineAlert>
                )}

                {submitError && <InlineAlert tone="error">{submitError}</InlineAlert>}

                <div className="grid gap-4 sm:grid-cols-2">
                  <FormField label="Payment method" required>
                    <Select
                      value={paymentMethod}
                      onChange={e => setPaymentMethod(e.target.value)}
                    >
                      <option value="bank_transfer">Bank transfer</option>
                      <option value="airtel_money">Airtel Money</option>
                      <option value="tnm_mpamba">TNM Mpamba</option>
                      <option value="cash_deposit">Cash deposit</option>
                      <option value="cheque">Cheque</option>
                      <option value="other">Other</option>
                    </Select>
                  </FormField>

                  <FormField
                    label="Amount paid"
                    required
                    hint={`Invoice total: ${formatMoneyStrict(paymentModalInvoice.total_amount, paymentModalInvoice.currency)}`}
                  >
                    <Input
                      required
                      mono
                      value={amountPaid}
                      onChange={e => setAmountPaid(e.target.value)}
                    />
                  </FormField>

                  <FormField
                    label="Payment reference"
                    required
                    hint="Transaction ID or receipt number (min 4 alphanumeric chars)"
                  >
                    <Input
                      required
                      mono
                      maxLength={120}
                      placeholder="e.g. TXN20261226ABCD"
                      value={paymentReference}
                      onChange={e => setPaymentReference(e.target.value)}
                    />
                  </FormField>

                  <FormField label="Payment date">
                    <Input
                      type="date"
                      value={paidOn}
                      onChange={e => setPaidOn(e.target.value)}
                    />
                  </FormField>
                </div>

                <FormField
                  label="Payment receipt / proof (optional)"
                  hint="PDF, PNG, JPEG, or WebP up to 10 MB."
                >
                  <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-dashed border-slate-300 px-3 py-2.5 text-caption text-slate-700 hover:bg-slate-50 dark:border-white/20 dark:text-slate-300 dark:hover:bg-white/[0.03]">
                    <Upload className="h-4 w-4 shrink-0 text-slate-400" aria-hidden="true" />
                    <span className="truncate">
                      {evidenceFile ? evidenceFile.name : 'Choose receipt file…'}
                    </span>
                    <input
                      type="file"
                      accept="application/pdf,image/png,image/jpeg,image/webp"
                      onChange={handleEvidenceChange}
                      className="sr-only"
                    />
                  </label>
                  {evidenceError && (
                    <p className="mt-1 text-2xs text-rose-600 dark:text-rose-400">
                      {evidenceError}
                    </p>
                  )}
                </FormField>

                <FormField label="Notes (optional)">
                  <Textarea
                    rows={2}
                    maxLength={500}
                    placeholder="Bank name, sender account name, or extra context…"
                    value={notes}
                    onChange={e => setNotes(e.target.value)}
                  />
                </FormField>

                <label
                  htmlFor={confirmCheckId}
                  className="flex items-start gap-2.5 rounded-lg border border-slate-200 bg-slate-50/70 p-3 text-caption text-slate-800 dark:border-white/10 dark:bg-white/[0.03] dark:text-slate-200"
                >
                  <input
                    id={confirmCheckId}
                    type="checkbox"
                    checked={confirmed}
                    onChange={e => setConfirmed(e.target.checked)}
                    className="mt-0.5 h-4 w-4 rounded border-slate-300 text-brand-600"
                  />
                  <span>
                    I confirm these payment details are accurate and understand this submission requires verification before my subscription is updated.
                  </span>
                </label>
              </ModalBody>
              <ModalFooter
                onCancel={() => {
                  if (!submitBusy) setPaymentModalInvoice(null);
                }}
                submitLabel="Submit for verification"
                busy={submitBusy}
                disabled={submitBusy || !confirmed || paymentReference.trim().length < 4}
                left={
                  <span className="font-mono text-2xs text-slate-500">
                    Key: {idempotencyKey.slice(0, 22)}…
                  </span>
                }
              />
            </form>
          </>
        )}
      </ModalShell>
    </div>
  );
};
