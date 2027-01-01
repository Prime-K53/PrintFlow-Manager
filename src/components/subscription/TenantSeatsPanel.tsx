import React, { useCallback, useEffect, useId, useState } from 'react';
import { AlertTriangle, Minus, Plus, Users } from 'lucide-react';
import {
  generateTenantIdempotencyKey,
  tenantSubscriptionsApi,
  type TenantSeatPurchaseQuoteResponse,
  type TenantSeatSummaryResponse,
} from '../../services/tenantSubscriptionsApi';
import { Button, FormField, InlineAlert, Input, Panel, StatusBadge } from '../common/ui';
import { formatMoneyMWK, formatShortDate } from './tenantSubscriptionHelpers';

interface TenantSeatsPanelProps {
  canManageBilling: boolean;
  isTestDemo: boolean;
  onInvoiceCreated: () => void;
}

function prorationLabel(rule: string | null): string {
  switch (rule) {
    case 'daily_half_up':
      return 'Daily prorated (HALF_UP rounding)';
    case 'full_period_no_proration':
      return 'Full period rate (no proration)';
    case 'first_day_next_period':
      return 'Effective from next renewal period';
    default:
      return 'Not configured';
  }
}

export const TenantSeatsPanel: React.FC<TenantSeatsPanelProps> = ({
  canManageBilling,
  isTestDemo,
  onInvoiceCreated,
}) => {
  const qtyInputId = useId();
  const reduceInputId = useId();
  const [summary, setSummary] = useState<TenantSeatSummaryResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [buyQty, setBuyQty] = useState('1');
  const [quote, setQuote] = useState<TenantSeatPurchaseQuoteResponse | null>(null);
  const [quoting, setQuoting] = useState(false);
  const [creating, setCreating] = useState(false);

  const [reduceTarget, setReduceTarget] = useState('0');
  const [reducing, setReducing] = useState(false);
  const [cancellingReduction, setCancellingReduction] = useState(false);

  const loadSeats = useCallback(async () => {
    if (isTestDemo || !canManageBilling) return;
    setLoading(true);
    setError(null);
    try {
      const data = await tenantSubscriptionsApi.getSeats();
      setSummary(data);
      setReduceTarget(String(Math.max(0, data.purchasedExtraSeats - 1)));
    } catch (err: any) {
      setError(err?.message || 'Unable to load seat details.');
    } finally {
      setLoading(false);
    }
  }, [canManageBilling, isTestDemo]);

  useEffect(() => {
    void loadSeats();
  }, [loadSeats]);

  if (isTestDemo || !canManageBilling) return null;

  const handlePreviewQuote = async () => {
    const qty = Number(buyQty);
    if (!Number.isInteger(qty) || qty <= 0) {
      setError('Enter a whole number of seats greater than zero.');
      return;
    }
    setQuoting(true);
    setError(null);
    setNotice(null);
    try {
      const q = await tenantSubscriptionsApi.quoteExtraSeats(qty);
      setQuote(q);
    } catch (err: any) {
      setQuote(null);
      setError(err?.message || 'Unable to calculate seat quote.');
    } finally {
      setQuoting(false);
    }
  };

  const handleCreateInvoice = async () => {
    if (!quote) return;
    setCreating(true);
    setError(null);
    setNotice(null);
    try {
      const key = generateTenantIdempotencyKey('seat-buy', quote.quantity);
      const res = await tenantSubscriptionsApi.createExtraSeatInvoice(quote.quantity, key);
      setNotice(
        `Invoice ${res.invoice.invoice_number} created for ${res.quote.currency} ${res.quote.totalDue}. Submit payment in Invoices & Payments — seats activate after approval.`
      );
      setQuote(null);
      await loadSeats();
      onInvoiceCreated();
    } catch (err: any) {
      setError(err?.message || 'Unable to create seat purchase invoice.');
    } finally {
      setCreating(false);
    }
  };

  const handleScheduleReduction = async () => {
    const target = Number(reduceTarget);
    if (!Number.isInteger(target) || target < 0) {
      setError('Enter a valid non-negative seat count.');
      return;
    }
    setReducing(true);
    setError(null);
    setNotice(null);
    try {
      const res = await tenantSubscriptionsApi.scheduleSeatReduction(target);
      setSummary(res.summary);
      setNotice(
        res.warning ||
          `Seat reduction scheduled: ${target} purchased extra seat(s) starting next renewal period.`
      );
    } catch (err: any) {
      setError(err?.message || 'Unable to schedule seat reduction.');
    } finally {
      setReducing(false);
    }
  };

  const handleCancelReduction = async () => {
    setCancellingReduction(true);
    setError(null);
    setNotice(null);
    try {
      const res = await tenantSubscriptionsApi.cancelScheduledSeatReduction();
      setSummary(res.summary);
      setNotice('Scheduled seat reduction cancelled.');
    } catch (err: any) {
      setError(err?.message || 'Unable to cancel scheduled seat reduction.');
    } finally {
      setCancellingReduction(false);
    }
  };

  return (
    <Panel
      title="User seats & capacity"
      description="Purchased extra seats renew with your subscription. Admin-granted seats are never billed."
    >
      {error && (
        <InlineAlert tone="error" className="mb-3">
          {error}
        </InlineAlert>
      )}
      {notice && (
        <InlineAlert tone="success" className="mb-3">
          {notice}
        </InlineAlert>
      )}

      {loading && !summary ? (
        <p className="text-xs text-slate-500 dark:text-slate-400">Loading seat breakdown…</p>
      ) : summary ? (
        <div className="space-y-4">
          {summary.isOverLimit && (
            <InlineAlert tone="error">
              <div className="flex items-start gap-2">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                <span>
                  <strong>Over seat limit by {summary.overLimitBy}.</strong> Existing users stay active and are never deleted automatically, but new invitations and reactivations are blocked until active users are below {summary.effectiveSeatLimit}.
                </span>
              </div>
            </InlineAlert>
          )}

          {summary.pendingPurchasedExtraSeats !== null && (
            <InlineAlert
              tone="warning"
              action={
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => void handleCancelReduction()}
                  disabled={cancellingReduction}
                >
                  {cancellingReduction ? 'Cancelling…' : 'Cancel reduction'}
                </Button>
              }
            >
              <strong>Seat reduction scheduled.</strong> Purchased extra seats will change from{' '}
              <span className="font-mono">{summary.purchasedExtraSeats}</span> to{' '}
              <span className="font-mono">{summary.pendingPurchasedExtraSeats}</span> at renewal
              {summary.pendingSeatsEffectiveAt ? ` (${formatShortDate(summary.pendingSeatsEffectiveAt)})` : ''}.
              {summary.wouldBeOverLimitAfterReduction && (
                <span>
                  {' '}Active users ({summary.activeUsers}) will exceed the new limit ({summary.projectedLimitAfterReduction}) by {summary.overLimitByAfterReduction}. No users will be deleted automatically.
                </span>
              )}
            </InlineAlert>
          )}

          {/* Seat breakdown */}
          <dl className="grid grid-cols-2 gap-3 rounded-lg border border-slate-200 p-3 text-xs sm:grid-cols-5 dark:border-white/10">
            <div>
              <dt className="text-slate-500 dark:text-slate-400">Plan base</dt>
              <dd className="mt-1 font-mono text-sm font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                {summary.planBaseSeats === null ? 'Unlimited' : summary.planBaseSeats}
              </dd>
            </div>
            <div>
              <dt className="text-slate-500 dark:text-slate-400">Purchased (billed)</dt>
              <dd className="mt-1 font-mono text-sm font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                +{summary.purchasedExtraSeats}
              </dd>
            </div>
            <div>
              <dt className="text-slate-500 dark:text-slate-400">Admin grant (free)</dt>
              <dd className="mt-1 font-mono text-sm font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                +{summary.adminGrantSeats}
              </dd>
            </div>
            <div>
              <dt className="text-slate-500 dark:text-slate-400">Total limit</dt>
              <dd className="mt-1 font-mono text-sm font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                {summary.effectiveSeatLimit === null ? 'Unlimited' : summary.effectiveSeatLimit}
              </dd>
            </div>
            <div>
              <dt className="text-slate-500 dark:text-slate-400">Active users</dt>
              <dd className="mt-1 flex items-center gap-1.5 font-mono text-sm font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                <Users className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
                {summary.activeUsers}
                {summary.isOverLimit && <StatusBadge tone="danger">Over</StatusBadge>}
              </dd>
            </div>
          </dl>

          {/* Buy extra seats */}
          <div className="rounded-lg border border-slate-200 p-3 dark:border-white/10">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-900 dark:text-slate-100">
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                Buy extra seats
              </div>
              {summary.currentUnitPrice && (
                <span className="font-mono text-xs text-slate-600 dark:text-slate-300">
                  {formatMoneyMWK(summary.currentUnitPrice)} / seat / {summary.billingCycle}
                </span>
              )}
            </div>

            {!summary.canPurchaseSeats ? (
              <InlineAlert tone="info">
                {summary.purchaseBlockedReason || 'Extra seat purchasing is currently unavailable.'}
              </InlineAlert>
            ) : (
              <div className="space-y-3">
                <div className="flex flex-wrap items-end gap-2">
                  <FormField
                    label="Quantity to add"
                    htmlFor={qtyInputId}
                    hint={
                      summary.maxPurchasedSeats !== null
                        ? `Up to ${Math.max(0, summary.maxPurchasedSeats - summary.purchasedExtraSeats)} more (${summary.maxPurchasedSeats} max purchased)`
                        : undefined
                    }
                    className="w-56"
                  >
                    <Input
                      id={qtyInputId}
                      type="number"
                      min={1}
                      max={
                        summary.maxPurchasedSeats !== null
                          ? Math.max(1, summary.maxPurchasedSeats - summary.purchasedExtraSeats)
                          : 1000
                      }
                      value={buyQty}
                      onChange={e => {
                        setBuyQty(e.target.value);
                        setQuote(null);
                      }}
                    />
                  </FormField>
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => void handlePreviewQuote()}
                    disabled={quoting}
                  >
                    {quoting ? 'Calculating…' : 'Preview charge'}
                  </Button>
                </div>

                {quote && (
                  <div className="space-y-2 rounded border border-slate-200 bg-slate-50 p-3 text-xs dark:border-white/10 dark:bg-white/[0.03]">
                    <div className="flex flex-wrap justify-between gap-2">
                      <span className="text-slate-600 dark:text-slate-300">
                        +{quote.quantity} seat{quote.quantity === 1 ? '' : 's'} ({quote.currentPurchasedSeats} → {quote.targetPurchasedSeats} purchased)
                      </span>
                      <span className="font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                        {formatMoneyMWK(quote.totalDue)}
                      </span>
                    </div>
                    <div className="text-slate-500 dark:text-slate-400">
                      Rule: {prorationLabel(quote.prorationRule)}
                      {quote.remainingDays !== null && quote.totalPeriodDays !== null
                        ? ` · ${quote.remainingDays}/${quote.totalPeriodDays} days remaining`
                        : ''}
                      {' · '}Seats activate only after payment approval.
                    </div>
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <Button
                        variant="primary"
                        size="sm"
                        onClick={() => void handleCreateInvoice()}
                        disabled={creating}
                      >
                        {creating ? 'Creating invoice…' : 'Generate invoice'}
                      </Button>
                      <Button variant="ghost" size="sm" onClick={() => setQuote(null)}>
                        Clear preview
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Schedule seat reduction */}
          {summary.purchasedExtraSeats > 0 && (
            <div className="rounded-lg border border-slate-200 p-3 dark:border-white/10">
              <div className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-slate-900 dark:text-slate-100">
                <Minus className="h-3.5 w-3.5" aria-hidden="true" />
                Reduce purchased seats (next period)
              </div>
              <p className="mb-2 text-xs text-slate-500 dark:text-slate-400">
                Reductions take effect on your next renewal so you keep seats you already paid for. Existing users are never deleted automatically.
              </p>
              <div className="flex flex-wrap items-end gap-2">
                <FormField label="New purchased seats count" htmlFor={reduceInputId} className="w-56">
                  <Input
                    id={reduceInputId}
                    type="number"
                    min={0}
                    max={Math.max(0, summary.purchasedExtraSeats - 1)}
                    value={reduceTarget}
                    onChange={e => setReduceTarget(e.target.value)}
                  />
                </FormField>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => void handleScheduleReduction()}
                  disabled={reducing}
                >
                  {reducing ? 'Scheduling…' : 'Schedule reduction'}
                </Button>
              </div>
            </div>
          )}
        </div>
      ) : null}
    </Panel>
  );
};
