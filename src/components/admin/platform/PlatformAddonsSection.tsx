import React, { useCallback, useEffect, useId, useMemo, useState } from 'react';
import {
  Archive,
  Edit3,
  Package,
  Plus,
  RefreshCw,
  RotateCcw,
} from 'lucide-react';
import {
  platformSubscriptionsApi,
  type AddonBillingPeriod,
  type AddonType,
  type PlatformAddonView,
  type PlatformPlan,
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
  extractApiErrorInfo,
  formatDateTime,
  formatMoneyString,
} from './subscriptionUiHelpers';
import {
  formatAddonBillingPeriodLabel,
  isPriceConfigured,
} from '../../subscription/tenantSubscriptionHelpers';

interface PlatformAddonsSectionProps {
  plans: PlatformPlan[];
  refreshTick: number;
  onAddonMutated: (message: string) => void;
}

interface AddonFormState {
  slug: string;
  displayName: string;
  description: string;
  addonType: AddonType;
  billingPeriod: AddonBillingPeriod;
  currency: string;
  monthlyPrice: string;
  annualPrice: string;
  oneTimePrice: string;
  compatibleTiers: string[];
  requiredEntitlementsText: string;
  grantedEntitlementsText: string;
  allowMultiple: boolean;
  effectiveFrom: string;
  notifyTenants: boolean;
  reason: string;
}

function emptyAddonForm(defaultTiers: string[]): AddonFormState {
  return {
    slug: '',
    displayName: '',
    description: '',
    addonType: 'module',
    billingPeriod: 'both',
    currency: 'MWK',
    monthlyPrice: '',
    annualPrice: '',
    oneTimePrice: '',
    compatibleTiers: defaultTiers.length > 0 ? defaultTiers : ['gold'],
    requiredEntitlementsText: '',
    grantedEntitlementsText: '',
    allowMultiple: false,
    effectiveFrom: '',
    notifyTenants: false,
    reason: '',
  };
}

function addonToForm(addon: PlatformAddonView): AddonFormState {
  return {
    slug: addon.slug,
    displayName: addon.displayName,
    description: addon.description ?? '',
    addonType: addon.addonType,
    billingPeriod: addon.billingPeriod,
    currency: addon.currency,
    monthlyPrice: addon.effectiveMonthlyPrice,
    annualPrice: addon.effectiveAnnualPrice,
    oneTimePrice: addon.effectiveOneTimePrice,
    compatibleTiers: [...addon.compatibleTiers],
    requiredEntitlementsText: addon.requiredEntitlements.join(', '),
    grantedEntitlementsText: addon.grantedEntitlements.join(', '),
    allowMultiple: addon.allowMultiple,
    effectiveFrom: '',
    notifyTenants: false,
    reason: '',
  };
}

function splitKeys(raw: string): string[] {
  return Array.from(
    new Set(
      raw
        .split(/[\s,]+/)
        .map(s => s.trim())
        .filter(Boolean)
    )
  );
}

function isAddonUnpriced(addon: PlatformAddonView): boolean {
  if (addon.billingPeriod === 'one_time') {
    return !isPriceConfigured(addon.effectiveOneTimePrice);
  }
  if (addon.billingPeriod === 'monthly') {
    return !isPriceConfigured(addon.effectiveMonthlyPrice);
  }
  if (addon.billingPeriod === 'annual') {
    return !isPriceConfigured(addon.effectiveAnnualPrice);
  }
  return (
    !isPriceConfigured(addon.effectiveMonthlyPrice) &&
    !isPriceConfigured(addon.effectiveAnnualPrice)
  );
}

export const PlatformAddonsSection: React.FC<PlatformAddonsSectionProps> = ({
  plans,
  refreshTick,
  onAddonMutated,
}) => {
  const [addons, setAddons] = useState<PlatformAddonView[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showRetired, setShowRetired] = useState(true);

  const [editorMode, setEditorMode] = useState<'create' | 'edit' | null>(null);
  const [editingAddon, setEditingAddon] = useState<PlatformAddonView | null>(null);
  const [form, setForm] = useState<AddonFormState>(() => emptyAddonForm(['gold']));
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const editorTitleId = useId();

  const [retiringAddon, setRetiringAddon] = useState<PlatformAddonView | null>(null);
  const [retireReason, setRetireReason] = useState('');
  const [retireBusy, setRetireBusy] = useState(false);
  const [retireError, setRetireError] = useState<string | null>(null);
  const retireTitleId = useId();

  const availablePlanSlugs = useMemo(
    () =>
      plans.length > 0
        ? plans.map(p => ({ slug: p.slug.toLowerCase(), label: p.displayName }))
        : [
            { slug: 'silver', label: 'Silver' },
            { slug: 'gold', label: 'Gold' },
            { slug: 'diamond', label: 'Diamond' },
          ],
    [plans]
  );

  const loadAddons = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await platformSubscriptionsApi.listAddons({ includeRetired: showRetired });
      setAddons(res.addons);
    } catch (err) {
      const info = extractApiErrorInfo(err);
      setError(info.code ? `${info.message} (${info.code})` : info.message);
    } finally {
      setLoading(false);
    }
  }, [showRetired]);

  useEffect(() => {
    void loadAddons();
  }, [loadAddons, refreshTick]);

  const unpricedCount = useMemo(
    () => addons.filter(a => a.isActive && !a.retiredAt && isAddonUnpriced(a)).length,
    [addons]
  );

  const openCreate = () => {
    setEditingAddon(null);
    setForm(emptyAddonForm(['gold']));
    setSaveError(null);
    setEditorMode('create');
  };

  const openEdit = (addon: PlatformAddonView) => {
    setEditingAddon(addon);
    setForm(addonToForm(addon));
    setSaveError(null);
    setEditorMode('edit');
  };

  const toggleTier = (slug: string) => {
    setForm(prev => {
      const exists = prev.compatibleTiers.includes(slug);
      return {
        ...prev,
        compatibleTiers: exists
          ? prev.compatibleTiers.filter(t => t !== slug)
          : [...prev.compatibleTiers, slug],
      };
    });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setSaveError(null);
    try {
      const requiredEntitlements = splitKeys(form.requiredEntitlementsText);
      const grantedEntitlements = splitKeys(form.grantedEntitlementsText);
      if (editorMode === 'create') {
        const res = await platformSubscriptionsApi.createAddon({
          slug: form.slug.trim().toLowerCase(),
          displayName: form.displayName.trim(),
          description: form.description.trim() || null,
          addonType: form.addonType,
          billingPeriod: form.billingPeriod,
          currency: form.currency.trim().toUpperCase() || 'MWK',
          monthlyPrice: form.billingPeriod === 'one_time' ? undefined : form.monthlyPrice || '0.00',
          annualPrice: form.billingPeriod === 'one_time' ? undefined : form.annualPrice || '0.00',
          oneTimePrice: form.billingPeriod === 'one_time' ? form.oneTimePrice || '0.00' : undefined,
          compatibleTiers: form.compatibleTiers,
          requiredEntitlements,
          grantedEntitlements,
          allowMultiple: form.allowMultiple,
          reason: form.reason.trim() || null,
        });
        setEditorMode(null);
        await loadAddons();
        onAddonMutated(`Add-on "${res.addon.displayName}" created.`);
      } else if (editorMode === 'edit' && editingAddon) {
        const res = await platformSubscriptionsApi.updateAddon(editingAddon.id, {
          displayName: form.displayName.trim(),
          description: form.description.trim() || null,
          billingPeriod: form.billingPeriod,
          compatibleTiers: form.compatibleTiers,
          requiredEntitlements,
          grantedEntitlements,
          allowMultiple: form.allowMultiple,
          monthlyPrice:
            form.billingPeriod === 'monthly' || form.billingPeriod === 'both'
              ? form.monthlyPrice || '0.00'
              : undefined,
          annualPrice:
            form.billingPeriod === 'annual' || form.billingPeriod === 'both'
              ? form.annualPrice || '0.00'
              : undefined,
          oneTimePrice:
            form.billingPeriod === 'one_time' ? form.oneTimePrice || '0.00' : undefined,
          effectiveFrom: form.effectiveFrom ? new Date(form.effectiveFrom).toISOString() : null,
          notifyTenants: form.notifyTenants,
          reason: form.reason.trim() || null,
        });
        const scheduledCount = res.priceChanges.filter(p => !p.appliedImmediately).length;
        setEditorMode(null);
        await loadAddons();
        onAddonMutated(
          scheduledCount > 0
            ? `Add-on "${res.addon.displayName}" updated (${scheduledCount} scheduled price change${scheduledCount === 1 ? '' : 's'}).`
            : `Add-on "${res.addon.displayName}" updated.`
        );
      }
    } catch (err) {
      const info = extractApiErrorInfo(err);
      setSaveError(info.code ? `${info.message} (${info.code})` : info.message);
    } finally {
      setSaving(false);
    }
  };

  const handleConfirmRetire = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!retiringAddon) return;
    setRetireBusy(true);
    setRetireError(null);
    try {
      await platformSubscriptionsApi.retireAddon(retiringAddon.id, retireReason.trim());
      const name = retiringAddon.displayName;
      setRetiringAddon(null);
      setRetireReason('');
      await loadAddons();
      onAddonMutated(`Add-on "${name}" retired. Existing holders remain active until period end.`);
    } catch (err) {
      const info = extractApiErrorInfo(err);
      setRetireError(info.code ? `${info.message} (${info.code})` : info.message);
    } finally {
      setRetireBusy(false);
    }
  };

  const handleReactivate = async (addon: PlatformAddonView) => {
    setError(null);
    try {
      await platformSubscriptionsApi.reactivateAddon(addon.id, 'Reactivated from catalogue');
      await loadAddons();
      onAddonMutated(`Add-on "${addon.displayName}" reactivated for new purchases.`);
    } catch (err) {
      const info = extractApiErrorInfo(err);
      setError(info.code ? `${info.message} (${info.code})` : info.message);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Add-ons Catalogue
          </h3>
          <p className="text-caption text-slate-600 dark:text-slate-400">
            Manage purchasable modules and allowances with versioned pricing (30-day minimum notice for increases).
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-1.5 text-caption text-slate-700 dark:text-slate-300">
            <input
              type="checkbox"
              checked={showRetired}
              onChange={e => setShowRetired(e.target.checked)}
              className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
            />
            Show retired
          </label>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void loadAddons()}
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
            New add-on
          </Button>
        </div>
      </div>

      {unpricedCount > 0 && (
        <InlineAlert tone="warning">
          <strong>
            {unpricedCount} active add-on{unpricedCount === 1 ? ' has' : 's have'} no price configured.
          </strong>{' '}
          Purchases fail closed until a positive price is set.
        </InlineAlert>
      )}

      {error && <ErrorState message={error} onRetry={() => void loadAddons()} />}

      <Panel bodyClassName="p-0">
        {loading ? (
          <div className="p-6">
            <LoadingState label="Loading add-ons catalogue…" rows={4} />
          </div>
        ) : addons.length === 0 ? (
          <div className="p-6">
            <EmptyState
              icon={<Package className="h-6 w-6" />}
              title="No add-ons configured"
              description="Create a catalogue add-on to let eligible tenants purchase optional modules or allowances."
              action={
                <Button variant="primary" size="sm" onClick={openCreate}>
                  New add-on
                </Button>
              }
            />
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200 text-left text-caption dark:divide-slate-700/70">
              <thead className="bg-slate-50 text-[11px] font-semibold uppercase tracking-wide text-slate-600 dark:bg-slate-800/70 dark:text-slate-300">
                <tr>
                  <th className="px-3 py-2.5">Add-on</th>
                  <th className="px-3 py-2.5">Billing</th>
                  <th className="px-3 py-2.5">Prices</th>
                  <th className="px-3 py-2.5">Plans</th>
                  <th className="px-3 py-2.5">Entitlements</th>
                  <th className="px-3 py-2.5 text-right">Active</th>
                  <th className="px-3 py-2.5">Status</th>
                  <th className="px-3 py-2.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-700/60">
                {addons.map(addon => {
                  const unpriced = addon.isActive && !addon.retiredAt && isAddonUnpriced(addon);
                  return (
                    <tr
                      key={addon.id}
                      className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40"
                    >
                      <td className="px-3 py-3 align-top">
                        <div className="font-semibold text-slate-900 dark:text-slate-100">
                          {addon.displayName}
                        </div>
                        <div className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                          {addon.slug}
                        </div>
                        {addon.description && (
                          <div className="mt-0.5 max-w-xs text-[11px] leading-relaxed text-slate-600 dark:text-slate-400">
                            {addon.description}
                          </div>
                        )}
                      </td>
                      <td className="px-3 py-3 align-top whitespace-nowrap text-slate-700 dark:text-slate-300">
                        <div>{formatAddonBillingPeriodLabel(addon.billingPeriod)}</div>
                        <div className="text-[11px] capitalize text-slate-500">
                          {addon.addonType}
                          {addon.allowMultiple ? ' · multi-qty' : ''}
                        </div>
                      </td>
                      <td className="px-3 py-3 align-top whitespace-nowrap">
                        {addon.billingPeriod === 'one_time' ? (
                          <div className="font-medium text-slate-900 dark:text-slate-100">
                            {isPriceConfigured(addon.effectiveOneTimePrice)
                              ? formatMoneyString(addon.effectiveOneTimePrice, addon.currency)
                              : 'Not set'}
                          </div>
                        ) : (
                          <div className="space-y-0.5">
                            {(addon.billingPeriod === 'monthly' || addon.billingPeriod === 'both') && (
                              <div>
                                <span className="text-slate-500">Monthly: </span>
                                <span className="font-medium text-slate-900 dark:text-slate-100">
                                  {isPriceConfigured(addon.effectiveMonthlyPrice)
                                    ? formatMoneyString(addon.effectiveMonthlyPrice, addon.currency)
                                    : 'Not set'}
                                </span>
                              </div>
                            )}
                            {(addon.billingPeriod === 'annual' || addon.billingPeriod === 'both') && (
                              <div>
                                <span className="text-slate-500">Annual: </span>
                                <span className="font-medium text-slate-900 dark:text-slate-100">
                                  {isPriceConfigured(addon.effectiveAnnualPrice)
                                    ? formatMoneyString(addon.effectiveAnnualPrice, addon.currency)
                                    : 'Not set'}
                                </span>
                              </div>
                            )}
                          </div>
                        )}
                        {addon.scheduledPriceChanges.length > 0 && (
                          <div className="mt-1 text-[11px] text-indigo-700 dark:text-indigo-300">
                            Scheduled:{' '}
                            {addon.scheduledPriceChanges
                              .map(
                                sc =>
                                  `${sc.billingCycle} ${formatMoneyString(sc.unitPrice, sc.currency)} on ${formatDateTime(sc.effectiveFrom).split(',')[0]}`
                              )
                              .join('; ')}
                          </div>
                        )}
                      </td>
                      <td className="px-3 py-3 align-top">
                        <div className="flex flex-wrap gap-1">
                          {addon.compatibleTiers.map(tier => (
                            <span
                              key={tier}
                              className="rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-[11px] font-medium capitalize text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
                            >
                              {tier}
                            </span>
                          ))}
                        </div>
                      </td>
                      <td className="px-3 py-3 align-top">
                        {addon.grantedEntitlements.length === 0 ? (
                          <span className="text-slate-400">—</span>
                        ) : (
                          <div className="space-y-0.5">
                            {addon.grantedEntitlements.map(ent => (
                              <div
                                key={ent}
                                className="font-mono text-[11px] text-slate-700 dark:text-slate-300"
                              >
                                {ent}
                              </div>
                            ))}
                          </div>
                        )}
                        {addon.requiredEntitlements.length > 0 && (
                          <div className="mt-1 text-[11px] text-slate-500">
                            Requires: {addon.requiredEntitlements.join(', ')}
                          </div>
                        )}
                      </td>
                      <td className="px-3 py-3 align-top text-right tabular-nums text-slate-900 dark:text-slate-100">
                        {addon.activeSubscriberCount}
                      </td>
                      <td className="px-3 py-3 align-top whitespace-nowrap">
                        <div className="flex flex-col items-start gap-1">
                          {!addon.isActive || addon.retiredAt ? (
                            <StatusBadge tone="neutral">Retired</StatusBadge>
                          ) : unpriced ? (
                            <StatusBadge tone="warning">Price required</StatusBadge>
                          ) : (
                            <StatusBadge tone="success">Active</StatusBadge>
                          )}
                        </div>
                      </td>
                      <td className="px-3 py-3 align-top text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          <Button
                            variant="secondary"
                            size="sm"
                            icon={<Edit3 className="h-3.5 w-3.5" />}
                            onClick={() => openEdit(addon)}
                          >
                            Edit
                          </Button>
                          {addon.isActive && !addon.retiredAt ? (
                            <Button
                              variant="ghost"
                              size="sm"
                              icon={<Archive className="h-3.5 w-3.5" />}
                              onClick={() => {
                                setRetiringAddon(addon);
                                setRetireReason('');
                                setRetireError(null);
                              }}
                            >
                              Retire
                            </Button>
                          ) : (
                            <Button
                              variant="secondary"
                              size="sm"
                              icon={<RotateCcw className="h-3.5 w-3.5" />}
                              onClick={() => void handleReactivate(addon)}
                            >
                              Reactivate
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

      {/* Create / Edit Add-on Modal */}
      <ModalShell
        open={editorMode !== null}
        onClose={() => !saving && setEditorMode(null)}
        titleId={editorTitleId}
        size="lg"
      >
        <form onSubmit={e => void handleSubmit(e)}>
          <ModalHeader
            titleId={editorTitleId}
            title={editorMode === 'create' ? 'Create add-on' : `Edit ${editingAddon?.displayName ?? 'add-on'}`}
            subtitle="Changes to pricing are recorded as immutable price versions; price increases require at least 30 days' notice."
            onClose={() => !saving && setEditorMode(null)}
          />
          <ModalBody className="max-h-[68vh] space-y-4 overflow-y-auto">
            {saveError && <InlineAlert tone="error">{saveError}</InlineAlert>}

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <FormField label="Add-on key" required hint="Lowercase letters, digits, dots, hyphens.">
                <Input
                  value={form.slug}
                  onChange={e => setForm(f => ({ ...f, slug: e.target.value }))}
                  placeholder="printing.exams.basic"
                  disabled={editorMode === 'edit'}
                  required
                />
              </FormField>
              <FormField label="Display name" required>
                <Input
                  value={form.displayName}
                  onChange={e => setForm(f => ({ ...f, displayName: e.target.value }))}
                  placeholder="Basic Examination Orders"
                  required
                />
              </FormField>
            </div>

            <FormField label="Description">
              <Textarea
                rows={2}
                value={form.description}
                onChange={e => setForm(f => ({ ...f, description: e.target.value }))}
                placeholder="What this add-on unlocks for eligible plans."
              />
            </FormField>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <FormField label="Type" required>
                <select
                  value={form.addonType}
                  disabled={editorMode === 'edit'}
                  onChange={e => setForm(f => ({ ...f, addonType: e.target.value as AddonType }))}
                  className="input-base w-full"
                >
                  <option value="module">Module</option>
                  <option value="seats">Extra seats</option>
                  <option value="storage">Extra storage</option>
                  <option value="ai_allowance">AI allowance</option>
                  <option value="ocr_allowance">OCR allowance</option>
                </select>
              </FormField>
              <FormField label="Billing period" required>
                <select
                  value={form.billingPeriod}
                  onChange={e =>
                    setForm(f => ({ ...f, billingPeriod: e.target.value as AddonBillingPeriod }))
                  }
                  className="input-base w-full"
                >
                  <option value="both">Monthly or annual</option>
                  <option value="monthly">Monthly only</option>
                  <option value="annual">Annual only</option>
                  <option value="one_time">One-time</option>
                </select>
              </FormField>
              <FormField label="Currency">
                <Input
                  value={form.currency}
                  disabled={editorMode === 'edit'}
                  onChange={e => setForm(f => ({ ...f, currency: e.target.value.toUpperCase() }))}
                  maxLength={3}
                />
              </FormField>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {form.billingPeriod === 'one_time' ? (
                <FormField label={`One-time price (${form.currency})`} required>
                  <Input
                    type="text"
                    inputMode="decimal"
                    value={form.oneTimePrice}
                    onChange={e => setForm(f => ({ ...f, oneTimePrice: e.target.value }))}
                    placeholder="0.00"
                  />
                </FormField>
              ) : (
                <>
                  {(form.billingPeriod === 'monthly' || form.billingPeriod === 'both') && (
                    <FormField label={`Monthly price (${form.currency})`}>
                      <Input
                        type="text"
                        inputMode="decimal"
                        value={form.monthlyPrice}
                        onChange={e => setForm(f => ({ ...f, monthlyPrice: e.target.value }))}
                        placeholder="0.00"
                      />
                    </FormField>
                  )}
                  {(form.billingPeriod === 'annual' || form.billingPeriod === 'both') && (
                    <FormField label={`Annual price (${form.currency})`}>
                      <Input
                        type="text"
                        inputMode="decimal"
                        value={form.annualPrice}
                        onChange={e => setForm(f => ({ ...f, annualPrice: e.target.value }))}
                        placeholder="0.00"
                      />
                    </FormField>
                  )}
                </>
              )}
            </div>

            {editorMode === 'edit' && (
              <div className="grid grid-cols-1 gap-3 rounded-lg border border-slate-200 bg-slate-50/60 p-3 sm:grid-cols-2 dark:border-slate-700 dark:bg-slate-800/40">
                <FormField
                  label="Price effective date"
                  hint="Required if increasing an existing price (min. 30 days ahead)."
                >
                  <Input
                    type="datetime-local"
                    value={form.effectiveFrom}
                    onChange={e => setForm(f => ({ ...f, effectiveFrom: e.target.value }))}
                  />
                </FormField>
                <div className="flex items-end pb-2">
                  <label className="flex items-center gap-2 text-caption text-slate-700 dark:text-slate-300">
                    <input
                      type="checkbox"
                      checked={form.notifyTenants}
                      onChange={e => setForm(f => ({ ...f, notifyTenants: e.target.checked }))}
                      className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                    />
                    Email active subscribers about price change
                  </label>
                </div>
              </div>
            )}

            <FormField label="Eligible plans" required>
              <div className="flex flex-wrap gap-3 pt-1">
                {availablePlanSlugs.map(p => (
                  <label
                    key={p.slug}
                    className="flex items-center gap-1.5 text-caption text-slate-700 dark:text-slate-300"
                  >
                    <input
                      type="checkbox"
                      checked={form.compatibleTiers.includes(p.slug)}
                      onChange={() => toggleTier(p.slug)}
                      className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                    />
                    {p.label}
                  </label>
                ))}
              </div>
            </FormField>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <FormField
                label="Granted entitlements"
                required={form.addonType === 'module'}
                hint="Comma-separated entitlement keys (e.g. printing.exams.basic)."
              >
                <Input
                  value={form.grantedEntitlementsText}
                  onChange={e => setForm(f => ({ ...f, grantedEntitlementsText: e.target.value }))}
                  placeholder="printing.exams.basic"
                />
              </FormField>
              <FormField
                label="Required entitlements"
                hint="Optional prerequisite keys on the tenant's plan."
              >
                <Input
                  value={form.requiredEntitlementsText}
                  onChange={e => setForm(f => ({ ...f, requiredEntitlementsText: e.target.value }))}
                  placeholder="printing.core"
                />
              </FormField>
            </div>

            <div className="flex flex-wrap items-center gap-4">
              <label className="flex items-center gap-2 text-caption text-slate-700 dark:text-slate-300">
                <input
                  type="checkbox"
                  checked={form.allowMultiple}
                  onChange={e => setForm(f => ({ ...f, allowMultiple: e.target.checked }))}
                  className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                />
                Allow multiple quantities per tenant
              </label>
            </div>

            <FormField label="Audit reason" hint="Recorded in the immutable audit log.">
              <Input
                value={form.reason}
                onChange={e => setForm(f => ({ ...f, reason: e.target.value }))}
                placeholder="Reason for creating or updating this add-on"
              />
            </FormField>
          </ModalBody>
          <ModalFooter
            onCancel={() => setEditorMode(null)}
            submitLabel={editorMode === 'create' ? 'Create add-on' : 'Save changes'}
            busy={saving}
            disabled={saving}
          />
        </form>
      </ModalShell>

      {/* Retire Add-on Modal */}
      <ModalShell
        open={retiringAddon !== null}
        onClose={() => !retireBusy && setRetiringAddon(null)}
        titleId={retireTitleId}
        size="sm"
      >
        <form onSubmit={e => void handleConfirmRetire(e)}>
          <ModalHeader
            titleId={retireTitleId}
            title={`Retire "${retiringAddon?.displayName ?? ''}"`}
            subtitle="Retiring stops new purchases and renewals while existing active subscribers keep access through their paid period."
            onClose={() => !retireBusy && setRetiringAddon(null)}
          />
          <ModalBody className="space-y-3">
            {retireError && <InlineAlert tone="error">{retireError}</InlineAlert>}
            <FormField label="Reason for retiring" required>
              <Textarea
                rows={3}
                value={retireReason}
                onChange={e => setRetireReason(e.target.value)}
                placeholder="Explain why this add-on is being retired"
                required
              />
            </FormField>
          </ModalBody>
          <ModalFooter
            onCancel={() => setRetiringAddon(null)}
            submitLabel="Retire add-on"
            tone="rose"
            busy={retireBusy}
            disabled={retireBusy || retireReason.trim().length < 3}
          />
        </form>
      </ModalShell>
    </div>
  );
};
