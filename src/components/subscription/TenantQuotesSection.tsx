import React, { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, FileText, History, Plus, XCircle } from 'lucide-react';
import {
  generateTenantIdempotencyKey,
  tenantSubscriptionsApi,
  type TenantCurrentSubscriptionResponse,
  type TenantPublicPlan,
  type TenantQuoteRequestRow,
  type TenantQuoteRow,
} from '../../services/tenantSubscriptionsApi';
import {
  Button,
  EmptyState,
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
  formatMoneyMWK,
  formatShortDate,
  getQuoteRequestStatusMeta,
  getQuoteStatusMeta,
} from './tenantSubscriptionHelpers';

interface TenantQuotesSectionProps {
  current: TenantCurrentSubscriptionResponse;
  plans: TenantPublicPlan[];
  refreshTick: number;
  initialPlanSlug?: string | null;
  onQuoteAccepted: (invoiceId: number, message: string) => void;
  onMutated: (message: string) => void;
}

export const TenantQuotesSection: React.FC<TenantQuotesSectionProps> = ({
  current,
  plans,
  refreshTick,
  initialPlanSlug,
  onQuoteAccepted,
  onMutated,
}) => {
  const canManage = current.authority.canManageBilling;
  const [requests, setRequests] = useState<TenantQuoteRequestRow[]>([]);
  const [quotes, setQuotes] = useState<TenantQuoteRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);

  const [requestOpen, setRequestOpen] = useState(false);
  const [reqPlanSlug, setReqPlanSlug] = useState(initialPlanSlug || 'diamond');
  const [reqSeats, setReqSeats] = useState('');
  const [reqMonths, setReqMonths] = useState('12');
  const [reqCycle, setReqCycle] = useState<'monthly' | 'annual' | 'custom'>('custom');
  const [reqAddonsText, setReqAddonsText] = useState('');
  const [reqNotes, setReqNotes] = useState('');
  const [reqContactName, setReqContactName] = useState('');
  const [reqContactEmail, setReqContactEmail] = useState('');
  const [reqSaving, setReqSaving] = useState(false);
  const [reqError, setReqError] = useState<string | null>(null);

  const [declineQuote, setDeclineQuote] = useState<TenantQuoteRow | null>(null);
  const [declineReason, setDeclineReason] = useState('');
  const [declineError, setDeclineError] = useState<string | null>(null);

  const [historyQuote, setHistoryQuote] = useState<TenantQuoteRow | null>(null);
  const [historyRevisions, setHistoryRevisions] = useState<TenantQuoteRow[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [reqRes, qRes] = await Promise.all([
        tenantSubscriptionsApi.listQuoteRequests(),
        tenantSubscriptionsApi.listQuotes(),
      ]);
      setRequests(reqRes.requests);
      setQuotes(qRes.quotes);
    } catch (err) {
      setError(extractTenantApiError(err).message || 'Could not load custom quotes.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (canManage) {
      void loadAll();
    } else {
      setLoading(false);
    }
  }, [canManage, loadAll, refreshTick]);

  useEffect(() => {
    if (initialPlanSlug) {
      setReqPlanSlug(initialPlanSlug);
      setRequestOpen(true);
    }
  }, [initialPlanSlug]);

  const handleSubmitRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    setReqSaving(true);
    setReqError(null);
    try {
      const parsedAddons = reqAddonsText
        .split(',')
        .map(s => s.trim())
        .filter(Boolean)
        .map(addonSlug => ({ addonSlug, quantity: 1 }));
      await tenantSubscriptionsApi.createQuoteRequest(
        {
          planSlug: reqPlanSlug || null,
          requestedSeats: reqSeats.trim() ? Number(reqSeats.trim()) : null,
          requestedPeriodMonths: reqMonths.trim() ? Number(reqMonths.trim()) : null,
          requestedBillingCycle: reqCycle,
          requestedAddons: parsedAddons,
          requirements: reqNotes.trim(),
          contactName: reqContactName.trim() || null,
          contactEmail: reqContactEmail.trim() || null,
        },
        generateTenantIdempotencyKey('quote-request', reqPlanSlug || 'custom')
      );
      setRequestOpen(false);
      setReqNotes('');
      setReqSeats('');
      setReqAddonsText('');
      await loadAll();
      onMutated('Custom quote request submitted. Our team will prepare an itemized proposal.');
    } catch (err) {
      setReqError(extractTenantApiError(err).message || 'Could not submit quote request.');
    } finally {
      setReqSaving(false);
    }
  };

  const handleCancelRequest = async (reqRow: TenantQuoteRequestRow) => {
    setBusyId(reqRow.id);
    setError(null);
    try {
      await tenantSubscriptionsApi.cancelQuoteRequest(reqRow.id);
      await loadAll();
      onMutated(`Quote request ${reqRow.requestNumber} cancelled.`);
    } catch (err) {
      setError(extractTenantApiError(err).message || 'Could not cancel quote request.');
    } finally {
      setBusyId(null);
    }
  };

  const handleAcceptQuote = async (quote: TenantQuoteRow) => {
    setBusyId(quote.id);
    setError(null);
    try {
      const res = await tenantSubscriptionsApi.acceptQuote(
        quote.id,
        generateTenantIdempotencyKey('quote-accept', quote.id)
      );
      await loadAll();
      onQuoteAccepted(
        res.invoice.id,
        `Quote ${quote.quoteNumber} accepted. Invoice ${res.invoice.invoice_number} is ready for payment.`
      );
    } catch (err) {
      setError(extractTenantApiError(err).message || 'Could not accept quote.');
    } finally {
      setBusyId(null);
    }
  };

  const handleDeclineConfirm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!declineQuote) return;
    setBusyId(declineQuote.id);
    setDeclineError(null);
    try {
      await tenantSubscriptionsApi.declineQuote(declineQuote.id, declineReason);
      const qNo = declineQuote.quoteNumber;
      setDeclineQuote(null);
      setDeclineReason('');
      await loadAll();
      onMutated(`Quote ${qNo} declined.`);
    } catch (err) {
      setDeclineError(extractTenantApiError(err).message || 'Could not decline quote.');
    } finally {
      setBusyId(null);
    }
  };

  const handleOpenHistory = async (quote: TenantQuoteRow) => {
    setHistoryQuote(quote);
    setHistoryLoading(true);
    try {
      const detail = await tenantSubscriptionsApi.getQuoteDetail(quote.id);
      setHistoryRevisions(detail.revisions);
    } catch {
      setHistoryRevisions([quote]);
    } finally {
      setHistoryLoading(false);
    }
  };

  if (!canManage) {
    return (
      <InlineAlert tone="info">
        Only the business owner or a delegated billing administrator can request or respond to custom quotes.
      </InlineAlert>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Custom Quotes</h2>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Request tailored plans, seat counts, add-ons, or contract terms. Accepted quotes convert into a single invoice.
          </p>
        </div>
        <Button
          variant="primary"
          size="sm"
          icon={<Plus className="h-3.5 w-3.5" />}
          onClick={() => {
            setReqError(null);
            setRequestOpen(true);
          }}
        >
          Request custom quote
        </Button>
      </div>

      {error && <InlineAlert tone="error">{error}</InlineAlert>}

      {loading ? (
        <LoadingState message="Loading custom quotes..." />
      ) : (
        <>
          <Panel
            title="Quotes Received"
            description="Proposals prepared and internally approved for your workspace."
          >
            {quotes.length === 0 ? (
              <EmptyState
                icon={<FileText className="h-5 w-5" />}
                title="No custom quotes yet"
                description="Submit a quote request to receive tailored pricing and terms."
              />
            ) : (
              <div className="space-y-3">
                {quotes.map(quote => {
                  const meta = getQuoteStatusMeta(quote.effectiveStatus);
                  const canRespond = quote.effectiveStatus === 'sent' && quote.isLatestRevision;
                  return (
                    <div
                      key={quote.id}
                      className="rounded-lg border border-slate-200 bg-white p-3 dark:border-white/[0.08] dark:bg-slate-900/40"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="space-y-0.5">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono text-xs font-semibold text-slate-900 dark:text-slate-100">
                              {quote.quoteNumber}
                            </span>
                            <span className="text-xs text-slate-500 dark:text-slate-400">
                              Rev {quote.revisionNumber}
                            </span>
                            <StatusBadge tone={meta.tone}>{meta.label}</StatusBadge>
                          </div>
                          <p className="text-xs text-slate-600 dark:text-slate-300">
                            {quote.planDisplayName || quote.planSlug} · {quote.periodMonths} month
                            {quote.periodMonths === 1 ? '' : 's'} · {quote.includedSeats} included +{' '}
                            {quote.extraSeats} extra seat{quote.extraSeats === 1 ? '' : 's'} · Valid until{' '}
                            {formatShortDate(quote.validUntil)}
                          </p>
                        </div>
                        <div className="text-right">
                          <div className="font-mono text-sm font-semibold tabular-nums text-slate-900 dark:text-slate-50">
                            {formatMoneyMWK(quote.totalAmount)}
                          </div>
                          {Number(quote.discountAmount) > 0 && (
                            <div className="text-[11px] text-emerald-700 dark:text-emerald-400">
                              Includes {formatMoneyMWK(quote.discountAmount)} discount
                            </div>
                          )}
                        </div>
                      </div>

                      {quote.lineItems.length > 0 && (
                        <div className="mt-2 overflow-x-auto border-t border-slate-100 pt-2 dark:border-white/[0.06]">
                          <table className="w-full text-left text-xs">
                            <thead>
                              <tr className="text-slate-500 dark:text-slate-400">
                                <th className="py-1 pr-2 font-medium">Description</th>
                                <th className="py-1 px-2 text-right font-medium">Qty</th>
                                <th className="py-1 px-2 text-right font-medium">Unit</th>
                                <th className="py-1 pl-2 text-right font-medium">Total</th>
                              </tr>
                            </thead>
                            <tbody>
                              {quote.lineItems.map(line => (
                                <tr
                                  key={line.id}
                                  className="border-t border-slate-50 dark:border-white/[0.04]"
                                >
                                  <td className="py-1 pr-2 text-slate-800 dark:text-slate-200">
                                    {line.description}
                                  </td>
                                  <td className="py-1 px-2 text-right font-mono tabular-nums">
                                    {line.quantity}
                                  </td>
                                  <td className="py-1 px-2 text-right font-mono tabular-nums">
                                    {formatMoneyMWK(line.unitPrice)}
                                  </td>
                                  <td className="py-1 pl-2 text-right font-mono tabular-nums">
                                    {line.itemType === 'discount' ? '-' : ''}
                                    {formatMoneyMWK(line.lineTotal)}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}

                      {quote.termsAndConditions && (
                        <p className="mt-2 rounded border border-slate-100 bg-slate-50 p-2 text-xs text-slate-600 dark:border-white/[0.06] dark:bg-white/[0.03] dark:text-slate-300">
                          {quote.termsAndConditions}
                        </p>
                      )}

                      <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                          {quote.convertedInvoiceNumber && (
                            <span>
                              Invoice:{' '}
                              <span className="font-mono font-medium text-slate-800 dark:text-slate-200">
                                {quote.convertedInvoiceNumber}
                              </span>
                            </span>
                          )}
                          {quote.declineReason && <span>Decline reason: {quote.declineReason}</span>}
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          <Button
                            variant="ghost"
                            size="sm"
                            icon={<History className="h-3.5 w-3.5" />}
                            onClick={() => void handleOpenHistory(quote)}
                          >
                            History
                          </Button>
                          {canRespond && (
                            <>
                              <Button
                                variant="secondary"
                                size="sm"
                                icon={<XCircle className="h-3.5 w-3.5" />}
                                disabled={busyId === quote.id}
                                onClick={() => {
                                  setDeclineQuote(quote);
                                  setDeclineReason('');
                                  setDeclineError(null);
                                }}
                              >
                                Decline
                              </Button>
                              <Button
                                variant="primary"
                                size="sm"
                                icon={<CheckCircle2 className="h-3.5 w-3.5" />}
                                disabled={busyId === quote.id}
                                onClick={() => void handleAcceptQuote(quote)}
                              >
                                Accept & generate invoice
                              </Button>
                            </>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </Panel>

          <Panel
            title="Quote Requests"
            description="Requirements submitted to the platform team."
          >
            {requests.length === 0 ? (
              <EmptyState
                icon={<FileText className="h-5 w-5" />}
                title="No quote requests submitted"
                description="Use “Request custom quote” when you need custom pricing or terms."
              />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 text-slate-500 dark:border-white/[0.08] dark:text-slate-400">
                      <th className="py-2 pr-3 font-medium">Reference</th>
                      <th className="py-2 pr-3 font-medium">Plan / Terms</th>
                      <th className="py-2 pr-3 font-medium">Requirements</th>
                      <th className="py-2 pr-3 font-medium">Status</th>
                      <th className="py-2 text-right font-medium">Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {requests.map(reqRow => {
                      const meta = getQuoteRequestStatusMeta(reqRow.status);
                      return (
                        <tr
                          key={reqRow.id}
                          className="border-b border-slate-100 dark:border-white/[0.05]"
                        >
                          <td className="py-2 pr-3 font-mono font-medium text-slate-900 dark:text-slate-100">
                            {reqRow.requestNumber}
                            <div className="text-[11px] font-sans font-normal text-slate-500">
                              {formatShortDate(reqRow.createdAt)}
                            </div>
                          </td>
                          <td className="py-2 pr-3 text-slate-700 dark:text-slate-300">
                            {reqRow.planDisplayName || reqRow.planSlug || 'Custom'}
                            <div className="text-[11px] text-slate-500">
                              {reqRow.requestedSeats ? `${reqRow.requestedSeats} seats` : 'Seats TBC'} ·{' '}
                              {reqRow.requestedPeriodMonths ? `${reqRow.requestedPeriodMonths} mo` : reqRow.requestedBillingCycle}
                            </div>
                          </td>
                          <td className="max-w-xs truncate py-2 pr-3 text-slate-600 dark:text-slate-300">
                            {reqRow.requirements}
                          </td>
                          <td className="py-2 pr-3">
                            <StatusBadge tone={meta.tone}>{meta.label}</StatusBadge>
                          </td>
                          <td className="py-2 text-right">
                            {reqRow.status === 'open' && (
                              <Button
                                variant="ghost"
                                size="sm"
                                disabled={busyId === reqRow.id}
                                onClick={() => void handleCancelRequest(reqRow)}
                              >
                                Cancel
                              </Button>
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
        </>
      )}

      {requestOpen && (
        <ModalShell open={requestOpen} onClose={() => setRequestOpen(false)} size="md">
          <form onSubmit={handleSubmitRequest}>
            <ModalHeader
              title="Request a custom quote"
              subtitle="Tell us about your team size, contract length, and add-ons."
              onClose={() => setRequestOpen(false)}
            />
            <ModalBody>
              {reqError && (
                <div className="mb-3">
                  <InlineAlert tone="error">{reqError}</InlineAlert>
                </div>
              )}
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <FormField label="Target plan">
                  <Select value={reqPlanSlug} onChange={e => setReqPlanSlug(e.target.value)}>
                    {plans.map(plan => (
                      <option key={plan.id} value={plan.slug}>
                        {plan.displayName} {plan.isQuoteOnly ? '(Quote only)' : ''}
                      </option>
                    ))}
                  </Select>
                </FormField>
                <FormField label="Preferred billing cycle">
                  <Select
                    value={reqCycle}
                    onChange={e => setReqCycle(e.target.value as 'monthly' | 'annual' | 'custom')}
                  >
                    <option value="custom">Custom term</option>
                    <option value="annual">Annual</option>
                    <option value="monthly">Monthly</option>
                  </Select>
                </FormField>
                <FormField label="Total seats needed">
                  <Input
                    type="number"
                    min={1}
                    placeholder="e.g. 25"
                    value={reqSeats}
                    onChange={e => setReqSeats(e.target.value)}
                  />
                </FormField>
                <FormField label="Term length (months)">
                  <Input
                    type="number"
                    min={1}
                    max={120}
                    value={reqMonths}
                    onChange={e => setReqMonths(e.target.value)}
                  />
                </FormField>
              </div>
              <div className="mt-3">
                <FormField label="Add-ons (comma-separated slugs, optional)">
                  <Input
                    placeholder="e.g. ocr_pack, extra_storage"
                    value={reqAddonsText}
                    onChange={e => setReqAddonsText(e.target.value)}
                  />
                </FormField>
              </div>
              <div className="mt-3">
                <FormField label="Requirements" required>
                  <Textarea
                    rows={3}
                    required
                    placeholder="Describe workflows, branches, press volume, or special billing terms."
                    value={reqNotes}
                    onChange={e => setReqNotes(e.target.value)}
                  />
                </FormField>
              </div>
              <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
                <FormField label="Contact name (optional)">
                  <Input value={reqContactName} onChange={e => setReqContactName(e.target.value)} />
                </FormField>
                <FormField label="Contact email (optional)">
                  <Input
                    type="email"
                    value={reqContactEmail}
                    onChange={e => setReqContactEmail(e.target.value)}
                  />
                </FormField>
              </div>
            </ModalBody>
            <ModalFooter
              right={
                <>
                  <Button variant="secondary" type="button" onClick={() => setRequestOpen(false)}>
                    Cancel
                  </Button>
                  <Button variant="primary" type="submit" disabled={reqSaving || reqNotes.trim().length < 5}>
                    {reqSaving ? 'Submitting...' : 'Submit request'}
                  </Button>
                </>
              }
            />
          </form>
        </ModalShell>
      )}

      {declineQuote && (
        <ModalShell open={Boolean(declineQuote)} onClose={() => setDeclineQuote(null)} size="sm">
          <form onSubmit={handleDeclineConfirm}>
            <ModalHeader
              title={`Decline quote ${declineQuote.quoteNumber}`}
              onClose={() => setDeclineQuote(null)}
            />
            <ModalBody>
              {declineError && (
                <div className="mb-3">
                  <InlineAlert tone="error">{declineError}</InlineAlert>
                </div>
              )}
              <FormField label="Reason (optional)">
                <Textarea
                  rows={3}
                  placeholder="Share why this proposal doesn't fit so the team can revise if needed."
                  value={declineReason}
                  onChange={e => setDeclineReason(e.target.value)}
                />
              </FormField>
            </ModalBody>
            <ModalFooter
              right={
                <>
                  <Button variant="secondary" type="button" onClick={() => setDeclineQuote(null)}>
                    Cancel
                  </Button>
                  <Button variant="danger" type="submit" disabled={busyId === declineQuote.id}>
                    Confirm decline
                  </Button>
                </>
              }
            />
          </form>
        </ModalShell>
      )}

      {historyQuote && (
        <ModalShell open={Boolean(historyQuote)} onClose={() => setHistoryQuote(null)} size="md">
          <ModalHeader
            title={`Revision history — ${historyQuote.quoteNumber}`}
            onClose={() => setHistoryQuote(null)}
          />
          <ModalBody>
            {historyLoading ? (
              <LoadingState message="Loading revision history..." />
            ) : (
              <div className="space-y-2">
                {historyRevisions.map(rev => {
                  const meta = getQuoteStatusMeta(rev.effectiveStatus);
                  return (
                    <div
                      key={rev.id}
                      className="flex items-center justify-between rounded border border-slate-200 p-2.5 text-xs dark:border-white/[0.08]"
                    >
                      <div>
                        <div className="flex items-center gap-2">
                          <span className="font-mono font-semibold">{rev.quoteNumber}</span>
                          <span>Rev {rev.revisionNumber}</span>
                          <StatusBadge tone={meta.tone}>{meta.label}</StatusBadge>
                        </div>
                        <div className="mt-0.5 text-slate-500">
                          {rev.periodMonths} mo · Valid until {formatShortDate(rev.validUntil)}
                        </div>
                      </div>
                      <div className="font-mono font-semibold tabular-nums">
                        {formatMoneyMWK(rev.totalAmount)}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </ModalBody>
          <ModalFooter
            right={
              <Button variant="secondary" onClick={() => setHistoryQuote(null)}>
                Close
              </Button>
            }
          />
        </ModalShell>
      )}
    </div>
  );
};
