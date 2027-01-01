import React, { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  Clock,
  FilePlus2,
  GitBranch,
  History,
  Plus,
  RefreshCw,
  Send,
  Trash2,
  XCircle,
} from 'lucide-react';
import {
  platformSubscriptionsApi,
  type PlatformPlan,
  type PlatformQuoteLineItemInput,
  type PlatformQuoteRequestRow,
  type PlatformQuoteRow,
} from '../../../services/platformSubscriptionsApi';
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
} from '../../common/ui';
import {
  formatMoneyMWK,
  formatShortDate,
  getQuoteRequestStatusMeta,
  getQuoteStatusMeta,
} from '../../subscription/tenantSubscriptionHelpers';
import { extractApiErrorInfo } from './subscriptionUiHelpers';

interface PlatformQuotesSectionProps {
  plans: PlatformPlan[];
  refreshTick: number;
  onStatusMessage: (message: string) => void;
}

function defaultValidUntilDate(): string {
  const d = new Date(Date.now() + 14 * 24 * 60 * 60 * 1000);
  return d.toISOString().slice(0, 10);
}

export const PlatformQuotesSection: React.FC<PlatformQuotesSectionProps> = ({
  plans,
  refreshTick,
  onStatusMessage,
}) => {
  const [requests, setRequests] = useState<PlatformQuoteRequestRow[]>([]);
  const [quotes, setQuotes] = useState<PlatformQuoteRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [sweeping, setSweeping] = useState(false);

  const [builderOpen, setBuilderOpen] = useState(false);
  const [builderMode, setBuilderMode] = useState<'create' | 'revise'>('create');
  const [sourceQuoteId, setSourceQuoteId] = useState<number | null>(null);
  const [companyId, setCompanyId] = useState('');
  const [requestId, setRequestId] = useState<number | null>(null);
  const [planSlug, setPlanSlug] = useState('diamond');
  const [billingCycle, setBillingCycle] = useState<'monthly' | 'annual' | 'custom'>('custom');
  const [periodMonths, setPeriodMonths] = useState('12');
  const [includedSeats, setIncludedSeats] = useState('0');
  const [extraSeats, setExtraSeats] = useState('0');
  const [validUntil, setValidUntil] = useState(defaultValidUntilDate());
  const [terms, setTerms] = useState('Payment due within 14 days of acceptance via manual bank transfer.');
  const [internalNotes, setInternalNotes] = useState('');
  const [addonsText, setAddonsText] = useState('');
  const [lines, setLines] = useState<PlatformQuoteLineItemInput[]>([
    { itemType: 'plan', itemKey: 'diamond', description: 'Diamond plan subscription', quantity: 1, unitPrice: '' },
  ]);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const [rejectQuote, setRejectQuote] = useState<PlatformQuoteRow | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [approveTarget, setApproveTarget] = useState<PlatformQuoteRow | null>(null);
  const [approveConfirmed, setApproveConfirmed] = useState(false);
  const [approveNotes, setApproveNotes] = useState('');
  const [approveAutoSend, setApproveAutoSend] = useState(false);
  const [historyQuote, setHistoryQuote] = useState<PlatformQuoteRow | null>(null);
  const [historyRevisions, setHistoryRevisions] = useState<PlatformQuoteRow[]>([]);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [reqRes, qRes] = await Promise.all([
        platformSubscriptionsApi.listQuoteRequests(),
        platformSubscriptionsApi.listQuotes(),
      ]);
      setRequests(reqRes.requests);
      setQuotes(qRes.quotes);
    } catch (err) {
      setError(extractApiErrorInfo(err).message || 'Could not load quote queue.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll, refreshTick]);

  const openCreateFromRequest = (reqRow?: PlatformQuoteRequestRow) => {
    setBuilderMode('create');
    setSourceQuoteId(null);
    setFormError(null);
    setCompanyId(reqRow ? String(reqRow.companyId) : '');
    setRequestId(reqRow ? reqRow.id : null);
    setPlanSlug(reqRow?.planSlug || 'diamond');
    setBillingCycle(reqRow?.requestedBillingCycle || 'custom');
    setPeriodMonths(String(reqRow?.requestedPeriodMonths || 12));
    setIncludedSeats('0');
    setExtraSeats(reqRow?.requestedSeats ? String(reqRow.requestedSeats) : '0');
    setValidUntil(defaultValidUntilDate());
    setAddonsText(reqRow ? reqRow.requestedAddons.map(a => a.addonSlug).join(', ') : '');
    setTerms('Payment due within 14 days of acceptance via manual bank transfer.');
    setInternalNotes('');
    setLines([
      {
        itemType: 'plan',
        itemKey: reqRow?.planSlug || 'diamond',
        description: `${reqRow?.planDisplayName || reqRow?.planSlug || 'Custom'} subscription (${reqRow?.requestedPeriodMonths || 12} mo)`,
        quantity: 1,
        unitPrice: '',
      },
    ]);
    setBuilderOpen(true);
  };

  const openReviseQuote = (q: PlatformQuoteRow) => {
    setBuilderMode('revise');
    setSourceQuoteId(q.id);
    setFormError(null);
    setCompanyId(String(q.companyId));
    setRequestId(q.requestId);
    setPlanSlug(q.planSlug);
    setBillingCycle(q.billingCycle);
    setPeriodMonths(String(q.periodMonths));
    setIncludedSeats(String(q.includedSeats));
    setExtraSeats(String(q.extraSeats));
    setValidUntil(defaultValidUntilDate());
    setAddonsText(q.addons.map(a => a.addonSlug).join(', '));
    setTerms(q.termsAndConditions);
    setInternalNotes(q.internalNotes || '');
    setLines(
      q.lineItems.map(l => ({
        itemType: l.itemType as PlatformQuoteLineItemInput['itemType'],
        itemKey: l.itemKey,
        description: l.description,
        quantity: l.quantity,
        unitPrice: l.unitPrice,
      }))
    );
    setBuilderOpen(true);
  };

  const handleSaveBuilder = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setFormError(null);
    try {
      const addons = addonsText
        .split(',')
        .map(s => s.trim())
        .filter(Boolean)
        .map(addonSlug => ({ addonSlug, quantity: 1 }));
      const payload = {
        companyId: Number(companyId),
        requestId,
        planSlug,
        billingCycle,
        periodMonths: Number(periodMonths),
        includedSeats: Number(includedSeats || 0),
        extraSeats: Number(extraSeats || 0),
        addons,
        validUntil: new Date(`${validUntil}T23:59:59Z`).toISOString(),
        termsAndConditions: terms.trim(),
        internalNotes: internalNotes.trim() || null,
        lineItems: lines.map(l => ({
          ...l,
          quantity: Number(l.quantity),
          unitPrice: l.unitPrice.trim(),
        })),
      };
      if (builderMode === 'revise' && sourceQuoteId) {
        const res = await platformSubscriptionsApi.reviseQuote(sourceQuoteId, payload);
        onStatusMessage(`Created revision ${res.quote.quoteNumber} (Rev ${res.quote.revisionNumber}).`);
      } else {
        const res = await platformSubscriptionsApi.createQuoteDraft(payload);
        onStatusMessage(`Created quote draft ${res.quote.quoteNumber}.`);
      }
      setBuilderOpen(false);
      await loadAll();
    } catch (err) {
      setFormError(extractApiErrorInfo(err).message || 'Could not save quote.');
    } finally {
      setSaving(false);
    }
  };

  const runAction = async (quoteId: number, fn: () => Promise<string>) => {
    setBusyId(quoteId);
    setError(null);
    try {
      const msg = await fn();
      await loadAll();
      onStatusMessage(msg);
    } catch (err) {
      setError(extractApiErrorInfo(err).message || 'Quote action failed.');
    } finally {
      setBusyId(null);
    }
  };

  const handleSweepExpiry = async () => {
    setSweeping(true);
    setError(null);
    try {
      const res = await platformSubscriptionsApi.sweepExpiredQuotes();
      await loadAll();
      onStatusMessage(
        `Expiry sweep complete: ${res.summary.expiredCount} expired, ${res.summary.expiringSoonNotified} expiring-soon notices queued.`
      );
    } catch (err) {
      setError(extractApiErrorInfo(err).message || 'Expiry sweep failed.');
    } finally {
      setSweeping(false);
    }
  };

  const handleOpenHistory = async (quote: PlatformQuoteRow) => {
    setHistoryQuote(quote);
    try {
      const detail = await platformSubscriptionsApi.getQuoteDetail(quote.id);
      setHistoryRevisions(detail.revisions);
    } catch {
      setHistoryRevisions([quote]);
    }
  };

  const handleRejectSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rejectQuote) return;
    await runAction(rejectQuote.id, async () => {
      await platformSubscriptionsApi.rejectQuoteApproval(rejectQuote.id, rejectReason.trim());
      setRejectQuote(null);
      setRejectReason('');
      return `Approval rejected for ${rejectQuote.quoteNumber}.`;
    });
  };

  const handleApproveSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!approveTarget || !approveConfirmed) return;
    const target = approveTarget;
    await runAction(target.id, async () => {
      await platformSubscriptionsApi.approveQuote(target.id, {
        confirmApproval: true,
        approvalNotes: approveNotes.trim() || undefined,
        autoSend: approveAutoSend,
      });
      setApproveTarget(null);
      setApproveConfirmed(false);
      setApproveNotes('');
      setApproveAutoSend(false);
      return approveAutoSend
        ? `Approved and sent ${target.quoteNumber} (Rev ${target.revisionNumber}).`
        : `Approved ${target.quoteNumber} (Rev ${target.revisionNumber}). Ready to send.`;
    });
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Custom Quotes</h2>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Single platform superuser approval — explicit confirmation is required before sending any quote.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button
            variant="secondary"
            size="sm"
            icon={<Clock className="h-3.5 w-3.5" />}
            disabled={sweeping}
            onClick={() => void handleSweepExpiry()}
          >
            {sweeping ? 'Sweeping...' : 'Sweep expired'}
          </Button>
          <Button
            variant="primary"
            size="sm"
            icon={<FilePlus2 className="h-3.5 w-3.5" />}
            onClick={() => openCreateFromRequest()}
          >
            New quote draft
          </Button>
        </div>
      </div>

      {error && <InlineAlert tone="error">{error}</InlineAlert>}

      {loading ? (
        <LoadingState message="Loading quote queue..." />
      ) : (
        <>
          <Panel title="Incoming Quote Requests" description="Tenant requests waiting for a custom proposal.">
            {requests.length === 0 ? (
              <EmptyState
                icon={<FilePlus2 className="h-5 w-5" />}
                title="No quote requests"
                description="Tenant requests for custom plans and pricing will appear here."
              />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 text-slate-500 dark:border-white/[0.08] dark:text-slate-400">
                      <th className="py-2 pr-3 font-medium">Reference</th>
                      <th className="py-2 pr-3 font-medium">Tenant</th>
                      <th className="py-2 pr-3 font-medium">Plan & Term</th>
                      <th className="py-2 pr-3 font-medium">Requirements</th>
                      <th className="py-2 pr-3 font-medium">Status</th>
                      <th className="py-2 text-right font-medium">Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {requests.map(reqRow => {
                      const meta = getQuoteRequestStatusMeta(reqRow.status);
                      return (
                        <tr key={reqRow.id} className="border-b border-slate-100 dark:border-white/[0.05]">
                          <td className="py-2 pr-3 font-mono font-medium">
                            {reqRow.requestNumber}
                            <div className="text-[11px] font-sans font-normal text-slate-500">
                              {formatShortDate(reqRow.createdAt)}
                            </div>
                          </td>
                          <td className="py-2 pr-3">
                            {reqRow.companyName || `Company #${reqRow.companyId}`}
                          </td>
                          <td className="py-2 pr-3">
                            {reqRow.planDisplayName || reqRow.planSlug || 'Custom'} ·{' '}
                            {reqRow.requestedPeriodMonths ? `${reqRow.requestedPeriodMonths} mo` : reqRow.requestedBillingCycle}
                            {reqRow.requestedSeats ? ` · ${reqRow.requestedSeats} seats` : ''}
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
                                variant="primary"
                                size="sm"
                                onClick={() => openCreateFromRequest(reqRow)}
                              >
                                Prepare quote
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

          <Panel title="Quotes & Approvals" description="Full revision trail with explicit superuser approval before dispatch.">
            {quotes.length === 0 ? (
              <EmptyState
                icon={<GitBranch className="h-5 w-5" />}
                title="No quotes prepared yet"
                description="Create a draft quote from a request or start a standalone custom proposal."
              />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 text-slate-500 dark:border-white/[0.08] dark:text-slate-400">
                      <th className="py-2 pr-3 font-medium">Quote</th>
                      <th className="py-2 pr-3 font-medium">Tenant</th>
                      <th className="py-2 pr-3 font-medium">Plan & Valid Until</th>
                      <th className="py-2 pr-3 text-right font-medium">Total</th>
                      <th className="py-2 pr-3 font-medium">Status</th>
                      <th className="py-2 text-right font-medium">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {quotes.map(q => {
                      const meta = getQuoteStatusMeta(q.effectiveStatus);
                      return (
                        <tr key={q.id} className="border-b border-slate-100 dark:border-white/[0.05]">
                          <td className="py-2 pr-3 font-mono font-medium">
                            {q.quoteNumber}
                            <div className="text-[11px] font-sans font-normal text-slate-500">
                              Rev {q.revisionNumber} {q.renewalOfQuoteId ? '· Renewal' : ''}
                            </div>
                          </td>
                          <td className="py-2 pr-3">
                            {q.companyName || `Company #${q.companyId}`}
                          </td>
                          <td className="py-2 pr-3">
                            {q.planDisplayName || q.planSlug} ({q.periodMonths} mo)
                            <div className="text-[11px] text-slate-500">
                              Valid {formatShortDate(q.validUntil)}
                              {q.convertedInvoiceNumber ? ` · Inv ${q.convertedInvoiceNumber}` : ''}
                            </div>
                          </td>
                          <td className="py-2 pr-3 text-right font-mono font-semibold tabular-nums">
                            {formatMoneyMWK(q.totalAmount)}
                          </td>
                          <td className="py-2 pr-3">
                            <StatusBadge tone={meta.tone}>{meta.label}</StatusBadge>
                          </td>
                          <td className="py-2 text-right">
                            <div className="flex flex-wrap items-center justify-end gap-1">
                              <Button
                                variant="ghost"
                                size="sm"
                                icon={<History className="h-3 w-3" />}
                                onClick={() => void handleOpenHistory(q)}
                              >
                                History
                              </Button>
                              {q.status === 'draft' && (
                                <Button
                                  variant="primary"
                                  size="sm"
                                  disabled={busyId === q.id}
                                  onClick={() =>
                                    void runAction(q.id, async () => {
                                      await platformSubscriptionsApi.submitQuoteForApproval(q.id);
                                      return `Submitted ${q.quoteNumber} for approval confirmation.`;
                                    })
                                  }
                                >
                                  Submit
                                </Button>
                              )}
                              {q.status === 'pending_approval' && (
                                <>
                                  <Button
                                    variant="primary"
                                    size="sm"
                                    icon={<CheckCircle2 className="h-3 w-3" />}
                                    disabled={busyId === q.id}
                                    onClick={() => {
                                      setApproveTarget(q);
                                      setApproveConfirmed(false);
                                      setApproveNotes('');
                                      setApproveAutoSend(false);
                                    }}
                                  >
                                    Approve
                                  </Button>
                                  <Button
                                    variant="secondary"
                                    size="sm"
                                    icon={<XCircle className="h-3 w-3" />}
                                    disabled={busyId === q.id}
                                    onClick={() => {
                                      setRejectQuote(q);
                                      setRejectReason('');
                                    }}
                                  >
                                    Reject
                                  </Button>
                                </>
                              )}
                              {q.status === 'approved' && (
                                <Button
                                  variant="primary"
                                  size="sm"
                                  icon={<Send className="h-3 w-3" />}
                                  disabled={busyId === q.id}
                                  onClick={() =>
                                    void runAction(q.id, async () => {
                                      await platformSubscriptionsApi.sendQuote(q.id);
                                      return `Sent ${q.quoteNumber} to tenant.`;
                                    })
                                  }
                                >
                                  Send
                                </Button>
                              )}
                              {q.status !== 'accepted' && q.isLatestRevision && (
                                <Button
                                  variant="secondary"
                                  size="sm"
                                  icon={<GitBranch className="h-3 w-3" />}
                                  onClick={() => openReviseQuote(q)}
                                >
                                  Revise
                                </Button>
                              )}
                              {q.status === 'accepted' && (
                                <Button
                                  variant="secondary"
                                  size="sm"
                                  icon={<RefreshCw className="h-3 w-3" />}
                                  disabled={busyId === q.id}
                                  onClick={() =>
                                    void runAction(q.id, async () => {
                                      const res = await platformSubscriptionsApi.createRenewalQuoteDraft(q.id);
                                      return `Created renewal quote draft ${res.quote.quoteNumber}.`;
                                    })
                                  }
                                >
                                  Renewal draft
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
            )}
          </Panel>
        </>
      )}

      {builderOpen && (
        <ModalShell open={builderOpen} onClose={() => setBuilderOpen(false)} size="lg">
          <form onSubmit={handleSaveBuilder}>
            <ModalHeader
              title={builderMode === 'revise' ? 'Create quote revision' : 'New custom quote draft'}
              subtitle="All monetary totals are recomputed server-side in exact MWK minor units."
              onClose={() => setBuilderOpen(false)}
            />
            <ModalBody>
              {formError && (
                <div className="mb-3">
                  <InlineAlert tone="error">{formError}</InlineAlert>
                </div>
              )}
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <FormField label="Company ID" required>
                  <Input
                    type="number"
                    min={1}
                    required
                    disabled={builderMode === 'revise'}
                    value={companyId}
                    onChange={e => setCompanyId(e.target.value)}
                  />
                </FormField>
                <FormField label="Plan">
                  <Select value={planSlug} onChange={e => setPlanSlug(e.target.value)}>
                    {plans.map(plan => (
                      <option key={plan.id} value={plan.slug}>
                        {plan.displayName} {plan.isQuoteOnly ? '(Quote only)' : ''}
                      </option>
                    ))}
                  </Select>
                </FormField>
                <FormField label="Billing cycle">
                  <Select
                    value={billingCycle}
                    onChange={e => setBillingCycle(e.target.value as 'monthly' | 'annual' | 'custom')}
                  >
                    <option value="custom">Custom</option>
                    <option value="annual">Annual</option>
                    <option value="monthly">Monthly</option>
                  </Select>
                </FormField>
                <FormField label="Period (months)" required>
                  <Input
                    type="number"
                    min={1}
                    max={120}
                    required
                    value={periodMonths}
                    onChange={e => setPeriodMonths(e.target.value)}
                  />
                </FormField>
                <FormField label="Included seats">
                  <Input
                    type="number"
                    min={0}
                    value={includedSeats}
                    onChange={e => setIncludedSeats(e.target.value)}
                  />
                </FormField>
                <FormField label="Billed extra seats">
                  <Input
                    type="number"
                    min={0}
                    value={extraSeats}
                    onChange={e => setExtraSeats(e.target.value)}
                  />
                </FormField>
                <FormField label="Valid until" required>
                  <Input
                    type="date"
                    required
                    value={validUntil}
                    onChange={e => setValidUntil(e.target.value)}
                  />
                </FormField>
                <div className="sm:col-span-2">
                  <FormField label="Bundled add-ons (comma-separated slugs)">
                    <Input
                      placeholder="e.g. ocr_pack, extra_storage"
                      value={addonsText}
                      onChange={e => setAddonsText(e.target.value)}
                    />
                  </FormField>
                </div>
              </div>

              <div className="mt-4 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                    Line items
                  </span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    icon={<Plus className="h-3.5 w-3.5" />}
                    onClick={() =>
                      setLines(prev => [
                        ...prev,
                        { itemType: 'custom', description: '', quantity: 1, unitPrice: '' },
                      ])
                    }
                  >
                    Add line
                  </Button>
                </div>
                {lines.map((line, idx) => (
                  <div key={idx} className="grid grid-cols-12 items-end gap-2">
                    <div className="col-span-2">
                      <Select
                        value={line.itemType}
                        onChange={e =>
                          setLines(prev =>
                            prev.map((row, i) =>
                              i === idx
                                ? { ...row, itemType: e.target.value as PlatformQuoteLineItemInput['itemType'] }
                                : row
                            )
                          )
                        }
                      >
                        <option value="plan">Plan</option>
                        <option value="seats">Seats</option>
                        <option value="addon">Add-on</option>
                        <option value="custom">Custom</option>
                        <option value="discount">Discount</option>
                      </Select>
                    </div>
                    <div className="col-span-5">
                      <Input
                        placeholder="Description"
                        required
                        value={line.description}
                        onChange={e =>
                          setLines(prev =>
                            prev.map((row, i) => (i === idx ? { ...row, description: e.target.value } : row))
                          )
                        }
                      />
                    </div>
                    <div className="col-span-2">
                      <Input
                        type="number"
                        min={1}
                        required
                        value={line.quantity}
                        onChange={e =>
                          setLines(prev =>
                            prev.map((row, i) =>
                              i === idx ? { ...row, quantity: Number(e.target.value || 1) } : row
                            )
                          )
                        }
                      />
                    </div>
                    <div className="col-span-2">
                      <Input
                        placeholder="0.00"
                        required
                        value={line.unitPrice}
                        onChange={e =>
                          setLines(prev =>
                            prev.map((row, i) => (i === idx ? { ...row, unitPrice: e.target.value } : row))
                          )
                        }
                      />
                    </div>
                    <div className="col-span-1 text-right">
                      {lines.length > 1 && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() => setLines(prev => prev.filter((_, i) => i !== idx))}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      )}
                    </div>
                  </div>
                ))}
              </div>

              <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
                <FormField label="Terms & conditions (visible to tenant)">
                  <Textarea rows={3} value={terms} onChange={e => setTerms(e.target.value)} />
                </FormField>
                <FormField label="Internal notes (hidden from tenant)">
                  <Textarea
                    rows={3}
                    value={internalNotes}
                    onChange={e => setInternalNotes(e.target.value)}
                  />
                </FormField>
              </div>
            </ModalBody>
            <ModalFooter
              right={
                <>
                  <Button variant="secondary" type="button" onClick={() => setBuilderOpen(false)}>
                    Cancel
                  </Button>
                  <Button variant="primary" type="submit" disabled={saving}>
                    {saving ? 'Saving...' : builderMode === 'revise' ? 'Create revision' : 'Save draft'}
                  </Button>
                </>
              }
            />
          </form>
        </ModalShell>
      )}

      {approveTarget && (
        <ModalShell open={Boolean(approveTarget)} onClose={() => setApproveTarget(null)} size="md">
          <form onSubmit={handleApproveSubmit}>
            <ModalHeader
              title={`Confirm approval — ${approveTarget.quoteNumber} (Rev ${approveTarget.revisionNumber})`}
              onClose={() => setApproveTarget(null)}
            />
            <ModalBody>
              <div className="space-y-3 text-xs">
                <InlineAlert tone="warning">
                  Approving locks this revision permanently. Your superuser ID, timestamp, revision number, and exact approved amount will be recorded in the audit log.
                </InlineAlert>
                <div className="grid grid-cols-2 gap-2 rounded border border-slate-200 bg-slate-50 p-3 dark:border-white/[0.08] dark:bg-white/[0.03]">
                  <div>
                    <div className="text-[11px] text-slate-500">Tenant</div>
                    <div className="font-medium text-slate-900 dark:text-slate-100">
                      {approveTarget.companyName || `Company #${approveTarget.companyId}`}
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] text-slate-500">Plan & Term</div>
                    <div className="font-medium text-slate-900 dark:text-slate-100">
                      {approveTarget.planDisplayName || approveTarget.planSlug} · {approveTarget.periodMonths} mo
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] text-slate-500">Approved Amount</div>
                    <div className="font-mono text-sm font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                      {formatMoneyMWK(approveTarget.totalAmount)} ({approveTarget.currency})
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] text-slate-500">Valid Until</div>
                    <div className="font-medium text-slate-900 dark:text-slate-100">
                      {formatShortDate(approveTarget.validUntil)}
                    </div>
                  </div>
                </div>
                <FormField label="Approval notes (optional)">
                  <Textarea
                    rows={2}
                    value={approveNotes}
                    onChange={e => setApproveNotes(e.target.value)}
                    placeholder="Optional note for the approval audit log"
                  />
                </FormField>
                <label className="flex items-start gap-2 rounded border border-slate-200 p-2.5 dark:border-white/[0.08]">
                  <input
                    type="checkbox"
                    className="mt-0.5"
                    checked={approveAutoSend}
                    onChange={e => setApproveAutoSend(e.target.checked)}
                  />
                  <span className="text-slate-700 dark:text-slate-300">
                    Send this quote to the tenant immediately after approval.
                  </span>
                </label>
                <label className="flex items-start gap-2 rounded border border-amber-300 bg-amber-50 p-2.5 dark:border-amber-500/30 dark:bg-amber-500/10">
                  <input
                    type="checkbox"
                    className="mt-0.5"
                    required
                    checked={approveConfirmed}
                    onChange={e => setApproveConfirmed(e.target.checked)}
                  />
                  <span className="font-medium text-amber-950 dark:text-amber-100">
                    I confirm I have reviewed {approveTarget.quoteNumber} Rev {approveTarget.revisionNumber} totaling {formatMoneyMWK(approveTarget.totalAmount)} and approve it as the platform superuser.
                  </span>
                </label>
              </div>
            </ModalBody>
            <ModalFooter
              right={
                <>
                  <Button variant="secondary" type="button" onClick={() => setApproveTarget(null)}>
                    Cancel
                  </Button>
                  <Button
                    variant="primary"
                    type="submit"
                    disabled={!approveConfirmed || busyId === approveTarget.id}
                  >
                    {approveAutoSend ? 'Confirm, approve & send' : 'Confirm & approve'}
                  </Button>
                </>
              }
            />
          </form>
        </ModalShell>
      )}

      {rejectQuote && (
        <ModalShell open={Boolean(rejectQuote)} onClose={() => setRejectQuote(null)} size="sm">
          <form onSubmit={handleRejectSubmit}>
            <ModalHeader
              title={`Reject approval — ${rejectQuote.quoteNumber}`}
              onClose={() => setRejectQuote(null)}
            />
            <ModalBody>
              <FormField label="Rejection reason" required>
                <Textarea
                  rows={3}
                  required
                  value={rejectReason}
                  onChange={e => setRejectReason(e.target.value)}
                />
              </FormField>
            </ModalBody>
            <ModalFooter
              right={
                <>
                  <Button variant="secondary" type="button" onClick={() => setRejectQuote(null)}>
                    Cancel
                  </Button>
                  <Button variant="danger" type="submit" disabled={!rejectReason.trim()}>
                    Reject quote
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
