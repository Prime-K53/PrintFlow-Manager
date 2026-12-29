import React, { useCallback, useEffect, useState } from 'react';
import { Plus, RefreshCw, Save, Trash2 } from 'lucide-react';
import {
  platformSubscriptionsApi,
  type BankPaymentInstruction,
  type MobileMoneyInstruction,
  type PlatformSellerProfileResponse,
} from '../../../services/platformSubscriptionsApi';
import {
  Button,
  ErrorState,
  FormField,
  InlineAlert,
  Input,
  LoadingState,
  Panel,
  StatusBadge,
  Textarea,
} from '../../common/ui';
import { extractApiErrorInfo, formatDateTime } from './subscriptionUiHelpers';

interface PlatformSellerProfileSectionProps {
  refreshTick: number;
  onProfileSaved: (message: string, summary: PlatformSellerProfileResponse) => void;
  onSummaryLoaded?: (summary: PlatformSellerProfileResponse) => void;
}

const EMPTY_BANK_ROW: BankPaymentInstruction = {
  bankName: '',
  accountName: '',
  accountNumber: '',
  branch: '',
  swiftCode: '',
};

const EMPTY_MOBILE_ROW: MobileMoneyInstruction = {
  provider: '',
  accountName: '',
  number: '',
};

export const PlatformSellerProfileSection: React.FC<PlatformSellerProfileSectionProps> = ({
  refreshTick,
  onProfileSaved,
  onSummaryLoaded,
}) => {
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const [summary, setSummary] = useState<PlatformSellerProfileResponse | null>(null);
  const [legalName, setLegalName] = useState('');
  const [address, setAddress] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [website, setWebsite] = useState('');
  const [tpin, setTpin] = useState('');
  const [bankAccounts, setBankAccounts] = useState<BankPaymentInstruction[]>([]);
  const [mobileMoney, setMobileMoney] = useState<MobileMoneyInstruction[]>([]);
  const [changeReason, setChangeReason] = useState('');

  const hydrateFromResponse = useCallback((res: PlatformSellerProfileResponse) => {
    setSummary(res);
    setLegalName(res.profile.legalName ?? '');
    setAddress(res.profile.address ?? '');
    setPhone(res.profile.phone ?? '');
    setEmail(res.profile.email ?? '');
    setWebsite(res.profile.website ?? '');
    setTpin(res.profile.tpin ?? '');
    setBankAccounts(
      (res.profile.paymentInstructions?.bank || []).map(b => ({
        bankName: b.bankName || '',
        accountName: b.accountName || '',
        accountNumber: b.accountNumber || '',
        branch: b.branch || '',
        swiftCode: b.swiftCode || '',
      }))
    );
    setMobileMoney(
      (res.profile.paymentInstructions?.mobileMoney || []).map(m => ({
        provider: m.provider || '',
        accountName: m.accountName || '',
        number: m.number || '',
      }))
    );
  }, []);

  const loadProfile = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await platformSubscriptionsApi.getSellerProfile();
      hydrateFromResponse(res);
      onSummaryLoaded?.(res);
    } catch (err) {
      setLoadError(extractApiErrorInfo(err).message);
    } finally {
      setLoading(false);
    }
  }, [hydrateFromResponse, onSummaryLoaded]);

  useEffect(() => {
    void loadProfile();
  }, [loadProfile, refreshTick]);

  const updateBankRow = (index: number, patch: Partial<BankPaymentInstruction>) => {
    setBankAccounts(prev => prev.map((row, i) => (i === index ? { ...row, ...patch } : row)));
  };

  const updateMobileRow = (index: number, patch: Partial<MobileMoneyInstruction>) => {
    setMobileMoney(prev => prev.map((row, i) => (i === index ? { ...row, ...patch } : row)));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setSaveError(null);
    try {
      const res = await platformSubscriptionsApi.updateSellerProfile({
        legalName: legalName.trim(),
        address: address.trim(),
        phone: phone.trim(),
        email: email.trim(),
        website: website.trim(),
        tpin: tpin.trim(),
        paymentInstructions: {
          bank: bankAccounts.map(b => ({
            bankName: b.bankName.trim(),
            accountName: b.accountName.trim(),
            accountNumber: b.accountNumber.trim(),
            branch: (b.branch || '').trim(),
            swiftCode: (b.swiftCode || '').trim(),
          })),
          mobileMoney: mobileMoney.map(m => ({
            provider: m.provider.trim(),
            accountName: (m.accountName || '').trim(),
            number: m.number.trim(),
          })),
        },
        ...(changeReason.trim() ? { reason: changeReason.trim() } : {}),
      });
      hydrateFromResponse(res);
      setChangeReason('');
      onSummaryLoaded?.(res);
      onProfileSaved(
        res.completeness.isComplete
          ? 'Seller profile saved. New subscription invoices will freeze these details.'
          : 'Seller profile saved, but required fields are still missing. New invoices remain blocked.',
        res
      );
    } catch (err) {
      setSaveError(extractApiErrorInfo(err).message);
    } finally {
      setSaving(false);
    }
  };

  if (loading && !summary) {
    return (
      <div className="surface p-6">
        <LoadingState label="Loading platform seller profile…" rows={5} />
      </div>
    );
  }

  if (loadError && !summary) {
    return (
      <ErrorState
        title="Unable to load seller profile"
        message={loadError}
        onRetry={() => void loadProfile()}
      />
    );
  }

  const completeness = summary?.completeness;
  const legacyCount = summary?.legacyInvoicesWithoutSnapshotCount ?? 0;
  const invoiceConfig = summary?.invoiceConfig;
  const auditEvents = summary?.auditEvents ?? [];

  return (
    <div className="space-y-4">
      {completeness && !completeness.isComplete && (
        <InlineAlert tone="warning">
          <strong className="font-semibold">New subscription invoices are blocked.</strong>{' '}
          Complete the required seller profile fields before new subscription invoices can be issued.
          {completeness.missingLabels.length > 0 && ` Missing: ${completeness.missingLabels.join(', ')}.`}
          {completeness.invalidLabels && completeness.invalidLabels.length > 0 && ` Invalid: ${completeness.invalidLabels.join(', ')}.`}
        </InlineAlert>
      )}

      {legacyCount > 0 && (
        <InlineAlert tone="info">
          <strong className="font-semibold">Legacy invoices without snapshots:</strong>{' '}
          {legacyCount} existing subscription {legacyCount === 1 ? 'invoice has' : 'invoices have'} no
          stored snapshot. Historical invoices are left untouched and are never backfilled with
          guesses or live profile changes.
        </InlineAlert>
      )}

      {invoiceConfig && (
        <Panel
          title="Invoice & tax configuration"
          description="Read-only commercial invoicing defaults. No Malawi tax rate is assumed automatically."
        >
          <dl className="grid gap-3 text-caption sm:grid-cols-2 lg:grid-cols-4">
            <div>
              <dt className="text-2xs text-slate-500 dark:text-slate-400">Currency</dt>
              <dd className="mt-0.5 font-mono font-semibold text-slate-900 dark:text-slate-100">
                {invoiceConfig.currency}
              </dd>
            </div>
            <div>
              <dt className="text-2xs text-slate-500 dark:text-slate-400">Invoice numbering format</dt>
              <dd className="mt-0.5 font-mono font-semibold text-slate-900 dark:text-slate-100">
                {invoiceConfig.invoiceNumberFormat}
              </dd>
            </div>
            <div>
              <dt className="text-2xs text-slate-500 dark:text-slate-400">Snapshot protection</dt>
              <dd className="mt-0.5 font-medium text-slate-900 dark:text-slate-100">
                Immutable after issuance
              </dd>
            </div>
            <div>
              <dt className="text-2xs text-slate-500 dark:text-slate-400">Tax treatment status</dt>
              <dd className="mt-0.5">
                <StatusBadge tone="neutral">Pending confirmation</StatusBadge>
              </dd>
            </div>
          </dl>
          <p className="mt-3 text-2xs text-slate-600 dark:text-slate-400">
            {invoiceConfig.taxTreatmentNote}
          </p>
        </Panel>
      )}

      <Panel
        title="Seller identity & invoicing details"
        description="Captured as an immutable snapshot whenever a new subscription invoice is created. Changes only affect future invoices."
        actions={
          <div className="flex items-center gap-2">
            {completeness && (
              <StatusBadge tone={completeness.isComplete ? 'success' : 'warning'}>
                {completeness.isComplete ? 'Ready to invoice' : 'Incomplete'}
              </StatusBadge>
            )}
            <Button
              variant="secondary"
              size="sm"
              onClick={() => void loadProfile()}
              disabled={loading || saving}
              icon={<RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />}
            >
              Refresh
            </Button>
          </div>
        }
      >
        <form onSubmit={e => void handleSubmit(e)} className="space-y-5">
          {saveError && (
            <InlineAlert tone="error" onDismiss={() => setSaveError(null)}>
              {saveError}
            </InlineAlert>
          )}

          <div className="grid gap-4 md:grid-cols-2">
            <FormField
              label="Legal name"
              required
              hint="Official registered entity name printed on subscription invoices."
            >
              <Input
                value={legalName}
                onChange={e => setLegalName(e.target.value)}
                placeholder="Enter registered legal name"
              />
            </FormField>

            <FormField label="TPIN / Tax ID" hint="Optional. Printed only if entered.">
              <Input
                value={tpin}
                onChange={e => setTpin(e.target.value)}
                placeholder="Enter TPIN (optional)"
              />
            </FormField>

            <FormField label="Email" required>
              <Input
                type="email"
                value={email}
                onChange={e => setEmail(e.target.value)}
                placeholder="Enter billing contact email"
              />
            </FormField>

            <FormField label="Phone" required>
              <Input
                value={phone}
                onChange={e => setPhone(e.target.value)}
                placeholder="Enter billing phone number"
              />
            </FormField>

            <FormField label="Website" hint="Optional. Domain or https:// URL.">
              <Input
                value={website}
                onChange={e => setWebsite(e.target.value)}
                placeholder="Enter website URL (optional)"
              />
            </FormField>

            <FormField label="Address" required className="md:col-span-2">
              <Textarea
                rows={3}
                value={address}
                onChange={e => setAddress(e.target.value)}
                placeholder="Enter physical and/or postal business address"
              />
            </FormField>
          </div>

          <div className="space-y-3 border-t border-slate-200 pt-4 dark:border-slate-800">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Bank transfer instructions
                </h3>
                <p className="text-caption text-slate-600 dark:text-slate-400">
                  Provide at least one bank transfer or mobile money account so invoices include
                  payment instructions.
                </p>
              </div>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                icon={<Plus className="h-3.5 w-3.5" />}
                onClick={() => setBankAccounts(prev => [...prev, { ...EMPTY_BANK_ROW }])}
              >
                Add bank account
              </Button>
            </div>

            {bankAccounts.length === 0 ? (
              <p className="text-caption text-slate-500 dark:text-slate-400">
                No bank accounts configured.
              </p>
            ) : (
              <div className="space-y-3">
                {bankAccounts.map((row, idx) => (
                  <div
                    key={`bank-${idx}`}
                    className="rounded-lg border border-slate-200 p-3 dark:border-slate-800"
                  >
                    <div className="mb-2 flex items-center justify-between">
                      <span className="text-caption font-medium text-slate-700 dark:text-slate-300">
                        Bank account #{idx + 1}
                      </span>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        aria-label={`Remove bank account ${idx + 1}`}
                        onClick={() => setBankAccounts(prev => prev.filter((_, i) => i !== idx))}
                        icon={<Trash2 className="h-3.5 w-3.5" />}
                      >
                        Remove
                      </Button>
                    </div>
                    <div className="grid gap-3 md:grid-cols-3">
                      <FormField label="Bank name" required>
                        <Input
                          value={row.bankName}
                          onChange={e => updateBankRow(idx, { bankName: e.target.value })}
                          placeholder="Bank name"
                        />
                      </FormField>
                      <FormField label="Account name" required>
                        <Input
                          value={row.accountName}
                          onChange={e => updateBankRow(idx, { accountName: e.target.value })}
                          placeholder="Account holder name"
                        />
                      </FormField>
                      <FormField label="Account number" required>
                        <Input
                          value={row.accountNumber}
                          onChange={e => updateBankRow(idx, { accountNumber: e.target.value })}
                          placeholder="Account number"
                        />
                      </FormField>
                      <FormField label="Branch">
                        <Input
                          value={row.branch || ''}
                          onChange={e => updateBankRow(idx, { branch: e.target.value })}
                          placeholder="Branch (optional)"
                        />
                      </FormField>
                      <FormField label="SWIFT code">
                        <Input
                          value={row.swiftCode || ''}
                          onChange={e => updateBankRow(idx, { swiftCode: e.target.value })}
                          placeholder="SWIFT code (optional)"
                        />
                      </FormField>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="space-y-3 border-t border-slate-200 pt-4 dark:border-slate-800">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Mobile money instructions
                </h3>
                <p className="text-caption text-slate-600 dark:text-slate-400">
                  Add mobile money numbers (e.g. Airtel Money, TNM Mpamba).
                </p>
              </div>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                icon={<Plus className="h-3.5 w-3.5" />}
                onClick={() => setMobileMoney(prev => [...prev, { ...EMPTY_MOBILE_ROW }])}
              >
                Add mobile money
              </Button>
            </div>

            {mobileMoney.length === 0 ? (
              <p className="text-caption text-slate-500 dark:text-slate-400">
                No mobile money accounts configured.
              </p>
            ) : (
              <div className="space-y-3">
                {mobileMoney.map((row, idx) => (
                  <div
                    key={`mm-${idx}`}
                    className="rounded-lg border border-slate-200 p-3 dark:border-slate-800"
                  >
                    <div className="mb-2 flex items-center justify-between">
                      <span className="text-caption font-medium text-slate-700 dark:text-slate-300">
                        Mobile money #{idx + 1}
                      </span>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        aria-label={`Remove mobile money ${idx + 1}`}
                        onClick={() => setMobileMoney(prev => prev.filter((_, i) => i !== idx))}
                        icon={<Trash2 className="h-3.5 w-3.5" />}
                      >
                        Remove
                      </Button>
                    </div>
                    <div className="grid gap-3 md:grid-cols-3">
                      <FormField label="Provider" required>
                        <Input
                          value={row.provider}
                          onChange={e => updateMobileRow(idx, { provider: e.target.value })}
                          placeholder="e.g. Airtel Money"
                        />
                      </FormField>
                      <FormField label="Account name">
                        <Input
                          value={row.accountName || ''}
                          onChange={e => updateMobileRow(idx, { accountName: e.target.value })}
                          placeholder="Registered name (optional)"
                        />
                      </FormField>
                      <FormField label="Number" required>
                        <Input
                          value={row.number}
                          onChange={e => updateMobileRow(idx, { number: e.target.value })}
                          placeholder="Mobile money number"
                        />
                      </FormField>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="border-t border-slate-200 pt-4 dark:border-slate-800">
            <FormField
              label="Change reason (optional)"
              hint="Recorded in the immutable audit log alongside before/after seller profile values."
            >
              <Input
                value={changeReason}
                maxLength={500}
                onChange={e => setChangeReason(e.target.value)}
                placeholder="e.g. Verified registered legal address and bank account"
              />
            </FormField>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 pt-4 dark:border-slate-800">
            <p className="text-caption text-slate-500 dark:text-slate-400">
              {summary?.profile.updatedAt
                ? `Last updated ${formatDateTime(summary.profile.updatedAt)}.`
                : 'Not configured yet. No default values have been seeded.'}
            </p>
            <Button
              type="submit"
              variant="primary"
              size="sm"
              loading={saving}
              disabled={saving}
              icon={<Save className="h-3.5 w-3.5" />}
            >
              Save seller profile
            </Button>
          </div>
        </form>
      </Panel>

      <Panel
        title="Seller profile change history"
        description="Immutable audit trail of platform seller identity updates."
        bodyClassName="p-0"
      >
        {auditEvents.length === 0 ? (
          <p className="px-4 py-4 text-caption text-slate-500 dark:text-slate-400">
            No seller profile updates have been recorded yet.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="data-table data-table-compact w-full">
              <thead>
                <tr>
                  <th className="text-left">Date</th>
                  <th className="text-left">Actor</th>
                  <th className="text-left">Completeness</th>
                  <th className="text-left">Legal name</th>
                  <th className="text-left">Reason</th>
                </tr>
              </thead>
              <tbody>
                {auditEvents.map(ev => {
                  const isComplete = Boolean(ev.new_state?.isComplete);
                  const nextName = ev.new_state?.legalName ? String(ev.new_state.legalName) : '—';
                  return (
                    <tr key={ev.id}>
                      <td className="whitespace-nowrap font-mono text-2xs tabular-nums">
                        {formatDateTime(ev.created_at)}
                      </td>
                      <td className="text-2xs">{ev.actor_username || 'system'}</td>
                      <td>
                        <StatusBadge tone={isComplete ? 'success' : 'warning'}>
                          {isComplete ? 'Complete' : 'Incomplete'}
                        </StatusBadge>
                      </td>
                      <td className="text-xs">{nextName}</td>
                      <td className="text-xs">{ev.reason || '—'}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
    </div>
  );
};
