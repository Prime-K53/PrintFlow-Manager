import React, { useMemo, useState } from 'react';
import QRCode from 'qrcode';
import { Check, Lock, ShieldCheck } from 'lucide-react';
import {
  DEFAULT_SECURITY_EMERALD_HEX,
  DOCUMENT_SECURITY_ALIGNMENTS,
  DOCUMENT_SECURITY_BADGE_APPEARANCES,
  DOCUMENT_SECURITY_COMPACTNESS_LEVELS,
  DOCUMENT_SECURITY_FOOTER_STYLE_META,
  DOCUMENT_SECURITY_QR_SIZES,
  normalizeDocumentSecurityFooterSettings,
  resolveHtmlQrPx,
  SECURITY_ACCENT_SWATCHES,
  type DocumentSecurityBadgeAppearance,
  type DocumentSecurityCompactness,
  type DocumentSecurityFooterAlignment,
  type DocumentSecurityFooterSettings,
  type DocumentSecurityFooterStyle,
  type DocumentSecurityQrSize,
} from '../../../shared/documentSecurityFooterConfig';
import { FieldRow, SectionCard, ToggleRow } from './SettingsSectionShell';

interface DocumentSecurityFooterSettingsCardProps {
  value?: Partial<DocumentSecurityFooterSettings> | null;
  companyName: string;
  canEdit: boolean;
  onChange: (next: DocumentSecurityFooterSettings) => void;
  /** Optional footer slot (e.g. standalone SectionSaveBar when rendered in Organization Profile). */
  footer?: React.ReactNode;
}

const SAMPLE_VERIFY_URL = 'https://verify.primepress.zm/verify?doc=INVOICE&num=INV-2026-1042&tok=sample';

function buildPreviewQrSvgPath(payload: string): { size: number; path: string } | null {
  try {
    const qr = QRCode.create(payload, { errorCorrectionLevel: 'M' });
    const count = qr.modules.size;
    const quiet = 2;
    const size = count + quiet * 2;
    let d = '';
    for (let r = 0; r < count; r += 1) {
      let c = 0;
      while (c < count) {
        if (!qr.modules.get(r, c)) {
          c += 1;
          continue;
        }
        const startC = c;
        while (c < count && qr.modules.get(r, c)) c += 1;
        d += `M${startC + quiet} ${r + quiet}h${c - startC}v1h-${c - startC}z`;
      }
    }
    return { size, path: d };
  } catch {
    return null;
  }
}

const ShieldBadgeSvg: React.FC<{ size?: number; color: string; isUnsealed?: boolean }> = ({
  size = 12,
  color,
  isUnsealed = false,
}) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke={color}
    strokeWidth={2}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
    className="shrink-0"
  >
    <path d="M12 2.5L19.5 5.5v5.7c0 5-3.3 8.9-7.5 10.3C7.8 20.1 4.5 16.2 4.5 11.2V5.5L12 2.5z" />
    {isUnsealed ? (
      <>
        <path d="M12 8.2v5" />
        <path d="M12 16.3h.01" />
      </>
    ) : (
      <path d="M8.8 12.1l2.2 2.2 4.4-4.6" />
    )}
  </svg>
);

const FooterLivePreview: React.FC<{
  settings: DocumentSecurityFooterSettings;
  companyName: string;
  isUnsealed: boolean;
}> = ({ settings, companyName, isUnsealed }) => {
  const qrSvg = useMemo(() => buildPreviewQrSvgPath(SAMPLE_VERIFY_URL), []);
  const qrPx = resolveHtmlQrPx(settings.qrSize, settings.style);
  const padTopClass =
    settings.compactness === 'tight'
      ? 'pt-2'
      : settings.compactness === 'relaxed'
        ? 'pt-3.5'
        : 'pt-2.5';
  const justifyClass =
    settings.alignment === 'left'
      ? 'justify-start'
      : settings.alignment === 'right'
        ? 'justify-end'
        : 'justify-between';

  const statusText = isUnsealed ? 'Not sealed yet' : 'Digitally verified';
  const emeraldHex = DEFAULT_SECURITY_EMERALD_HEX;
  const badgeColor = isUnsealed ? '#9a5b08' : emeraldHex;
  const badgeStyle: React.CSSProperties = isUnsealed
    ? {
        backgroundColor: '#fdf6e7',
        borderColor: '#e5c171',
        color: '#9a5b08',
      }
    : settings.badgeAppearance === 'filled'
      ? {
          backgroundColor: emeraldHex,
          borderColor: emeraldHex,
          color: '#ffffff',
        }
      : settings.badgeAppearance === 'outline'
        ? {
            backgroundColor: '#ffffff',
            borderColor: emeraldHex,
            color: emeraldHex,
          }
        : {
            backgroundColor: '#eaf6f1',
            borderColor: '#a6dac5',
            color: emeraldHex,
          };

  const docRef = settings.showDocumentNumber ? 'INV-2026-1042' : '';
  const issuer = settings.showCompanyName ? companyName || 'Prime Educational Press Ltd' : '';
  const fp = !isUnsealed && settings.showFingerprint ? 'Fingerprint 7F3A 91C2' : '';
  const sealed = !isUnsealed && settings.showSealedTimestamp ? 'Sealed 14 Dec 2026 09:42' : '';
  const sigText = settings.showSignatureValidity ? 'Valid without a signature.' : '';
  const code =
    isUnsealed
      ? '---- ---- ----'
      : settings.showVerificationCode
        ? '7F3A-91C2-42BD'
        : '';

  const qrElement = isUnsealed ? (
    <div
      style={{ width: qrPx, height: qrPx }}
      className="flex shrink-0 flex-col items-center justify-center rounded border border-slate-300 bg-slate-50 text-center text-[9px] leading-tight text-slate-500"
    >
      <span>Seal to</span>
      <span>get QR</span>
    </div>
  ) : (
    <div
      style={{ width: qrPx, height: qrPx }}
      className="flex shrink-0 items-center justify-center rounded border border-slate-300 bg-white p-[3px]"
      aria-label="Live verification QR code preview"
    >
      {qrSvg ? (
        <svg
          width={qrPx - 8}
          height={qrPx - 8}
          viewBox={`0 0 ${qrSvg.size} ${qrSvg.size}`}
          className="block"
        >
          <rect x={0} y={0} width={qrSvg.size} height={qrSvg.size} fill="#ffffff" />
          <path d={qrSvg.path} fill="#000000" />
        </svg>
      ) : null}
    </div>
  );

  const codePill = code ? (
    <span
      style={
        isUnsealed
          ? { backgroundColor: '#e2e8f0', color: '#475569' }
          : { backgroundColor: settings.accentColor, color: '#ffffff' }
      }
      className="inline-block whitespace-nowrap rounded px-2 py-0.5 font-mono text-[10px] font-bold tracking-wider"
    >
      {code}
    </span>
  ) : null;

  return (
    <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-700">
      <div className="mb-3 h-2 w-1/3 rounded bg-slate-100" aria-hidden="true" />
      <div className="mb-4 h-2 w-2/3 rounded bg-slate-100" aria-hidden="true" />

      <div
        className={`flex items-center gap-3 border-t border-slate-300 text-slate-700 ${padTopClass} ${justifyClass} ${
          settings.style === 'premium_compact' ? 'border-dashed' : 'border-solid'
        }`}
      >
        {settings.style === 'qr_minimal' && (
          <>
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2 text-[11px] text-slate-600">
              <span
                className="inline-flex items-center gap-1 font-semibold"
                style={{ color: badgeColor }}
              >
                <ShieldBadgeSvg size={12} color={badgeColor} isUnsealed={isUnsealed} />
                {statusText}
              </span>
              {docRef && (
                <>
                  <span className="text-slate-300">·</span>
                  <span className="font-mono font-semibold" style={{ color: settings.accentColor }}>
                    {docRef}
                  </span>
                </>
              )}
              {sealed && (
                <>
                  <span className="text-slate-300">·</span>
                  <span>{sealed}</span>
                </>
              )}
              {sigText && (
                <>
                  <span className="text-slate-300">·</span>
                  <span className="text-slate-500">{sigText}</span>
                </>
              )}
            </div>
            {qrElement}
          </>
        )}

        {settings.style === 'text_minimal' && (
          <>
            <div className="min-w-0 flex-1">
              <div className="text-[11px] font-semibold" style={{ color: settings.accentColor }}>
                {statusText}
                {sigText ? <span className="font-normal text-slate-500"> · {sigText}</span> : null}
              </div>
              <div className="mt-0.5 truncate text-[10px] text-slate-500">
                {[issuer, docRef ? `Ref ${docRef}` : '', sealed, fp].filter(Boolean).join(' · ')}
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-2.5">
              {codePill}
              {qrElement}
            </div>
          </>
        )}

        {settings.style === 'badge_qr' && (
          <>
            <div className="flex min-w-0 flex-1 items-center gap-2.5">
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-slate-200 bg-slate-50">
                <ShieldBadgeSvg size={17} color={badgeColor} isUnsealed={isUnsealed} />
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[11px] font-bold" style={{ color: badgeColor }}>
                    {statusText}
                  </span>
                  {issuer && (
                    <>
                      <span className="text-slate-300">·</span>
                      <span
                        className="truncate text-[11px] font-semibold"
                        style={{ color: settings.accentColor }}
                      >
                        {issuer}
                      </span>
                    </>
                  )}
                </div>
                {isUnsealed ? (
                  <div className="mt-0.5 text-[10px] text-slate-500">
                    No fingerprint recorded. Seal before printing.
                  </div>
                ) : (
                  <>
                    <div className="mt-0.5 truncate font-mono text-[10px] text-slate-600">
                      {[docRef ? `Ref ${docRef}` : '', sealed, fp].filter(Boolean).join(' · ')}
                    </div>
                    {sigText && <div className="text-[10px] text-slate-500">{sigText}</div>}
                  </>
                )}
              </div>
            </div>
            <div className="w-px self-stretch bg-slate-200" aria-hidden="true" />
            <div className="flex shrink-0 items-center gap-2.5">
              <div className="text-right">
                <div className="mb-1 text-[9.5px] text-slate-500">
                  {isUnsealed ? 'verify.primepress.zm' : 'Scan the QR Code'}
                </div>
                {codePill}
              </div>
              {qrElement}
            </div>
          </>
        )}

        {settings.style === 'premium_compact' && (
          <>
            <div className="min-w-0 flex-1 pr-2">
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className="inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10.5px] font-bold"
                  style={badgeStyle}
                >
                  <ShieldBadgeSvg
                    size={11}
                    color={badgeStyle.color as string}
                    isUnsealed={isUnsealed}
                  />
                  {statusText}
                </span>
                {docRef && (
                  <span
                    className="font-mono text-[11px] font-bold"
                    style={{ color: settings.accentColor }}
                  >
                    {docRef}
                  </span>
                )}
                {issuer && (
                  <span className="truncate text-[11px] font-semibold text-slate-900">
                    {issuer}
                  </span>
                )}
              </div>
              <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 text-[10.5px] text-slate-500">
                {isUnsealed ? (
                  <span>No fingerprint recorded. Seal before printing.</span>
                ) : (
                  <>
                    <span>{fp}</span>
                    <span>{sealed}</span>
                    <span>{sigText}</span>
                  </>
                )}
              </div>
            </div>
            <div className="self-stretch border-l border-dashed border-slate-300" aria-hidden="true" />
            <div className="flex shrink-0 items-center gap-2.5 pl-1">
              <div className="text-center">
                <div className="mb-1 text-[9.5px] text-slate-500">
                  {isUnsealed ? 'verify.primepress.zm' : 'Scan the QR Code'}
                </div>
                {codePill}
              </div>
              {qrElement}
            </div>
          </>
        )}
      </div>
    </div>
  );
};

export const DocumentSecurityFooterSettingsCard: React.FC<
  DocumentSecurityFooterSettingsCardProps
> = ({ value, companyName, canEdit, onChange, footer }) => {
  const [previewState, setPreviewState] = useState<'sealed' | 'draft'>('sealed');
  const cfg = useMemo(() => normalizeDocumentSecurityFooterSettings(value), [value]);

  const update = (patch: Partial<DocumentSecurityFooterSettings>) => {
    onChange(normalizeDocumentSecurityFooterSettings({ ...cfg, ...patch, qrAlwaysVisible: true }));
  };

  return (
    <SectionCard
      title="Document Security & Verification"
      subtitle={`Per-company PDF, print, and download footer layout for ${companyName || 'this company'}. The QR code is permanently visible in every style.`}
      actions={
        <div className="inline-flex items-center rounded-lg border border-slate-200 bg-slate-50 p-0.5 text-xs dark:border-white/10 dark:bg-white/5">
          {(['sealed', 'draft'] as const).map(mode => (
            <button
              key={mode}
              type="button"
              onClick={() => setPreviewState(mode)}
              className={`rounded-md px-2.5 py-1 font-medium transition-colors ${
                previewState === mode
                  ? 'bg-white text-slate-900 shadow-sm dark:bg-slate-800 dark:text-white'
                  : 'text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'
              }`}
            >
              {mode === 'sealed' ? 'Sealed preview' : 'Draft preview'}
            </button>
          ))}
        </div>
      }
    >
      <div className="space-y-5">
        {/* Live Preview */}
        <FooterLivePreview
          settings={cfg}
          companyName={companyName}
          isUnsealed={previewState === 'draft'}
        />

        {/* Style Picker */}
        <div>
          <div className="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            Display Style
          </div>
          <div className="grid gap-2.5 sm:grid-cols-2">
            {DOCUMENT_SECURITY_FOOTER_STYLE_META.map(meta => {
              const selected = cfg.style === meta.id;
              return (
                <button
                  key={meta.id}
                  type="button"
                  disabled={!canEdit}
                  onClick={() => update({ style: meta.id as DocumentSecurityFooterStyle })}
                  aria-pressed={selected}
                  className={`flex flex-col rounded-lg border p-3 text-left transition-colors disabled:opacity-60 ${
                    selected
                      ? 'border-[#0f2744] bg-slate-50 ring-1 ring-[#0f2744]/20 dark:border-emerald-400 dark:bg-emerald-500/10 dark:ring-emerald-400/20'
                      : 'border-slate-200 bg-white hover:border-slate-300 dark:border-white/10 dark:bg-slate-900/50 dark:hover:border-white/20'
                  }`}
                >
                  <div className="flex w-full items-center justify-between gap-2">
                    <span className="text-sm font-semibold text-slate-900 dark:text-white">
                      {meta.label}
                    </span>
                    <span className="inline-flex items-center gap-1 font-mono text-[11px] text-slate-500 dark:text-slate-400">
                      {selected && (
                        <Check className="h-3.5 w-3.5 text-emerald-700 dark:text-emerald-400" />
                      )}
                      {meta.targetHeightLabel}
                    </span>
                  </div>
                  <p className="mt-1 text-xs leading-relaxed text-slate-600 dark:text-slate-300">
                    {meta.description}
                  </p>
                  <div className="mt-1.5 text-[11px] font-medium text-slate-500 dark:text-slate-400">
                    {meta.tagline} · {meta.recommendedFor}
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Appearance Controls */}
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <FieldRow label="QR Code Size">
            <select
              aria-label="QR Code Size"
              className="app-input w-full"
              disabled={!canEdit}
              value={cfg.qrSize}
              onChange={e => update({ qrSize: e.target.value as DocumentSecurityQrSize })}
            >
              {DOCUMENT_SECURITY_QR_SIZES.map(sz => (
                <option key={sz} value={sz}>
                  {sz === 'sm' ? 'Compact (Sharp)' : sz === 'lg' ? 'Large (High-scan)' : 'Standard (Balanced)'}
                </option>
              ))}
            </select>
          </FieldRow>

          <FieldRow label="Verification Badge">
            <select
              aria-label="Verification Badge Appearance"
              className="app-input w-full"
              disabled={!canEdit}
              value={cfg.badgeAppearance}
              onChange={e =>
                update({ badgeAppearance: e.target.value as DocumentSecurityBadgeAppearance })
              }
            >
              {DOCUMENT_SECURITY_BADGE_APPEARANCES.map(b => (
                <option key={b} value={b}>
                  {b === 'filled' ? 'Filled Emerald' : b === 'outline' ? 'Crisp Outline' : 'Subtle Tint'}
                </option>
              ))}
            </select>
          </FieldRow>

          <FieldRow label="Footer Alignment">
            <select
              aria-label="Footer Alignment"
              className="app-input w-full"
              disabled={!canEdit}
              value={cfg.alignment}
              onChange={e =>
                update({ alignment: e.target.value as DocumentSecurityFooterAlignment })
              }
            >
              {DOCUMENT_SECURITY_ALIGNMENTS.map(a => (
                <option key={a} value={a}>
                  {a === 'spread' ? 'Full Width (Spread)' : a === 'left' ? 'Left Aligned' : 'Right Aligned'}
                </option>
              ))}
            </select>
          </FieldRow>

          <FieldRow label="Compactness">
            <select
              aria-label="Footer Compactness"
              className="app-input w-full"
              disabled={!canEdit}
              value={cfg.compactness}
              onChange={e =>
                update({ compactness: e.target.value as DocumentSecurityCompactness })
              }
            >
              {DOCUMENT_SECURITY_COMPACTNESS_LEVELS.map(c => (
                <option key={c} value={c}>
                  {c === 'tight' ? 'Tight' : c === 'relaxed' ? 'Relaxed' : 'Standard'}
                </option>
              ))}
            </select>
          </FieldRow>
        </div>

        {/* Company Accent Colour */}
        <div>
          <div className="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            Company Accent Colour
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {SECURITY_ACCENT_SWATCHES.map(swatch => {
              const active = cfg.accentColor.toLowerCase() === swatch.hex.toLowerCase();
              return (
                <button
                  key={swatch.hex}
                  type="button"
                  disabled={!canEdit}
                  onClick={() => update({ accentColor: swatch.hex })}
                  className={`inline-flex items-center gap-2 rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors ${
                    active
                      ? 'border-slate-900 bg-slate-100 text-slate-900 dark:border-white dark:bg-white/10 dark:text-white'
                      : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50 dark:border-white/10 dark:bg-slate-900 dark:text-slate-300'
                  }`}
                >
                  <span
                    className="h-3.5 w-3.5 rounded-full border border-black/15"
                    style={{ backgroundColor: swatch.hex }}
                    aria-hidden="true"
                  />
                  {swatch.label}
                </button>
              );
            })}
            <label className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-2 py-1 text-xs font-mono text-slate-700 dark:border-white/10 dark:bg-slate-900 dark:text-slate-200">
              <input
                type="color"
                aria-label="Custom verification accent colour"
                disabled={!canEdit}
                value={cfg.accentColor}
                onChange={e => update({ accentColor: e.target.value })}
                className="h-5 w-6 cursor-pointer border-0 bg-transparent p-0"
              />
              {cfg.accentColor.toUpperCase()}
            </label>
          </div>
        </div>

        {/* Supplementary Information Visibility */}
        <div>
          <div className="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            Supplementary Verification Information
          </div>
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            <ToggleRow
              label="Document / Invoice Number"
              checked={cfg.showDocumentNumber}
              disabled={!canEdit}
              onChange={v => update({ showDocumentNumber: v })}
            />
            <ToggleRow
              label="Company Name"
              checked={cfg.showCompanyName}
              disabled={!canEdit}
              onChange={v => update({ showCompanyName: v })}
            />
            <ToggleRow
              label="Cryptographic Fingerprint"
              checked={cfg.showFingerprint}
              disabled={!canEdit}
              onChange={v => update({ showFingerprint: v })}
            />
            <ToggleRow
              label="Sealing Date & Time"
              checked={cfg.showSealedTimestamp}
              disabled={!canEdit}
              onChange={v => update({ showSealedTimestamp: v })}
            />
            <ToggleRow
              label="Verification Code Pill"
              checked={cfg.showVerificationCode}
              disabled={!canEdit}
              onChange={v => update({ showVerificationCode: v })}
            />
            <ToggleRow
              label="Signature Validity Notice"
              checked={cfg.showSignatureValidity}
              disabled={!canEdit}
              onChange={v => update({ showSignatureValidity: v })}
            />
          </div>
        </div>

        {/* Non-negotiable Permanent QR Lock Row */}
        <div className="flex items-center justify-between gap-3 rounded-lg border border-emerald-200 bg-emerald-50/70 px-3.5 py-2.5 dark:border-emerald-500/30 dark:bg-emerald-500/10">
          <div className="flex items-center gap-2.5 min-w-0">
            <ShieldCheck className="h-4.5 w-4.5 shrink-0 text-emerald-700 dark:text-emerald-400" />
            <div className="min-w-0">
              <div className="text-xs font-semibold text-emerald-950 dark:text-emerald-200">
                Verification QR Code — Permanently Visible
              </div>
              <div className="text-[11px] text-emerald-800 dark:text-emerald-300/90">
                Required on every official PDF, print preview, and downloaded document. Cannot be disabled.
              </div>
            </div>
          </div>
          <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-emerald-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-emerald-800 dark:border-emerald-500/40 dark:bg-emerald-950/60 dark:text-emerald-200">
            <Lock className="h-3 w-3" aria-hidden="true" />
            Always On
          </span>
        </div>

        {footer}
      </div>
    </SectionCard>
  );
};
