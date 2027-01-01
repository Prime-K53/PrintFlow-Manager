import React from 'react';
import { AlertTriangle, ArrowLeft, FileText, Scale, ShieldCheck } from 'lucide-react';
import {
  LEGAL_DOCUMENTS,
  LEGAL_DOCUMENT_LIST,
  LEGAL_OPERATOR_DETAILS,
  LegalDocumentType,
  MALAWI_DPA_2024_OPEN_QUESTIONS,
} from '../../shared/legalDocuments';

function resolveDocFromSlug(slug?: string): LegalDocumentType | 'index' {
  if (!slug) return 'index';
  const normalized = slug.toLowerCase().replace(/\/+$/, '');
  if (normalized === 'privacy' || normalized === 'privacy-policy') return 'privacy';
  if (normalized === 'terms' || normalized === 'terms-of-service') return 'terms';
  if (normalized === 'refund' || normalized === 'refund-policy' || normalized === 'cancellation') {
    return 'refund';
  }
  if (normalized === 'dpa' || normalized === 'data-processing-agreement') return 'dpa';
  return 'index';
}

export interface LegalDocumentPageProps {
  slug?: string;
  embedded?: boolean;
  onNavigateDoc?: (type: LegalDocumentType | 'index') => void;
}

export const LegalDocumentPage: React.FC<LegalDocumentPageProps> = ({
  slug,
  embedded = false,
  onNavigateDoc,
}) => {
  const activeKey = resolveDocFromSlug(slug);
  const activeDoc = activeKey === 'index' ? null : LEGAL_DOCUMENTS[activeKey];

  const handleNav = (e: React.MouseEvent, target: LegalDocumentType | 'index') => {
    if (onNavigateDoc) {
      e.preventDefault();
      onNavigateDoc(target);
    }
  };

  const docHref = (type: LegalDocumentType | 'index') => {
    if (type === 'index') return '/legal';
    if (type === 'refund') return '/legal/refund-policy';
    return `/legal/${type}`;
  };

  return (
    <div
      className={
        embedded
          ? 'space-y-6'
          : 'min-h-screen bg-slate-50 px-4 py-8 text-slate-900 dark:bg-slate-950 dark:text-slate-100 sm:px-6 lg:px-8'
      }
    >
      <div className={embedded ? 'space-y-6' : 'mx-auto max-w-4xl space-y-6'}>
        {!embedded && (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <a
              href="/"
              className="inline-flex items-center gap-2 rounded-lg px-2 py-1.5 text-sm font-medium text-brand-700 hover:bg-brand-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500/40 dark:text-brand-300 dark:hover:bg-brand-500/10"
            >
              <ArrowLeft className="h-4 w-4" aria-hidden="true" />
              Back to PrintFlow Manager
            </a>
            <div className="flex items-center gap-2 text-sm font-semibold text-slate-700 dark:text-slate-200">
              <Scale className="h-4 w-4 text-brand-600 dark:text-brand-400" aria-hidden="true" />
              <span>Legal &amp; Privacy Hub</span>
            </div>
          </div>
        )}

        {/* Prominent DRAFT notice */}
        <div
          role="note"
          className="flex items-start gap-3 rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950 dark:border-amber-500/35 dark:bg-amber-500/10 dark:text-amber-100"
        >
          <AlertTriangle
            className="mt-0.5 h-5 w-5 shrink-0 text-amber-700 dark:text-amber-300"
            aria-hidden="true"
          />
          <div className="space-y-1">
            <p className="font-semibold">
              DRAFT — For review by a qualified Malawian lawyer
            </p>
            <p className="text-xs leading-relaxed text-amber-900/90 dark:text-amber-200/90">
              These documents do not constitute legal advice or a claim of legal compliance.
              Every <span className="font-semibold">[TO CONFIRM]</span> placeholder must be
              verified and completed before commercial launch.
            </p>
          </div>
        </div>

        {/* Document navigation tabs */}
        <nav aria-label="Legal documents" className="flex flex-wrap gap-2">
          <a
            href={docHref('index')}
            onClick={e => handleNav(e, 'index')}
            aria-current={activeKey === 'index' ? 'page' : undefined}
            className={`rounded-lg border px-3 py-1.5 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500/40 ${
              activeKey === 'index'
                ? 'border-brand-600 bg-brand-600 text-white'
                : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50 dark:border-white/10 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800'
            }`}
          >
            Overview &amp; DPA Checklist
          </a>
          {LEGAL_DOCUMENT_LIST.map(doc => {
            const isActive = activeKey === doc.type;
            return (
              <a
                key={doc.type}
                href={docHref(doc.type)}
                onClick={e => handleNav(e, doc.type)}
                aria-current={isActive ? 'page' : undefined}
                className={`rounded-lg border px-3 py-1.5 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500/40 ${
                  isActive
                    ? 'border-brand-600 bg-brand-600 text-white'
                    : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50 dark:border-white/10 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800'
                }`}
              >
                {doc.shortTitle}
              </a>
            );
          })}
        </nav>

        {activeDoc ? (
          <article className="space-y-6 rounded-2xl border border-slate-200 bg-white p-6 shadow-xs dark:border-white/10 dark:bg-slate-900 sm:p-8">
            <header className="space-y-2 border-b border-slate-100 pb-5 dark:border-white/10">
              <div className="flex flex-wrap items-center gap-2 text-xs font-medium text-slate-500 dark:text-slate-400">
                <span>Version {activeDoc.version}</span>
                <span aria-hidden="true">·</span>
                <span>Drafted {activeDoc.lastDrafted}</span>
                <span aria-hidden="true">·</span>
                <span>Jurisdiction: Republic of Malawi</span>
              </div>
              <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
                {activeDoc.title}
              </h1>
              <p className="text-sm leading-relaxed text-slate-600 dark:text-slate-300">
                {activeDoc.summary}
              </p>
            </header>

            <div className="space-y-6">
              {activeDoc.sections.map(section => (
                <section key={section.id} id={section.id} className="space-y-2.5">
                  <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                    {section.heading}
                  </h2>
                  {section.paragraphs.map((p, idx) => (
                    <p
                      key={idx}
                      className="text-sm leading-relaxed text-slate-600 dark:text-slate-300"
                    >
                      {p}
                    </p>
                  ))}
                  {section.bullets && (
                    <ul className="list-disc space-y-1.5 pl-5 text-sm leading-relaxed text-slate-600 dark:text-slate-300">
                      {section.bullets.map((b, idx) => (
                        <li key={idx}>{b}</li>
                      ))}
                    </ul>
                  )}
                </section>
              ))}
            </div>
          </article>
        ) : (
          <div className="space-y-6">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              {LEGAL_DOCUMENT_LIST.map(doc => (
                <a
                  key={doc.type}
                  href={docHref(doc.type)}
                  onClick={e => handleNav(e, doc.type)}
                  className="group flex flex-col justify-between rounded-2xl border border-slate-200 bg-white p-5 transition-colors hover:border-brand-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500/40 dark:border-white/10 dark:bg-slate-900 dark:hover:border-brand-500/50"
                >
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <FileText
                        className="h-5 w-5 text-brand-600 dark:text-brand-400"
                        aria-hidden="true"
                      />
                      <span className="text-xs font-medium text-slate-500 dark:text-slate-400">
                        v{doc.version}
                      </span>
                    </div>
                    <h2 className="text-base font-semibold text-slate-900 group-hover:text-brand-700 dark:text-white dark:group-hover:text-brand-300">
                      {doc.title}
                    </h2>
                    <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-400">
                      {doc.summary}
                    </p>
                  </div>
                </a>
              ))}
            </div>

            <section className="rounded-2xl border border-slate-200 bg-white p-6 dark:border-white/10 dark:bg-slate-900">
              <div className="flex items-center gap-2">
                <ShieldCheck className="h-5 w-5 text-brand-600 dark:text-brand-400" aria-hidden="true" />
                <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                  Operator &amp; Contact Details ([TO CONFIRM])
                </h2>
              </div>
              <dl className="mt-4 grid grid-cols-1 gap-3 text-sm sm:grid-cols-2">
                <div>
                  <dt className="text-xs font-medium text-slate-500 dark:text-slate-400">Trading name</dt>
                  <dd className="text-slate-900 dark:text-slate-100">{LEGAL_OPERATOR_DETAILS.tradingName}</dd>
                </div>
                <div>
                  <dt className="text-xs font-medium text-slate-500 dark:text-slate-400">Legal entity</dt>
                  <dd className="text-slate-900 dark:text-slate-100">{LEGAL_OPERATOR_DETAILS.legalEntityName}</dd>
                </div>
                <div>
                  <dt className="text-xs font-medium text-slate-500 dark:text-slate-400">Registration / TPIN</dt>
                  <dd className="text-slate-900 dark:text-slate-100">
                    {LEGAL_OPERATOR_DETAILS.registrationNumber} · {LEGAL_OPERATOR_DETAILS.tpin}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs font-medium text-slate-500 dark:text-slate-400">Registered address</dt>
                  <dd className="text-slate-900 dark:text-slate-100">{LEGAL_OPERATOR_DETAILS.registeredAddress}</dd>
                </div>
                <div>
                  <dt className="text-xs font-medium text-slate-500 dark:text-slate-400">Privacy email</dt>
                  <dd className="text-slate-900 dark:text-slate-100">{LEGAL_OPERATOR_DETAILS.privacyEmail}</dd>
                </div>
                <div>
                  <dt className="text-xs font-medium text-slate-500 dark:text-slate-400">Support email &amp; phone</dt>
                  <dd className="text-slate-900 dark:text-slate-100">
                    {LEGAL_OPERATOR_DETAILS.supportEmail} · {LEGAL_OPERATOR_DETAILS.phone}
                  </dd>
                </div>
              </dl>
            </section>

            <section className="rounded-2xl border border-slate-200 bg-white p-6 dark:border-white/10 dark:bg-slate-900">
              <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                Open Legal Questions — Malawi Data Protection Act, 2024
              </h2>
              <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
                Items to confirm with a Malawian lawyer before commercial launch.
              </p>
              <ul className="mt-4 divide-y divide-slate-100 dark:divide-white/10">
                {MALAWI_DPA_2024_OPEN_QUESTIONS.map(q => (
                  <li key={q.id} className="py-3">
                    <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                      {q.topic}
                    </div>
                    <p className="mt-0.5 text-xs leading-relaxed text-slate-600 dark:text-slate-400">
                      {q.question}
                    </p>
                  </li>
                ))}
              </ul>
            </section>
          </div>
        )}
      </div>
    </div>
  );
};
