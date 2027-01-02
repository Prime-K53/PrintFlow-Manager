import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Building2,
  Check,
  ChevronLeft,
  ChevronRight,
  Coins,
  Database,
  Package,
  Scale,
  Upload,
  Users,
  X,
} from 'lucide-react';
import { Button, FormField, Input, Select } from '../common/ui';
import { requestJson } from '../../services/http';
import { privacyApi, OnboardingStateResponse } from '../../services/privacyApi';
import { LEGAL_CURRENT_VERSIONS } from '../../shared/legalDocuments';

const STEPS = [
  { id: 'legal', label: 'Terms & Privacy', required: true, Icon: Scale },
  { id: 'profile', label: 'Business & Logo', required: false, Icon: Building2 },
  { id: 'currency_tax', label: 'Currency & Tax', required: false, Icon: Coins },
  { id: 'products', label: 'Products & Services', required: false, Icon: Package },
  { id: 'staff', label: 'Invite Staff', required: false, Icon: Users },
  { id: 'sample', label: 'Sample Data', required: false, Icon: Database },
] as const;

type StepId = (typeof STEPS)[number]['id'];

export interface OnboardingWizardProps {
  open: boolean;
  initialState: OnboardingStateResponse | null;
  companyDefaults?: {
    companyId?: number | string;
    name?: string;
    legalName?: string;
    email?: string;
    phone?: string;
    address?: string;
    baseCurrency?: string;
    currencySymbol?: string;
    salesTaxRate?: number;
    defaultPaymentTerms?: string;
    fiscalYearStartMonth?: number;
  };
  onClose: () => void;
  onUpdated: (next: OnboardingStateResponse) => void;
}

export const OnboardingWizard: React.FC<OnboardingWizardProps> = ({
  open,
  initialState,
  companyDefaults,
  onClose,
  onUpdated,
}) => {
  const [step, setStep] = useState<StepId>('legal');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  // Step 1: Legal acceptance (REQUIRED)
  const [acceptTerms, setAcceptTerms] = useState(Boolean(initialState?.termsAccepted));
  const [acceptPrivacy, setAcceptPrivacy] = useState(Boolean(initialState?.termsAccepted));

  // Step 2: Profile & logo
  const [companyName, setCompanyName] = useState(companyDefaults?.name || '');
  const [legalName, setLegalName] = useState(companyDefaults?.legalName || '');
  const [email, setEmail] = useState(companyDefaults?.email || '');
  const [phone, setPhone] = useState(companyDefaults?.phone || '');
  const [address, setAddress] = useState(companyDefaults?.address || '');
  const [logoBase64, setLogoBase64] = useState<string | null>(null);

  // Step 3: Currency & tax
  const [baseCurrency, setBaseCurrency] = useState(companyDefaults?.baseCurrency || 'MWK');
  const [currencySymbol, setCurrencySymbol] = useState(companyDefaults?.currencySymbol || 'K');
  const [salesTaxRate, setSalesTaxRate] = useState(
    String(companyDefaults?.salesTaxRate ?? 16.5)
  );
  const [defaultPaymentTerms, setDefaultPaymentTerms] = useState(
    companyDefaults?.defaultPaymentTerms || 'Due on Receipt'
  );
  const [fiscalYearStartMonth, setFiscalYearStartMonth] = useState(
    String(companyDefaults?.fiscalYearStartMonth ?? 1)
  );

  // Step 4: Starter product/service
  const [itemName, setItemName] = useState('');
  const [itemType, setItemType] = useState<'printing_service' | 'printed_product' | 'stationery'>(
    'printing_service'
  );
  const [itemPrice, setItemPrice] = useState('');
  const [itemTaxable, setItemTaxable] = useState(false);

  // Step 5: Staff invite
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState('Bookkeeper');
  const [soloConfirmed, setSoloConfirmed] = useState(Boolean(initialState?.soloOperator));
  const [generatedToken, setGeneratedToken] = useState<string | null>(null);
  const [generatedInviteUrl, setGeneratedInviteUrl] = useState<string | null>(null);
  const [inviteEmailSent, setInviteEmailSent] = useState<boolean | null>(null);
  const [copiedInvite, setCopiedInvite] = useState(false);

  // Step 6: Sample data
  const [sampleActive, setSampleActive] = useState(Boolean(initialState?.sampleDataActive));

  const lastSyncedCompanyRef = useRef<string | number | undefined>(undefined);

  useEffect(() => {
    if (!open) return;
    previousFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const saved = initialState?.currentStep as StepId | undefined;
    if (saved && STEPS.some(s => s.id === saved)) {
      setStep(initialState?.termsAccepted ? saved : 'legal');
    } else {
      setStep(initialState?.termsAccepted ? 'profile' : 'legal');
    }
    setAcceptTerms(Boolean(initialState?.termsAccepted));
    setAcceptPrivacy(Boolean(initialState?.termsAccepted));
    setSoloConfirmed(Boolean(initialState?.soloOperator));
    setSampleActive(Boolean(initialState?.sampleDataActive));
    setTimeout(() => headingRef.current?.focus(), 0);
    return () => {
      previousFocusRef.current?.focus?.();
    };
  }, [open, initialState]);

  // Synchronise all form fields whenever the active company changes or wizard re-opens
  useEffect(() => {
    if (!open) return;
    const companyKey = companyDefaults?.companyId ?? companyDefaults?.name ?? '__default__';
    setCompanyName(companyDefaults?.name || '');
    setLegalName(companyDefaults?.legalName || '');
    setEmail(companyDefaults?.email || '');
    setPhone(companyDefaults?.phone || '');
    setAddress(companyDefaults?.address || '');
    setBaseCurrency(companyDefaults?.baseCurrency || 'MWK');
    setCurrencySymbol(companyDefaults?.currencySymbol || (companyDefaults?.baseCurrency === 'USD' ? '$' : companyDefaults?.baseCurrency === 'ZAR' ? 'R' : 'K'));
    setSalesTaxRate(String(companyDefaults?.salesTaxRate ?? 16.5));
    setDefaultPaymentTerms(companyDefaults?.defaultPaymentTerms || 'Due on Receipt');
    setFiscalYearStartMonth(String(companyDefaults?.fiscalYearStartMonth ?? 1));
    if (lastSyncedCompanyRef.current !== companyKey) {
      lastSyncedCompanyRef.current = companyKey;
      setLogoBase64(null);
      setItemName('');
      setItemPrice('');
      setInviteEmail('');
      setGeneratedToken(null);
      setGeneratedInviteUrl(null);
      setInviteEmailSent(null);
      setCopiedInvite(false);
      setError(null);
      setNotice(null);
    }
  }, [
    open,
    companyDefaults?.companyId,
    companyDefaults?.name,
    companyDefaults?.legalName,
    companyDefaults?.email,
    companyDefaults?.phone,
    companyDefaults?.address,
    companyDefaults?.baseCurrency,
    companyDefaults?.currencySymbol,
    companyDefaults?.salesTaxRate,
    companyDefaults?.defaultPaymentTerms,
    companyDefaults?.fiscalYearStartMonth,
  ]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && (initialState?.termsAccepted || (acceptTerms && acceptPrivacy))) {
        onClose();
        return;
      }
      if (e.key === 'Tab' && dialogRef.current) {
        const focusables = Array.from(
          dialogRef.current.querySelectorAll<HTMLElement>(
            'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
          )
        ).filter(el => el.offsetParent !== null || el === document.activeElement);
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const active = document.activeElement as HTMLElement | null;
        if (e.shiftKey) {
          if (!active || active === first || !dialogRef.current.contains(active)) {
            e.preventDefault();
            last.focus();
          }
        } else if (!active || active === last || !dialogRef.current.contains(active)) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, initialState?.termsAccepted, acceptTerms, acceptPrivacy, onClose]);

  if (!open) return null;

  const stepIndex = STEPS.findIndex(s => s.id === step);
  const currentMeta = STEPS[stepIndex];
  const progressPct = Math.round(((stepIndex + 1) / STEPS.length) * 100);
  const legalDone = Boolean(initialState?.termsAccepted);

  const refreshState = async () => {
    const next = await privacyApi.getOnboardingState();
    setSampleActive(next.sampleDataActive);
    onUpdated(next);
    return next;
  };

  const goStep = async (target: StepId) => {
    setError(null);
    setNotice(null);
    setStep(target);
    try {
      await privacyApi.updateOnboardingState({ currentStep: target });
    } catch {
      // non-blocking
    }
  };

  const handleSkip = async () => {
    if (currentMeta.required) return;
    const nextSkipped = Array.from(new Set([...(initialState?.skippedSteps || []), step]));
    try {
      await privacyApi.updateOnboardingState({ skippedSteps: nextSkipped });
    } catch {
      // non-blocking
    }
    if (stepIndex < STEPS.length - 1) {
      await goStep(STEPS[stepIndex + 1].id);
    } else {
      await handleFinish();
    }
  };

  const handleAcceptLegal = async () => {
    if (!acceptTerms || !acceptPrivacy) {
      setError('Please accept both the Terms of Service and Privacy Policy to continue.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await privacyApi.recordLegalAcceptances({
        source: 'onboarding_wizard',
        acceptances: [
          { documentType: 'terms', documentVersion: LEGAL_CURRENT_VERSIONS.terms, accepted: true },
          {
            documentType: 'privacy',
            documentVersion: LEGAL_CURRENT_VERSIONS.privacy,
            accepted: true,
          },
        ],
      });
      await privacyApi.updateOnboardingState({ currentStep: 'profile' });
      await refreshState();
      setStep('profile');
      setNotice('Acceptance recorded with document version and timestamp.');
    } catch (err: any) {
      setError(err?.message || 'Could not record acceptance.');
    } finally {
      setBusy(false);
    }
  };

  const handleLogoFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 1_500_000) {
      setError('Logo image must be smaller than 1.5 MB.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setLogoBase64(reader.result);
        setError(null);
      }
    };
    reader.readAsDataURL(file);
  };

  const handleSaveProfile = async () => {
    setBusy(true);
    setError(null);
    try {
      await requestJson('/api/companies/current', {
        method: 'PATCH',
        body: JSON.stringify({
          ...(companyName.trim() ? { name: companyName.trim() } : {}),
          ...(legalName.trim() ? { legalName: legalName.trim() } : {}),
          ...(email.trim() ? { email: email.trim() } : {}),
          ...(phone.trim() ? { phone: phone.trim() } : {}),
          ...(address.trim() ? { address: address.trim() } : {}),
          ...(logoBase64 ? { logoBase64 } : {}),
        }),
      });
      await refreshState();
      await goStep('currency_tax');
    } catch (err: any) {
      setError(err?.message || 'Could not save business profile.');
    } finally {
      setBusy(false);
    }
  };

  const handleSaveCurrencyTax = async () => {
    setBusy(true);
    setError(null);
    const rate = Number(salesTaxRate);
    if (!Number.isFinite(rate) || rate < 0 || rate > 100) {
      setError('Default tax rate must be between 0 and 100.');
      setBusy(false);
      return;
    }
    try {
      await requestJson('/api/companies/current', {
        method: 'PATCH',
        body: JSON.stringify({
          salesTaxRate: rate,
          defaultPaymentTerms: defaultPaymentTerms.trim() || 'Due on Receipt',
          baseCurrency: baseCurrency.trim().toUpperCase().slice(0, 3) || 'MWK',
          currencySymbol: currencySymbol.trim() || 'K',
          fiscalYearStartMonth: Number(fiscalYearStartMonth) || 1,
        }),
      });
      await refreshState();
      await goStep('products');
    } catch (err: any) {
      setError(err?.message || 'Could not save currency and tax settings.');
    } finally {
      setBusy(false);
    }
  };

  const handleAddItem = async () => {
    if (!itemName.trim()) {
      setError('Enter a product or service name, or click Skip.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await privacyApi.createStarterItem({
        name: itemName.trim(),
        itemType,
        salesPrice: Number(itemPrice || 0),
        isTaxable: itemTaxable,
      });
      setNotice(`Added "${itemName.trim()}".`);
      setItemName('');
      setItemPrice('');
      await refreshState();
      await goStep('staff');
    } catch (err: any) {
      setError(err?.message || 'Could not add product or service.');
    } finally {
      setBusy(false);
    }
  };

  const handleInviteOrSolo = async () => {
    setBusy(true);
    setError(null);
    try {
      if (inviteEmail.trim()) {
        const res = await requestJson<{
          invitation?: {
            id?: number;
            email?: string;
            emailSent?: boolean;
            oneTimeInviteToken?: string;
          };
        }>('/api/invitations', {
          method: 'POST',
          body: JSON.stringify({
            email: inviteEmail.trim(),
            role: inviteRole,
          }),
        });
        const tok = res.invitation?.oneTimeInviteToken || null;
        const sent = Boolean(res.invitation?.emailSent);
        const origin = typeof window !== 'undefined' ? window.location.origin : '';
        const url = tok && origin ? `${origin}/?invite=${encodeURIComponent(tok)}` : null;
        setGeneratedToken(tok);
        setGeneratedInviteUrl(url);
        setInviteEmailSent(sent);
        setCopiedInvite(false);
        setInviteEmail('');
        setNotice(
          sent
            ? 'Staff invitation emailed! You can also copy the clickable one-time invite link below.'
            : 'Staff invitation created. Share the clickable one-time invite link below securely with your teammate.'
        );
        await refreshState();
        return;
      }
      if (soloConfirmed) {
        await privacyApi.updateOnboardingState({ soloOperator: true });
        await refreshState();
      }
      await goStep('sample');
    } catch (err: any) {
      setError(err?.message || 'Could not send invitation.');
    } finally {
      setBusy(false);
    }
  };

  const handleToggleSample = async (enable: boolean) => {
    setBusy(true);
    setError(null);
    try {
      if (enable) {
        const res = await privacyApi.loadSampleData();
        setNotice(
          res.alreadyLoaded
            ? 'Sample data is already loaded for your workspace.'
            : `Loaded ${res.createdCount} labelled [SAMPLE] records. Safe to remove anytime.`
        );
      } else {
        const res = await privacyApi.removeSampleData();
        setNotice(
          `Removed ${res.removedCount} sample record(s)${
            res.deactivatedCount ? `, archived ${res.deactivatedCount} referenced sample record(s)` : ''
          }. Real records were untouched.`
        );
      }
      await refreshState();
    } catch (err: any) {
      setError(err?.message || 'Could not update sample data.');
    } finally {
      setBusy(false);
    }
  };

  const handleFinish = async () => {
    setBusy(true);
    setError(null);
    try {
      await privacyApi.updateOnboardingState({ markComplete: true });
      await refreshState();
      onClose();
    } catch (err: any) {
      setError(err?.message || 'Accepting Terms and Privacy Policy is required before finishing.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[80] flex items-end justify-center bg-slate-950/60 p-0 backdrop-blur-xs sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="onboarding-wizard-title"
      aria-describedby="onboarding-wizard-desc"
    >
      <div
        ref={dialogRef}
        className="flex max-h-[95dvh] w-full max-w-2xl flex-col overflow-hidden rounded-t-2xl border border-slate-200 bg-white shadow-pop dark:border-white/10 dark:bg-slate-900 sm:rounded-2xl"
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-4 border-b border-slate-100 px-5 py-4 dark:border-white/10 sm:px-6">
          <div className="min-w-0">
            <p
              id="onboarding-wizard-desc"
              className="text-xs font-semibold text-brand-700 dark:text-brand-300"
            >
              Workspace Setup · Step {stepIndex + 1} of {STEPS.length}
            </p>
            <h2
              id="onboarding-wizard-title"
              ref={headingRef}
              tabIndex={-1}
              className="mt-0.5 text-lg font-bold tracking-tight text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500/40 focus-visible:rounded dark:text-white"
            >
              {currentMeta.label}
            </h2>
          </div>
          {legalDone && (
            <button
              type="button"
              onClick={onClose}
              aria-label="Close setup wizard and resume later"
              className="rounded-lg p-2 text-slate-500 hover:bg-slate-100 hover:text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500/40 dark:text-slate-400 dark:hover:bg-white/10 dark:hover:text-white"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          )}
        </div>

        {/* Accessible progress bar */}
        <div
          role="progressbar"
          aria-valuenow={progressPct}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-label="Setup wizard progress"
          className="h-1.5 w-full bg-slate-100 dark:bg-white/10"
        >
          <div
            className="h-full bg-brand-600 transition-all duration-300"
            style={{ width: `${progressPct}%` }}
          />
        </div>

        {/* Step pills (scrollable on mobile) */}
        <div className="flex gap-1.5 overflow-x-auto border-b border-slate-100 px-5 py-2.5 dark:border-white/10 sm:px-6">
          {STEPS.map((s, idx) => {
            const StepIcon = s.Icon;
            const active = s.id === step;
            const locked = !legalDone && s.id !== 'legal';
            return (
              <button
                key={s.id}
                type="button"
                disabled={locked}
                onClick={() => void goStep(s.id)}
                className={`inline-flex shrink-0 items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500/40 ${
                  active
                    ? 'bg-brand-600 text-white'
                    : locked
                      ? 'cursor-not-allowed text-slate-400 dark:text-slate-600'
                      : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-white/10'
                }`}
              >
                <StepIcon className="h-3.5 w-3.5" aria-hidden="true" />
                <span>
                  {idx + 1}. {s.label}
                </span>
              </button>
            );
          })}
        </div>

        {/* Content */}
        <div className="flex-1 overflow-y-auto px-5 py-5 sm:px-6">
          {error && (
            <div
              role="alert"
              className="mb-4 flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-200"
            >
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{error}</span>
            </div>
          )}
          {notice && (
            <div
              role="status"
              className="mb-4 flex items-start gap-2 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-800 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-200"
            >
              <Check className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{notice}</span>
            </div>
          )}

          {step === 'legal' && (
            <div className="space-y-4">
              <p className="text-sm leading-relaxed text-slate-600 dark:text-slate-300">
                Before entering business records, please review and accept the current
                legal documents aligned with the Malawi Data Protection Act, 2024.
                Your acceptance is saved with the document version and timestamp.
              </p>

              <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50/70 p-4 dark:border-white/10 dark:bg-white/[0.03]">
                <label className="flex cursor-pointer items-start gap-3 text-sm">
                  <input
                    type="checkbox"
                    checked={acceptTerms}
                    onChange={e => setAcceptTerms(e.target.checked)}
                    className="mt-0.5 h-4 w-4 shrink-0 rounded border-slate-300 text-brand-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500/40 focus-visible:ring-offset-1"
                  />
                  <span className="min-w-0 break-words">
                    I accept the{' '}
                    <a
                      href="/legal/terms"
                      target="_blank"
                      rel="noreferrer"
                      className="rounded font-semibold text-brand-700 underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500/40 dark:text-brand-300"
                    >
                      Terms of Service (v{LEGAL_CURRENT_VERSIONS.terms})
                    </a>{' '}
                    covering billing, renewals, data ownership, and liability.
                  </span>
                </label>

                <label className="flex cursor-pointer items-start gap-3 text-sm">
                  <input
                    type="checkbox"
                    checked={acceptPrivacy}
                    onChange={e => setAcceptPrivacy(e.target.checked)}
                    className="mt-0.5 h-4 w-4 shrink-0 rounded border-slate-300 text-brand-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500/40 focus-visible:ring-offset-1"
                  />
                  <span className="min-w-0 break-words">
                    I have read and accept the{' '}
                    <a
                      href="/legal/privacy"
                      target="_blank"
                      rel="noreferrer"
                      className="rounded font-semibold text-brand-700 underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500/40 dark:text-brand-300"
                    >
                      Privacy Policy (v{LEGAL_CURRENT_VERSIONS.privacy})
                    </a>{' '}
                    and understand tenants must only upload lawful, necessary personal data.
                  </span>
                </label>
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                This step is required. All remaining setup steps can be skipped and resumed anytime from the dashboard or Help Center.
              </p>
            </div>
          )}

          {step === 'profile' && (
            <div className="space-y-4">
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <FormField label="Trading name" hint="Shown on quotes, invoices, and navigation.">
                  <Input
                    value={companyName}
                    onChange={e => setCompanyName(e.target.value)}
                    placeholder="e.g. Lilongwe Print Studio"
                  />
                </FormField>
                <FormField label="Legal name" hint="Registered business name if different.">
                  <Input
                    value={legalName}
                    onChange={e => setLegalName(e.target.value)}
                    placeholder="e.g. Lilongwe Print Studio Ltd"
                  />
                </FormField>
                <FormField label="Business email" hint="Printed on customer statements.">
                  <Input
                    type="email"
                    value={email}
                    onChange={e => setEmail(e.target.value)}
                    placeholder="accounts@yourshop.mw"
                  />
                </FormField>
                <FormField label="Phone number" hint="Malawi contact number for customers.">
                  <Input
                    value={phone}
                    onChange={e => setPhone(e.target.value)}
                    placeholder="+265 ..."
                  />
                </FormField>
              </div>
              <FormField label="Physical address" hint="Appears in the document header block.">
                <Input
                  value={address}
                  onChange={e => setAddress(e.target.value)}
                  placeholder="Street, Area, City"
                />
              </FormField>
              <div className="space-y-2">
                <label className="app-label" htmlFor="onboarding-logo-input">
                  Company logo (optional)
                </label>
                <div className="flex flex-wrap items-center gap-3">
                  <label
                    htmlFor="onboarding-logo-input"
                    className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-white/15 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
                  >
                    <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                    Choose image (PNG/JPG/SVG, max 1.5 MB)
                  </label>
                  <input
                    id="onboarding-logo-input"
                    type="file"
                    accept="image/png,image/jpeg,image/webp,image/svg+xml"
                    onChange={handleLogoFile}
                    className="sr-only"
                  />
                  {logoBase64 && (
                    <img
                      src={logoBase64}
                      alt="Uploaded company logo preview"
                      className="h-10 max-w-[140px] rounded border border-slate-200 bg-white object-contain p-1"
                    />
                  )}
                </div>
              </div>
            </div>
          )}

          {step === 'currency_tax' && (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <FormField
                label="Base currency"
                hint="Default is MWK (Malawian Kwacha). Changing base currency after posting journals is not recommended."
              >
                <Select
                  value={baseCurrency}
                  onChange={e => {
                    const v = e.target.value;
                    setBaseCurrency(v);
                    if (v === 'MWK') setCurrencySymbol('K');
                    else if (v === 'USD') setCurrencySymbol('$');
                    else if (v === 'ZAR') setCurrencySymbol('R');
                  }}
                >
                  <option value="MWK">MWK — Malawian Kwacha</option>
                  <option value="USD">USD — US Dollar</option>
                  <option value="ZAR">ZAR — South African Rand</option>
                </Select>
              </FormField>
              <FormField label="Currency symbol" hint="Displayed next to prices and totals.">
                <Input
                  value={currencySymbol}
                  onChange={e => setCurrencySymbol(e.target.value)}
                  maxLength={5}
                />
              </FormField>
              <FormField
                label="Default sales tax / VAT (%)"
                hint="Confirm the current applicable MRA VAT rate with your accountant."
              >
                <Input
                  type="number"
                  step="0.1"
                  min="0"
                  max="100"
                  value={salesTaxRate}
                  onChange={e => setSalesTaxRate(e.target.value)}
                />
              </FormField>
              <FormField label="Default payment terms" hint="Applied automatically to new invoices.">
                <Select
                  value={defaultPaymentTerms}
                  onChange={e => setDefaultPaymentTerms(e.target.value)}
                >
                  <option value="Due on Receipt">Due on Receipt</option>
                  <option value="Net 7">Net 7</option>
                  <option value="Net 14">Net 14</option>
                  <option value="Net 30">Net 30</option>
                  <option value="Net 60">Net 60</option>
                </Select>
              </FormField>
              <FormField
                label="Financial year start month"
                hint="Sets your annual reporting and year-end lock cycle."
              >
                <Select
                  value={fiscalYearStartMonth}
                  onChange={e => setFiscalYearStartMonth(e.target.value)}
                >
                  <option value="1">January</option>
                  <option value="2">February</option>
                  <option value="3">March</option>
                  <option value="4">April</option>
                  <option value="5">May</option>
                  <option value="6">June</option>
                  <option value="7">July</option>
                  <option value="8">August</option>
                  <option value="9">September</option>
                  <option value="10">October</option>
                  <option value="11">November</option>
                  <option value="12">December</option>
                </Select>
              </FormField>
            </div>
          )}

          {step === 'products' && (
            <div className="space-y-4">
              <p className="text-sm text-slate-600 dark:text-slate-300">
                Add one common printing service or product with its selling price. You can add more anytime in Inventory &amp; Catalogue.
              </p>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <FormField label="Product or service name" hint="Example: A4 Colour Printing (per page).">
                  <Input
                    value={itemName}
                    onChange={e => setItemName(e.target.value)}
                    placeholder="e.g. Business Cards (Box of 100)"
                  />
                </FormField>
                <FormField label="Item type" hint="Services and printed products are non-stocked.">
                  <Select
                    value={itemType}
                    onChange={e => setItemType(e.target.value as typeof itemType)}
                  >
                    <option value="printing_service">Printing Service</option>
                    <option value="printed_product">Printed Product</option>
                    <option value="stationery">Stationery</option>
                  </Select>
                </FormField>
                <FormField label={`Selling price (${baseCurrency})`} hint="Unit price before tax.">
                  <Input
                    type="number"
                    min="0"
                    step="0.01"
                    value={itemPrice}
                    onChange={e => setItemPrice(e.target.value)}
                    placeholder="0.00"
                  />
                </FormField>
                <div className="flex items-end pb-2">
                  <label className="flex cursor-pointer items-center gap-2 text-sm text-slate-700 dark:text-slate-200">
                    <input
                      type="checkbox"
                      checked={itemTaxable}
                      onChange={e => setItemTaxable(e.target.checked)}
                      className="h-4 w-4 rounded border-slate-300 text-brand-600 focus:ring-brand-500"
                    />
                    Apply default sales tax / VAT
                  </label>
                </div>
              </div>
            </div>
          )}

          {step === 'staff' && (
            <div className="space-y-4">
              <p className="text-sm text-slate-600 dark:text-slate-300">
                Invite a team member with the lowest role they need. You can manage roles anytime in Access Control.
              </p>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <FormField label="Staff email address" hint="Leave blank if working solo for now.">
                  <Input
                    type="email"
                    value={inviteEmail}
                    onChange={e => setInviteEmail(e.target.value)}
                    placeholder="cashier@yourshop.mw"
                  />
                </FormField>
                <FormField label="Role" hint="Controls which modules and exports they can access.">
                  <Select value={inviteRole} onChange={e => setInviteRole(e.target.value)}>
                    <option value="Bookkeeper">Bookkeeper</option>
                    <option value="Accountant">Accountant</option>
                    <option value="ProductionManager">Production Manager</option>
                    <option value="Read-Only">Read-Only</option>
                    <option value="Administrator">Administrator</option>
                  </Select>
                </FormField>
              </div>
              {(generatedInviteUrl || generatedToken) && (
                <div className="space-y-2 rounded-lg border border-brand-200 bg-brand-50 p-3 text-xs text-brand-900 dark:border-brand-500/30 dark:bg-brand-500/10 dark:text-brand-100">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="font-semibold">
                      {inviteEmailSent
                        ? 'Invitation emailed — clickable link (expires in 72h):'
                        : 'One-time clickable invitation link (expires in 72h):'}
                    </p>
                    <button
                      type="button"
                      onClick={() => {
                        const val = generatedInviteUrl || generatedToken || '';
                        if (val && navigator.clipboard) {
                          void navigator.clipboard.writeText(val).then(() => setCopiedInvite(true)).catch(() => {});
                        }
                      }}
                      className="rounded border border-brand-300 bg-white px-2 py-0.5 text-[11px] font-semibold text-brand-800 hover:bg-brand-100 dark:border-brand-500/40 dark:bg-slate-800 dark:text-brand-200"
                    >
                      {copiedInvite ? 'Copied!' : 'Copy link'}
                    </button>
                  </div>
                  {generatedInviteUrl && (
                    <a
                      href={generatedInviteUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="block break-all font-medium text-brand-700 underline dark:text-brand-300"
                    >
                      {generatedInviteUrl}
                    </a>
                  )}
                  {generatedToken && (
                    <p className="break-all font-mono text-[11px] text-slate-600 select-all dark:text-slate-300">
                      Token: {generatedToken}
                    </p>
                  )}
                </div>
              )}
              <label className="flex cursor-pointer items-center gap-2 text-sm text-slate-700 dark:text-slate-200">
                <input
                  type="checkbox"
                  checked={soloConfirmed}
                  onChange={e => setSoloConfirmed(e.target.checked)}
                  className="h-4 w-4 rounded border-slate-300 text-brand-600 focus:ring-brand-500"
                />
                I am operating solo right now (I can invite staff later).
              </label>
            </div>
          )}

          {step === 'sample' && (
            <div className="space-y-4">
              <p className="text-sm leading-relaxed text-slate-600 dark:text-slate-300">
                Optional: load clearly labelled <strong>[SAMPLE]</strong> starter records (one demo client and one A5 flyer service) so you can explore quotes and invoices safely. Sample data is isolated to your company and can be removed in one click without affecting real records.
              </p>
              <div className="flex flex-wrap gap-3">
                {!sampleActive ? (
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={busy}
                    onClick={() => void handleToggleSample(true)}
                  >
                    Load optional [SAMPLE] data
                  </Button>
                ) : (
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={busy}
                    onClick={() => void handleToggleSample(false)}
                  >
                    Remove [SAMPLE] data
                  </Button>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Footer actions */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 px-5 py-3.5 dark:border-white/10 sm:px-6">
          <div>
            {stepIndex > 0 && (
              <Button
                variant="ghost"
                size="sm"
                disabled={busy}
                onClick={() => void goStep(STEPS[stepIndex - 1].id)}
              >
                <ChevronLeft className="h-4 w-4" aria-hidden="true" />
                Back
              </Button>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {!currentMeta.required && (
              <Button variant="ghost" size="sm" disabled={busy} onClick={() => void handleSkip()}>
                {stepIndex === STEPS.length - 1 ? 'Skip & finish' : 'Skip for now'}
              </Button>
            )}

            {step === 'legal' && (
              <Button
                variant="primary"
                size="sm"
                disabled={busy || !acceptTerms || !acceptPrivacy}
                onClick={() => void handleAcceptLegal()}
              >
                {busy ? 'Saving…' : 'Accept & continue'}
                <ChevronRight className="h-4 w-4" aria-hidden="true" />
              </Button>
            )}
            {step === 'profile' && (
              <Button variant="primary" size="sm" disabled={busy} onClick={() => void handleSaveProfile()}>
                {busy ? 'Saving…' : 'Save & continue'}
              </Button>
            )}
            {step === 'currency_tax' && (
              <Button
                variant="primary"
                size="sm"
                disabled={busy}
                onClick={() => void handleSaveCurrencyTax()}
              >
                {busy ? 'Saving…' : 'Save & continue'}
              </Button>
            )}
            {step === 'products' && (
              <Button variant="primary" size="sm" disabled={busy} onClick={() => void handleAddItem()}>
                {busy ? 'Adding…' : 'Add item & continue'}
              </Button>
            )}
            {step === 'staff' && (
              <Button
                variant="primary"
                size="sm"
                disabled={busy}
                onClick={() => void handleInviteOrSolo()}
              >
                {busy ? 'Saving…' : inviteEmail.trim() ? 'Send invite' : 'Continue'}
              </Button>
            )}
            {step === 'sample' && (
              <Button variant="primary" size="sm" disabled={busy} onClick={() => void handleFinish()}>
                {busy ? 'Finishing…' : 'Finish setup'}
              </Button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
