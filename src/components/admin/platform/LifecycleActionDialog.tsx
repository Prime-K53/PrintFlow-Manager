import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { AlertTriangle, ShieldAlert } from 'lucide-react';
import {
  generateIdempotencyKey,
  platformSubscriptionsApi,
  type BillingCycle,
  type CompanySubscriptionRecord,
  type PlanAllowances,
  type PlatformPlan,
} from '../../../services/platformSubscriptionsApi';
import {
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
import {
  ALLOWANCE_FIELD_META,
  extractApiErrorInfo,
  hasRemainingPeriod,
  LIFECYCLE_ACTION_META,
  type LifecycleAction,
} from './subscriptionUiHelpers';

interface LifecycleActionDialogProps {
  open: boolean;
  action: LifecycleAction | null;
  companyId: number;
  companyName: string;
  subscription: CompanySubscriptionRecord | null;
  plans: PlatformPlan[];
  onClose: () => void;
  onSuccess: (updated: CompanySubscriptionRecord, action: LifecycleAction, idempotentReplay?: boolean) => void;
}

export const LifecycleActionDialog: React.FC<LifecycleActionDialogProps> = ({
  open,
  action,
  companyId,
  companyName,
  subscription,
  plans,
  onClose,
  onSuccess,
}) => {
  const titleId = useId();
  const confirmCheckId = useId();
  const quoteCheckId = useId();
  const immediateCheckId = useId();
  const clearOverrideCheckId = useId();

  const [planSlug, setPlanSlug] = useState('');
  const [billingCycle, setBillingCycle] = useState<BillingCycle | ''>('');
  const [allowQuoteOnly, setAllowQuoteOnly] = useState(false);
  const [immediate, setImmediate] = useState(false);
  const [clearOverride, setClearOverride] = useState(false);
  const [extraSeats, setExtraSeats] = useState('');
  const [overrideExpiresAt, setOverrideExpiresAt] = useState('');
  const [extendTrialDays, setExtendTrialDays] = useState('');
  const [customAllowanceDraft, setCustomAllowanceDraft] = useState<Record<string, string>>({});
  const [reason, setReason] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [idempotencyKey, setIdempotencyKey] = useState('');

  const inFlightRef = useRef(false);

  const activePlans = useMemo(() => plans.filter(p => p.isActive), [plans]);
  const selectedPlan = useMemo(
    () => activePlans.find(p => p.slug === planSlug) ?? plans.find(p => p.slug === planSlug) ?? null,
    [activePlans, plans, planSlug]
  );

  const needsCycleOnReactivate =
    action === 'reactivate' && !hasRemainingPeriod(subscription);

  useEffect(() => {
    if (!open || !action) return;
    setIdempotencyKey(generateIdempotencyKey(action, companyId));
    setError(null);
    setReason('');
    setConfirmed(false);
    setAllowQuoteOnly(false);
    setImmediate(false);
    setClearOverride(false);
    setSubmitting(false);
    inFlightRef.current = false;

    const defaultPlanSlug =
      subscription?.planSlug && activePlans.some(p => p.slug === subscription.planSlug)
        ? subscription.planSlug
        : activePlans[0]?.slug ?? '';
    setPlanSlug(defaultPlanSlug);
    setBillingCycle(
      action === 'activate'
        ? 'monthly'
        : action === 'reactivate' && !hasRemainingPeriod(subscription)
          ? 'monthly'
          : action === 'renew' || action === 'assign_plan'
            ? subscription?.billingCycle || 'monthly'
            : ''
    );
    setExtraSeats(subscription?.extraSeats ? String(subscription.extraSeats) : '0');
    setOverrideExpiresAt(
      subscription?.adminOverrideExpiresAt
        ? subscription.adminOverrideExpiresAt.slice(0, 16)
        : ''
    );
    setExtendTrialDays('');
    const nextAllow: Record<string, string> = {};
    if (subscription?.customAllowances) {
      for (const meta of ALLOWANCE_FIELD_META) {
        const val = subscription.customAllowances[meta.key];
        if (typeof val === 'number') nextAllow[meta.key] = String(val);
      }
    }
    setCustomAllowanceDraft(nextAllow);
  }, [open, action, companyId, subscription, activePlans]);

  if (!open || !action) return null;

  const meta = LIFECYCLE_ACTION_META[action];
  const requiresPlanSelect = action === 'activate' || action === 'assign_plan';
  const optionalPlanSelect = action === 'renew' || action === 'reactivate';
  const isQuoteOnlySelected = Boolean(selectedPlan?.isQuoteOnly);
  const canExtendTrial = Boolean(
    subscription &&
      subscription.status !== 'suspended' &&
      subscription.status !== 'cancelled' &&
      (subscription.status === 'trial' || subscription.trialEndsAt)
  );

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (inFlightRef.current || submitting) return;

    const trimmedReason = reason.trim();
    if (trimmedReason.length < 3) {
      setError('An administrative reason of at least 3 characters is required.');
      return;
    }
    if (!confirmed) {
      setError('Please confirm that you understand the consequences of this action.');
      return;
    }
    if (requiresPlanSelect && !planSlug) {
      setError('Select an active subscription plan to continue.');
      return;
    }
    if ((action === 'activate' || needsCycleOnReactivate) && !billingCycle) {
      setError('Select a billing cycle to grant a new period.');
      return;
    }
    if (
      (requiresPlanSelect || optionalPlanSelect) &&
      isQuoteOnlySelected &&
      !allowQuoteOnly
    ) {
      setError('Explicitly authorize assigning this quote-only plan before proceeding.');
      return;
    }

    let customAllowancesPayload: PlanAllowances | undefined;
    let parsedExtraSeats: number | undefined;
    let parsedExtendDays: number | undefined;
    let parsedExpiryIso: string | null | undefined;

    if (action === 'override' && !clearOverride) {
      if (extraSeats.trim() !== '') {
        const n = Number(extraSeats);
        if (!Number.isInteger(n) || n < 0 || n > 10000) {
          setError('Extra seats must be a whole number between 0 and 10,000.');
          return;
        }
        parsedExtraSeats = n;
      }
      if (extendTrialDays.trim() !== '') {
        const d = Number(extendTrialDays);
        if (!Number.isInteger(d) || d < 1 || d > 365) {
          setError('Trial extension must be between 1 and 365 days.');
          return;
        }
        parsedExtendDays = d;
      }
      if (overrideExpiresAt.trim() !== '') {
        const parsed = new Date(overrideExpiresAt);
        if (Number.isNaN(parsed.getTime()) || parsed.getTime() <= Date.now()) {
          setError('Override expiry must be a valid future date and time.');
          return;
        }
        parsedExpiryIso = parsed.toISOString();
      } else {
        parsedExpiryIso = null;
      }

      const custom: PlanAllowances = {};
      for (const field of ALLOWANCE_FIELD_META) {
        const raw = (customAllowanceDraft[field.key] ?? '').trim();
        if (raw === '') continue;
        const num = Number(raw);
        if (!Number.isInteger(num) || num < 0) {
          setError(`${field.label} override must be a non-negative integer.`);
          return;
        }
        custom[field.key] = num;
      }
      customAllowancesPayload = custom;
    }

    inFlightRef.current = true;
    setSubmitting(true);
    setError(null);

    try {
      let result: { subscription: CompanySubscriptionRecord; idempotentReplay?: boolean };
      switch (action) {
        case 'activate':
          result = await platformSubscriptionsApi.activateSubscription(
            companyId,
            {
              planSlug,
              billingCycle: billingCycle as BillingCycle,
              allowQuoteOnly,
              reason: trimmedReason,
            },
            idempotencyKey
          );
          break;
        case 'renew':
          result = await platformSubscriptionsApi.renewSubscription(
            companyId,
            {
              ...(planSlug ? { planSlug } : {}),
              ...(billingCycle ? { billingCycle: billingCycle as BillingCycle } : {}),
              allowQuoteOnly,
              reason: trimmedReason,
            },
            idempotencyKey
          );
          break;
        case 'suspend':
          result = await platformSubscriptionsApi.suspendSubscription(
            companyId,
            { reason: trimmedReason },
            idempotencyKey
          );
          break;
        case 'reactivate':
          result = await platformSubscriptionsApi.reactivateSubscription(
            companyId,
            {
              ...(planSlug ? { planSlug } : {}),
              ...(billingCycle ? { billingCycle: billingCycle as BillingCycle } : {}),
              allowQuoteOnly,
              reason: trimmedReason,
            },
            idempotencyKey
          );
          break;
        case 'cancel':
          result = await platformSubscriptionsApi.cancelSubscription(
            companyId,
            { immediate, reason: trimmedReason },
            idempotencyKey
          );
          break;
        case 'assign_plan':
          result = await platformSubscriptionsApi.assignPlan(
            companyId,
            {
              planSlug,
              ...(billingCycle ? { billingCycle: billingCycle as BillingCycle } : {}),
              allowQuoteOnly,
              reason: trimmedReason,
            },
            idempotencyKey
          );
          break;
        case 'override':
          result = await platformSubscriptionsApi.applyOverride(
            companyId,
            clearOverride
              ? { clearOverride: true, reason: trimmedReason }
              : {
                  extraSeats: parsedExtraSeats,
                  customAllowances: customAllowancesPayload,
                  overrideExpiresAt: parsedExpiryIso,
                  ...(parsedExtendDays !== undefined ? { extendTrialDays: parsedExtendDays } : {}),
                  reason: trimmedReason,
                },
            idempotencyKey
          );
          break;
      }

      onSuccess(result.subscription, action, result.idempotentReplay);
    } catch (err) {
      const info = extractApiErrorInfo(err);
      setError(info.code ? `${info.message} (${info.code})` : info.message);
    } finally {
      inFlightRef.current = false;
      setSubmitting(false);
    }
  };

  return (
    <ModalShell
      open={open}
      onClose={() => {
        if (!submitting) onClose();
      }}
      titleId={titleId}
      size={action === 'override' ? '2xl' : 'lg'}
      overlayZIndex={70}
    >
      <ModalHeader
        titleId={titleId}
        title={meta.title}
        subtitle={`${companyName} (Tenant #${companyId})`}
        tone={meta.destructive ? 'rose' : action === 'override' ? 'amber' : 'brand'}
        icon={
          meta.destructive ? (
            <AlertTriangle className="h-4 w-4" strokeWidth={1.75} />
          ) : (
            <ShieldAlert className="h-4 w-4" strokeWidth={1.75} />
          )
        }
        onClose={() => {
          if (!submitting) onClose();
        }}
      />
      <form id="platform-lifecycle-action-form" onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col">
        <ModalBody>
          <InlineAlert tone={meta.destructive ? 'error' : action === 'override' ? 'warning' : 'info'}>
            <div className="space-y-1 text-caption">
              <div className="font-semibold">Consequences</div>
              <p>{meta.consequence}</p>
              {action === 'override' && (
                <p className="font-medium">
                  Administrative overrides are never treated as paid subscriptions and are audited separately.
                </p>
              )}
              {needsCycleOnReactivate && (
                <p className="font-medium">
                  This subscription has no remaining active period. Select a billing cycle below to grant a new period.
                </p>
              )}
            </div>
          </InlineAlert>

          {error && <InlineAlert tone="error">{error}</InlineAlert>}

          {(requiresPlanSelect || optionalPlanSelect) && (
            <div className="grid gap-4 sm:grid-cols-2">
              <FormField label={requiresPlanSelect ? 'Target plan' : 'Plan (optional change)'} required={requiresPlanSelect}>
                <Select
                  value={planSlug}
                  onChange={e => {
                    setPlanSlug(e.target.value);
                    setAllowQuoteOnly(false);
                  }}
                >
                  {optionalPlanSelect && <option value="">Keep current plan</option>}
                  {activePlans.map(p => (
                    <option key={p.id} value={p.slug}>
                      {p.displayName} ({p.slug}){p.isQuoteOnly ? ' — Quote only' : ''}
                    </option>
                  ))}
                </Select>
              </FormField>

              <FormField
                label={action === 'activate' || needsCycleOnReactivate ? 'Billing cycle' : 'Billing cycle (optional)'}
                required={action === 'activate' || needsCycleOnReactivate}
              >
                <Select
                  value={billingCycle}
                  onChange={e => setBillingCycle(e.target.value as BillingCycle | '')}
                >
                  {!(action === 'activate' || needsCycleOnReactivate) && (
                    <option value="">Keep current cycle</option>
                  )}
                  <option value="monthly">Monthly</option>
                  <option value="annual">Annual</option>
                  <option value="custom">Custom</option>
                </Select>
              </FormField>
            </div>
          )}

          {(requiresPlanSelect || optionalPlanSelect) && isQuoteOnlySelected && (
            <label
              htmlFor={quoteCheckId}
              className="flex items-start gap-2.5 rounded-lg border border-amber-200 bg-amber-50/70 p-3 text-caption text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200"
            >
              <input
                id={quoteCheckId}
                type="checkbox"
                checked={allowQuoteOnly}
                onChange={e => setAllowQuoteOnly(e.target.checked)}
                className="mt-0.5 h-4 w-4 rounded border-amber-400 text-amber-600 focus:ring-amber-500"
              />
              <span>
                Authorize assigning quote-only plan <strong>{selectedPlan?.displayName}</strong> under an approved platform exception.
              </span>
            </label>
          )}

          {action === 'cancel' && (
            <label
              htmlFor={immediateCheckId}
              className="flex items-start gap-2.5 rounded-lg border border-rose-200 bg-rose-50/60 p-3 text-caption text-rose-900 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-200"
            >
              <input
                id={immediateCheckId}
                type="checkbox"
                checked={immediate}
                onChange={e => setImmediate(e.target.checked)}
                className="mt-0.5 h-4 w-4 rounded border-rose-400 text-rose-600 focus:ring-rose-500"
              />
              <span>
                <strong>Cancel immediately</strong> — switch tenant to read-only Cancelled right now instead of waiting until period end.
              </span>
            </label>
          )}

          {action === 'override' && (
            <div className="space-y-4">
              <label
                htmlFor={clearOverrideCheckId}
                className="flex items-center gap-2.5 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5 text-caption font-medium text-slate-800 dark:border-white/10 dark:bg-white/[0.03] dark:text-slate-200"
              >
                <input
                  id={clearOverrideCheckId}
                  type="checkbox"
                  checked={clearOverride}
                  onChange={e => setClearOverride(e.target.checked)}
                  className="h-4 w-4 rounded border-slate-300 text-brand-600 focus:ring-brand-500"
                />
                <span>Clear all active overrides and restore base plan limits</span>
              </label>

              {!clearOverride && (
                <>
                  <div className="grid gap-4 sm:grid-cols-3">
                    <FormField label="Extra seats" hint="Added on top of base seats (0–10,000)">
                      <Input
                        type="number"
                        min={0}
                        max={10000}
                        step={1}
                        mono
                        value={extraSeats}
                        onChange={e => setExtraSeats(e.target.value)}
                      />
                    </FormField>
                    <FormField label="Override expiry" hint="Optional; auto-reverts when passed">
                      <Input
                        type="datetime-local"
                        value={overrideExpiresAt}
                        onChange={e => setOverrideExpiresAt(e.target.value)}
                      />
                    </FormField>
                    <FormField
                      label="Extend trial (days)"
                      hint={canExtendTrial ? '1–365 days' : 'Only available for trial subscriptions'}
                    >
                      <Input
                        type="number"
                        min={1}
                        max={365}
                        step={1}
                        mono
                        disabled={!canExtendTrial}
                        placeholder={canExtendTrial ? 'e.g. 7' : 'N/A'}
                        value={extendTrialDays}
                        onChange={e => setExtendTrialDays(e.target.value)}
                      />
                    </FormField>
                  </div>

                  <div>
                    <div className="mb-2 text-2xs font-semibold text-slate-600 dark:text-slate-300">
                      Custom allowance overrides (optional — leave blank to inherit plan limit)
                    </div>
                    <div className="grid gap-3 sm:grid-cols-2">
                      {ALLOWANCE_FIELD_META.map(field => (
                        <FormField key={field.key} label={field.label} hint={field.hint}>
                          <Input
                            type="number"
                            min={0}
                            step={1}
                            mono
                            placeholder="Inherit plan limit"
                            value={customAllowanceDraft[field.key] ?? ''}
                            onChange={e =>
                              setCustomAllowanceDraft(prev => ({ ...prev, [field.key]: e.target.value }))
                            }
                          />
                        </FormField>
                      ))}
                    </div>
                  </div>
                </>
              )}
            </div>
          )}

          <FormField
            label="Administrative reason"
            required
            hint="Required (3–1,000 characters). Recorded permanently in the subscription audit log."
          >
            <Textarea
              rows={3}
              maxLength={1000}
              required
              placeholder="Explain the business authorization or incident ticket reference…"
              value={reason}
              onChange={e => setReason(e.target.value)}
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
              className="mt-0.5 h-4 w-4 rounded border-slate-300 text-brand-600 focus:ring-brand-500"
            />
            <span>
              I confirm I want to perform <strong>{meta.title}</strong> for <strong>{companyName}</strong> and understand the consequences above.
            </span>
          </label>
        </ModalBody>

        <ModalFooter
          onCancel={() => {
            if (!submitting) onClose();
          }}
          submitLabel={meta.confirmLabel}
          tone={meta.destructive ? 'rose' : 'brand'}
          busy={submitting}
          disabled={submitting || !confirmed || reason.trim().length < 3}
          left={
            <span className="font-mono text-2xs text-slate-500 dark:text-slate-400">
              Idempotency key: {idempotencyKey.slice(0, 24)}…
            </span>
          }
        />
      </form>
    </ModalShell>
  );
};
