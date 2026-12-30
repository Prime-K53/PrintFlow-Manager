import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Plus, RefreshCw } from 'lucide-react';
import {
  platformSubscriptionsApi,
  type PlanAllowances,
  type PlatformEntitlementItem,
  type PlatformPlan,
  type PriceVersionRow,
  type SubscriptionAuditEventRow,
  type TenantGrandfatheringRow,
} from '../../../services/platformSubscriptionsApi';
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
  StatusBadge,
  Textarea,
} from '../../common/ui';
import {
  ALLOWANCE_FIELD_META,
  computeExpectedAnnualPrice,
  extractApiErrorInfo,
  formatDateTime,
  formatMoneyString,
} from './subscriptionUiHelpers';

interface PlatformPlansSectionProps {
  plans: PlatformPlan[];
  versioningMode: string;
  loading: boolean;
  error: string | null;
  onRefresh: () => void;
  onPlanMutated: (message: string) => void;
}

interface PlanFormState {
  slug: string;
  displayName: string;
  description: string;
  currency: string;
  monthlyPrice: string;
  annualPrice: string;
  annualPriceOverride: boolean;
  overrideReason: string;
  isQuoteOnly: boolean;
  isPublic: boolean;
  isActive: boolean;
  sortOrder: string;
  allowances: Record<string, string>;
  features: Record<string, boolean>;
  applyToExistingSubscribers: boolean;
  reason: string;
  effectiveFrom: string;
  notifyTenants: boolean;
  defaultGrandfatherRule: 'until_next_renewal' | 'none' | 'indefinite';
}

function emptyCreateForm(): PlanFormState {
  return {
    slug: '',
    displayName: '',
    description: '',
    currency: 'MWK',
    monthlyPrice: '',
    annualPrice: '',
    annualPriceOverride: false,
    overrideReason: '',
    isQuoteOnly: false,
    isPublic: true,
    isActive: true,
    sortOrder: '0',
    allowances: {},
    features: {},
    applyToExistingSubscribers: false,
    reason: '',
    effectiveFrom: '',
    notifyTenants: false,
    defaultGrandfatherRule: 'until_next_renewal',
  };
}

function planToForm(plan: PlatformPlan): PlanFormState {
  const allowDraft: Record<string, string> = {};
  for (const field of ALLOWANCE_FIELD_META) {
    const val = plan.allowances?.[field.key];
    if (typeof val === 'number') allowDraft[field.key] = String(val);
  }
  return {
    slug: plan.slug,
    displayName: plan.displayName,
    description: plan.description ?? '',
    currency: plan.currency,
    monthlyPrice: plan.monthlyPrice,
    annualPrice: plan.annualPrice,
    annualPriceOverride: false,
    overrideReason: '',
    isQuoteOnly: plan.isQuoteOnly,
    isPublic: plan.isPublic,
    isActive: plan.isActive,
    sortOrder: String(plan.sortOrder),
    allowances: allowDraft,
    features: { ...plan.features },
    applyToExistingSubscribers: false,
    reason: '',
    effectiveFrom: '',
    notifyTenants: false,
    defaultGrandfatherRule: 'until_next_renewal',
  };
}

export const PlatformPlansSection: React.FC<PlatformPlansSectionProps> = ({
  plans,
  versioningMode,
  loading,
  error,
  onRefresh,
  onPlanMutated,
}) => {
  const [entitlements, setEntitlements] = useState<PlatformEntitlementItem[]>([]);
  const [entitlementsError, setEntitlementsError] = useState<string | null>(null);

  const [detailPlanId, setDetailPlanId] = useState<number | null>(null);
  const [detailData, setDetailData] = useState<{
    plan: PlatformPlan;
    activeSubscriberCount: number;
    priceVersions?: PriceVersionRow[];
    grandfathering?: TenantGrandfatheringRow[];
    auditEvents: SubscriptionAuditEventRow[];
  } | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [gfCompanyId, setGfCompanyId] = useState('');
  const [gfVersionId, setGfVersionId] = useState('');
  const [gfCycle, setGfCycle] = useState<'monthly' | 'annual'>('monthly');
  const [gfIndefinite, setGfIndefinite] = useState(false);
  const [gfUntil, setGfUntil] = useState('');
  const [gfReason, setGfReason] = useState('');
  const [gfBusy, setGfBusy] = useState(false);
  const [gfError, setGfError] = useState<string | null>(null);

  const [editorMode, setEditorMode] = useState<'create' | 'edit' | null>(null);
  const [editingPlan, setEditingPlan] = useState<PlatformPlan | null>(null);
  const [form, setForm] = useState<PlanFormState>(emptyCreateForm());
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const saveInFlightRef = useRef(false);

  const [togglePlan, setTogglePlan] = useState<{ plan: PlatformPlan; nextActive: boolean } | null>(null);
  const [toggleReason, setToggleReason] = useState('');
  const [toggleConfirmed, setToggleConfirmed] = useState(false);
  const [toggleError, setToggleError] = useState<string | null>(null);
  const [toggleBusy, setToggleBusy] = useState(false);
  const toggleInFlightRef = useRef(false);

  const editorTitleId = useId();
  const detailTitleId = useId();
  const toggleTitleId = useId();

  const loadEntitlements = useCallback(async () => {
    setEntitlementsError(null);
    try {
      const res = await platformSubscriptionsApi.listEntitlements();
      setEntitlements(res.entitlements);
    } catch (err) {
      setEntitlementsError(extractApiErrorInfo(err).message);
    }
  }, []);

  useEffect(() => {
    void loadEntitlements();
  }, [loadEntitlements]);

  const openPlanDetail = async (planId: number) => {
    setDetailPlanId(planId);
    setDetailLoading(true);
    setDetailError(null);
    setDetailData(null);
    try {
      const res = await platformSubscriptionsApi.getPlanDetail(planId);
      setDetailData(res);
    } catch (err) {
      setDetailError(extractApiErrorInfo(err).message);
    } finally {
      setDetailLoading(false);
    }
  };

  const openCreate = () => {
    setEditingPlan(null);
    setForm(emptyCreateForm());
    setFormError(null);
    setEditorMode('create');
  };

  const openEdit = (plan: PlatformPlan) => {
    setEditingPlan(plan);
    setForm(planToForm(plan));
    setFormError(null);
    setEditorMode('edit');
  };

  const expectedAnnual = computeExpectedAnnualPrice(form.monthlyPrice);

  const priceDeltaInfo = useMemo(() => {
    if (editorMode !== 'edit' || !editingPlan) {
      return { hasIncrease: false, hasDecrease: false };
    }
    const prevM = Number(editingPlan.monthlyPrice) || 0;
    const prevA = Number(editingPlan.annualPrice) || 0;
    const nextM = Number(form.monthlyPrice) || 0;
    const effectiveA = Number(form.annualPrice.trim() || expectedAnnual || 0) || 0;
    const mInc = prevM > 0 && nextM > prevM;
    const aInc = prevA > 0 && effectiveA > prevA;
    const mDec = prevM > 0 && nextM < prevM;
    const aDec = prevA > 0 && effectiveA < prevA;
    return { hasIncrease: mInc || aInc, hasDecrease: mDec || aDec };
  }, [editorMode, editingPlan, form.monthlyPrice, form.annualPrice, expectedAnnual]);

  const unpricedActivePlans = useMemo(
    () =>
      plans.filter(
        p =>
          p.isActive &&
          !p.isQuoteOnly &&
          (Number(p.monthlyPrice) <= 0 || Number(p.annualPrice) <= 0 || Number.isNaN(Number(p.monthlyPrice)) || Number.isNaN(Number(p.annualPrice)))
      ),
    [plans]
  );

  const impactsActiveSubscribers = useMemo(() => {
    if (editorMode !== 'edit' || !editingPlan || (editingPlan.activeSubscriberCount ?? 0) === 0) {
      return false;
    }
    if (form.currency.trim().toUpperCase() !== editingPlan.currency) return true;
    for (const field of ALLOWANCE_FIELD_META) {
      const raw = (form.allowances[field.key] ?? '').trim();
      const nextVal = raw === '' ? null : Number(raw);
      const prevVal = editingPlan.allowances?.[field.key] ?? null;
      if (nextVal !== prevVal) return true;
    }
    const allKeys = new Set([
      ...Object.keys(editingPlan.features || {}),
      ...Object.keys(form.features || {}),
    ]);
    for (const k of allKeys) {
      if (Boolean(form.features[k]) !== Boolean(editingPlan.features?.[k])) return true;
    }
    return false;
  }, [editorMode, editingPlan, form]);

  const groupedEntitlements = useMemo(() => {
    const groups = new Map<string, PlatformEntitlementItem[]>();
    for (const ent of entitlements) {
      const cat = ent.category || 'General';
      if (!groups.has(cat)) groups.set(cat, []);
      groups.get(cat)!.push(ent);
    }
    return Array.from(groups.entries());
  }, [entitlements]);

  const handleSavePlan = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saveInFlightRef.current || saving) return;

    if (form.monthlyPrice.trim() === '') {
      setFormError('Monthly price must be explicitly entered (no commercial price is auto-populated).');
      return;
    }
    if (!/^\d+(\.\d{1,2})?$/.test(form.monthlyPrice.trim())) {
      setFormError('Monthly price must be a non-negative amount with up to 2 decimal places.');
      return;
    }
    const effectiveAnnual = form.annualPrice.trim() !== '' ? form.annualPrice.trim() : expectedAnnual ?? '';
    if (effectiveAnnual === '' || !/^\d+(\.\d{1,2})?$/.test(effectiveAnnual)) {
      setFormError('Enter a valid annual price with up to 2 decimal places.');
      return;
    }
    if (form.annualPriceOverride && form.overrideReason.trim().length < 3) {
      setFormError('Provide a reason (at least 3 characters) when overriding the 10x annual pricing rule.');
      return;
    }
    const disablingQuoteOnly = Boolean(editorMode === 'edit' && editingPlan?.isQuoteOnly && !form.isQuoteOnly);
    if (disablingQuoteOnly) {
      if (Number(form.monthlyPrice.trim()) <= 0 || Number(effectiveAnnual) <= 0) {
        setFormError('Leaving quote-only mode requires explicit positive monthly and annual prices.');
        return;
      }
      if (form.reason.trim().length < 3) {
        setFormError('Provide an administrative reason (at least 3 characters) to disable quote-only mode.');
        return;
      }
    }
    if (impactsActiveSubscribers) {
      if (!form.applyToExistingSubscribers) {
        setFormError(
          `This change immediately affects ${editingPlan?.activeSubscriberCount} active subscriber(s). Check the acknowledgement box to continue.`
        );
        return;
      }
      if (form.reason.trim().length < 3) {
        setFormError('Provide an administrative reason (at least 3 characters) for updating active subscribers.');
        return;
      }
    }

    const allowancesPayload: PlanAllowances = {};
    for (const field of ALLOWANCE_FIELD_META) {
      const raw = (form.allowances[field.key] ?? '').trim();
      if (raw === '') {
        allowancesPayload[field.key] = null;
      } else {
        const n = Number(raw);
        if (!Number.isInteger(n) || n < 0) {
          setFormError(`${field.label} must be a non-negative whole number or left blank for unlimited.`);
          return;
        }
        allowancesPayload[field.key] = n;
      }
    }

    saveInFlightRef.current = true;
    setSaving(true);
    setFormError(null);

    try {
      if (editorMode === 'create') {
        const res = await platformSubscriptionsApi.createPlan({
          slug: form.slug.trim().toLowerCase(),
          displayName: form.displayName.trim(),
          description: form.description.trim() || null,
          currency: form.currency.trim().toUpperCase(),
          monthlyPrice: form.monthlyPrice.trim(),
          ...(form.annualPrice.trim() !== '' ? { annualPrice: form.annualPrice.trim() } : {}),
          annualPriceOverride: form.annualPriceOverride,
          ...(form.annualPriceOverride ? { overrideReason: form.overrideReason.trim() } : {}),
          isQuoteOnly: form.isQuoteOnly,
          isPublic: form.isPublic,
          isActive: form.isActive,
          sortOrder: Number.parseInt(form.sortOrder || '0', 10) || 0,
          allowances: allowancesPayload,
          features: form.features,
        });
        const msg = `Plan '${res.plan.displayName}' created.`;
        setEditorMode(null);
        onPlanMutated(msg);
      } else if (editorMode === 'edit' && editingPlan) {
        const res = await platformSubscriptionsApi.updatePlan(editingPlan.id, {
          displayName: form.displayName.trim(),
          description: form.description.trim() || null,
          currency: form.currency.trim().toUpperCase(),
          monthlyPrice: form.monthlyPrice.trim(),
          annualPrice: effectiveAnnual,
          annualPriceOverride: form.annualPriceOverride,
          ...(form.annualPriceOverride ? { overrideReason: form.overrideReason.trim() } : {}),
          isQuoteOnly: form.isQuoteOnly,
          isPublic: form.isPublic,
          sortOrder: Number.parseInt(form.sortOrder || '0', 10) || 0,
          allowances: allowancesPayload,
          features: form.features,
          ...(impactsActiveSubscribers ? { applyToExistingSubscribers: true } : {}),
          ...(form.reason.trim() ? { reason: form.reason.trim() } : {}),
          ...(form.effectiveFrom.trim() ? { effectiveFrom: form.effectiveFrom.trim() } : {}),
          ...(priceDeltaInfo.hasDecrease ? { notifyTenants: form.notifyTenants } : {}),
          ...(priceDeltaInfo.hasIncrease ? { defaultGrandfatherRule: form.defaultGrandfatherRule } : {}),
        });
        const scheduledCount = res.scheduledChanges?.length ?? 0;
        const msg = scheduledCount > 0
          ? `Price change scheduled for '${res.plan.displayName}' (${scheduledCount} version${scheduledCount === 1 ? '' : 's'}, ${res.notificationsQueued ?? 0} email notice(s) queued).`
          : `Plan '${res.plan.displayName}' updated${res.appliedToExistingSubscribers ? ` (applied immediately to ${res.activeSubscriberCount} existing subscriber(s))` : ''}.`;
        setEditorMode(null);
        onPlanMutated(msg);
      }
    } catch (err) {
      const info = extractApiErrorInfo(err);
      setFormError(info.code ? `${info.message} (${info.code})` : info.message);
    } finally {
      saveInFlightRef.current = false;
      setSaving(false);
    }
  };

  const handleConfirmToggle = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!togglePlan || toggleInFlightRef.current || toggleBusy) return;
    const reason = toggleReason.trim();
    if (reason.length < 3) {
      setToggleError('A reason of at least 3 characters is required.');
      return;
    }
    if (!toggleConfirmed) {
      setToggleError('Please confirm this availability change.');
      return;
    }
    toggleInFlightRef.current = true;
    setToggleBusy(true);
    setToggleError(null);
    try {
      const res = togglePlan.nextActive
        ? await platformSubscriptionsApi.activatePlan(togglePlan.plan.id, reason)
        : await platformSubscriptionsApi.deactivatePlan(togglePlan.plan.id, reason);
      const msg = `Plan '${res.plan.displayName}' is now ${res.plan.isActive ? 'active' : 'inactive'}.`;
      setTogglePlan(null);
      setToggleReason('');
      setToggleConfirmed(false);
      onPlanMutated(msg);
    } catch (err) {
      const info = extractApiErrorInfo(err);
      setToggleError(info.code ? `${info.message} (${info.code})` : info.message);
    } finally {
      toggleInFlightRef.current = false;
      setToggleBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <InlineAlert tone="warning">
        <div className="text-caption">
          <strong>Versioned pricing enabled</strong> (entitlements remain live-reference: {versioningMode || 'live_reference'}).{' '}
          Price increases require at least <strong>30 days notice</strong> and email affected tenants automatically. Existing active subscribers stay on their old price until next renewal unless grandfathered further. Price decreases apply immediately with optional email.
        </div>
      </InlineAlert>

      {unpricedActivePlans.length > 0 && (
        <InlineAlert tone="warning">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="text-caption">
              <strong>Launch pricing readiness:</strong>{' '}
              {unpricedActivePlans.length} active standard plan
              {unpricedActivePlans.length === 1 ? '' : 's'} still use placeholder (0.00) pricing:{' '}
              <strong>{unpricedActivePlans.map(p => p.displayName).join(', ')}</strong>. Set explicit commercial prices before launching paid billing.
            </div>
            <div className="flex flex-wrap gap-2">
              {unpricedActivePlans.map(p => (
                <Button
                  key={p.id}
                  variant="secondary"
                  size="sm"
                  onClick={() => openEdit(p)}
                >
                  Configure {p.displayName} pricing
                </Button>
              ))}
            </div>
          </div>
        </InlineAlert>
      )}

      {error && !plans.length ? (
        <ErrorState
          title="Unable to load subscription plans"
          message={error}
          onRetry={onRefresh}
        />
      ) : (
        <Panel
          title="Subscription plans"
          description="Authoritative plan catalogue, entitlements, resource limits, and explicit commercial pricing."
          actions={
            <div className="flex items-center gap-2">
              <Button
                variant="secondary"
                size="sm"
                onClick={onRefresh}
                disabled={loading}
                icon={<RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />}
              >
                Refresh
              </Button>
              <Button
                variant="primary"
                size="sm"
                onClick={openCreate}
                icon={<Plus className="h-3.5 w-3.5" />}
              >
                New plan
              </Button>
            </div>
          }
          bodyClassName="p-0"
        >
          {loading && plans.length === 0 ? (
            <LoadingState label="Loading subscription plans…" rows={4} immediate />
          ) : plans.length === 0 ? (
            <EmptyState
              title="No subscription plans configured"
              description="Create your first subscription plan with explicit pricing and entitlements."
              action={
                <Button variant="primary" size="sm" onClick={openCreate}>
                  Create plan
                </Button>
              }
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="data-table data-table-compact w-full">
                <thead>
                  <tr>
                    <th className="text-left">Plan</th>
                    <th className="text-left">Status / Visibility</th>
                    <th className="text-right">Monthly price</th>
                    <th className="text-right">Annual price</th>
                    <th className="text-right">Active subscribers</th>
                    <th className="text-right">Features</th>
                    <th className="text-right">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {plans.map(plan => {
                    const enabledCount = Object.values(plan.features || {}).filter(Boolean).length;
                    const derivedPricingStatus =
                      plan.pricingStatus ??
                      (plan.isQuoteOnly
                        ? 'quote_only'
                        : Number(plan.monthlyPrice) > 0 && Number(plan.annualPrice) > 0
                          ? 'configured'
                          : 'unconfigured');
                    const needsPricing = plan.isActive && derivedPricingStatus === 'unconfigured';
                    const cyclesLabel =
                      plan.supportedBillingCycles && plan.supportedBillingCycles.length > 0
                        ? plan.supportedBillingCycles.join(' / ')
                        : plan.isQuoteOnly
                          ? 'custom quote'
                          : 'monthly / annual';
                    return (
                      <tr key={plan.id}>
                        <td>
                          <div className="font-semibold text-slate-900 dark:text-slate-100">
                            {plan.displayName}
                          </div>
                          <div className="font-mono text-xs text-slate-500 dark:text-slate-400">
                            {plan.slug} · {cyclesLabel}
                          </div>
                        </td>
                        <td>
                          <div className="flex flex-wrap items-center gap-2">
                            <StatusBadge tone={plan.isActive ? 'success' : 'neutral'} showIcon>
                              {plan.isActive ? 'Active' : 'Inactive'}
                            </StatusBadge>
                            {derivedPricingStatus === 'quote_only' ? (
                              <StatusBadge tone="info">Quote only</StatusBadge>
                            ) : needsPricing ? (
                              <StatusBadge tone="warning" showIcon>
                                Pricing needed
                              </StatusBadge>
                            ) : derivedPricingStatus === 'configured' ? (
                              <StatusBadge tone="success">Configured</StatusBadge>
                            ) : null}
                            {(plan.scheduledPriceChanges?.length ?? 0) > 0 && (
                              <StatusBadge tone="warning">
                                {plan.scheduledPriceChanges!.length} scheduled
                              </StatusBadge>
                            )}
                            <span className="text-xs text-slate-500 dark:text-slate-400">
                              {plan.isPublic ? 'Public' : 'Hidden'}
                            </span>
                          </div>
                        </td>
                        <td className="numeric-cell font-mono tabular-nums">
                          {derivedPricingStatus === 'quote_only'
                            ? 'Quote'
                            : formatMoneyString(plan.monthlyPrice, plan.currency)}
                        </td>
                        <td className="numeric-cell font-mono tabular-nums">
                          {derivedPricingStatus === 'quote_only'
                            ? 'Quote'
                            : formatMoneyString(plan.annualPrice, plan.currency)}
                        </td>
                        <td className="numeric-cell font-mono tabular-nums">
                          {plan.activeSubscriberCount ?? 0}
                        </td>
                        <td className="numeric-cell font-mono tabular-nums">{enabledCount}</td>
                        <td className="text-right">
                          <div className="flex flex-wrap items-center justify-end gap-2">
                            <Button variant="ghost" size="sm" onClick={() => void openPlanDetail(plan.id)}>
                              Details
                            </Button>
                            <Button variant="secondary" size="sm" onClick={() => openEdit(plan)}>
                              {needsPricing ? 'Configure pricing' : 'Edit'}
                            </Button>
                            <Button
                              variant={plan.isActive ? 'danger' : 'secondary'}
                              size="sm"
                              onClick={() => {
                                setTogglePlan({ plan, nextActive: !plan.isActive });
                                setToggleReason('');
                                setToggleConfirmed(false);
                                setToggleError(null);
                              }}
                            >
                              {plan.isActive ? 'Deactivate' : 'Activate'}
                            </Button>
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
      )}

      {/* Plan Detail Modal */}
      <ModalShell
        open={Boolean(detailPlanId)}
        onClose={() => setDetailPlanId(null)}
        titleId={detailTitleId}
        size="3xl"
        overlayZIndex={65}
      >
        <ModalHeader
          titleId={detailTitleId}
          title={detailData?.plan.displayName ?? 'Plan details'}
          subtitle={detailData ? `Slug: ${detailData.plan.slug} · Active subscribers: ${detailData.activeSubscriberCount}` : undefined}
          onClose={() => setDetailPlanId(null)}
        />
        <ModalBody>
          {detailLoading ? (
            <LoadingState label="Loading plan details…" rows={4} immediate />
          ) : detailError ? (
            <ErrorState
              title="Unable to load plan details"
              message={detailError}
              onRetry={() => detailPlanId && void openPlanDetail(detailPlanId)}
            />
          ) : detailData ? (
            <div className="space-y-4">
              <dl className="grid grid-cols-2 gap-3 rounded-lg border border-slate-200 p-4 text-xs sm:grid-cols-4 dark:border-white/10">
                <div>
                  <dt className="text-xs text-slate-500">Monthly</dt>
                  <dd className="mt-0.5 font-mono font-semibold tabular-nums">
                    {formatMoneyString(detailData.plan.monthlyPrice, detailData.plan.currency)}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-slate-500">Annual</dt>
                  <dd className="mt-0.5 font-mono font-semibold tabular-nums">
                    {formatMoneyString(detailData.plan.annualPrice, detailData.plan.currency)}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-slate-500">Active subscribers</dt>
                  <dd className="mt-0.5 font-mono font-semibold tabular-nums">
                    {detailData.activeSubscriberCount}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-slate-500">Pricing mode</dt>
                  <dd className="mt-0.5 font-medium">
                    {detailData.plan.isQuoteOnly ? 'Quote only' : 'Standard'}
                  </dd>
                </div>
              </dl>

              {/* Price version history (read-only past & active versions; cancellable future scheduled versions) */}
              <div>
                <div className="mb-1.5 text-caption font-semibold">Price version history</div>
                {!detailData.priceVersions || detailData.priceVersions.length === 0 ? (
                  <p className="text-caption text-slate-500">No versioned prices recorded for this plan yet.</p>
                ) : (
                  <div className="overflow-x-auto rounded-lg border border-slate-200 dark:border-white/10">
                    <table className="data-table data-table-compact w-full">
                      <thead>
                        <tr>
                          <th className="text-left">Cycle</th>
                          <th className="text-left">Ver</th>
                          <th className="text-right">Price</th>
                          <th className="text-left">Effective from</th>
                          <th className="text-left">Type</th>
                          <th className="text-left">Status</th>
                          <th className="text-left">Notice</th>
                          <th className="text-right">Action</th>
                        </tr>
                      </thead>
                      <tbody>
                        {detailData.priceVersions.map(ver => (
                          <tr key={ver.id}>
                            <td className="text-xs capitalize">{ver.billingCycle}</td>
                            <td className="font-mono text-xs">v{ver.versionNumber}</td>
                            <td className="numeric-cell font-mono text-xs tabular-nums">
                              {formatMoneyString(ver.unitPrice, ver.currency)}
                            </td>
                            <td className="whitespace-nowrap font-mono text-xs tabular-nums">
                              {formatDateTime(ver.effectiveFrom)}
                            </td>
                            <td className="text-xs capitalize">{ver.changeKind}</td>
                            <td>
                              <StatusBadge
                                tone={
                                  ver.status === 'active'
                                    ? 'success'
                                    : ver.status === 'scheduled'
                                      ? 'warning'
                                      : 'neutral'
                                }
                              >
                                {ver.status}
                              </StatusBadge>
                            </td>
                            <td className="text-xs text-slate-500">
                              {ver.noticeSentAt ? formatDateTime(ver.noticeSentAt) : '—'}
                            </td>
                            <td className="text-right">
                              {ver.status === 'scheduled' ? (
                                <Button
                                  variant="danger"
                                  size="sm"
                                  onClick={async () => {
                                    try {
                                      await platformSubscriptionsApi.cancelScheduledPriceVersion(
                                        ver.id,
                                        'Cancelled from platform admin plan details'
                                      );
                                      await openPlanDetail(detailData.plan.id);
                                      onPlanMutated(`Scheduled price v${ver.versionNumber} cancelled.`);
                                    } catch (err) {
                                      setGfError(extractApiErrorInfo(err).message);
                                    }
                                  }}
                                >
                                  Cancel
                                </Button>
                              ) : (
                                <span className="text-xs text-slate-400">Read-only</span>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              {/* Tenant price grandfathering */}
              <div className="space-y-2 border-t border-slate-200 pt-3 dark:border-white/10">
                <div className="text-caption font-semibold">Tenant price grandfathering</div>
                {gfError && <InlineAlert tone="error">{gfError}</InlineAlert>}
                {detailData.grandfathering && detailData.grandfathering.length > 0 ? (
                  <div className="overflow-x-auto rounded-lg border border-slate-200 dark:border-white/10">
                    <table className="data-table data-table-compact w-full">
                      <thead>
                        <tr>
                          <th className="text-left">Company</th>
                          <th className="text-left">Cycle</th>
                          <th className="text-right">Locked price</th>
                          <th className="text-left">Until</th>
                          <th className="text-left">Status</th>
                          <th className="text-right">Action</th>
                        </tr>
                      </thead>
                      <tbody>
                        {detailData.grandfathering.map(gf => (
                          <tr key={gf.id}>
                            <td className="text-xs">{gf.companyName || `Company #${gf.companyId}`}</td>
                            <td className="text-xs capitalize">{gf.billingCycle}</td>
                            <td className="numeric-cell font-mono text-xs tabular-nums">
                              {formatMoneyString(gf.lockedUnitPrice, gf.currency)}
                            </td>
                            <td className="text-xs">
                              {gf.grandfatherUntil ? formatDateTime(gf.grandfatherUntil) : 'Indefinite'}
                            </td>
                            <td>
                              <StatusBadge tone={gf.status === 'active' ? 'success' : 'neutral'}>
                                {gf.status}
                              </StatusBadge>
                            </td>
                            <td className="text-right">
                              {gf.status === 'active' && (
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  onClick={async () => {
                                    try {
                                      await platformSubscriptionsApi.revokeTenantGrandfathering(
                                        gf.id,
                                        'Revoked from platform admin plan details'
                                      );
                                      await openPlanDetail(detailData.plan.id);
                                    } catch (err) {
                                      setGfError(extractApiErrorInfo(err).message);
                                    }
                                  }}
                                >
                                  Revoke
                                </Button>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <p className="text-caption text-slate-500">No explicit tenant grandfathering overrides configured.</p>
                )}

                {detailData.priceVersions && detailData.priceVersions.length > 0 && (
                  <form
                    className="grid gap-2 rounded-lg border border-slate-200 p-3 sm:grid-cols-6 dark:border-white/10"
                    onSubmit={async e => {
                      e.preventDefault();
                      if (gfBusy) return;
                      setGfBusy(true);
                      setGfError(null);
                      try {
                        await platformSubscriptionsApi.upsertTenantGrandfathering({
                          companyId: Number(gfCompanyId),
                          itemType: 'plan',
                          itemKey: detailData.plan.slug,
                          billingCycle: gfCycle,
                          lockedPriceVersionId: Number(gfVersionId),
                          grandfatherUntil: gfIndefinite ? null : gfUntil || null,
                          reason: gfReason.trim(),
                        });
                        setGfCompanyId('');
                        setGfReason('');
                        setGfUntil('');
                        await openPlanDetail(detailData.plan.id);
                        onPlanMutated('Tenant price grandfathering saved.');
                      } catch (err) {
                        setGfError(extractApiErrorInfo(err).message);
                      } finally {
                        setGfBusy(false);
                      }
                    }}
                  >
                    <Input
                      required
                      type="number"
                      min={1}
                      placeholder="Company ID"
                      value={gfCompanyId}
                      onChange={e => setGfCompanyId(e.target.value)}
                    />
                    <select
                      className="rounded-md border border-slate-300 bg-white px-2 text-xs dark:border-white/15 dark:bg-slate-900"
                      value={gfCycle}
                      onChange={e => setGfCycle(e.target.value === 'annual' ? 'annual' : 'monthly')}
                    >
                      <option value="monthly">Monthly</option>
                      <option value="annual">Annual</option>
                    </select>
                    <select
                      required
                      className="rounded-md border border-slate-300 bg-white px-2 text-xs dark:border-white/15 dark:bg-slate-900"
                      value={gfVersionId}
                      onChange={e => setGfVersionId(e.target.value)}
                    >
                      <option value="">Select version…</option>
                      {detailData.priceVersions
                        .filter(v => v.billingCycle === gfCycle && v.status !== 'cancelled')
                        .map(v => (
                          <option key={v.id} value={v.id}>
                            v{v.versionNumber} — {v.currency} {v.unitPrice}
                          </option>
                        ))}
                    </select>
                    <div className="flex items-center gap-2 text-xs">
                      <input
                        type="checkbox"
                        checked={gfIndefinite}
                        onChange={e => setGfIndefinite(e.target.checked)}
                      />
                      <span>Indefinite</span>
                      {!gfIndefinite && (
                        <Input
                          required
                          type="date"
                          value={gfUntil}
                          onChange={e => setGfUntil(e.target.value)}
                        />
                      )}
                    </div>
                    <Input
                      required
                      placeholder="Reason"
                      value={gfReason}
                      onChange={e => setGfReason(e.target.value)}
                    />
                    <Button type="submit" variant="secondary" size="sm" disabled={gfBusy}>
                      Lock price
                    </Button>
                  </form>
                )}
              </div>

              <div>
                <div className="mb-1.5 text-caption font-semibold">Recent plan audit events</div>
                {detailData.auditEvents.length === 0 ? (
                  <p className="text-caption text-slate-500">No audit events recorded for this plan yet.</p>
                ) : (
                  <div className="overflow-x-auto rounded-lg border border-slate-200 dark:border-white/10">
                    <table className="data-table data-table-compact w-full">
                      <thead>
                        <tr>
                          <th className="text-left">Date</th>
                          <th className="text-left">Event</th>
                          <th className="text-left">Change</th>
                          <th className="text-left">Actor</th>
                          <th className="text-left">Reason</th>
                        </tr>
                      </thead>
                      <tbody>
                        {detailData.auditEvents.map(ev => {
                          const prev = ev.previous_state as Record<string, unknown> | null;
                          const next = ev.new_state as Record<string, unknown> | null;
                          const changeParts: string[] = [];
                          if (prev && next && prev.monthlyPrice !== next.monthlyPrice) {
                            changeParts.push(`Monthly: ${String(prev.monthlyPrice ?? '—')} → ${String(next.monthlyPrice ?? '—')}`);
                          }
                          if (prev && next && prev.annualPrice !== next.annualPrice) {
                            changeParts.push(`Annual: ${String(prev.annualPrice ?? '—')} → ${String(next.annualPrice ?? '—')}`);
                          }
                          if (prev && next && prev.isQuoteOnly !== next.isQuoteOnly) {
                            changeParts.push(`Quote-only: ${String(prev.isQuoteOnly)} → ${String(next.isQuoteOnly)}`);
                          }
                          return (
                            <tr key={ev.id}>
                              <td className="whitespace-nowrap font-mono text-xs tabular-nums">
                                {formatDateTime(ev.created_at)}
                              </td>
                              <td className="font-mono text-xs">{ev.event_type}</td>
                              <td className="font-mono text-xs text-slate-600 dark:text-slate-300">
                                {changeParts.length > 0 ? changeParts.join(' · ') : '—'}
                              </td>
                              <td className="text-xs">{ev.actor_username || 'system'}</td>
                              <td className="text-xs">{ev.reason || '—'}</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          ) : null}
        </ModalBody>
      </ModalShell>

      {/* Create / Edit Plan Modal */}
      <ModalShell
        open={Boolean(editorMode)}
        onClose={() => {
          if (!saving) setEditorMode(null);
        }}
        titleId={editorTitleId}
        size="4xl"
        overlayZIndex={70}
      >
        <ModalHeader
          titleId={editorTitleId}
          title={editorMode === 'create' ? 'Create subscription plan' : `Edit plan: ${editingPlan?.displayName}`}
          subtitle="Commercial prices are never auto-populated. Enter explicit values matching your approved pricing."
          onClose={() => {
            if (!saving) setEditorMode(null);
          }}
        />
        <form id="platform-plan-editor-form" onSubmit={handleSavePlan} className="flex min-h-0 flex-1 flex-col">
          <ModalBody>
            {formError && <InlineAlert tone="error">{formError}</InlineAlert>}
            {entitlementsError && (
              <InlineAlert tone="warning">
                Unable to load entitlement catalogue: {entitlementsError}
              </InlineAlert>
            )}

            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <FormField label="Plan slug" required hint="Lowercase letters, digits, underscores">
                <Input
                  required
                  disabled={editorMode === 'edit'}
                  placeholder="e.g. starter_mwk"
                  value={form.slug}
                  onChange={e => setForm(prev => ({ ...prev, slug: e.target.value }))}
                />
              </FormField>
              <FormField label="Display name" required className="sm:col-span-2">
                <Input
                  required
                  placeholder="e.g. Starter"
                  value={form.displayName}
                  onChange={e => setForm(prev => ({ ...prev, displayName: e.target.value }))}
                />
              </FormField>
              <FormField label="Sort order">
                <Input
                  type="number"
                  step={1}
                  mono
                  value={form.sortOrder}
                  onChange={e => setForm(prev => ({ ...prev, sortOrder: e.target.value }))}
                />
              </FormField>
            </div>

            <FormField label="Description">
              <Textarea
                rows={2}
                value={form.description}
                onChange={e => setForm(prev => ({ ...prev, description: e.target.value }))}
              />
            </FormField>

            <div className="grid gap-4 sm:grid-cols-3">
              <FormField label="Currency (ISO 3-letter)" required>
                <Input
                  required
                  maxLength={3}
                  mono
                  value={form.currency}
                  onChange={e => setForm(prev => ({ ...prev, currency: e.target.value.toUpperCase() }))}
                />
              </FormField>
              <FormField label="Monthly price" required hint="Explicitly enter approved price">
                <Input
                  required
                  mono
                  placeholder="Enter amount (e.g. 0.00)"
                  value={form.monthlyPrice}
                  onChange={e => setForm(prev => ({ ...prev, monthlyPrice: e.target.value }))}
                />
              </FormField>
              <FormField
                label="Annual price"
                hint={expectedAnnual ? `Standard 10x monthly = ${expectedAnnual}` : 'Defaults to 10x monthly if blank'}
              >
                <Input
                  mono
                  placeholder={expectedAnnual ?? 'Enter annual amount'}
                  value={form.annualPrice}
                  onChange={e => setForm(prev => ({ ...prev, annualPrice: e.target.value }))}
                />
              </FormField>
            </div>

            {editorMode === 'edit' && (priceDeltaInfo.hasIncrease || priceDeltaInfo.hasDecrease) && (
              <div className="grid gap-3 rounded-lg border border-amber-200 bg-amber-50/50 p-3 sm:grid-cols-2 dark:border-amber-500/30 dark:bg-amber-950/20">
                <FormField
                  label="Effective date"
                  required={priceDeltaInfo.hasIncrease}
                  hint={
                    priceDeltaInfo.hasIncrease
                      ? 'Price increases require at least 30 days notice and email affected tenants.'
                      : 'Leave blank to apply price decrease immediately.'
                  }
                >
                  <Input
                    type="date"
                    required={priceDeltaInfo.hasIncrease}
                    value={form.effectiveFrom}
                    onChange={e => setForm(prev => ({ ...prev, effectiveFrom: e.target.value }))}
                  />
                </FormField>
                {priceDeltaInfo.hasIncrease ? (
                  <FormField
                    label="Default grandfathering rule"
                    hint="Applies to existing active subscribers"
                  >
                    <select
                      className="h-8 w-full rounded-md border border-slate-300 bg-white px-2 text-xs dark:border-white/15 dark:bg-slate-900"
                      value={form.defaultGrandfatherRule}
                      onChange={e =>
                        setForm(prev => ({
                          ...prev,
                          defaultGrandfatherRule: e.target.value as 'until_next_renewal' | 'none' | 'indefinite',
                        }))
                      }
                    >
                      <option value="until_next_renewal">Stay on old price until next renewal (default)</option>
                      <option value="indefinite">Grandfather existing subscribers indefinitely</option>
                      <option value="none">No default grandfathering</option>
                    </select>
                  </FormField>
                ) : (
                  <label className="flex items-center gap-2 self-end pb-1 text-caption">
                    <input
                      type="checkbox"
                      checked={form.notifyTenants}
                      onChange={e => setForm(prev => ({ ...prev, notifyTenants: e.target.checked }))}
                      className="h-4 w-4 rounded border-slate-300 text-brand-600"
                    />
                    Email affected tenants about this price decrease (optional)
                  </label>
                )}
              </div>
            )}

            <div className="flex flex-wrap gap-5 text-caption">
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={form.isQuoteOnly}
                  onChange={e => setForm(prev => ({ ...prev, isQuoteOnly: e.target.checked }))}
                  className="h-4 w-4 rounded border-slate-300 text-brand-600"
                />
                Quote-only plan
              </label>
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={form.isPublic}
                  onChange={e => setForm(prev => ({ ...prev, isPublic: e.target.checked }))}
                  className="h-4 w-4 rounded border-slate-300 text-brand-600"
                />
                Publicly visible
              </label>
              {editorMode === 'create' && (
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={form.isActive}
                    onChange={e => setForm(prev => ({ ...prev, isActive: e.target.checked }))}
                    className="h-4 w-4 rounded border-slate-300 text-brand-600"
                  />
                  Active immediately
                </label>
              )}
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={form.annualPriceOverride}
                  onChange={e => setForm(prev => ({ ...prev, annualPriceOverride: e.target.checked }))}
                  className="h-4 w-4 rounded border-slate-300 text-brand-600"
                />
                Override 10x annual pricing rule
              </label>
            </div>

            {form.annualPriceOverride && (
              <FormField label="Pricing override reason" required hint="Required when annual != 10x monthly">
                <Input
                  required
                  value={form.overrideReason}
                  onChange={e => setForm(prev => ({ ...prev, overrideReason: e.target.value }))}
                />
              </FormField>
            )}

            {/* Resource Limits */}
            <div className="space-y-2 border-t border-slate-200 pt-4 dark:border-white/10">
              <div className="text-caption font-semibold text-slate-900 dark:text-slate-100">
                Resource limits (leave blank for unlimited)
              </div>
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                {ALLOWANCE_FIELD_META.map(field => (
                  <FormField key={field.key} label={field.label}>
                    <Input
                      type="number"
                      min={0}
                      step={1}
                      mono
                      placeholder="Unlimited"
                      value={form.allowances[field.key] ?? ''}
                      onChange={e =>
                        setForm(prev => ({
                          ...prev,
                          allowances: { ...prev.allowances, [field.key]: e.target.value },
                        }))
                      }
                    />
                  </FormField>
                ))}
              </div>
            </div>

            {/* Entitlements Matrix */}
            <div className="space-y-3 border-t border-slate-200 pt-4 dark:border-white/10">
              <div className="text-caption font-semibold text-slate-900 dark:text-slate-100">
                Feature entitlements
              </div>
              {groupedEntitlements.length === 0 ? (
                <p className="text-caption text-slate-500">No entitlements loaded from catalogue.</p>
              ) : (
                <div className="space-y-3">
                  {groupedEntitlements.map(([category, items]) => (
                    <div key={category} className="rounded-lg border border-slate-200 p-3 dark:border-white/10">
                      <div className="mb-2 text-xs font-semibold text-slate-600 dark:text-slate-300">
                        {category}
                      </div>
                      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                        {items.map(ent => (
                          <label key={ent.key} className="flex items-start gap-2 text-xs text-slate-800 dark:text-slate-200">
                            <input
                              type="checkbox"
                              checked={Boolean(form.features[ent.key])}
                              onChange={e =>
                                setForm(prev => ({
                                  ...prev,
                                  features: { ...prev.features, [ent.key]: e.target.checked },
                                }))
                              }
                              className="mt-0.5 h-3.5 w-3.5 rounded border-slate-300 text-brand-600"
                            />
                            <span className="min-w-0">
                              <span className="block font-medium">{ent.display_name}</span>
                              <span className="block font-mono text-xs text-slate-500">{ent.key}</span>
                            </span>
                          </label>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Active Subscriber Warning */}
            {impactsActiveSubscribers && editingPlan && (
              <div className="space-y-3 rounded-lg border border-amber-300 bg-amber-50 p-4 dark:border-amber-500/40 dark:bg-amber-500/10">
                <div className="flex items-start gap-2 text-caption text-amber-900 dark:text-amber-200">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                  <div>
                    <strong>Warning: affects {editingPlan.activeSubscriberCount} existing subscriber(s) immediately.</strong>{' '}
                    Because plan versioning is not enabled, saving these changes to features, limits, or currency updates active subscribers right away.
                  </div>
                </div>
                <label className="flex items-center gap-2 text-caption font-medium text-amber-950 dark:text-amber-100">
                  <input
                    type="checkbox"
                    checked={form.applyToExistingSubscribers}
                    onChange={e =>
                      setForm(prev => ({ ...prev, applyToExistingSubscribers: e.target.checked }))
                    }
                    className="h-4 w-4 rounded border-amber-500 text-amber-700"
                  />
                  Apply changes to existing subscribers immediately
                </label>
                <FormField label="Administrative reason" required>
                  <Textarea
                    rows={2}
                    required
                    placeholder="Document approval for updating existing subscribers…"
                    value={form.reason}
                    onChange={e => setForm(prev => ({ ...prev, reason: e.target.value }))}
                  />
                </FormField>
              </div>
            )}
            {editorMode === 'edit' && !impactsActiveSubscribers && (
              <div className="border-t border-slate-200 pt-4 dark:border-white/10">
                <FormField
                  label={
                    editingPlan?.isQuoteOnly && !form.isQuoteOnly
                      ? 'Administrative reason (required to disable quote-only mode)'
                      : 'Change reason (optional — recorded in audit history)'
                  }
                  required={Boolean(editingPlan?.isQuoteOnly && !form.isQuoteOnly)}
                  hint="Historical invoices keep their frozen snapshots when plan prices change."
                >
                  <Input
                    required={Boolean(editingPlan?.isQuoteOnly && !form.isQuoteOnly)}
                    placeholder="Reference commercial approval or pricing update…"
                    value={form.reason}
                    onChange={e => setForm(prev => ({ ...prev, reason: e.target.value }))}
                  />
                </FormField>
              </div>
            )}
          </ModalBody>
          <ModalFooter
            onCancel={() => {
              if (!saving) setEditorMode(null);
            }}
            submitLabel={editorMode === 'create' ? 'Create plan' : 'Save changes'}
            busy={saving}
            disabled={
              saving ||
              (impactsActiveSubscribers && (!form.applyToExistingSubscribers || form.reason.trim().length < 3)) ||
              Boolean(editorMode === 'edit' && editingPlan?.isQuoteOnly && !form.isQuoteOnly && form.reason.trim().length < 3)
            }
          />
        </form>
      </ModalShell>

      {/* Activate / Deactivate Confirmation Modal */}
      <ModalShell
        open={Boolean(togglePlan)}
        onClose={() => {
          if (!toggleBusy) setTogglePlan(null);
        }}
        titleId={toggleTitleId}
        size="md"
        overlayZIndex={75}
      >
        <ModalHeader
          titleId={toggleTitleId}
          title={togglePlan?.nextActive ? 'Activate plan' : 'Deactivate plan'}
          subtitle={togglePlan ? `${togglePlan.plan.displayName} (${togglePlan.plan.slug})` : undefined}
          tone={togglePlan?.nextActive ? 'emerald' : 'rose'}
          onClose={() => {
            if (!toggleBusy) setTogglePlan(null);
          }}
        />
        <form onSubmit={handleConfirmToggle} className="flex flex-col">
          <ModalBody>
            <InlineAlert tone={togglePlan?.nextActive ? 'info' : 'warning'}>
              {togglePlan?.nextActive
                ? 'Activating this plan allows new assignments and payment verifications referencing it.'
                : `Deactivating this plan blocks new activations, assignments, and payment approvals referencing it. Active subscribers on record: ${togglePlan?.plan.activeSubscriberCount ?? 0}.`}
            </InlineAlert>
            {toggleError && <InlineAlert tone="error">{toggleError}</InlineAlert>}
            <FormField label="Administrative reason" required>
              <Textarea
                rows={3}
                required
                value={toggleReason}
                onChange={e => setToggleReason(e.target.value)}
                placeholder="Reason for changing plan availability…"
              />
            </FormField>
            <label className="flex items-start gap-2 text-caption text-slate-800 dark:text-slate-200">
              <input
                type="checkbox"
                checked={toggleConfirmed}
                onChange={e => setToggleConfirmed(e.target.checked)}
                className="mt-0.5 h-4 w-4 rounded border-slate-300 text-brand-600"
              />
              <span>
                I confirm I want to {togglePlan?.nextActive ? 'activate' : 'deactivate'} this plan.
              </span>
            </label>
          </ModalBody>
          <ModalFooter
            onCancel={() => {
              if (!toggleBusy) setTogglePlan(null);
            }}
            submitLabel={togglePlan?.nextActive ? 'Confirm activate' : 'Confirm deactivate'}
            tone={togglePlan?.nextActive ? 'brand' : 'rose'}
            busy={toggleBusy}
            disabled={toggleBusy || !toggleConfirmed || toggleReason.trim().length < 3}
          />
        </form>
      </ModalShell>
    </div>
  );
};
