import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  Database,
  Download,
  Scale,
  Search,
  Shield,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { Button, EmptyState, FormField, Input, PageHeader, StatusBadge } from '../common/ui';
import { LegalDocumentPage } from '../legal/LegalDocumentPage';
import {
  AccountClosureRequestRow,
  LegalAcceptanceRecord,
  OnboardingStateResponse,
  privacyApi,
  SensitiveExportRequestRow,
} from '../../services/privacyApi';
import { useAuth } from '../../context/AuthContext';
import { appDialog } from '../../design-system';
import { downloadBlob, requestBlob } from '../../services/http';
import type { LegalDocumentType } from '../../shared/legalDocuments';

type HelpTab = 'guides' | 'privacy' | 'legal';

interface HelpArticle {
  id: string;
  category: string;
  roles: string;
  title: string;
  summary: string;
  steps: string[];
}

const HELP_ARTICLES: HelpArticle[] = [
  {
    id: 'owner-quickstart',
    category: 'Getting Started',
    roles: 'Administrator / Owner',
    title: 'First-day workspace setup checklist',
    summary: 'Complete legal acceptance, configure MWK and tax defaults, upload your logo, and invite your team.',
    steps: [
      'Accept the Terms of Service and Privacy Policy (required before finishing setup).',
      'Add your business email, phone, address, and logo in Settings so PDF documents are branded correctly.',
      'Confirm MWK base currency, default tax/VAT rate, and payment terms with your accountant.',
      'Add your core printing services and invite staff with the lowest role they need.',
    ],
  },
  {
    id: 'staff-quickstart',
    category: 'Getting Started',
    roles: 'Bookkeeper / Accountant / Production / Read-Only',
    title: 'Role-based first-use guide for staff',
    summary: 'What each staff role should verify before recording live transactions.',
    steps: [
      'Bookkeepers: focus on quotes, invoices, customer receipts, and keeping notes business-focused.',
      'Accountants: verify tax rates, Chart of Accounts, bank reconciliations, and audit log alerts.',
      'Production Managers: track print work orders and FIFO material issues accurately.',
      'Read-Only users: review permitted reports and ask your Administrator before needing write access.',
    ],
  },
  {
    id: 'data-minimisation',
    category: 'Privacy & Data Rights',
    roles: 'All roles',
    title: 'Handling customer & school data safely',
    summary: 'Collect only what you need to print, deliver, invoice, and maintain required accounting records.',
    steps: [
      'Avoid storing unnecessary national IDs or sensitive notes in free-text customer fields.',
      'For school examination contracts, avoid uploading unnecessary student/child personal data.',
      'Record marketing opt-ins under Communications → Consent Management before promotional sends.',
    ],
  },
  {
    id: 'export-closure',
    category: 'Privacy & Data Rights',
    roles: 'Administrator',
    title: 'Exporting records & requesting account closure',
    summary: 'Download a tenant-isolated JSON export anytime, or initiate a closure request with an export window.',
    steps: [
      'Open the Privacy & Data Rights tab on this page and click Download Data Export (JSON).',
      'Individual customers can be anonymised via the API/admin tools while preserving accounting invoices.',
      'Account closure records an export window before scheduled deletion per our published retention policy.',
    ],
  },
  {
    id: 'sample-data',
    category: 'Getting Started',
    roles: 'Administrator',
    title: 'Using and removing optional [SAMPLE] data',
    summary: 'Explore quotes and invoices with isolated demo records that never mix with real data.',
    steps: [
      'Load [SAMPLE] records from the Setup Wizard or the Privacy & Data Rights tab.',
      'All sample rows are prefixed with [SAMPLE] and tracked per tenant.',
      'Click Remove [SAMPLE] data anytime — real customers and items are never touched.',
    ],
  },
];

export interface HelpCenterViewProps {
  onLaunchWizard?: () => void;
}

export const HelpCenterView: React.FC<HelpCenterViewProps> = ({ onLaunchWizard }) => {
  const { activeCompany } = useAuth();
  const isAdmin = activeCompany?.role === 'Administrator';
  const [tab, setTab] = useState<HelpTab>('guides');
  const [query, setQuery] = useState('');
  const [legalDoc, setLegalDoc] = useState<LegalDocumentType | 'index'>('index');

  const [onboarding, setOnboarding] = useState<OnboardingStateResponse | null>(null);
  const [acceptances, setAcceptances] = useState<LegalAcceptanceRecord[]>([]);
  const [closures, setClosures] = useState<AccountClosureRequestRow[]>([]);
  const [sensitiveExports, setSensitiveExports] = useState<SensitiveExportRequestRow[]>([]);
  const [sensitiveReason, setSensitiveReason] = useState('');
  const [policyNotice, setPolicyNotice] = useState('');
  const [closureReason, setClosureReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadPrivacyData = async () => {
    try {
      const [ob, acc] = await Promise.all([
        privacyApi.getOnboardingState(),
        privacyApi.getLegalAcceptances(),
      ]);
      setOnboarding(ob);
      setAcceptances(acc.acceptances || []);
      if (isAdmin) {
        const [cl, exp] = await Promise.all([
          privacyApi.getAccountClosures(),
          privacyApi.getSensitiveExportRequests(),
        ]);
        setClosures(cl.requests || []);
        setSensitiveExports(exp.requests || []);
        setPolicyNotice(cl.policyNotice || '');
      }
    } catch (err: any) {
      setError(err?.message || 'Could not load privacy information.');
    }
  };

  useEffect(() => {
    void loadPrivacyData();
  }, [isAdmin, activeCompany?.id]);

  const filteredArticles = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return HELP_ARTICLES;
    return HELP_ARTICLES.filter(
      a =>
        a.title.toLowerCase().includes(q) ||
        a.summary.toLowerCase().includes(q) ||
        a.category.toLowerCase().includes(q) ||
        a.roles.toLowerCase().includes(q) ||
        a.steps.some(s => s.toLowerCase().includes(q))
    );
  }, [query]);

  const handleExport = async () => {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const blob = await requestBlob(privacyApi.exportTenantDataUrl());
      downloadBlob(blob, `printflow-data-export-${new Date().toISOString().slice(0, 10)}.json`);
      setMessage('Tenant data export downloaded and recorded in the audit log.');
    } catch (err: any) {
      setError(err?.message || 'Export failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleRequestSensitiveExport = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      await privacyApi.requestSensitiveExport(sensitiveReason.trim());
      setSensitiveReason('');
      setMessage('Sensitive export request submitted for Super Admin approval.');
      await loadPrivacyData();
    } catch (err: any) {
      setError(err?.message || 'Could not submit sensitive export request.');
    } finally {
      setBusy(false);
    }
  };

  const handleDownloadSensitiveExport = async (id: number) => {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const blob = await requestBlob(privacyApi.downloadSensitiveExportUrl(id));
      downloadBlob(blob, `printflow-full-sensitive-export-${new Date().toISOString().slice(0, 10)}.json`);
      setMessage('Approved full sensitive export downloaded and recorded in the audit log.');
      await loadPrivacyData();
    } catch (err: any) {
      setError(err?.message || 'Could not download approved export.');
    } finally {
      setBusy(false);
    }
  };

  const handleRequestClosure = async (e: React.FormEvent) => {
    e.preventDefault();
    const confirmed = await appDialog.confirm({
      title: 'Request Account Closure?',
      message:
        'This opens a 30-day export and grace window for this company workspace. No data is deleted automatically — final deletion requires manual Super Admin review after 30 days, and you can cancel anytime while pending.',
      confirmLabel: 'Submit closure request',
      destructive: true,
    });
    if (!confirmed) return;
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      await privacyApi.requestAccountClosure(closureReason.trim());
      setClosureReason('');
      setMessage('Account closure request recorded. Export window opened; no data has been deleted.');
      await loadPrivacyData();
    } catch (err: any) {
      setError(err?.message || 'Could not submit closure request.');
    } finally {
      setBusy(false);
    }
  };

  const handleCancelClosure = async (id: number) => {
    setBusy(true);
    setError(null);
    try {
      await privacyApi.cancelAccountClosure(id);
      setMessage('Closure request cancelled.');
      await loadPrivacyData();
    } catch (err: any) {
      setError(err?.message || 'Could not cancel closure request.');
    } finally {
      setBusy(false);
    }
  };

  const handleSampleToggle = async (load: boolean) => {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      if (load) {
        const res = await privacyApi.loadSampleData();
        setMessage(
          res.alreadyLoaded
            ? 'Sample data is already loaded.'
            : `Loaded ${res.createdCount} labelled [SAMPLE] records.`
        );
      } else {
        const res = await privacyApi.removeSampleData();
        setMessage(
          `Removed ${res.removedCount} sample record(s) without affecting real records.`
        );
      }
      await loadPrivacyData();
    } catch (err: any) {
      setError(err?.message || 'Could not update sample data.');
    } finally {
      setBusy(false);
    }
  };

  const handleResetChecklist = async () => {
    setBusy(true);
    try {
      await privacyApi.updateOnboardingState({ checklistDismissed: false, needsOnboarding: true });
      await loadPrivacyData();
      onLaunchWizard?.();
    } finally {
      setBusy(false);
    }
  };

  const HELP_TABS = [
    { id: 'guides' as const, label: 'Searchable Help', Icon: BookOpen },
    { id: 'privacy' as const, label: 'Privacy & Data Rights', Icon: Shield },
    { id: 'legal' as const, label: 'Legal & DPA', Icon: Scale },
  ];

  const handleTabKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>, idx: number) => {
    let nextIdx: number | null = null;
    if (e.key === 'ArrowRight') nextIdx = (idx + 1) % HELP_TABS.length;
    else if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + HELP_TABS.length) % HELP_TABS.length;
    else if (e.key === 'Home') nextIdx = 0;
    else if (e.key === 'End') nextIdx = HELP_TABS.length - 1;
    if (nextIdx === null) return;
    e.preventDefault();
    const target = HELP_TABS[nextIdx];
    setTab(target.id);
    document.getElementById(`help-tab-${target.id}`)?.focus();
  };

  return (
    <div className="min-w-0 space-y-6 p-4 sm:p-6">
      <PageHeader
        title="Help, Privacy & Legal Center"
        subtitle="Searchable guides, setup checklist, tenant data rights, and legal policies for Malawi."
        actions={
          isAdmin && (
            <Button variant="primary" size="sm" onClick={() => void handleResetChecklist()} disabled={busy}>
              <Sparkles className="h-4 w-4" aria-hidden="true" />
              Launch setup wizard
            </Button>
          )
        }
      />

      <div
        role="tablist"
        aria-label="Help center sections"
        className="flex gap-2 overflow-x-auto border-b border-slate-200 pb-3 dark:border-white/10"
      >
        {HELP_TABS.map((t, idx) => {
          const Icon = t.Icon;
          const active = tab === t.id;
          return (
            <button
              key={t.id}
              id={`help-tab-${t.id}`}
              type="button"
              role="tab"
              aria-selected={active}
              aria-controls={`help-panel-${t.id}`}
              tabIndex={active ? 0 : -1}
              onClick={() => setTab(t.id)}
              onKeyDown={e => handleTabKeyDown(e, idx)}
              className={`inline-flex shrink-0 items-center gap-2 rounded-lg px-3.5 py-2 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500/40 focus-visible:ring-offset-1 ${
                active
                  ? 'bg-brand-600 text-white'
                  : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 dark:border-white/10 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800'
              }`}
            >
              <Icon className="h-4 w-4" aria-hidden="true" />
              {t.label}
            </button>
          );
        })}
      </div>

      {error && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-200"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}
      {message && (
        <div
          role="status"
          className="flex items-start gap-2 rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-800 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-200"
        >
          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{message}</span>
        </div>
      )}

      {tab === 'guides' && (
        <div
          id="help-panel-guides"
          role="tabpanel"
          aria-labelledby="help-tab-guides"
          className="space-y-5"
        >
          <div className="relative max-w-lg">
            <label htmlFor="help-search-input" className="sr-only">
              Search help articles
            </label>
            <Search
              className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-slate-400"
              aria-hidden="true"
            />
            <Input
              id="help-search-input"
              value={query}
              onChange={e => setQuery(e.target.value)}
              placeholder="Search guides (e.g. VAT, sample data, export, staff)…"
              className="pl-9"
            />
          </div>

          {filteredArticles.length === 0 ? (
            <EmptyState
              title="No matching help guides"
              description="Try another search term or browse the Privacy & Legal tabs."
              action={
                <Button variant="secondary" size="sm" onClick={() => setQuery('')}>
                  Clear search
                </Button>
              }
            />
          ) : (
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              {filteredArticles.map(article => (
                <article
                  key={article.id}
                  className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs dark:border-white/10 dark:bg-slate-900"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-brand-700 dark:text-brand-300">
                      {article.category}
                    </span>
                    <span className="text-xs text-slate-500 dark:text-slate-400">{article.roles}</span>
                  </div>
                  <h2 className="mt-2 text-base font-semibold text-slate-900 dark:text-white">
                    {article.title}
                  </h2>
                  <p className="mt-1 text-xs leading-relaxed text-slate-600 dark:text-slate-300">
                    {article.summary}
                  </p>
                  <ol className="mt-3 list-decimal space-y-1.5 pl-4 text-xs leading-relaxed text-slate-600 dark:text-slate-300">
                    {article.steps.map(s => (
                      <li key={s}>{s}</li>
                    ))}
                  </ol>
                </article>
              ))}
            </div>
          )}
        </div>
      )}

      {tab === 'privacy' && (
        <div
          id="help-panel-privacy"
          role="tabpanel"
          aria-labelledby="help-tab-privacy"
          className="space-y-6"
        >
          {isAdmin && (
            <section className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-white/10 dark:bg-slate-900">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div>
                  <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                    Export workspace data (Standard)
                  </h2>
                  <p className="mt-1 max-w-2xl text-xs leading-relaxed text-slate-600 dark:text-slate-300">
                    Download your company profile, contacts, inventory items, quotes, invoices, bills, payments, consent logs, and legal acceptances in JSON format. Password hashes, 2FA secrets, and session tokens are always excluded.
                  </p>
                </div>
                <Button variant="primary" size="sm" disabled={busy} onClick={() => void handleExport()}>
                  <Download className="h-4 w-4" aria-hidden="true" />
                  Download Data Export (JSON)
                </Button>
              </div>
            </section>
          )}

          {isAdmin && (
            <section className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-white/10 dark:bg-slate-900">
              <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                Full sensitive export (Super Admin approval)
              </h2>
              <p className="mt-1 max-w-2xl text-xs leading-relaxed text-slate-600 dark:text-slate-300">
                Includes employee payroll salaries, bank transactions, and full audit history. Requires Super Admin approval before downloading (one-time download valid for 7 days once approved).
              </p>

              <form onSubmit={handleRequestSensitiveExport} className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-end">
                <div className="flex-1">
                  <FormField label="Reason for full sensitive export (optional)">
                    <Input
                      value={sensitiveReason}
                      onChange={e => setSensitiveReason(e.target.value)}
                      placeholder="e.g. Annual statutory audit or accounting migration"
                    />
                  </FormField>
                </div>
                <Button variant="secondary" size="sm" type="submit" disabled={busy}>
                  Request approval
                </Button>
              </form>

              {sensitiveExports.length > 0 && (
                <ul className="mt-4 space-y-2">
                  {sensitiveExports.map(req => (
                    <li
                      key={req.id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-100 bg-slate-50/70 p-3 text-xs dark:border-white/10 dark:bg-white/[0.03]"
                    >
                      <div className="space-y-0.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <StatusBadge
                            tone={
                              req.status === 'approved'
                                ? 'success'
                                : req.status === 'pending'
                                  ? 'warning'
                                  : req.status === 'rejected'
                                    ? 'danger'
                                    : 'neutral'
                            }
                          >
                            {req.status}
                          </StatusBadge>
                          <span className="text-slate-500 dark:text-slate-400">
                            Requested {new Date(req.requested_at).toLocaleString()}
                          </span>
                        </div>
                        {req.reason && (
                          <p className="text-slate-600 dark:text-slate-300">{req.reason}</p>
                        )}
                        {req.review_note && (
                          <p className="text-slate-500 dark:text-slate-400">
                            Reviewer note: {req.review_note}
                          </p>
                        )}
                        {req.status === 'approved' && req.expires_at && (
                          <p className="text-emerald-700 dark:text-emerald-300">
                            Expires {new Date(req.expires_at).toLocaleString()}
                          </p>
                        )}
                      </div>
                      {req.status === 'approved' && (
                        <Button
                          variant="primary"
                          size="sm"
                          disabled={busy}
                          onClick={() => void handleDownloadSensitiveExport(req.id)}
                        >
                          <Download className="h-3.5 w-3.5" aria-hidden="true" />
                          Download export
                        </Button>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}

          {isAdmin && (
            <section className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-white/10 dark:bg-slate-900">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div>
                  <div className="flex items-center gap-2">
                    <Database className="h-4 w-4 text-brand-600 dark:text-brand-400" aria-hidden="true" />
                    <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                      Optional [SAMPLE] starter data
                    </h2>
                  </div>
                  <p className="mt-1 text-xs text-slate-600 dark:text-slate-300">
                    Status:{' '}
                    <strong>
                      {onboarding?.sampleDataActive
                        ? `${onboarding.sampleRecordCount} labelled [SAMPLE] record(s) active`
                        : 'No sample data active'}
                    </strong>
                    . Removing sample data never touches real records.
                  </p>
                </div>
                {onboarding?.sampleDataActive ? (
                  <Button variant="secondary" size="sm" disabled={busy} onClick={() => void handleSampleToggle(false)}>
                    <Trash2 className="h-4 w-4" aria-hidden="true" />
                    Remove [SAMPLE] data
                  </Button>
                ) : (
                  <Button variant="secondary" size="sm" disabled={busy} onClick={() => void handleSampleToggle(true)}>
                    Load [SAMPLE] data
                  </Button>
                )}
              </div>
            </section>
          )}

          <section className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-white/10 dark:bg-slate-900">
            <h2 className="text-base font-semibold text-slate-900 dark:text-white">
              Recorded legal &amp; consent acceptances
            </h2>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              Tracks who accepted which document version and when.
            </p>
            {acceptances.length === 0 ? (
              <p className="mt-3 text-xs text-slate-500 dark:text-slate-400">
                No legal acceptances recorded yet for this workspace.
              </p>
            ) : (
              <div className="mt-3 overflow-x-auto">
                <table className="w-full min-w-[520px] text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-100 text-slate-500 dark:border-white/10 dark:text-slate-400">
                      <th className="py-2 pr-3 font-medium">Document</th>
                      <th className="py-2 pr-3 font-medium">Version</th>
                      <th className="py-2 pr-3 font-medium">User</th>
                      <th className="py-2 pr-3 font-medium">Status</th>
                      <th className="py-2 font-medium">Timestamp</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-white/5">
                    {acceptances.map(a => (
                      <tr key={a.id}>
                        <td className="py-2 pr-3 font-medium capitalize text-slate-900 dark:text-slate-100">
                          {a.document_type.replace(/_/g, ' ')}
                        </td>
                        <td className="py-2 pr-3 text-slate-600 dark:text-slate-300">{a.document_version}</td>
                        <td className="py-2 pr-3 text-slate-600 dark:text-slate-300">
                          {a.display_name || a.username || `User #${a.user_id}`}
                        </td>
                        <td className="py-2 pr-3">
                          <StatusBadge tone={a.accepted ? 'success' : 'warning'}>
                            {a.accepted ? 'Accepted' : 'Withdrawn'}
                          </StatusBadge>
                        </td>
                        <td className="py-2 tabular-nums text-slate-500 dark:text-slate-400">
                          {new Date(a.accepted_at).toLocaleString()}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {isAdmin && (
            <section className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-white/10 dark:bg-slate-900">
              <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                Account closure request
              </h2>
              <p className="mt-1 text-xs leading-relaxed text-slate-600 dark:text-slate-300">
                {policyNotice ||
                  'Financial, tax, and audit records required by Malawian law may be retained after closure per statutory retention rules.'}
              </p>

              <form onSubmit={handleRequestClosure} className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-end">
                <div className="flex-1">
                  <FormField label="Reason for closure request (optional)">
                    <Input
                      value={closureReason}
                      onChange={e => setClosureReason(e.target.value)}
                      placeholder="e.g. Closing branch or moving systems"
                    />
                  </FormField>
                </div>
                <Button variant="secondary" size="sm" type="submit" disabled={busy}>
                  Request account closure
                </Button>
              </form>

              {closures.length > 0 && (
                <ul className="mt-4 space-y-2">
                  {closures.map(c => (
                    <li
                      key={c.id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-100 bg-slate-50/70 p-3 text-xs dark:border-white/10 dark:bg-white/[0.03]"
                    >
                      <div>
                        <span className="font-semibold capitalize text-slate-900 dark:text-white">
                          {c.status.replace(/_/g, ' ')}
                        </span>
                        <span className="ml-2 text-slate-500 dark:text-slate-400">
                          Requested {new Date(c.requested_at).toLocaleDateString()}
                          {c.export_window_ends_at
                            ? ` · Export window until ${new Date(c.export_window_ends_at).toLocaleDateString()}`
                            : ''}
                          {c.scheduled_deletion_at
                            ? ` · Super Admin review after ${new Date(c.scheduled_deletion_at).toLocaleDateString()}`
                            : ''}
                        </span>
                        {c.reason && (
                          <p className="mt-0.5 text-slate-600 dark:text-slate-300">{c.reason}</p>
                        )}
                      </div>
                      {(c.status === 'export_window' || c.status === 'scheduled') && (
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={busy}
                          onClick={() => void handleCancelClosure(c.id)}
                        >
                          Cancel request
                        </Button>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}
        </div>
      )}

      {tab === 'legal' && (
        <div id="help-panel-legal" role="tabpanel" aria-labelledby="help-tab-legal">
          <LegalDocumentPage embedded slug={legalDoc === 'index' ? undefined : legalDoc} onNavigateDoc={setLegalDoc} />
        </div>
      )}
    </div>
  );
};
