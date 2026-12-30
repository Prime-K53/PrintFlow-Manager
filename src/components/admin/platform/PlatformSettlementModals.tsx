import React, { useEffect, useId, useState } from 'react';
import {
  generateIdempotencyKey,
  platformSubscriptionsApi,
  type PlatformInvoiceRow,
  type PlatformPaymentRow,
  type PlatformRefundRow,
  type PlatformReversalRow,
  type PlatformTenantCreditEntry,
  type ReversalReasonCode,
} from '../../../services/platformSubscriptionsApi';
import {
  Button,
  FormField,
  InlineAlert,
  Input,
  ModalBody,
  ModalFooter,
  ModalHeader,
  ModalShell,
  Select,
  Textarea,
} from '../../common/ui';
import { extractApiErrorInfo, formatMoneyString } from './subscriptionUiHelpers';

const REVERSAL_REASON_OPTIONS: Array<{ value: ReversalReasonCode; label: string }> = [
  { value: 'entered_in_error', label: 'Entered in error' },
  { value: 'bounced', label: 'Bounced / dishonoured' },
  { value: 'fraudulent', label: 'Fraudulent' },
  { value: 'duplicate', label: 'Duplicate payment' },
  { value: 'other', label: 'Other' },
];

interface RequestReversalModalProps {
  payment: PlatformPaymentRow | null;
  onClose: () => void;
  onSuccess: (message: string) => void;
}

export const RequestReversalModal: React.FC<RequestReversalModalProps> = ({
  payment,
  onClose,
  onSuccess,
}) => {
  const titleId = useId();
  const [reasonCode, setReasonCode] = useState<ReversalReasonCode>('entered_in_error');
  const [reason, setReason] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [idemKey, setIdemKey] = useState('');

  useEffect(() => {
    if (payment) {
      setReasonCode('entered_in_error');
      setReason('');
      setConfirmed(false);
      setError(null);
      setIdemKey(generateIdempotencyKey('rev-req', payment.id));
    }
  }, [payment]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!payment || busy) return;
    if (reason.trim().length < 3) {
      setError('Provide a reversal reason of at least 3 characters.');
      return;
    }
    if (!confirmed) {
      setError('Confirm you want to submit this reversal request.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await platformSubscriptionsApi.requestPaymentReversal(
        payment.id,
        { reasonCode, reason: reason.trim() },
        idemKey
      );
      onSuccess(
        `Reversal request #${res.reversal.id} submitted for payment #${payment.id}. A second platform admin must approve it.`
      );
      onClose();
    } catch (err) {
      const info = extractApiErrorInfo(err);
      setError(info.code ? `${info.message} (${info.code})` : info.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <ModalShell open={Boolean(payment)} onClose={() => !busy && onClose()} titleId={titleId} size="md" overlayZIndex={85}>
      <ModalHeader
        titleId={titleId}
        title="Request payment reversal"
        subtitle={
          payment
            ? `${payment.company_name || `Tenant #${payment.company_id}`} · ${payment.invoice_number} · ${formatMoneyString(payment.net_paid || payment.amount_paid, payment.currency)}`
            : undefined
        }
        tone="rose"
        onClose={() => !busy && onClose()}
      />
      <form onSubmit={handleSubmit} className="flex flex-col">
        <ModalBody>
          <InlineAlert tone="warning">
            Reversals require <strong>maker-checker approval</strong>: a different platform admin must approve this request before the invoice is marked reversed and access reverts to its prior state or read-only grace.
          </InlineAlert>
          {error && <InlineAlert tone="error">{error}</InlineAlert>}
          <FormField label="Reason category" required>
            <Select
              value={reasonCode}
              onChange={e => setReasonCode(e.target.value as ReversalReasonCode)}
            >
              {REVERSAL_REASON_OPTIONS.map(opt => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </Select>
          </FormField>
          <FormField label="Explanation" required hint="Required (at least 3 characters)">
            <Textarea
              rows={3}
              required
              value={reason}
              onChange={e => setReason(e.target.value)}
              placeholder="Explain why this approved payment must be reversed…"
            />
          </FormField>
          <label className="flex items-start gap-2 text-caption text-slate-800 dark:text-slate-200">
            <input
              type="checkbox"
              checked={confirmed}
              onChange={e => setConfirmed(e.target.checked)}
              className="mt-0.5 h-4 w-4 rounded border-slate-300 text-rose-600"
            />
            <span>I understand this creates a new reversal record and preserves the original payment history.</span>
          </label>
        </ModalBody>
        <ModalFooter
          onCancel={() => !busy && onClose()}
          submitLabel="Submit reversal request"
          tone="rose"
          busy={busy}
          disabled={busy || !confirmed || reason.trim().length < 3}
        />
      </form>
    </ModalShell>
  );
};

interface RequestRefundModalProps {
  payment: PlatformPaymentRow | null;
  onClose: () => void;
  onSuccess: (message: string) => void;
}

export const RequestRefundModal: React.FC<RequestRefundModalProps> = ({
  payment,
  onClose,
  onSuccess,
}) => {
  const titleId = useId();
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [idemKey, setIdemKey] = useState('');

  useEffect(() => {
    if (payment) {
      setAmount(payment.available_to_refund || payment.net_paid || payment.amount_paid);
      setReason('');
      setConfirmed(false);
      setError(null);
      setIdemKey(generateIdempotencyKey('ref-req', payment.id));
    }
  }, [payment]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!payment || busy) return;
    if (!amount.trim()) {
      setError('Enter a refund amount.');
      return;
    }
    if (reason.trim().length < 3) {
      setError('Provide a refund reason of at least 3 characters.');
      return;
    }
    if (!confirmed) {
      setError('Confirm you want to submit this refund request.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await platformSubscriptionsApi.requestRefund(
        {
          refundSource: 'payment',
          paymentSubmissionId: payment.id,
          amount: amount.trim(),
          reason: reason.trim(),
        },
        idemKey
      );
      onSuccess(
        `Refund request #${res.refund.id} for ${formatMoneyString(res.refund.amount, res.refund.currency)} submitted. A second platform admin must approve it.`
      );
      onClose();
    } catch (err) {
      const info = extractApiErrorInfo(err);
      setError(info.code ? `${info.message} (${info.code})` : info.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <ModalShell open={Boolean(payment)} onClose={() => !busy && onClose()} titleId={titleId} size="md" overlayZIndex={85}>
      <ModalHeader
        titleId={titleId}
        title="Request payment refund"
        subtitle={
          payment
            ? `Max refundable: ${formatMoneyString(payment.available_to_refund || payment.net_paid || payment.amount_paid, payment.currency)}`
            : undefined
        }
        onClose={() => !busy && onClose()}
      />
      <form onSubmit={handleSubmit} className="flex flex-col">
        <ModalBody>
          <InlineAlert tone="info">
            Partial and full refunds are allowed up to <strong>net paid</strong>. A different platform admin must approve before manual bank or mobile-money payout can be recorded.
          </InlineAlert>
          {error && <InlineAlert tone="error">{error}</InlineAlert>}
          <FormField
            label="Refund amount"
            required
            hint={payment ? `Available net paid: ${formatMoneyString(payment.available_to_refund || payment.net_paid || payment.amount_paid, payment.currency)}` : undefined}
          >
            <Input
              required
              mono
              value={amount}
              onChange={e => setAmount(e.target.value)}
            />
          </FormField>
          <FormField label="Reason" required hint="Required (at least 3 characters)">
            <Textarea
              rows={3}
              required
              value={reason}
              onChange={e => setReason(e.target.value)}
              placeholder="Reason for this partial or full refund…"
            />
          </FormField>
          <label className="flex items-start gap-2 text-caption text-slate-800 dark:text-slate-200">
            <input
              type="checkbox"
              checked={confirmed}
              onChange={e => setConfirmed(e.target.checked)}
              className="mt-0.5 h-4 w-4 rounded border-slate-300 text-brand-600"
            />
            <span>I confirm this refund request amount and reason are accurate.</span>
          </label>
        </ModalBody>
        <ModalFooter
          onCancel={() => !busy && onClose()}
          submitLabel="Submit refund request"
          busy={busy}
          disabled={busy || !confirmed || reason.trim().length < 3 || !amount.trim()}
        />
      </form>
    </ModalShell>
  );
};

interface RecordPayoutModalProps {
  refund: PlatformRefundRow | null;
  onClose: () => void;
  onSuccess: (message: string) => void;
}

export const RecordPayoutModal: React.FC<RecordPayoutModalProps> = ({
  refund,
  onClose,
  onSuccess,
}) => {
  const titleId = useId();
  const [payoutMethod, setPayoutMethod] = useState<'bank_transfer' | 'mobile_money'>('bank_transfer');
  const [payoutReference, setPayoutReference] = useState('');
  const [payoutNotes, setPayoutNotes] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (refund) {
      setPayoutMethod('bank_transfer');
      setPayoutReference('');
      setPayoutNotes('');
      setConfirmed(false);
      setError(null);
    }
  }, [refund]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!refund || busy) return;
    if (payoutReference.trim().length < 3) {
      setError('Enter a valid payout reference (at least 3 characters).');
      return;
    }
    if (!confirmed) {
      setError('Confirm funds have already been sent manually.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await platformSubscriptionsApi.recordRefundPayout(refund.id, {
        payoutMethod,
        payoutReference: payoutReference.trim(),
        payoutNotes: payoutNotes.trim() || undefined,
      });
      onSuccess(
        `Refund #${res.refund.id} marked paid (${payoutMethod.replace(/_/g, ' ')} · ${payoutReference.trim()}).`
      );
      onClose();
    } catch (err) {
      const info = extractApiErrorInfo(err);
      setError(info.code ? `${info.message} (${info.code})` : info.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <ModalShell open={Boolean(refund)} onClose={() => !busy && onClose()} titleId={titleId} size="md" overlayZIndex={85}>
      <ModalHeader
        titleId={titleId}
        title="Record manual refund payout"
        subtitle={
          refund
            ? `${refund.company_name || `Tenant #${refund.company_id}`} · ${formatMoneyString(refund.amount, refund.currency)}`
            : undefined
        }
        tone="emerald"
        onClose={() => !busy && onClose()}
      />
      <form onSubmit={handleSubmit} className="flex flex-col">
        <ModalBody>
          <InlineAlert tone="info">
            Record the completed manual bank transfer or mobile-money payout reference.
          </InlineAlert>
          {error && <InlineAlert tone="error">{error}</InlineAlert>}
          <FormField label="Payout method" required>
            <Select
              value={payoutMethod}
              onChange={e => setPayoutMethod(e.target.value as 'bank_transfer' | 'mobile_money')}
            >
              <option value="bank_transfer">Bank transfer</option>
              <option value="mobile_money">Mobile money</option>
            </Select>
          </FormField>
          <FormField label="Payout reference" required hint="Bank or mobile-money transaction ID (3–120 chars)">
            <Input
              required
              mono
              maxLength={120}
              placeholder="e.g. REF-BANK-20261230"
              value={payoutReference}
              onChange={e => setPayoutReference(e.target.value)}
            />
          </FormField>
          <FormField label="Notes (optional)">
            <Textarea
              rows={2}
              value={payoutNotes}
              onChange={e => setPayoutNotes(e.target.value)}
              placeholder="Optional payout context…"
            />
          </FormField>
          <label className="flex items-start gap-2 text-caption text-slate-800 dark:text-slate-200">
            <input
              type="checkbox"
              checked={confirmed}
              onChange={e => setConfirmed(e.target.checked)}
              className="mt-0.5 h-4 w-4 rounded border-slate-300 text-emerald-600"
            />
            <span>I confirm this manual refund payout has been sent with the reference above.</span>
          </label>
        </ModalBody>
        <ModalFooter
          onCancel={() => !busy && onClose()}
          submitLabel="Mark refund paid"
          tone="emerald"
          busy={busy}
          disabled={busy || !confirmed || payoutReference.trim().length < 3}
        />
      </form>
    </ModalShell>
  );
};

export type SettlementDecisionTarget =
  | { kind: 'reversal'; decision: 'approve' | 'reject'; item: PlatformReversalRow }
  | { kind: 'refund'; decision: 'approve' | 'reject'; item: PlatformRefundRow };

interface SettlementDecisionModalProps {
  target: SettlementDecisionTarget | null;
  currentUserId?: number | null;
  onClose: () => void;
  onSuccess: (message: string) => void;
}

export const SettlementDecisionModal: React.FC<SettlementDecisionModalProps> = ({
  target,
  currentUserId,
  onClose,
  onSuccess,
}) => {
  const titleId = useId();
  const [notes, setNotes] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (target) {
      setNotes('');
      setConfirmed(false);
      setError(null);
    }
  }, [target]);

  const isSelf =
    target !== null &&
    currentUserId !== null &&
    currentUserId !== undefined &&
    Number(target.item.requested_by) === Number(currentUserId);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!target || busy) return;
    if (!confirmed) {
      setError('Confirm your decision before submitting.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      if (target.kind === 'reversal') {
        await platformSubscriptionsApi.decidePaymentReversal(target.item.id, {
          decision: target.decision,
          decisionNotes: notes.trim() || undefined,
        });
        onSuccess(
          `Reversal #${target.item.id} ${target.decision === 'approve' ? 'approved and applied' : 'rejected'}.`
        );
      } else {
        await platformSubscriptionsApi.decideRefund(target.item.id, {
          decision: target.decision,
          decisionNotes: notes.trim() || undefined,
        });
        onSuccess(
          `Refund #${target.item.id} ${target.decision === 'approve' ? 'approved — ready for manual payout' : 'rejected'}.`
        );
      }
      onClose();
    } catch (err) {
      const info = extractApiErrorInfo(err);
      setError(info.code ? `${info.message} (${info.code})` : info.message);
    } finally {
      setBusy(false);
    }
  };

  const label = target
    ? `${target.decision === 'approve' ? 'Approve' : 'Reject'} ${target.kind}`
    : 'Confirm decision';

  return (
    <ModalShell open={Boolean(target)} onClose={() => !busy && onClose()} titleId={titleId} size="md" overlayZIndex={90}>
      <ModalHeader
        titleId={titleId}
        title={label}
        subtitle={
          target
            ? `${target.item.company_name || `Tenant #${target.item.company_id}`} · #${target.item.id} (Requested by ${target.item.requested_by_username || `user #${target.item.requested_by}`})`
            : undefined
        }
        tone={target?.decision === 'approve' ? 'emerald' : 'rose'}
        onClose={() => !busy && onClose()}
      />
      <form onSubmit={handleSubmit} className="flex flex-col">
        <ModalBody>
          {isSelf && (
            <InlineAlert tone="error">
              <strong>Maker-checker policy:</strong> You requested this {target?.kind}, so a different platform admin must approve or reject it.
            </InlineAlert>
          )}
          {target && !isSelf && (
            <InlineAlert tone={target.decision === 'approve' ? 'warning' : 'info'}>
              {target.kind === 'reversal' && target.decision === 'approve'
                ? 'Approving immediately marks the invoice reversed and reverts the subscription to its prior state or read-only grace.'
                : target.kind === 'refund' && target.decision === 'approve'
                  ? 'Approving reserves the refund amount so manual bank or mobile-money payout can be recorded.'
                  : `Rejecting closes this ${target.kind} request without altering balances or access.`}
            </InlineAlert>
          )}
          {error && <InlineAlert tone="error">{error}</InlineAlert>}
          <FormField label="Decision notes (optional)">
            <Textarea
              rows={3}
              value={notes}
              onChange={e => setNotes(e.target.value)}
              placeholder="Add verification notes for the audit trail…"
            />
          </FormField>
          <label className="flex items-start gap-2 text-caption text-slate-800 dark:text-slate-200">
            <input
              type="checkbox"
              checked={confirmed}
              onChange={e => setConfirmed(e.target.checked)}
              className="mt-0.5 h-4 w-4 rounded border-slate-300 text-brand-600"
            />
            <span>I confirm I have independently reviewed this {target?.kind} request.</span>
          </label>
        </ModalBody>
        <ModalFooter
          onCancel={() => !busy && onClose()}
          submitLabel={label}
          tone={target?.decision === 'approve' ? 'emerald' : 'rose'}
          busy={busy}
          disabled={busy || !confirmed || isSelf}
        />
      </form>
    </ModalShell>
  );
};

type AdjustMode = 'overpayment' | 'underpayment' | 'apply_credit' | 'refund_credit';

interface InvoiceAdjustmentModalProps {
  invoice: PlatformInvoiceRow | null;
  onClose: () => void;
  onSuccess: (message: string) => void;
}

export const InvoiceAdjustmentModal: React.FC<InvoiceAdjustmentModalProps> = ({
  invoice,
  onClose,
  onSuccess,
}) => {
  const titleId = useId();
  const [mode, setMode] = useState<AdjustMode>('underpayment');
  const [amount, setAmount] = useState('');
  const [paymentMethod, setPaymentMethod] = useState('bank_transfer');
  const [paymentReference, setPaymentReference] = useState('');
  const [notes, setNotes] = useState('');
  const [creditBalance, setCreditBalance] = useState<string>('0.00');
  const [creditEntries, setCreditEntries] = useState<PlatformTenantCreditEntry[]>([]);
  const [loadingCredits, setLoadingCredits] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [idemKey, setIdemKey] = useState('');

  useEffect(() => {
    if (!invoice) return;
    setMode('underpayment');
    setAmount('');
    setPaymentMethod('bank_transfer');
    setPaymentReference('');
    setNotes('');
    setError(null);
    setIdemKey(generateIdempotencyKey('inv-adj', invoice.id));
    setLoadingCredits(true);
    platformSubscriptionsApi
      .getCompanyCredits(invoice.company_id)
      .then(res => {
        setCreditBalance(res.balance);
        setCreditEntries(res.entries);
      })
      .catch(() => {
        setCreditBalance('0.00');
        setCreditEntries([]);
      })
      .finally(() => setLoadingCredits(false));
  }, [invoice]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!invoice || busy) return;
    if (!amount.trim()) {
      setError('Enter an amount.');
      return;
    }
    if ((mode === 'overpayment' || mode === 'underpayment') && paymentReference.trim().length < 3) {
      setError('Enter a payment reference (at least 3 characters).');
      return;
    }
    if (mode === 'refund_credit' && notes.trim().length < 3) {
      setError('Enter a refund reason of at least 3 characters.');
      return;
    }

    setBusy(true);
    setError(null);
    try {
      if (mode === 'overpayment') {
        const res = await platformSubscriptionsApi.recordOverpayment(
          invoice.id,
          {
            amountReceived: amount.trim(),
            paymentMethod,
            paymentReference: paymentReference.trim(),
            notes: notes.trim() || undefined,
          },
          idemKey
        );
        onSuccess(
          `Overpayment recorded for ${invoice.invoice_number}. New tenant credit balance: ${formatMoneyString(res.creditBalance, invoice.currency)}.`
        );
      } else if (mode === 'underpayment') {
        const res = await platformSubscriptionsApi.recordUnderpayment(
          invoice.id,
          {
            amountReceived: amount.trim(),
            paymentMethod,
            paymentReference: paymentReference.trim(),
            notes: notes.trim() || undefined,
          },
          idemKey
        );
        onSuccess(
          `Partial payment recorded for ${invoice.invoice_number}. Remaining shortfall: ${formatMoneyString(res.remainingBalance || '0.00', invoice.currency)}.`
        );
      } else if (mode === 'apply_credit') {
        const res = await platformSubscriptionsApi.applyTenantCredit(
          invoice.id,
          {
            amount: amount.trim(),
            notes: notes.trim() || undefined,
          },
          idemKey
        );
        onSuccess(
          `Applied ${formatMoneyString(amount, invoice.currency)} tenant credit to ${invoice.invoice_number}.${res.settled ? ' Invoice settled.' : ''}`
        );
      } else {
        const res = await platformSubscriptionsApi.requestRefund(
          {
            refundSource: 'tenant_credit',
            companyId: invoice.company_id,
            amount: amount.trim(),
            reason: notes.trim(),
          },
          idemKey
        );
        onSuccess(
          `Credit refund request #${res.refund.id} submitted for ${formatMoneyString(res.refund.amount, res.refund.currency)}. A second platform admin must approve it.`
        );
      }
      onClose();
    } catch (err) {
      const info = extractApiErrorInfo(err);
      setError(info.code ? `${info.message} (${info.code})` : info.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <ModalShell open={Boolean(invoice)} onClose={() => !busy && onClose()} titleId={titleId} size="lg" overlayZIndex={85}>
      <ModalHeader
        titleId={titleId}
        title="Overpayment, underpayment & tenant credit"
        subtitle={
          invoice
            ? `${invoice.company_name || `Tenant #${invoice.company_id}`} · ${invoice.invoice_number} · Total ${formatMoneyString(invoice.total_amount, invoice.currency)}`
            : undefined
        }
        onClose={() => !busy && onClose()}
      />
      <form onSubmit={handleSubmit} className="flex flex-col">
        <ModalBody>
          <div className="rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs dark:border-white/10 dark:bg-white/[0.03]">
            <span className="text-slate-600 dark:text-slate-400">Available tenant credit: </span>
            <span className="font-mono font-semibold tabular-nums text-brand-700 dark:text-brand-400">
              {loadingCredits ? 'Loading…' : formatMoneyString(creditBalance, invoice?.currency || 'MWK')}
            </span>
            {creditEntries.length > 0 && (
              <span className="ml-2 text-slate-500">({creditEntries.length} ledger entries)</span>
            )}
          </div>

          {error && <InlineAlert tone="error">{error}</InlineAlert>}

          <FormField label="Adjustment type" required>
            <Select value={mode} onChange={e => setMode(e.target.value as AdjustMode)}>
              <option value="underpayment">Record underpayment (marks partially paid)</option>
              <option value="overpayment">Record overpayment (settles invoice + credits excess)</option>
              <option value="apply_credit">Apply tenant credit to this invoice</option>
              <option value="refund_credit">Request refund of tenant credit</option>
            </Select>
          </FormField>

          <FormField
            label={
              mode === 'overpayment'
                ? 'Total amount received (must exceed invoice balance)'
                : mode === 'underpayment'
                  ? 'Partial amount received'
                  : mode === 'apply_credit'
                    ? 'Credit amount to apply'
                    : 'Credit amount to refund'
            }
            required
          >
            <Input
              required
              mono
              value={amount}
              onChange={e => setAmount(e.target.value)}
              placeholder="0.00"
            />
          </FormField>

          {(mode === 'overpayment' || mode === 'underpayment') && (
            <div className="grid gap-4 sm:grid-cols-2">
              <FormField label="Payment method" required>
                <Select value={paymentMethod} onChange={e => setPaymentMethod(e.target.value)}>
                  <option value="bank_transfer">Bank transfer</option>
                  <option value="airtel_money">Airtel Money</option>
                  <option value="tnm_mpamba">TNM Mpamba</option>
                  <option value="cash_deposit">Cash deposit</option>
                  <option value="cheque">Cheque</option>
                </Select>
              </FormField>
              <FormField label="Payment reference" required>
                <Input
                  required
                  mono
                  value={paymentReference}
                  onChange={e => setPaymentReference(e.target.value)}
                  placeholder="e.g. TXN20261230"
                />
              </FormField>
            </div>
          )}

          <FormField
            label={mode === 'refund_credit' ? 'Refund reason' : 'Notes (optional)'}
            required={mode === 'refund_credit'}
          >
            <Textarea
              rows={2}
              required={mode === 'refund_credit'}
              value={notes}
              onChange={e => setNotes(e.target.value)}
              placeholder={
                mode === 'refund_credit'
                  ? 'Reason for refunding excess tenant credit…'
                  : 'Optional context for the billing ledger…'
              }
            />
          </FormField>
        </ModalBody>
        <ModalFooter
          onCancel={() => !busy && onClose()}
          submitLabel={
            mode === 'overpayment'
              ? 'Record overpayment'
              : mode === 'underpayment'
                ? 'Record partial payment'
                : mode === 'apply_credit'
                  ? 'Apply credit'
                  : 'Request credit refund'
          }
          busy={busy}
          disabled={busy || !amount.trim()}
        />
      </form>
    </ModalShell>
  );
};
