import React, { useCallback, useEffect, useId, useState } from 'react';
import {
  platformSubscriptionsApi,
  type PlatformPlan,
  type PlatformSeatPolicy,
} from '../../../services/platformSubscriptionsApi';
import { Button, FormField, InlineAlert, Input, Panel, Select, StatusBadge } from '../../common/ui';

interface PlatformSeatPolicyPanelProps {
  plans: PlatformPlan[];
  onSaved?: (message: string) => void;
}

export const PlatformSeatPolicyPanel: React.FC<PlatformSeatPolicyPanelProps> = ({
  plans,
  onSaved,
}) => {
  const maxId = useId();
  const ruleId = useId();
  const reasonId = useId();

  const [policy, setPolicy] = useState<PlatformSeatPolicy | null>(null);
  const [selectedSlugs, setSelectedSlugs] = useState<string[]>([]);
  const [maxSeats, setMaxSeats] = useState('');
  const [prorationRule, setProrationRule] = useState('');
  const [reason, setReason] = useState('');
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await platformSubscriptionsApi.getSeatPolicy();
      const p = res.policy;
      setPolicy(p);
      setSelectedSlugs(p.eligiblePlanSlugs ?? []);
      setMaxSeats(p.maxPurchasedSeats !== null ? String(p.maxPurchasedSeats) : '');
      setProrationRule(p.prorationRule ?? '');
    } catch (err: any) {
      setError(err?.message || 'Unable to load extra seat policy.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const toggleSlug = (slug: string) => {
    const key = slug.toLowerCase();
    setSelectedSlugs(prev => (prev.includes(key) ? prev.filter(s => s !== key) : [...prev, key]));
  };

  const handleSave = async () => {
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
    } catch (err: any) {
      setError(err?.message || 'Unable to save extra seat policy.');
    } finally {
      setSaving(false);
    }
  };

  const eligibleCandidates = plans.filter(p => !p.isQuoteOnly);

  return (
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
        <InlineAlert tone="error" className="mb-3">
          {error}
        </InlineAlert>
      )}
      {notice && (
        <InlineAlert tone="success" className="mb-3">
          {notice}
        </InlineAlert>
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
                  <label key={plan.id} className="flex items-center gap-1.5 text-slate-700 dark:text-slate-200">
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
            <FormField label="Max purchased extra seats" htmlFor={maxId}>
              <Input
                id={maxId}
                type="number"
                min={1}
                placeholder="Unconfigured"
                value={maxSeats}
                onChange={e => setMaxSeats(e.target.value)}
              />
            </FormField>
            <FormField label="Proration rule" htmlFor={ruleId}>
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
            <FormField label="Audit reason" htmlFor={reasonId}>
              <Input
                id={reasonId}
                placeholder="e.g. Approved seat policy"
                value={reason}
                onChange={e => setReason(e.target.value)}
              />
            </FormField>
          </div>
          <div>
            <Button variant="primary" size="sm" onClick={() => void handleSave()} disabled={saving}>
              {saving ? 'Saving…' : 'Save seat policy'}
            </Button>
          </div>
        </div>
      )}
    </Panel>
  );
};
