import React, { useCallback, useEffect, useId, useMemo, useState } from 'react';
import {
  platformSubscriptionsApi,
  type PlatformPlan,
  type PlatformSeatPolicy,
  type PriceVersionRow,
} from '../../../services/platformSubscriptionsApi';
import {
  Button,
  FormField,
  InlineAlert,
  Input,
  Panel,
  Select,
  StatusBadge,
} from '../../common/ui';
import { extractApiErrorInfo, formatDateTime, formatMoneyString } from './subscriptionUiHelpers';

interface PlatformSeatPolicyPanelProps {
  plans: PlatformPlan[];
  refreshTick?: number;
  onSaved?: (message: string) => void;
}

const SEAT_ITEM_KEY = 'extra_seat';

export const PlatformSeatPolicyPanel: React.FC<PlatformSeatPolicyPanelProps> = ({
  plans,
  refreshTick = 0,
  onSaved,
}) => {
  const maxId = useId();
  const ruleId = useId();
  const reasonId = useId();

  const priceCycleId = useId();
  const priceAmountId = useId();
  const priceEffectiveId = useId();
  const priceReasonId = useId();
  const priceNotifyId = useId();

  // Policy state
  const [policy, setPolicy] = useState<PlatformSeatPolicy | null>(null);
  const [selectedSlugs, setSelectedSlugs] = useState<string[]>([]);
  const [maxSeats, setMaxSeats] = useState('');
  const [prorationRule, setProrationRule] = useState('');
  const [reason, setReason] = useState('');
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Versioned pricing state
  const [versions, setVersions] = useState<PriceVersionRow[]>([]);
  const [minNoticeDays, setMinNoticeDays] = useState(30);
  const [pricesLoading, setPricesLoading] = useState(false);
  const [priceCycle, setPriceCycle] = useState<'monthly' | 'annual'>('monthly');
  const [priceAmount, setPriceAmount] = useState('');
  const [priceEffectiveFrom, setPriceEffectiveFrom] = useState('');
  const [priceReason, setPriceReason] = useState('');
  const [priceNotifyTenants, setPriceNotifyTenants] = useState(true);
  const [priceSaving, setPriceSaving] = useState(false);
  const [priceError, setPriceError] = useState<string | null>(null);
  const [priceNotice, setPriceNotice] = useState<string | null>(null);
  const [cancellingVersionId, setCancellingVersionId] = useState<number | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setPricesLoading(true);
    setError(null);
    setPriceError(null);
    try {
      const [policyRes, versionsRes] = await Promise.all([
        platformSubscriptionsApi.getSeatPolicy(),
        platformSubscriptionsApi.listPriceVersions({ itemType: 'seat', itemKey: SEAT_ITEM_KEY }),
      ]);
      const p = policyRes.policy;
      setPolicy(p);
      setSelectedSlugs(p.eligiblePlanSlugs ?? []);
      setMaxSeats(p.maxPurchasedSeats !== null ? String(p.maxPurchasedSeats) : '');
      setProrationRule(p.prorationRule ?? '');
      setVersions(versionsRes.versions ?? []);
      if (typeof versionsRes.minPriceIncreaseNoticeDays === 'number') {
        setMinNoticeDays(versionsRes.minPriceIncreaseNoticeDays);
      }
    } catch (err) {
      const info = extractApiErrorInfo(err);
      setError(info.message || 'Unable to load extra seat policy and pricing.');
    } finally {
      setLoading(false);
      setPricesLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load, refreshTick]);

  const activeByCycle = useMemo(() => {
    const pick = (cycle: 'monthly' | 'annual') =>
      versions
        .filter(v => v.billingCycle === cycle && v.status === 'active')
        .sort((a, b) => b.versionNumber - a.versionNumber)[0] ?? null;
    return {
      monthly: pick('monthly'),
      annual: pick('annual'),
    };
  }, [versions]);

  const scheduledByCycle = useMemo(() => {
    const pick = (cycle: 'monthly' | 'annual') =>
      versions
        .filter(v => v.billingCycle === cycle && v.status === 'scheduled')
        .sort((a, b) => new Date(a.effectiveFrom).getTime() - new Date(b.effectiveFrom).getTime())[0] ??
      null;
    return {
      monthly: pick('monthly'),
      annual: pick('annual'),
    };
  }, [versions]);

  const toggleSlug = (slug: string) => {
    const key = slug.toLowerCase();
    setSelectedSlugs(prev => (prev.includes(key) ? prev.filter(s => s !== key) : [...prev, key]));
  };

  const handleSavePolicy = async () => {
    if (reason.trim().length < 3) {
      setError('Provide a reason of at least 3 characters for auditing.');
      return;
    }
    const parsedMax = maxSeats.trim() === '' ? null : Number(maxSeats);
    if (parsedMax !== null && (!Number.isInteger(parsedMax) || parsedMax <= 0)) {
      setError('Maximum purchased seats must be a positive whole number or blank (unconfigured).');
      return;
    }
    const parsedRule =
      prorationRule === ''
        ? null
        : (prorationRule as 'daily_half_up' | 'full_period_no_proration' | 'first_day_next_period');

    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const res = await platformSubscriptionsApi.updateSeatPolicy({
        eligiblePlanSlugs: selectedSlugs.length > 0 ? selectedSlugs : null,
        maxPurchasedSeats: parsedMax,
        prorationRule: parsedRule,
        reason: reason.trim(),
      });
      setPolicy(res.policy);
      setReason('');
      const msg = res.policy.isConfigured
        ? 'Extra seat policy saved and active.'
        : `Extra seat policy saved (still missing: ${res.policy.missingFields.join(', ')}).`;
      setNotice(msg);
      onSaved?.(msg);
    } catch (err) {
      const info = extractApiErrorInfo(err);
      setError(info.message || 'Unable to save extra seat policy.');
    } finally {
      setSaving(false);
    }
  };

  const handleRecordPrice = async () => {
    const raw = priceAmount.trim();
    const numeric = Number(raw);
    if (!raw || !Number.isFinite(numeric) || numeric <= 0) {
      setPriceError('Enter a positive extra seat price greater than 0.00.');
      return;
    }
    if (priceReason.trim().length < 3) {
      setPriceError('Provide an audit reason of at least 3 characters.');
      return;
    }
    setPriceSaving(true);
    setPriceError(null);
    setPriceNotice(null);
    try {
      const res = await platformSubscriptionsApi.createPriceVersion({
        itemType: 'seat',
        itemKey: SEAT_ITEM_KEY,
        billingCycle: priceCycle,
        unitPrice: numeric.toFixed(2),
        currency: 'MWK',
        effectiveFrom: priceEffectiveFrom.trim() ? new Date(priceEffectiveFrom).toISOString() : null,
        notifyTenants: priceNotifyTenants,
        reason: priceReason.trim(),
      });
      setPriceAmount('');
      setPriceEffectiveFrom('');
      setPriceReason('');
      const msg = res.appliedImmediately
        ? `Extra seat ${priceCycle} price v${res.version.versionNumber} (${formatMoneyString(res.version.unitPrice, res.version.currency)}) is now active.`
        : `Extra seat ${priceCycle} price v${res.version.versionNumber} (${formatMoneyString(res.version.unitPrice, res.version.currency)}) scheduled for ${formatDateTime(res.version.effectiveFrom)}.`;
      setPriceNotice(msg);
      onSaved?.(msg);
      await load();
    } catch (err) {
      const info = extractApiErrorInfo(err);
      setPriceError(info.code ? `${info.message} (${info.code})` : info.message);
    } finally {
      setPriceSaving(false);
    }
  };

  const handleCancelScheduled = async (versionId: number) => {
    setCancellingVersionId(versionId);
    setPriceError(null);
    setPriceNotice(null);
    try {
      await platformSubscriptionsApi.cancelScheduledPriceVersion(
        versionId,
        'Cancelled scheduled extra seat price version from admin dashboard'
      );
      const msg = `Scheduled extra seat price version #${versionId} cancelled.`;
      setPriceNotice(msg);
      onSaved?.(msg);
      await load();
    } catch (err) {
      const info = extractApiErrorInfo(err);
      setPriceError(info.code ? `${info.message} (${info.code})` : info.message);
    } finally {
      setCancellingVersionId(null);
    }
  };

  const eligibleCandidates = plans.filter(p => !p.isQuoteOnly);
  const currentCyclePrice = activeByCycle[priceCycle];

  return (
    <div className="space-y-4">
      <Panel
        title="Extra seat policy & eligibility"
        description="Self-service extra seat purchasing fails closed until eligible plans, maximum quantity, proration rule, and 'extra_seat' pricing are all configured."
        actions={
          policy ? (
            <StatusBadge tone={policy.isConfigured ? 'success' : 'warning'} showIcon>
              {policy.isConfigured ? 'Configured' : 'Unconfigured (fail-closed)'}
            </StatusBadge>
          ) : undefined
        }
      >
        {error && (
          <div className="mb-3">
            <InlineAlert tone="error">{error}</InlineAlert>
          </div>
        )}
        {notice && (
          <div className="mb-3">
            <InlineAlert tone="success">{notice}</InlineAlert>
          </div>
        )}
        {loading && !policy ? (
          <p className="text-xs text-slate-500 dark:text-slate-400">Loading seat policy…</p>
        ) : (
          <div className="space-y-3 text-xs">
            <div>
              <div className="mb-1.5 font-medium text-slate-700 dark:text-slate-200">
                Eligible plans (self-service extra seats)
              </div>
              <div className="flex flex-wrap gap-3">
                {eligibleCandidates.map(plan => {
                  const key = plan.slug.toLowerCase();
                  return (
                    <label
                      key={plan.id}
                      className="flex items-center gap-1.5 text-slate-700 dark:text-slate-200"
                    >
                      <input
                        type="checkbox"
                        checked={selectedSlugs.includes(key)}
                        onChange={() => toggleSlug(key)}
                      />
                      <span>{plan.displayName}</span>
                    </label>
                  );
                })}
              </div>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <FormField label="Max purchased extra seats">
                <Input
                  id={maxId}
                  type="number"
                  min={1}
                  placeholder="Unconfigured"
                  value={maxSeats}
                  onChange={e => setMaxSeats(e.target.value)}
                />
              </FormField>
              <FormField label="Proration rule">
                <Select
                  id={ruleId}
                  value={prorationRule}
                  onChange={e => setProrationRule(e.target.value)}
                >
                  <option value="">Unconfigured (fail-closed)</option>
                  <option value="daily_half_up">Daily prorated (HALF_UP)</option>
                  <option value="full_period_no_proration">Full period (no proration)</option>
                  <option value="first_day_next_period">First day of next period</option>
                </Select>
              </FormField>
              <FormField label="Audit reason">
                <Input
                  id={reasonId}
                  placeholder="e.g. Approved seat policy"
                  value={reason}
                  onChange={e => setReason(e.target.value)}
                />
              </FormField>
            </div>
            <div>
              <Button
                variant="primary"
                size="sm"
                onClick={() => void handleSavePolicy()}
                disabled={saving}
              >
                {saving ? 'Saving…' : 'Save seat policy'}
              </Button>
            </div>
          </div>
        )}
      </Panel>

      <Panel
        title="Extra seat versioned pricing"
        description={`Configure immutable monthly and annual rates for item_type='seat', item_key='${SEAT_ITEM_KEY}'. Price increases require at least ${minNoticeDays} days' advance notice unless this is the initial price.`}
        actions={
          <StatusBadge
            tone={activeByCycle.monthly || activeByCycle.annual ? 'success' : 'warning'}
            showIcon
          >
            {activeByCycle.monthly || activeByCycle.annual ? 'Priced' : 'Unpriced (fail-closed)'}
          </StatusBadge>
        }
      >
        {priceError && (
          <div className="mb-3">
            <InlineAlert tone="error">{priceError}</InlineAlert>
          </div>
        )}
        {priceNotice && (
          <div className="mb-3">
            <InlineAlert tone="success">{priceNotice}</InlineAlert>
          </div>
        )}

        <div className="mb-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
          {(['monthly', 'annual'] as const).map(cycle => {
            const active = activeByCycle[cycle];
            const scheduled = scheduledByCycle[cycle];
            return (
              <div
                key={cycle}
                className="rounded-lg border border-slate-200 bg-slate-50/70 p-3 text-xs dark:border-slate-700 dark:bg-slate-800/40"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold capitalize text-slate-800 dark:text-slate-100">
                    {cycle} rate (per extra seat)
                  </span>
                  <StatusBadge tone={active ? 'success' : 'warning'}>
                    {active ? `v${active.versionNumber} active` : 'Not set'}
                  </StatusBadge>
                </div>
                <div className="mt-1 text-sm font-semibold tabular-nums text-slate-900 dark:text-slate-50">
                  {active ? formatMoneyString(active.unitPrice, active.currency) : 'Unconfigured'}
                </div>
                {active && (
                  <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                    Effective {formatDateTime(active.effectiveFrom)}
                  </div>
                )}
                {scheduled && (
                  <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded border border-amber-200 bg-amber-50 px-2 py-1 text-[11px] text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
                    <span>
                      Scheduled v{scheduled.versionNumber}:{' '}
                      {formatMoneyString(scheduled.unitPrice, scheduled.currency)} from{' '}
                      {formatDateTime(scheduled.effectiveFrom)}
                    </span>
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={cancellingVersionId === scheduled.id}
                      onClick={() => void handleCancelScheduled(scheduled.id)}
                    >
                      Cancel
                    </Button>
                  </div>
                )}
              </div>
            );
          })}
        </div>

        <div className="space-y-3 text-xs">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
            <FormField label="Billing cycle">
              <Select
                id={priceCycleId}
                value={priceCycle}
                onChange={e => setPriceCycle(e.target.value as 'monthly' | 'annual')}
              >
                <option value="monthly">Monthly</option>
                <option value="annual">Annual</option>
              </Select>
            </FormField>
            <FormField label="Unit price (MWK / seat)">
              <Input
                id={priceAmountId}
                type="number"
                min={0.01}
                step="0.01"
                placeholder="e.g. 5000.00"
                value={priceAmount}
                onChange={e => setPriceAmount(e.target.value)}
              />
            </FormField>
            <FormField label="Effective from (optional)">
              <Input
                id={priceEffectiveId}
                type="datetime-local"
                value={priceEffectiveFrom}
                onChange={e => setPriceEffectiveFrom(e.target.value)}
              />
            </FormField>
            <FormField label="Audit reason">
              <Input
                id={priceReasonId}
                placeholder="e.g. Initial seat pricing"
                value={priceReason}
                onChange={e => setPriceReason(e.target.value)}
              />
            </FormField>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <label
              htmlFor={priceNotifyId}
              className="flex items-center gap-2 text-slate-700 dark:text-slate-300"
            >
              <input
                id={priceNotifyId}
                type="checkbox"
                checked={priceNotifyTenants}
                onChange={e => setPriceNotifyTenants(e.target.checked)}
              />
              <span>Notify affected tenants of scheduled price changes</span>
            </label>
            {currentCyclePrice && (
              <span className="text-[11px] text-slate-500 dark:text-slate-400">
                Increases above {formatMoneyString(currentCyclePrice.unitPrice, currentCyclePrice.currency)} require an effective date ≥ {minNoticeDays} days ahead.
              </span>
            )}
          </div>

          <div>
            <Button
              variant="primary"
              size="sm"
              disabled={priceSaving}
              onClick={() => void handleRecordPrice()}
            >
              {priceSaving ? 'Recording…' : 'Record extra seat price'}
            </Button>
          </div>
        </div>

        <div className="mt-5">
          <h4 className="mb-2 text-xs font-semibold text-slate-800 dark:text-slate-200">
            Price version history
          </h4>
          {pricesLoading && versions.length === 0 ? (
            <p className="text-xs text-slate-500 dark:text-slate-400">Loading version history…</p>
          ) : versions.length === 0 ? (
            <p className="text-xs text-slate-500 dark:text-slate-400">
              No extra seat prices have been recorded yet.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 text-[11px] uppercase text-slate-500 dark:border-slate-700 dark:text-slate-400">
                  <tr>
                    <th className="py-1.5 pr-3">Cycle</th>
                    <th className="py-1.5 pr-3">Version</th>
                    <th className="py-1.5 pr-3">Amount</th>
                    <th className="py-1.5 pr-3">Status</th>
                    <th className="py-1.5 pr-3">Effective</th>
                    <th className="py-1.5 pr-3">Reason</th>
                    <th className="py-1.5 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {versions.slice(0, 12).map(v => (
                    <tr key={v.id}>
                      <td className="py-1.5 pr-3 capitalize">{v.billingCycle}</td>
                      <td className="py-1.5 pr-3 tabular-nums">v{v.versionNumber}</td>
                      <td className="py-1.5 pr-3 tabular-nums font-medium">
                        {formatMoneyString(v.unitPrice, v.currency)}
                      </td>
                      <td className="py-1.5 pr-3">
                        <StatusBadge
                          tone={
                            v.status === 'active'
                              ? 'success'
                              : v.status === 'scheduled'
                                ? 'warning'
                                : 'neutral'
                          }
                        >
                          {v.status}
                        </StatusBadge>
                      </td>
                      <td className="py-1.5 pr-3 whitespace-nowrap">
                        {formatDateTime(v.effectiveFrom)}
                      </td>
                      <td className="py-1.5 pr-3 text-slate-600 dark:text-slate-400">
                        {v.reason || '—'}
                      </td>
                      <td className="py-1.5 text-right">
                        {v.status === 'scheduled' ? (
                          <Button
                            variant="secondary"
                            size="sm"
                            disabled={cancellingVersionId === v.id}
                            onClick={() => void handleCancelScheduled(v.id)}
                          >
                            Cancel
                          </Button>
                        ) : (
                          '—'
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </Panel>
    </div>
  );
};
