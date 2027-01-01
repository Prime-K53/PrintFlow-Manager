import React, { useId, useMemo, useRef, useState } from 'react';
import {
  Award,
  Check,
  CheckCircle2,
  Clock,
  Cpu,
  FileText,
  Gem,
  HardDrive,
  Infinity as InfinityIcon,
  Info,
  Minus,
  Printer,
  Shield,
  Store,
  Truck,
  Users,
  Warehouse,
} from 'lucide-react';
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

type PlanTierVariant = 'silver' | 'gold' | 'diamond';

interface PlanTierTheme {
  variant: PlanTierVariant;
  tierLabel: string;
  Icon: React.ComponentType<{ className?: string; strokeWidth?: number }>;
  cardClass: string;
  topAccentClass: string;
  topWashClass: string;
  iconBoxClass: string;
  tierLabelClass: string;
  accentTextClass: string;
  tableHeaderClass: string;
  recommended: boolean;
}

const PLAN_TIER_THEMES: Record<PlanTierVariant, PlanTierTheme> = {
  silver: {
    variant: 'silver',
    tierLabel: 'Essential',
    Icon: Shield,
    cardClass:
      'border-slate-200 bg-white shadow-[0_1px_2px_rgba(16,40,37,0.05)] hover:border-slate-300 hover:shadow-[0_6px_18px_-12px_rgba(16,40,37,0.18)] dark:border-white/10 dark:bg-slate-900 dark:hover:border-slate-500/40',
    topAccentClass:
      'bg-gradient-to-r from-slate-300 via-slate-400 to-slate-300 dark:from-slate-600 dark:via-slate-400 dark:to-slate-600',
    topWashClass:
      'from-slate-100/70 via-transparent to-transparent dark:from-slate-400/[0.06]',
    iconBoxClass:
      'bg-slate-100 text-slate-600 ring-1 ring-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:ring-white/10',
    tierLabelClass: 'text-slate-500 dark:text-slate-400',
    accentTextClass: 'text-slate-700 dark:text-slate-300',
    tableHeaderClass: 'bg-slate-50/70 dark:bg-white/[0.03]',
    recommended: false,
  },
  gold: {
    variant: 'gold',
    tierLabel: 'Professional',
    Icon: Award,
    cardClass:
      'border-amber-300/90 bg-white shadow-[0_10px_28px_-14px_rgba(217,154,63,0.42),0_2px_6px_-2px_rgba(16,40,37,0.06)] ring-1 ring-amber-200/70 hover:border-amber-400 hover:shadow-[0_14px_34px_-14px_rgba(217,154,63,0.5)] dark:border-amber-400/40 dark:bg-slate-900 dark:ring-amber-400/20 dark:shadow-[0_12px_32px_-16px_rgba(240,179,92,0.28)] dark:hover:border-amber-400/60',
    topAccentClass:
      'bg-gradient-to-r from-amber-300 via-[#d99a3f] to-amber-300 dark:from-amber-500/80 dark:via-[#f0b35c] dark:to-amber-500/80',
    topWashClass:
      'from-amber-50/85 via-amber-50/20 to-transparent dark:from-amber-400/[0.09] dark:via-amber-400/[0.02]',
    iconBoxClass:
      'bg-amber-50 text-[#a16207] ring-1 ring-amber-200/90 dark:bg-amber-500/15 dark:text-amber-300 dark:ring-amber-400/30',
    tierLabelClass: 'text-[#a16207] dark:text-amber-300',
    accentTextClass: 'text-[#a16207] dark:text-amber-300',
    tableHeaderClass: 'bg-amber-50/60 dark:bg-amber-400/[0.06]',
    recommended: true,
  },
  diamond: {
    variant: 'diamond',
    tierLabel: 'Enterprise',
    Icon: Gem,
    cardClass:
      'border-violet-200/90 bg-white shadow-[0_6px_20px_-14px_rgba(109,40,217,0.28),0_1px_2px_rgba(16,40,37,0.05)] hover:border-violet-300 hover:shadow-[0_12px_28px_-14px_rgba(109,40,217,0.34)] dark:border-violet-400/30 dark:bg-slate-900 dark:shadow-[0_10px_28px_-16px_rgba(139,92,246,0.24)] dark:hover:border-violet-400/50',
    topAccentClass:
      'bg-gradient-to-r from-violet-300 via-violet-500 to-purple-400 dark:from-violet-500/80 dark:via-violet-400 dark:to-purple-400/80',
    topWashClass:
      'from-violet-50/75 via-transparent to-transparent dark:from-violet-500/[0.09]',
    iconBoxClass:
      'bg-violet-50 text-violet-700 ring-1 ring-violet-200/90 dark:bg-violet-500/15 dark:text-violet-300 dark:ring-violet-400/30',
    tierLabelClass: 'text-violet-700 dark:text-violet-300',
    accentTextClass: 'text-violet-700 dark:text-violet-300',
    tableHeaderClass: 'bg-violet-50/60 dark:bg-violet-400/[0.06]',
    recommended: false,
  },
};

function resolvePlanTierVariant(plan: TenantPublicPlan): PlanTierVariant {
  const haystack = `${plan.slug} ${plan.name} ${plan.displayName}`.toLowerCase();
  if (plan.isQuoteOnly || haystack.includes('diamond') || haystack.includes('enterprise')) {
    return 'diamond';
  }
  if (
    haystack.includes('gold') ||
    haystack.includes('professional') ||
    haystack.includes('growth')
  ) {
    return 'gold';
  }
  return 'silver';
}

function splitPlanHeading(
  displayName: string,
  fallbackTierLabel: string
): { title: string; tierLabel: string } {
  const parts = displayName.split(/\s+[—–-]\s+/);
  if (parts.length >= 2 && parts[0].trim() && parts[1].trim()) {
    return {
      title: parts[0].trim(),
      tierLabel: parts.slice(1).join(' — ').trim(),
    };
  }
  return {
    title: displayName,
    tierLabel: fallbackTierLabel,
  };
}

interface LimitRowDef {
  key: string;
  label: string;
  Icon: React.ComponentType<{ className?: string; strokeWidth?: number }>;
  raw: number | null | undefined;
  format: 'count' | 'bytes' | 'tokens';
}

function getLimitRows(plan: TenantPublicPlan): LimitRowDef[] {
  return [
    {
      key: 'seats',
      label: 'Active seats',
      Icon: Users,
      raw:
        plan.allowances && 'maxUsers' in plan.allowances
          ? plan.allowances.maxUsers
          : plan.maxUsers,
      format: 'count',
    },
    {
      key: 'warehouses',
      label: 'Warehouses',
      Icon: Warehouse,
      raw: plan.allowances?.maxWarehouses,
      format: 'count',
    },
    {
      key: 'presses',
      label: 'Printing presses',
      Icon: Printer,
      raw: plan.allowances?.maxPresses,
      format: 'count',
    },
    {
      key: 'pos',
      label: 'Open POS shifts',
      Icon: Store,
      raw: plan.allowances?.maxOpenPosShifts,
      format: 'count',
    },
    {
      key: 'vehicles',
      label: 'Vehicles',
      Icon: Truck,
      raw: plan.allowances?.maxVehicles,
      format: 'count',
    },
    {
      key: 'storage',
      label: 'Document storage',
      Icon: HardDrive,
      raw: plan.allowances?.maxStorageBytes,
      format: 'bytes',
    },
    {
      key: 'tokens',
      label: 'Monthly AI tokens',
      Icon: Cpu,
      raw: plan.allowances?.monthlyPrimeAiTokens,
      format: 'tokens',
    },
  ];
}

function isTestDemoExemptionReason(reason: string | undefined): boolean {
  return Boolean(reason && /test\s*\/\s*demo/i.test(reason) && /exempt/i.test(reason));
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

  const showSharedTestDemoNotice = useMemo(() => {
    if (current.isTestDemo) return true;
    return activePlans.some(plan => {
      const option = resolvePlanOption({
        current,
        currentPlan,
        targetPlan: plan,
        targetCycle: effectiveCycle,
      });
      return isTestDemoExemptionReason(option.reason);
    });
  }, [activePlans, current, currentPlan, effectiveCycle]);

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
    <div className="space-y-6">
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

      {/* Header & Billing Cycle Toggle */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div className="max-w-2xl">
          <h3 className="text-lg font-semibold tracking-tight text-slate-900 dark:text-slate-100">
            Subscription plans
          </h3>
          <p className="mt-1 text-sm leading-relaxed text-slate-600 dark:text-slate-400">
            Compare limits and choose the tier built for your print operation. Paid access activates only after payment is submitted and independently verified.
          </p>
        </div>

        <div
          role="group"
          aria-label="Billing cycle selector"
          className="inline-flex w-fit shrink-0 items-center rounded-xl border border-slate-200 bg-slate-100/90 p-1 dark:border-white/10 dark:bg-white/[0.04]"
        >
          <button
            type="button"
            aria-pressed={effectiveCycle === 'monthly'}
            onClick={() => setCycle('monthly')}
            className={`min-h-[36px] whitespace-nowrap rounded-lg px-4 py-1.5 text-sm font-medium transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500/40 ${
              effectiveCycle === 'monthly'
                ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-800 dark:text-white'
                : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white'
            }`}
          >
            Monthly
          </button>
          <button
            type="button"
            aria-pressed={effectiveCycle === 'annual'}
            disabled={annualSwitchDisabled}
            title={annualSwitchDisabled ? MONTHLY_TO_ANNUAL_DISABLED_REASON : undefined}
            onClick={() => {
              if (!annualSwitchDisabled) setCycle('annual');
            }}
            className={`min-h-[36px] whitespace-nowrap rounded-lg px-4 py-1.5 text-sm font-medium transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500/40 ${
              annualSwitchDisabled
                ? 'cursor-not-allowed text-slate-400 dark:text-slate-600'
                : effectiveCycle === 'annual'
                  ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-800 dark:text-white'
                  : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white'
            }`}
          >
            Annual
          </button>
        </div>
      </div>

      {/* Pricing Cards: 1 col mobile, 2 col tablet, 3 equal-width col desktop */}
      <div className="grid grid-cols-1 items-stretch gap-5 md:grid-cols-2 lg:grid-cols-3">
        {activePlans.map((plan, index) => {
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
          const tier = PLAN_TIER_THEMES[resolvePlanTierVariant(plan)];
          const TierIcon = tier.Icon;
          const heading = splitPlanHeading(plan.displayName, tier.tierLabel);
          const limitRows = getLimitRows(plan);
          const isExemptCard = isTestDemoExemptionReason(option.reason);
          const cardReason = isExemptCard ? undefined : option.reason;
          const isOddLastOnTablet =
            activePlans.length === 3 && index === 2;

          return (
            <article
              key={plan.id}
              aria-label={`${plan.displayName} plan`}
              className={`relative flex h-full flex-col overflow-hidden rounded-2xl border transition-[border-color,box-shadow,transform] duration-200 ${
                tier.cardClass
              } ${
                isCurrent
                  ? 'ring-2 ring-brand-500/30 dark:ring-brand-400/35'
                  : ''
              } ${
                isOddLastOnTablet
                  ? 'md:col-span-2 md:mx-auto md:w-[calc(50%-0.625rem)] lg:col-span-1 lg:mx-0 lg:w-auto'
                  : ''
              }`}
            >
              {/* Subtle top accent rail */}
              <div aria-hidden="true" className={`h-[3px] w-full shrink-0 ${tier.topAccentClass}`} />
              {/* Whisper-soft top surface tint */}
              <div
                aria-hidden="true"
                className={`pointer-events-none absolute inset-x-0 top-[3px] h-28 bg-gradient-to-b ${tier.topWashClass}`}
              />

              <div className="relative flex flex-1 flex-col p-6">
                {/* 1. Plan icon, name & 2. Tier label */}
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-start gap-3.5 min-w-0">
                    <div
                      className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl ${tier.iconBoxClass}`}
                      aria-hidden="true"
                    >
                      <TierIcon className="h-5 w-5" strokeWidth={1.75} />
                    </div>
                    <div className="min-w-0">
                      <h4 className="truncate text-lg font-semibold leading-snug tracking-tight text-slate-900 dark:text-slate-50">
                        {heading.title}
                      </h4>
                      <div className={`mt-0.5 flex items-center gap-1.5 text-xs font-semibold ${tier.tierLabelClass}`}>
                        <span>{heading.tierLabel}</span>
                        {tier.recommended && !isCurrent && (
                          <>
                            <span aria-hidden="true" className="text-slate-300 dark:text-slate-600">·</span>
                            <span className="font-medium text-slate-600 dark:text-slate-300">
                              Recommended
                            </span>
                          </>
                        )}
                      </div>
                    </div>
                  </div>

                  {isCurrent && (
                    <StatusBadge tone="success">Current</StatusBadge>
                  )}
                  {!isCurrent && plan.isQuoteOnly && (
                    <span className="shrink-0 whitespace-nowrap text-xs font-medium text-violet-700 dark:text-violet-300">
                      Quote only
                    </span>
                  )}
                </div>

                {/* 3. Short description */}
                <p className="mt-3.5 min-h-[2.5rem] text-sm leading-relaxed text-slate-600 dark:text-slate-400">
                  {plan.description || `${heading.tierLabel} tier for commercial printing operations.`}
                </p>

                {/* 4. Prominent pricing section & 5. Pricing / availability status */}
                <div className="mt-5 border-y border-slate-100 py-5 dark:border-white/[0.07]">
                  {priceInfo.configured ? (
                    <div className="text-xl font-bold tracking-tight tabular-nums text-slate-900 dark:text-slate-50 sm:text-[22px]">
                      {priceInfo.text}
                    </div>
                  ) : priceInfo.quoteOnly ? (
                    <div className="text-2xl font-semibold tracking-tight text-violet-950 dark:text-violet-100">
                      {priceInfo.text}
                    </div>
                  ) : (
                    <div className="text-lg font-semibold tracking-tight text-slate-600 dark:text-slate-300">
                      {priceInfo.text}
                    </div>
                  )}

                  <div className="mt-2 flex items-start gap-1.5 text-xs leading-snug">
                    {priceInfo.configured ? (
                      <>
                        <CheckCircle2
                          className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400"
                          strokeWidth={1.75}
                          aria-hidden="true"
                        />
                        <span className="text-slate-600 dark:text-slate-400">
                          {effectiveCycle === 'annual' ? 'Annual' : 'Monthly'} billing · activates after payment verification
                        </span>
                      </>
                    ) : priceInfo.quoteOnly ? (
                      <>
                        <FileText
                          className="mt-0.5 h-3.5 w-3.5 shrink-0 text-violet-600 dark:text-violet-400"
                          strokeWidth={1.75}
                          aria-hidden="true"
                        />
                        <span className="text-slate-600 dark:text-slate-400">
                          Tailored pricing and terms — submit a quote request for review.
                        </span>
                      </>
                    ) : (
                      <>
                        <Clock
                          className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400"
                          strokeWidth={1.75}
                          aria-hidden="true"
                        />
                        <span className="text-amber-800 dark:text-amber-300">
                          Not a free plan — self-service checkout disabled until pricing is set.
                        </span>
                      </>
                    )}
                  </div>
                </div>

                {/* 6. Structured feature limits */}
                <div className="mt-5 flex-1">
                  <div className="mb-3 text-xs font-semibold text-slate-500 dark:text-slate-400">
                    Included limits
                  </div>
                  <dl className="divide-y divide-slate-100 dark:divide-white/[0.06]">
                    {limitRows.map(row => {
                      const RowIcon = row.Icon;
                      const formatted = formatLimitNumber(row.raw, row.format);
                      const isUnlimited = row.raw === null || row.raw === undefined;
                      const isUnavailable =
                        !isUnlimited &&
                        ((row.format === 'tokens' && (row.raw ?? 0) <= 0) ||
                          (row.format !== 'tokens' && (row.raw ?? 0) === 0));

                      return (
                        <div
                          key={row.key}
                          className="flex items-center justify-between gap-3 py-2.5 text-sm"
                        >
                          <dt className="flex min-w-0 items-center gap-2.5 text-slate-600 dark:text-slate-300">
                            <RowIcon
                              className="h-4 w-4 shrink-0 text-slate-400 dark:text-slate-500"
                              strokeWidth={1.75}
                              aria-hidden="true"
                            />
                            <span className="truncate">{row.label}</span>
                          </dt>
                          <dd
                            className={`flex shrink-0 items-center gap-1.5 text-right font-medium tabular-nums ${
                              isUnlimited
                                ? 'text-brand-700 dark:text-brand-300'
                                : isUnavailable
                                  ? 'text-slate-400 dark:text-slate-500'
                                  : 'text-slate-900 dark:text-slate-100'
                            }`}
                          >
                            {isUnlimited ? (
                              <InfinityIcon
                                className="h-3.5 w-3.5 shrink-0"
                                strokeWidth={2}
                                aria-hidden="true"
                              />
                            ) : isUnavailable ? (
                              <Minus
                                className="h-3.5 w-3.5 shrink-0"
                                strokeWidth={2}
                                aria-hidden="true"
                              />
                            ) : (
                              <Check
                                className={`h-3.5 w-3.5 shrink-0 ${tier.accentTextClass}`}
                                strokeWidth={2.25}
                                aria-hidden="true"
                              />
                            )}
                            <span>{formatted}</span>
                          </dd>
                        </div>
                      );
                    })}
                  </dl>
                </div>

                {/* 7. Action button */}
                <div className="mt-auto space-y-2.5 pt-6">
                  {canManage && option.allowed && option.kind !== 'current' && (
                    <Button
                      variant={option.kind === 'downgrade' ? 'secondary' : 'primary'}
                      size="sm"
                      className={`min-h-[44px] w-full justify-center text-sm font-semibold sm:min-h-[40px] ${
                        tier.recommended && option.kind !== 'downgrade'
                          ? 'shadow-sm'
                          : ''
                      }`}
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
                    <button
                      type="button"
                      className="inline-flex min-h-[44px] w-full items-center justify-center rounded-lg border border-violet-300/90 bg-violet-50 px-3 py-2 text-sm font-semibold text-violet-800 shadow-xs transition-colors duration-150 hover:border-violet-400 hover:bg-violet-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-500/40 dark:border-violet-400/35 dark:bg-violet-500/15 dark:text-violet-200 dark:hover:border-violet-400/50 dark:hover:bg-violet-500/25 sm:min-h-[40px]"
                      onClick={() => onRequestCustomQuote(plan.slug)}
                    >
                      Request custom quote
                    </button>
                  )}

                  {canManage && !option.allowed && !(plan.isQuoteOnly && onRequestCustomQuote) && (
                    <Button
                      variant="secondary"
                      size="sm"
                      className="min-h-[44px] w-full justify-center text-sm font-medium sm:min-h-[40px]"
                      disabled
                    >
                      {isExemptCard ? 'Billing exempt' : option.label}
                    </Button>
                  )}

                  {canPreviewInTrial && (
                    <Button
                      variant="ghost"
                      size="sm"
                      className="min-h-[40px] w-full justify-center text-xs font-medium"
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

                  {cardReason && (
                    <p className="text-xs leading-relaxed text-slate-500 dark:text-slate-400">
                      {cardReason}
                    </p>
                  )}
                </div>
              </div>
            </article>
          );
        })}
      </div>

      {/* Shared notices rendered once below the cards */}
      {showSharedTestDemoNotice && (
        <div
          role="note"
          className="flex items-start gap-3 rounded-xl border border-brand-200/80 bg-brand-50/70 px-4 py-3 text-sm text-brand-900 dark:border-brand-400/25 dark:bg-brand-500/10 dark:text-brand-100"
        >
          <Info
            className="mt-0.5 h-4 w-4 shrink-0 text-brand-700 dark:text-brand-300"
            strokeWidth={1.75}
            aria-hidden="true"
          />
          <p className="leading-relaxed">
            <strong className="font-semibold">Test / Demo billing exemption.</strong>{' '}
            This workspace is classified as Test / Demo and is exempt from commercial billing. Self-service plan checkout and renewal charges are disabled while full evaluation access remains available.
          </p>
        </div>
      )}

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
                  {activePlans.map(plan => {
                    const tier = PLAN_TIER_THEMES[resolvePlanTierVariant(plan)];
                    return (
                      <th
                        key={plan.id}
                        className={`text-center ${tier.tableHeaderClass}`}
                      >
                        <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                          {plan.displayName}
                        </div>
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody>
                {featureKeys.map(key => (
                  <tr key={key}>
                    <td>
                      <div className="font-medium text-slate-800 dark:text-slate-200">
                        {formatEntitlementLabel(key)}
                      </div>
                      <div className="text-xs text-slate-500 dark:text-slate-400">{key}</div>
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
                              <Check className="h-4 w-4" strokeWidth={2.25} />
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
                                    <td className="px-2.5 py-2 text-right tabular-nums align-top">
                                      {formatMoneyStrict(p.targetChargeAmount, quote.currency)}
                                    </td>
                                    <td className="px-2.5 py-2 text-right tabular-nums text-emerald-700 align-top dark:text-emerald-400">
                                      -{formatMoneyStrict(p.paidCreditAmount, quote.currency)}
                                    </td>
                                    <td className="px-2.5 py-2 text-right tabular-nums font-medium align-top">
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
                              <dd className="tabular-nums">
                                {formatMoneyStrict(quote.targetCharge, quote.currency)}
                              </dd>
                            </div>
                            <div className="flex justify-between">
                              <dt className="text-slate-500">Total actual paid credit</dt>
                              <dd className="tabular-nums text-emerald-700 dark:text-emerald-400">
                                -{formatMoneyStrict(quote.unusedCredit, quote.currency)}
                              </dd>
                            </div>
                            <div className="flex justify-between border-t border-slate-200 pt-1.5 font-semibold dark:border-white/10">
                              <dt>Estimated amount due</dt>
                              <dd className="tabular-nums">
                                {formatMoneyStrict(quote.amountDue, quote.currency)}
                              </dd>
                            </div>
                          </dl>
                        </div>
                      ) : (
                        <dl className="space-y-1.5">
                          <div className="flex justify-between">
                            <dt className="text-slate-500">Remaining period</dt>
                            <dd className="tabular-nums">
                              {quote.remainingDays} / {quote.totalDays} days
                            </dd>
                          </div>
                          <div className="flex justify-between">
                            <dt className="text-slate-500">Target period charge</dt>
                            <dd className="tabular-nums">
                              {formatMoneyStrict(quote.targetCharge, quote.currency)}
                            </dd>
                          </div>
                          <div className="flex justify-between">
                            <dt className="text-slate-500">Unused credit</dt>
                            <dd className="tabular-nums text-emerald-700 dark:text-emerald-400">
                              -{formatMoneyStrict(quote.unusedCredit, quote.currency)}
                            </dd>
                          </div>
                          <div className="flex justify-between border-t border-slate-200 pt-1.5 font-semibold dark:border-white/10">
                            <dt>Estimated amount due</dt>
                            <dd className="tabular-nums">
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
                    <span className="tabular-nums">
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
