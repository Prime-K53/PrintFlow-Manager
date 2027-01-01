import React, { useId, useMemo, useRef, useState } from 'react';
import { Check, Minus } from 'lucide-react';
import {
  generateTenantIdempotencyKey,
  tenantSubscriptionsApi,
  type TenantCurrentSubscriptionResponse,
  type TenantPublicPlan,
  type TenantUpgradeQuoteResponse,
} from '../../services/tenantSubscriptionsApi';
import {
  Button,
  EmptyState,
  InlineAlert,
  ModalBody,
  ModalFooter,
  ModalHeader,
  ModalShell,
  Panel,
  StatusBadge,
} from '../common/ui';
import {
  extractTenantApiError,
  formatEntitlementLabel,
  formatLimitNumber,
  formatMoneyStrict,
  formatPlanPrice,
  formatShortDate,
  isMonthlyToAnnualSwitchDisabled,
  MONTHLY_TO_ANNUAL_DISABLED_REASON,
  resolvePlanOption,
  type PlanTransitionOption,
} from './tenantSubscriptionHelpers';

interface TenantPlansSectionProps {
  current: TenantCurrentSubscriptionResponse;
  plans: TenantPublicPlan[];
  onMutated: (message: string, options?: { openBilling?: boolean }) => void;
  onRequestCustomQuote?: (planSlug: string) => void;
}

interface PendingPlanAction {
  plan: TenantPublicPlan;
  cycle: 'monthly' | 'annual';
  option: PlanTransitionOption;
  mode: 'new' | 'renewal' | 'upgrade_proration' | 'downgrade' | 'trial_preview';
}

export const TenantPlansSection: React.FC<TenantPlansSectionProps> = ({
  current,
  plans,
  onMutated,
  onRequestCustomQuote,
}) => {
  const [cycle, setCycle] = useState<'monthly' | 'annual'>(
    current.subscription?.billingCycle === 'annual' ? 'annual' : 'monthly'
  );
  const [pendingAction, setPendingAction] = useState<PendingPlanAction | null>(null);
  const [quote, setQuote] = useState<TenantUpgradeQuoteResponse | null>(null);
  const [quoteLoading, setQuoteLoading] = useState(false);
  const [quoteError, setQuoteError] = useState<string | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [idempotencyKey, setIdempotencyKey] = useState('');
  const inFlightRef = useRef(false);
  const modalTitleId = useId();
  const confirmCheckId = useId();

  const canManage = current.authority.canManageBilling;
  const canStartNewAnnual =
    current.status === 'cancelled' || current.status === 'read_only';
  const annualSwitchDisabled =
    Boolean(current.subscription) &&
    !canStartNewAnnual &&
    isMonthlyToAnnualSwitchDisabled({
      status: current.status,
      currentBillingCycle: current.subscription?.billingCycle,
      targetBillingCycle: 'annual',
    });
  const effectiveCycle: 'monthly' | 'annual' = annualSwitchDisabled ? 'monthly' : cycle;
  const activePlans = useMemo(() => plans.filter(p => p.isActive), [plans]);
  const currentPlan = useMemo(
    () =>
      plans.find(
        p =>
          p.id === current.subscription?.planId ||
          (current.planSlug && p.slug === current.planSlug)
      ) ?? null,
    [plans, current.subscription?.planId, current.planSlug]
  );

  const featureKeys = useMemo(() => {
    const keys = new Set<string>();
    for (const p of activePlans) {
      for (const [k, enabled] of Object.entries(p.features || {})) {
        if (enabled) keys.add(k);
      }
    }
    return Array.from(keys).sort().slice(0, 24);
  }, [activePlans]);

  const openActionModal = async (
    plan: TenantPublicPlan,
    option: PlanTransitionOption,
    mode: PendingPlanAction['mode']
  ) => {
    setPendingAction({ plan, cycle: effectiveCycle, option, mode });
    setConfirmed(false);
    setActionError(null);
    setQuote(null);
    setQuoteError(null);
    setIdempotencyKey(generateTenantIdempotencyKey(mode, plan.slug));
    inFlightRef.current = false;

    if (mode === 'upgrade_proration') {
      setQuoteLoading(true);
      try {
        const res = await tenantSubscriptionsApi.getUpgradeQuote(plan.slug, effectiveCycle);
        setQuote(res);
      } catch (err) {
        const info = extractTenantApiError(err);
        setQuoteError(info.code ? `${info.message} (${info.code})` : info.message);
      } finally {
        setQuoteLoading(false);
      }
    }
  };

  const handleConfirmAction = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pendingAction || inFlightRef.current || submitting || !confirmed) return;

    inFlightRef.current = true;
    setSubmitting(true);
    setActionError(null);

    try {
      const { plan, mode } = pendingAction;
      if (mode === 'trial_preview') {
        await tenantSubscriptionsApi.switchTrialPreviewPlan(plan.slug);
        setPendingAction(null);
        onMutated(
          `Trial preview switched to ${plan.displayName}. Your trial end date was not reset.`
        );
        return;
      }

      if (mode === 'downgrade') {
        await tenantSubscriptionsApi.scheduleDowngrade(plan.slug, pendingAction.cycle);
        setPendingAction(null);
        onMutated(
          `Downgrade to ${plan.displayName} (${pendingAction.cycle}) scheduled for ${formatShortDate(current.currentPeriodEnd ?? current.trialEndsAt)}. Your current plan stays active until then.`
        );
        return;
      }

      // Invoice-backed flows: 'new' | 'renewal' | 'upgrade_proration'
      const res = await tenantSubscriptionsApi.createInvoice(
        {
          planSlug: plan.slug,
          billingCycle: pendingAction.cycle,
          invoiceType: mode,
        },
        idempotencyKey
      );
      setPendingAction(null);
      const replayNote = res.idempotentReplay ? ' (existing request returned)' : '';
      onMutated(
        `Invoice ${res.invoice.invoice_number} created${replayNote} for ${plan.displayName} (${pendingAction.cycle}). Your subscription will activate or upgrade only after payment is submitted and independently verified.`,
        { openBilling: true }
      );
    } catch (err) {
      const info = extractTenantApiError(err);
      setActionError(info.code ? `${info.message} (${info.code})` : info.message);
    } finally {
      inFlightRef.current = false;
      setSubmitting(false);
    }
  };

  if (plans.length === 0) {
    return (
      <EmptyState
        title="No subscription plans available"
        description="Public subscription plans have not been published yet. Contact support for assistance."
      />
    );
  }

  return (
    <div className="space-y-4">
      {!canManage && (
        <InlineAlert tone="info">
          <strong>Read-only plan view.</strong> Only your Business Owner or an authorized Billing Administrator can request renewals, upgrades, downgrades, or trial preview changes.
        </InlineAlert>
      )}

      {current.status === 'suspended' && (
        <InlineAlert tone="error">
          <strong>Plan changes unavailable while suspended.</strong> Contact support to resolve the suspension before selecting or downgrading a plan.
        </InlineAlert>
      )}

      {annualSwitchDisabled && (
        <InlineAlert tone="info">
          <strong>Annual switching unavailable.</strong> {MONTHLY_TO_ANNUAL_DISABLED_REASON}
        </InlineAlert>
      )}

      {/* Cycle toggle */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Available subscription plans
          </h3>
          <p className="text-caption text-slate-600 dark:text-slate-400">
            Paid access is granted only after verified payment or authorized platform override.
          </p>
        </div>
        <div
          role="group"
          aria-label="Billing cycle selector"
          className="inline-flex rounded-lg border border-slate-200 bg-slate-100 p-0.5 text-caption dark:border-white/10 dark:bg-white/[0.04]"
        >
          <button
            type="button"
            onClick={() => setCycle('monthly')}
            className={`rounded-md px-3 py-1 font-semibold transition-colors ${
              effectiveCycle === 'monthly'
                ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-800 dark:text-white'
                : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white'
            }`}
          >
            Monthly
          </button>
          <button
            type="button"
            disabled={annualSwitchDisabled}
            title={annualSwitchDisabled ? MONTHLY_TO_ANNUAL_DISABLED_REASON : undefined}
            onClick={() => {
              if (!annualSwitchDisabled) setCycle('annual');
            }}
            className={`rounded-md px-3 py-1 font-semibold transition-colors ${
              annualSwitchDisabled
                ? 'cursor-not-allowed text-slate-500 dark:text-slate-600'
                : effectiveCycle === 'annual'
                  ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-800 dark:text-white'
                  : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white'
            }`}
          >
            Annual
          </button>
        </div>
      </div>

      {/* Plan Cards */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        {activePlans.map(plan => {
          const isCurrent = currentPlan?.id === plan.id;
          const isTrialPreview =
            current.status === 'trial' &&
            current.subscription?.trialPreviewPlanId === plan.id;
          const priceInfo = formatPlanPrice(plan, effectiveCycle);
          const option = resolvePlanOption({
            current,
            currentPlan,
            targetPlan: plan,
            targetCycle: effectiveCycle,
          });
          const canPreviewInTrial =
            canManage &&
            current.status === 'trial' &&
            !isTrialPreview &&
            plan.isActive;

          return (
            <div
              key={plan.id}
              className={`flex flex-col rounded-xl border bg-white p-4 dark:bg-slate-900 ${
                isCurrent
                  ? 'border-brand-500 ring-1 ring-brand-500/20 dark:border-brand-400'
                  : 'border-slate-200 dark:border-white/10'
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h4 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    {plan.displayName}
                  </h4>
                  {plan.description && (
                    <p className="mt-0.5 text-xs text-slate-600 dark:text-slate-400">
                      {plan.description}
                    </p>
                  )}
                </div>
                {isCurrent && <StatusBadge tone="success">Current</StatusBadge>}
                {!isCurrent && plan.isQuoteOnly && (
                  <StatusBadge tone="warning">Quote only</StatusBadge>
                )}
              </div>

              <div className="mt-3 border-y border-slate-100 py-3 dark:border-white/[0.06]">
                <div
                  className={`font-mono text-base font-semibold tabular-nums ${
                    priceInfo.configured
                      ? 'text-slate-900 dark:text-slate-50'
                      : 'text-slate-500 dark:text-slate-400'
                  }`}
                >
                  {priceInfo.text}
                </div>
                {!priceInfo.configured && !priceInfo.quoteOnly && (
                  <div className="mt-0.5 text-xs text-amber-700 dark:text-amber-400">
                    Not a free plan — self-service checkout disabled until pricing is set.
                  </div>
                )}
                {priceInfo.quoteOnly && (
                  <div className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                    Tailored pricing and terms — submit a quote request for review.
                  </div>
                )}
              </div>

              <dl className="mt-3 flex-1 space-y-1.5 text-xs">
                <div className="flex justify-between">
                  <dt className="text-slate-500 dark:text-slate-400">Active seats</dt>
                  <dd className="font-mono font-medium tabular-nums text-slate-900 dark:text-slate-100">
                    {formatLimitNumber(plan.allowances?.maxUsers ?? plan.maxUsers)}
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-slate-500 dark:text-slate-400">Warehouses</dt>
                  <dd className="font-mono font-medium tabular-nums text-slate-900 dark:text-slate-100">
                    {formatLimitNumber(plan.allowances?.maxWarehouses)}
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-slate-500 dark:text-slate-400">Printing presses</dt>
                  <dd className="font-mono font-medium tabular-nums text-slate-900 dark:text-slate-100">
                    {formatLimitNumber(plan.allowances?.maxPresses)}
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-slate-500 dark:text-slate-400">Open POS shifts</dt>
                  <dd className="font-mono font-medium tabular-nums text-slate-900 dark:text-slate-100">
                    {formatLimitNumber(plan.allowances?.maxOpenPosShifts)}
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-slate-500 dark:text-slate-400">Vehicles</dt>
                  <dd className="font-mono font-medium tabular-nums text-slate-900 dark:text-slate-100">
                    {formatLimitNumber(plan.allowances?.maxVehicles)}
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-slate-500 dark:text-slate-400">Document storage</dt>
                  <dd className="font-mono font-medium tabular-nums text-slate-900 dark:text-slate-100">
                    {formatLimitNumber(plan.allowances?.maxStorageBytes, 'bytes')}
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-slate-500 dark:text-slate-400">Prime AI tokens / mo</dt>
                  <dd className="font-mono font-medium tabular-nums text-slate-900 dark:text-slate-100">
                    {formatLimitNumber(plan.allowances?.monthlyPrimeAiTokens, 'tokens')}
                  </dd>
                </div>
              </dl>

              <div className="mt-4 space-y-2">
                {canManage && option.allowed && option.kind !== 'current' && (
                  <Button
                    variant={option.kind === 'downgrade' ? 'secondary' : 'primary'}
                    size="sm"
                    className="w-full"
                    onClick={() =>
                      void openActionModal(
                        plan,
                        option,
                        option.kind as PendingPlanAction['mode']
                      )
                    }
                  >
                    {option.label}
                  </Button>
                )}

                {canManage && !option.allowed && plan.isQuoteOnly && onRequestCustomQuote && (
                  <Button
                    variant="primary"
                    size="sm"
                    className="w-full"
                    onClick={() => onRequestCustomQuote(plan.slug)}
                  >
                    Request custom quote
                  </Button>
                )}

                {canManage && !option.allowed && !(plan.isQuoteOnly && onRequestCustomQuote) && (
                  <Button variant="secondary" size="sm" className="w-full" disabled>
                    {option.label}
                  </Button>
                )}

                {canPreviewInTrial && (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="w-full"
                    onClick={() =>
                      void openActionModal(
                        plan,
                        {
                          kind: 'trial_preview',
                          label: 'Preview during trial',
                          allowed: true,
                          requiresPayment: false,
                          effectiveTiming:
                            'Immediate preview; does not reset or extend your trial clock.',
                        },
                        'trial_preview'
                      )
                    }
                  >
                    Preview during trial
                  </Button>
                )}

                {option.reason && (
                  <p className="text-xs leading-snug text-slate-500 dark:text-slate-400">
                    {option.reason}
                  </p>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {/* Feature Comparison Table */}
      {featureKeys.length > 0 && activePlans.length > 0 && (
        <Panel
          title="Feature comparison"
          description="Included module entitlements across published subscription plans."
          bodyClassName="p-0"
        >
          <div className="overflow-x-auto">
            <table className="data-table data-table-compact w-full">
              <thead>
                <tr>
                  <th className="text-left">Entitlement</th>
                  {activePlans.map(plan => (
                    <th key={plan.id} className="text-center">
                      {plan.displayName}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {featureKeys.map(key => (
                  <tr key={key}>
                    <td>
                      <div className="font-medium text-slate-800 dark:text-slate-200">
                        {formatEntitlementLabel(key)}
                      </div>
                      <div className="font-mono text-xs text-slate-500">{key}</div>
                    </td>
                    {activePlans.map(plan => {
                      const included = Boolean(plan.features?.[key]);
                      return (
                        <td key={plan.id} className="text-center">
                          {included ? (
                            <span
                              className="inline-flex items-center justify-center text-emerald-700 dark:text-emerald-400"
                              aria-label="Included"
                            >
                              <Check className="h-4 w-4" strokeWidth={2} />
                            </span>
                          ) : (
                            <span
                              className="inline-flex items-center justify-center text-slate-300 dark:text-slate-600"
                              aria-label="Not included"
                            >
                              <Minus className="h-4 w-4" />
                            </span>
                          )}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
      )}

      {/* Plan Transition Confirmation Modal */}
      <ModalShell
        open={Boolean(pendingAction)}
        onClose={() => {
          if (!submitting) setPendingAction(null);
        }}
        titleId={modalTitleId}
        size="md"
        overlayZIndex={70}
      >
        {pendingAction && (
          <>
            <ModalHeader
              titleId={modalTitleId}
              title={`Confirm: ${pendingAction.option.label}`}
              subtitle={`${pendingAction.plan.displayName} (${pendingAction.cycle})`}
              onClose={() => {
                if (!submitting) setPendingAction(null);
              }}
            />
            <form onSubmit={handleConfirmAction} className="flex flex-col">
              <ModalBody>
                <InlineAlert tone={pendingAction.option.requiresPayment ? 'info' : 'warning'}>
                  <div className="space-y-1 text-caption">
                    <div className="font-semibold">Effective timing</div>
                    <p>{pendingAction.option.effectiveTiming}</p>
                    {pendingAction.option.requiresPayment && (
                      <p className="font-medium">
                        No paid entitlements activate until your payment is submitted and independently verified.
                      </p>
                    )}
                    {pendingAction.mode === 'trial_preview' && (
                      <p className="font-medium">
                        Switching preview tier never resets or extends your trial end date ({formatShortDate(current.trialEndsAt)}).
                      </p>
                    )}
                  </div>
                </InlineAlert>

                {pendingAction.mode === 'upgrade_proration' && (
                  <div className="rounded-lg border border-slate-200 p-4 text-xs dark:border-white/10">
                    {quoteLoading ? (
                      <div className="text-slate-500">Calculating prorated quote from server…</div>
                    ) : quoteError ? (
                      <InlineAlert tone={quoteError.includes('PREPAID_RENEWAL_UPGRADE_REQUIRES_REVIEW') ? 'warning' : 'error'}>
                        <div>{quoteError}</div>
                        {quoteError.includes('PREPAID_RENEWAL_UPGRADE_REQUIRES_REVIEW') && (
                          <div className="mt-1 text-xs">
                            Your prepaid renewal period is fully protected and has not been shortened. Contact Platform Administration to review an upgrade across stacked prepaid periods.
                          </div>
                        )}
                      </InlineAlert>
                    ) : quote ? (
                      quote.upgradeMode === 'prepaid_stacked' && quote.periods && quote.periods.length > 0 ? (
                        <div className="space-y-3">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-semibold text-slate-900 dark:text-white">
                              Prepaid period breakdown ({quote.periods.length} periods)
                            </span>
                            {quote.basePeriodEnd && (
                              <span className="text-[11px] text-slate-500">
                                Paid-through preserved: {formatShortDate(quote.basePeriodEnd)}
                              </span>
                            )}
                          </div>
                          <p className="text-[11px] text-slate-500">
                            Each period is priced at today&apos;s rate ({formatMoneyStrict(quote.targetUnitPrice || quote.targetCharge, quote.currency)}) minus what was actually paid for that period.
                          </p>
                          <div className="overflow-x-auto rounded border border-slate-200 dark:border-white/10">
                            <table className="w-full text-left text-[11px]">
                              <thead className="bg-slate-50 text-slate-500 dark:bg-white/5 dark:text-slate-400">
                                <tr>
                                  <th className="px-2.5 py-1.5 font-medium">Period</th>
                                  <th className="px-2.5 py-1.5 text-right font-medium">Target</th>
                                  <th className="px-2.5 py-1.5 text-right font-medium">Paid credit</th>
                                  <th className="px-2.5 py-1.5 text-right font-medium">Due</th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-slate-200 dark:divide-white/10">
                                {quote.periods.map(p => (
                                  <tr key={`${p.index}-${p.invoiceId}`}>
                                    <td className="px-2.5 py-2 align-top">
                                      <div className="font-medium text-slate-900 dark:text-white">
                                        {p.kind === 'current'
                                          ? `Period ${p.index} · Current (${p.remainingDays}/${p.totalDays}d)`
                                          : `Period ${p.index} · Prepaid`}
                                      </div>
                                      <div className="text-[10px] text-slate-500">
                                        {formatShortDate(p.periodStart)} – {formatShortDate(p.periodEnd)} · {p.invoiceNumber}
                                      </div>
                                    </td>
                                    <td className="px-2.5 py-2 text-right font-mono tabular-nums align-top">
                                      {formatMoneyStrict(p.targetChargeAmount, quote.currency)}
                                    </td>
                                    <td className="px-2.5 py-2 text-right font-mono tabular-nums text-emerald-700 align-top dark:text-emerald-400">
                                      -{formatMoneyStrict(p.paidCreditAmount, quote.currency)}
                                    </td>
                                    <td className="px-2.5 py-2 text-right font-mono tabular-nums font-medium align-top">
                                      {formatMoneyStrict(p.amountDue, quote.currency)}
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                          {quote.scheduledNextPrice && (
                            <InlineAlert tone="info">
                              <div className="text-[11px]">{quote.scheduledNextPrice.note}</div>
                            </InlineAlert>
                          )}
                          <dl className="space-y-1.5 border-t border-slate-200 pt-2 dark:border-white/10">
                            <div className="flex justify-between">
                              <dt className="text-slate-500">Total target charges</dt>
                              <dd className="font-mono tabular-nums">
                                {formatMoneyStrict(quote.targetCharge, quote.currency)}
                              </dd>
                            </div>
                            <div className="flex justify-between">
                              <dt className="text-slate-500">Total actual paid credit</dt>
                              <dd className="font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
                                -{formatMoneyStrict(quote.unusedCredit, quote.currency)}
                              </dd>
                            </div>
                            <div className="flex justify-between border-t border-slate-200 pt-1.5 font-semibold dark:border-white/10">
                              <dt>Estimated amount due</dt>
                              <dd className="font-mono tabular-nums">
                                {formatMoneyStrict(quote.amountDue, quote.currency)}
                              </dd>
                            </div>
                          </dl>
                        </div>
                      ) : (
                        <dl className="space-y-1.5">
                          <div className="flex justify-between">
                            <dt className="text-slate-500">Remaining period</dt>
                            <dd className="font-mono tabular-nums">
                              {quote.remainingDays} / {quote.totalDays} days
                            </dd>
                          </div>
                          <div className="flex justify-between">
                            <dt className="text-slate-500">Target period charge</dt>
                            <dd className="font-mono tabular-nums">
                              {formatMoneyStrict(quote.targetCharge, quote.currency)}
                            </dd>
                          </div>
                          <div className="flex justify-between">
                            <dt className="text-slate-500">Unused credit</dt>
                            <dd className="font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
                              -{formatMoneyStrict(quote.unusedCredit, quote.currency)}
                            </dd>
                          </div>
                          <div className="flex justify-between border-t border-slate-200 pt-1.5 font-semibold dark:border-white/10">
                            <dt>Estimated amount due</dt>
                            <dd className="font-mono tabular-nums">
                              {formatMoneyStrict(quote.amountDue, quote.currency)}
                            </dd>
                          </div>
                        </dl>
                      )
                    ) : null}
                  </div>
                )}

                {(pendingAction.mode === 'new' || pendingAction.mode === 'renewal') && (
                  <div className="flex justify-between rounded-lg border border-slate-200 px-3.5 py-2.5 text-xs font-semibold dark:border-white/10">
                    <span>Invoice amount ({pendingAction.cycle})</span>
                    <span className="font-mono tabular-nums">
                      {formatMoneyStrict(
                        pendingAction.cycle === 'annual'
                          ? pendingAction.plan.annualPrice
                          : pendingAction.plan.monthlyPrice,
                        pendingAction.plan.currency
                      )}
                    </span>
                  </div>
                )}

                {actionError && <InlineAlert tone="error">{actionError}</InlineAlert>}

                <label
                  htmlFor={confirmCheckId}
                  className="flex items-start gap-2 rounded-lg border border-slate-200 bg-slate-50/70 p-3 text-caption text-slate-800 dark:border-white/10 dark:bg-white/[0.03] dark:text-slate-200"
                >
                  <input
                    id={confirmCheckId}
                    type="checkbox"
                    checked={confirmed}
                    onChange={e => setConfirmed(e.target.checked)}
                    className="mt-0.5 h-4 w-4 rounded border-slate-300 text-brand-600"
                  />
                  <span>
                    I understand when this change takes effect and confirm I want to proceed.
                  </span>
                </label>
              </ModalBody>
              <ModalFooter
                onCancel={() => {
                  if (!submitting) setPendingAction(null);
                }}
                submitLabel={
                  pendingAction.option.requiresPayment
                    ? 'Create invoice'
                    : pendingAction.option.label
                }
                busy={submitting}
                disabled={submitting || !confirmed || quoteLoading || Boolean(quoteError)}
              />
            </form>
          </>
        )}
      </ModalShell>
    </div>
  );
};
