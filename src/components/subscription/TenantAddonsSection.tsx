import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Package,
  RotateCcw,
} from 'lucide-react';
import {
  generateTenantIdempotencyKey,
  tenantSubscriptionsApi,
  type TenantAddonCatalogueItem,
  type TenantAddonCatalogueResponse,
  type TenantAddonPreviewResponse,
  type TenantCurrentSubscriptionResponse,
  type TenantOwnedAddonRecord,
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
  StatusBadge,
  Textarea,
} from '../common/ui';
import {
  extractTenantApiError,
  formatAddonBillingPeriodLabel,
  formatMoneyStrict,
  formatShortDate,
  getAddonStatusMeta,
} from './tenantSubscriptionHelpers';

interface TenantAddonsSectionProps {
  current: TenantCurrentSubscriptionResponse;
  refreshTick: number;
  onMutated: (message: string, options?: { openBilling?: boolean }) => void;
  onOpenBilling: () => void;
}

export const TenantAddonsSection: React.FC<TenantAddonsSectionProps> = ({
  current,
  refreshTick,
  onMutated,
  onOpenBilling,
}) => {
  const [data, setData] = useState<TenantAddonCatalogueResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Preview & Purchase modal
  const [selectedAddon, setSelectedAddon] = useState<TenantAddonCatalogueItem | null>(null);
  const [selectedCycle, setSelectedCycle] = useState<'monthly' | 'annual' | 'one_time'>('monthly');
  const [quantity, setQuantity] = useState(1);
  const [preview, setPreview] = useState<TenantAddonPreviewResponse | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [purchaseBusy, setPurchaseBusy] = useState(false);
  const [purchaseError, setPurchaseError] = useState<string | null>(null);
  const [idempotencyKey, setIdempotencyKey] = useState('');
  const purchaseInFlightRef = useRef(false);
  const previewTitleId = useId();

  // Cancel-at-period-end modal
  const [cancellingAddon, setCancellingAddon] = useState<TenantOwnedAddonRecord | null>(null);
  const [cancelReason, setCancelReason] = useState('');
  const [cancelBusy, setCancelBusy] = useState(false);
  const [cancelError, setCancelError] = useState<string | null>(null);
  const cancelTitleId = useId();

  const [resumingId, setResumingId] = useState<number | null>(null);

  const canManage = current.authority.canManageBilling;

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await tenantSubscriptionsApi.listAddons();
      setData(res);
    } catch (err) {
      const info = extractTenantApiError(err);
      setError(info.code ? `${info.message} (${info.code})` : info.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (canManage) {
      void loadData();
    } else {
      setLoading(false);
    }
  }, [canManage, loadData, refreshTick]);

  const fetchPreview = useCallback(
    async (
      addonSlug: string,
      billingCycle: 'monthly' | 'annual' | 'one_time',
      qty: number
    ) => {
      setPreviewLoading(true);
      setPreviewError(null);
      setPreview(null);
      try {
        const res = await tenantSubscriptionsApi.previewAddonPurchase({
          addonSlug,
          billingCycle,
          quantity: qty,
        });
        setPreview(res);
      } catch (err) {
        const info = extractTenantApiError(err);
        setPreviewError(info.code ? `${info.message} (${info.code})` : info.message);
      } finally {
        setPreviewLoading(false);
      }
    },
    []
  );

  const openPurchaseModal = (addon: TenantAddonCatalogueItem) => {
    const defaultCycle =
      addon.billingPeriod === 'one_time'
        ? 'one_time'
        : data?.billingCycle === 'annual' && addon.allowedBillingCycles.includes('annual')
          ? 'annual'
          : addon.allowedBillingCycles[0] ?? 'monthly';
    setSelectedAddon(addon);
    setSelectedCycle(defaultCycle);
    setQuantity(1);
    setPurchaseError(null);
    setIdempotencyKey(generateTenantIdempotencyKey('addon', addon.slug));
    void fetchPreview(addon.slug, defaultCycle, 1);
  };

  const handleCycleChange = (nextCycle: 'monthly' | 'annual' | 'one_time') => {
    if (!selectedAddon) return;
    setSelectedCycle(nextCycle);
    setIdempotencyKey(generateTenantIdempotencyKey('addon', selectedAddon.slug));
    void fetchPreview(selectedAddon.slug, nextCycle, quantity);
  };

  const handleQuantityChange = (raw: string) => {
    if (!selectedAddon) return;
    const nextQty = Math.max(1, Math.min(1000, Math.floor(Number(raw) || 1)));
    setQuantity(nextQty);
    setIdempotencyKey(generateTenantIdempotencyKey('addon', selectedAddon.slug));
    void fetchPreview(selectedAddon.slug, selectedCycle, nextQty);
  };

  const handleRequestInvoice = async () => {
    if (!selectedAddon || purchaseInFlightRef.current || purchaseBusy || !preview) return;
    purchaseInFlightRef.current = true;
    setPurchaseBusy(true);
    setPurchaseError(null);
    try {
      const res = await tenantSubscriptionsApi.purchaseAddon({
        addonSlug: selectedAddon.slug,
        billingCycle: selectedCycle,
        quantity,
        idempotencyKey,
      });
      const invNo = res.invoice.invoice_number;
      setSelectedAddon(null);
      await loadData();
      onMutated(
        `Invoice ${invNo} created. Submit your payment proof in Invoices & Payments — this add-on activates once payment is approved.`,
        { openBilling: true }
      );
    } catch (err) {
      const info = extractTenantApiError(err);
      setPurchaseError(info.code ? `${info.message} (${info.code})` : info.message);
    } finally {
      purchaseInFlightRef.current = false;
      setPurchaseBusy(false);
    }
  };

  const handleConfirmCancel = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!cancellingAddon) return;
    setCancelBusy(true);
    setCancelError(null);
    try {
      await tenantSubscriptionsApi.cancelAddonAtPeriodEnd(
        cancellingAddon.id,
        cancelReason.trim() || undefined
      );
      const name = cancellingAddon.addonDisplayName;
      setCancellingAddon(null);
      setCancelReason('');
      await loadData();
      onMutated(`Add-on "${name}" will cancel at the end of the current period.`);
    } catch (err) {
      const info = extractTenantApiError(err);
      setCancelError(info.code ? `${info.message} (${info.code})` : info.message);
    } finally {
      setCancelBusy(false);
    }
  };

  const handleResume = async (addon: TenantOwnedAddonRecord) => {
    setResumingId(addon.id);
    setError(null);
    try {
      await tenantSubscriptionsApi.resumeAddon(addon.id, 'Cancellation withdrawn before period end');
      await loadData();
      onMutated(`Add-on "${addon.addonDisplayName}" will continue renewing.`);
    } catch (err) {
      const info = extractTenantApiError(err);
      setError(info.code ? `${info.message} (${info.code})` : info.message);
    } finally {
      setResumingId(null);
    }
  };

  if (!canManage) {
    return (
      <InlineAlert tone="info">
        Only the workspace owner or delegated billing administrator can view or purchase add-ons.
      </InlineAlert>
    );
  }

  if (loading) {
    return (
      <Panel className="p-6">
        <LoadingState label="Loading available add-ons…" rows={4} />
      </Panel>
    );
  }

  if (error) {
    return <ErrorState message={error} onRetry={() => void loadData()} />;
  }

  const owned = data?.ownedAddons ?? [];
  const catalogue = data?.catalogue ?? [];

  return (
    <div className="space-y-6">
      <div>
        <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
          Add-ons & Optional Modules
        </h3>
        <p className="text-caption text-slate-600 dark:text-slate-400">
          Add-ons are prorated for the remainder of your billing period and unlock only after payment proof is verified.
        </p>
      </div>

      {/* Owned / Active Add-ons */}
      <Panel
        title="Your add-ons"
        description="Active and past add-on records linked to your subscription."
        bodyClassName="p-0"
      >
        {owned.length === 0 ? (
          <div className="p-6 text-caption text-slate-600 dark:text-slate-400">
            You do not have any add-ons yet.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200 text-left text-caption dark:divide-slate-700/70">
              <thead className="bg-slate-50 text-[11px] font-semibold uppercase tracking-wide text-slate-600 dark:bg-slate-800/70 dark:text-slate-300">
                <tr>
                  <th className="px-4 py-2.5">Add-on</th>
                  <th className="px-4 py-2.5">Billing</th>
                  <th className="px-4 py-2.5">Price</th>
                  <th className="px-4 py-2.5">Valid until</th>
                  <th className="px-4 py-2.5">Status</th>
                  <th className="px-4 py-2.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-700/60">
                {owned.map(item => {
                  const statusMeta = getAddonStatusMeta(item.status, item.cancelAtPeriodEnd);
                  return (
                    <tr key={item.id}>
                      <td className="px-4 py-3 align-top">
                        <div className="font-semibold text-slate-900 dark:text-slate-100">
                          {item.addonDisplayName}
                          {item.quantity > 1 && (
                            <span className="ml-1.5 font-normal text-slate-500">
                              ×{item.quantity}
                            </span>
                          )}
                        </div>
                        <div className="font-mono text-[11px] text-slate-500">
                          {item.addonSlug}
                        </div>
                        {item.planChangeStatus && item.planChangeNote && (
                          <div className="mt-1.5 flex items-start gap-1.5 rounded border border-amber-200 bg-amber-50 px-2 py-1 text-[11px] text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
                            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                            <span>{item.planChangeNote}</span>
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3 align-top whitespace-nowrap capitalize text-slate-700 dark:text-slate-300">
                        {item.billingCycle ? item.billingCycle.replace('_', '-') : 'Legacy'}
                      </td>
                      <td className="px-4 py-3 align-top whitespace-nowrap tabular-nums text-slate-900 dark:text-slate-100">
                        {item.unitPrice ? formatMoneyStrict(item.unitPrice, item.currency || 'MWK') : '—'}
                      </td>
                      <td className="px-4 py-3 align-top whitespace-nowrap text-slate-700 dark:text-slate-300">
                        {item.expiresAt ? formatShortDate(item.expiresAt) : 'Ongoing'}
                      </td>
                      <td className="px-4 py-3 align-top whitespace-nowrap">
                        <StatusBadge tone={statusMeta.tone}>{statusMeta.label}</StatusBadge>
                      </td>
                      <td className="px-4 py-3 align-top text-right whitespace-nowrap">
                        {item.status === 'active' &&
                          item.isRecurring &&
                          item.billingCycle !== 'one_time' &&
                          (!item.cancelAtPeriodEnd ? (
                            <Button
                              variant="secondary"
                              size="sm"
                              onClick={() => {
                                setCancellingAddon(item);
                                setCancelReason('');
                                setCancelError(null);
                              }}
                            >
                              Cancel at period end
                            </Button>
                          ) : item.addonIsActive && !item.addonRetiredAt ? (
                            <Button
                              variant="secondary"
                              size="sm"
                              disabled={resumingId === item.id}
                              icon={<RotateCcw className="h-3.5 w-3.5" />}
                              onClick={() => void handleResume(item)}
                            >
                              {resumingId === item.id ? 'Resuming…' : 'Resume renewal'}
                            </Button>
                          ) : null)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Panel>

      {/* Browse Catalogue */}
      <div className="space-y-3">
        <h4 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
          Available catalogue
        </h4>
        {catalogue.length === 0 ? (
          <Panel className="p-6">
            <EmptyState
              icon={<Package className="h-6 w-6" />}
              title="No add-ons available"
              description="Check back later for optional modules and capacity packs."
            />
          </Panel>
        ) : (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {catalogue.map(addon => {
              const configuredCycles = addon.allowedBillingCycles.filter(
                c => addon.prices[c]?.isConfigured
              );
              const isUnpriced = configuredCycles.length === 0;
              return (
                <Panel key={addon.id} className="flex flex-col justify-between gap-4 p-4">
                  <div className="space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                          {addon.displayName}
                        </div>
                        <div className="font-mono text-[11px] text-slate-500">
                          {addon.slug}
                        </div>
                      </div>
                      {addon.eligibility.includedInPlan ? (
                        <StatusBadge tone="info">Included in plan</StatusBadge>
                      ) : addon.eligibility.code === 'ADDON_ALREADY_ACTIVE' ? (
                        <StatusBadge tone="success">Active</StatusBadge>
                      ) : addon.retiredAt || !addon.isActive ? (
                        <StatusBadge tone="neutral">Retired</StatusBadge>
                      ) : isUnpriced ? (
                        <StatusBadge tone="warning">Price pending</StatusBadge>
                      ) : !addon.eligibility.allowed ? (
                        <StatusBadge tone="neutral">Unavailable</StatusBadge>
                      ) : (
                        <StatusBadge tone="success">Available</StatusBadge>
                      )}
                    </div>

                    {addon.description && (
                      <p className="text-caption text-slate-600 dark:text-slate-400">
                        {addon.description}
                      </p>
                    )}

                    <div className="space-y-1 text-caption">
                      <div className="text-slate-500">
                        Billing: {formatAddonBillingPeriodLabel(addon.billingPeriod)}
                      </div>
                      {addon.allowedBillingCycles.map(cycle => {
                        const p = addon.prices[cycle];
                        return (
                          <div key={cycle} className="flex items-center justify-between gap-2">
                            <span className="capitalize text-slate-600 dark:text-slate-400">
                              {cycle.replace('_', '-')} rate
                            </span>
                            <span className="font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                              {p?.isConfigured
                                ? formatMoneyStrict(p.unitPrice, p.currency)
                                : 'Pricing not yet configured'}
                            </span>
                          </div>
                        );
                      })}
                    </div>

                    {addon.grantedEntitlements.length > 0 && (
                      <div className="pt-1 text-[11px] text-slate-600 dark:text-slate-400">
                        <span className="font-medium text-slate-700 dark:text-slate-300">
                          Unlocks:{' '}
                        </span>
                        <span className="font-mono">{addon.grantedEntitlements.join(', ')}</span>
                      </div>
                    )}

                    {addon.openInvoice && (
                      <InlineAlert tone="info">
                        <div className="flex flex-wrap items-center justify-between gap-2 text-caption">
                          <span>
                            Open invoice <strong>{addon.openInvoice.invoiceNumber}</strong> (
                            {formatMoneyStrict(
                              addon.openInvoice.totalAmount,
                              addon.openInvoice.currency
                            )}
                            )
                          </span>
                          <Button variant="secondary" size="sm" onClick={onOpenBilling}>
                            Pay invoice
                          </Button>
                        </div>
                      </InlineAlert>
                    )}

                    {!addon.eligibility.allowed && addon.eligibility.reason && (
                      <p className="text-[11px] text-slate-500 dark:text-slate-400">
                        {addon.eligibility.reason}
                      </p>
                    )}
                  </div>

                  <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                    {addon.openInvoice ? (
                      <Button variant="primary" size="sm" onClick={onOpenBilling}>
                        Go to Invoices & Payments
                      </Button>
                    ) : (
                      <Button
                        variant="primary"
                        size="sm"
                        disabled={!addon.eligibility.allowed || isUnpriced}
                        onClick={() => openPurchaseModal(addon)}
                      >
                        {isUnpriced ? 'Price pending' : 'Preview & request invoice'}
                      </Button>
                    )}
                  </div>
                </Panel>
              );
            })}
          </div>
        )}
      </div>

      {/* Prorated Preview & Purchase Modal */}
      <ModalShell
        open={selectedAddon !== null}
        onClose={() => !purchaseBusy && setSelectedAddon(null)}
        titleId={previewTitleId}
        size="md"
      >
        <ModalHeader
          titleId={previewTitleId}
          title={selectedAddon ? `Add ${selectedAddon.displayName}` : 'Add-on preview'}
          subtitle="Review the prorated amount for your current period before requesting an invoice."
          onClose={() => !purchaseBusy && setSelectedAddon(null)}
        />
        <ModalBody className="space-y-4">
          {purchaseError && <InlineAlert tone="error">{purchaseError}</InlineAlert>}

          {selectedAddon && selectedAddon.allowedBillingCycles.length > 1 && (
            <FormField label="Billing cycle">
              <select
                value={selectedCycle}
                onChange={e =>
                  handleCycleChange(e.target.value as 'monthly' | 'annual' | 'one_time')
                }
                className="input-base w-full"
              >
                {selectedAddon.allowedBillingCycles.map(c => (
                  <option key={c} value={c}>
                    {c.replace('_', '-')}
                  </option>
                ))}
              </select>
            </FormField>
          )}

          {selectedAddon?.allowMultiple && (
            <FormField label="Quantity">
              <Input
                type="number"
                min={1}
                max={1000}
                value={quantity}
                onChange={e => handleQuantityChange(e.target.value)}
              />
            </FormField>
          )}

          {previewLoading && <LoadingState label="Calculating prorated quote…" rows={2} />}
          {previewError && <InlineAlert tone="warning">{previewError}</InlineAlert>}

          {preview && !previewLoading && (
            <div className="space-y-2 rounded-lg border border-slate-200 bg-slate-50/70 p-3 text-caption dark:border-slate-700 dark:bg-slate-800/50">
              <div className="flex justify-between">
                <span className="text-slate-600 dark:text-slate-400">List rate</span>
                <span className="tabular-nums font-medium text-slate-900 dark:text-slate-100">
                  {formatMoneyStrict(preview.unitPrice, preview.currency)}
                </span>
              </div>
              {preview.proration.isProrated && (
                <div className="flex justify-between">
                  <span className="text-slate-600 dark:text-slate-400">Remaining period</span>
                  <span className="tabular-nums text-slate-900 dark:text-slate-100">
                    {preview.proration.remainingDays} / {preview.proration.totalDays} days
                  </span>
                </div>
              )}
              <div className="flex justify-between border-t border-slate-200 pt-2 text-sm font-semibold dark:border-slate-700">
                <span>Invoice total</span>
                <span className="tabular-nums">
                  {formatMoneyStrict(preview.proration.proratedAmount, preview.currency)}
                </span>
              </div>
              <div className="text-[11px] text-slate-500">
                {preview.proration.isProrated
                  ? `Prorated (${preview.proration.remainingDays} of ${preview.proration.totalDays} days remaining) from ${formatMoneyStrict(preview.proration.fullPeriodAmount, preview.currency)} full-period amount.`
                  : `Full amount for ${preview.proration.quantity} × ${formatMoneyStrict(preview.unitPrice, preview.currency)}.`}
              </div>
              <div className="flex items-start gap-1.5 pt-1 text-[11px] text-slate-600 dark:text-slate-400">
                <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600" />
                <span>
                  Entitlements activate only after you upload payment proof and the platform approves it.
                </span>
              </div>
            </div>
          )}
        </ModalBody>
        <ModalFooter
          onCancel={() => setSelectedAddon(null)}
          submitLabel="Request invoice"
          onSubmit={() => void handleRequestInvoice()}
          busy={purchaseBusy}
          disabled={purchaseBusy || previewLoading || !preview || Boolean(previewError)}
        />
      </ModalShell>

      {/* Cancel-at-period-end Modal */}
      <ModalShell
        open={cancellingAddon !== null}
        onClose={() => !cancelBusy && setCancellingAddon(null)}
        titleId={cancelTitleId}
        size="sm"
      >
        <form onSubmit={e => void handleConfirmCancel(e)}>
          <ModalHeader
            titleId={cancelTitleId}
            title={`Cancel "${cancellingAddon?.addonDisplayName ?? ''}"?`}
            subtitle={`Access remains active until ${formatShortDate(cancellingAddon?.expiresAt)}. It will be excluded from your next renewal invoice.`}
            onClose={() => !cancelBusy && setCancellingAddon(null)}
          />
          <ModalBody className="space-y-3">
            {cancelError && <InlineAlert tone="error">{cancelError}</InlineAlert>}
            <FormField label="Reason (optional)">
              <Textarea
                rows={2}
                value={cancelReason}
                onChange={e => setCancelReason(e.target.value)}
                placeholder="Optional note for your billing history"
              />
            </FormField>
          </ModalBody>
          <ModalFooter
            onCancel={() => setCancellingAddon(null)}
            submitLabel="Confirm cancel at period end"
            tone="rose"
            busy={cancelBusy}
            disabled={cancelBusy}
          />
        </form>
      </ModalShell>
    </div>
  );
};
