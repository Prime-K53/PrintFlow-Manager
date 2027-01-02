import React from 'react';
import {
  DEFAULT_BODY_FONT_SIZE,
  DEFAULT_LOGO_WIDTH_MM,
  formatFontSizePt,
  normalizeBodyFontSize,
  normalizeLogoWidthMm,
  scaledRoleSize,
  type DocumentDesignGroup,
} from '../../../pdf/typeScale';

interface DocumentDesignPreviewCardProps {
  group: DocumentDesignGroup;
  companyName: string;
  address?: string;
  phone?: string;
  email?: string;
  logoBase64?: string;
  showCompanyLogo: boolean;
  fontFamily: string;
  accentColor: string;
  fontSizeInput: number;
  isFontSizeValid: boolean;
  logoWidthMm: number;
  currencySymbol?: string;
}

/**
 * Live scaled preview card driven strictly by the shared PDF_TYPE_SCALE and
 * 10pt design base so settings match generated PDFs and HTML prints.
 */
export const DocumentDesignPreviewCard: React.FC<DocumentDesignPreviewCardProps> = ({
  group,
  companyName,
  address,
  phone,
  email,
  logoBase64,
  showCompanyLogo,
  fontFamily,
  accentColor,
  fontSizeInput,
  isFontSizeValid,
  logoWidthMm,
  currencySymbol = 'K',
}) => {
  const effectiveFontPt = isFontSizeValid
    ? normalizeBodyFontSize(fontSizeInput)
    : DEFAULT_BODY_FONT_SIZE;
  const effectiveLogoMm = normalizeLogoWidthMm(logoWidthMm, DEFAULT_LOGO_WIDTH_MM);

  // Preview sheet renders at ~70% of physical A4 width so 1mm on A4 scales proportionally.
  const previewLogoWidthPx = Number((effectiveLogoMm * 2.15).toFixed(1));
  const ptScale = (role: Parameters<typeof scaledRoleSize>[0], min = 7.5) =>
    `${Math.max(min, Number((scaledRoleSize(role, effectiveFontPt, min) * 0.78).toFixed(2)))}pt`;

  const cssFontFamily =
    fontFamily === 'Times-Roman'
      ? '"Times New Roman", Times, Georgia, serif'
      : fontFamily === 'Courier'
        ? '"Courier New", Courier, monospace'
        : fontFamily === 'Comic Sans MS'
          ? '"Comic Sans MS", "Comic Sans", cursive, sans-serif'
          : 'Arial, Helvetica, sans-serif';

  const accent = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(accentColor)
    ? accentColor
    : '#146b60';

  const isStatement = group === 'statement_contract';
  const docTitle = isStatement ? 'Account Statement' : 'Invoice';
  const docNumber = isStatement ? 'STMT-2026-0042' : 'INV-2026-0042';

  return (
    <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 dark:border-white/10 dark:bg-slate-900/50">
      <div className="mb-2 flex items-center justify-between text-[11px] font-medium text-slate-500 dark:text-slate-400">
        <span>Live Preview ({docTitle})</span>
        <span className="font-mono tabular-nums">
          Body {formatFontSizePt(effectiveFontPt)} · Logo {effectiveLogoMm}mm
        </span>
      </div>
      <div
        className="overflow-hidden rounded border border-slate-200 bg-white p-4 text-slate-900 shadow-xs"
        style={{ fontFamily: cssFontFamily, fontSize: ptScale('body') }}
      >
        {/* Header */}
        <div
          className="mb-3 flex items-start justify-between gap-3 border-b-2 pb-2.5"
          style={{ borderColor: accent }}
        >
          <div className="min-w-0 flex-1">
            {showCompanyLogo && logoBase64 ? (
              <img
                src={logoBase64}
                alt={companyName || 'Company logo'}
                className="mb-1.5 block max-h-14 object-contain"
                style={{ width: `${previewLogoWidthPx}px`, maxWidth: '100%', height: 'auto' }}
              />
            ) : showCompanyLogo ? (
              <div
                className="mb-1.5 inline-flex items-center justify-center rounded border border-dashed border-slate-300 bg-slate-100 px-2 py-1 text-[9px] font-semibold uppercase tracking-wider text-slate-500"
                style={{ width: `${previewLogoWidthPx}px`, maxWidth: '100%' }}
              >
                Logo {effectiveLogoMm}mm
              </div>
            ) : null}
            <div
              className="truncate font-bold uppercase text-slate-900"
              style={{ fontSize: ptScale('companyName') }}
            >
              {companyName || 'Prime Printing Press'}
            </div>
            {(address || phone || email) && (
              <div
                className="mt-0.5 text-slate-500"
                style={{ fontSize: ptScale('footer', 6.5) }}
              >
                {[address, phone, email].filter(Boolean).join(' · ')}
              </div>
            )}
          </div>
          <div className="shrink-0 text-right">
            <div
              className="font-extrabold uppercase leading-tight"
              style={{ fontSize: ptScale('documentTitle'), color: accent }}
            >
              {docTitle}
            </div>
            <div
              className="mt-0.5 font-mono font-bold text-slate-700"
              style={{ fontSize: ptScale('label') }}
            >
              {docNumber}
            </div>
          </div>
        </div>

        {/* Sample Table */}
        <div className="overflow-x-auto">
          <table className="w-full border-collapse">
            <thead>
              <tr style={{ backgroundColor: '#f1f5f9' }}>
                <th
                  className="border border-slate-200 px-2 py-1 text-left font-bold uppercase text-slate-600"
                  style={{ fontSize: ptScale('label', 6.5) }}
                >
                  {isStatement ? 'Reference / Description' : 'Description'}
                </th>
                <th
                  className="border border-slate-200 px-2 py-1 text-right font-bold uppercase text-slate-600"
                  style={{ fontSize: ptScale('label', 6.5) }}
                >
                  {isStatement ? 'Debit' : 'Qty'}
                </th>
                <th
                  className="border border-slate-200 px-2 py-1 text-right font-bold uppercase text-slate-600"
                  style={{ fontSize: ptScale('label', 6.5) }}
                >
                  {isStatement ? 'Balance' : 'Amount'}
                </th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td
                  className="border border-slate-200 px-2 py-1 text-slate-700"
                  style={{ fontSize: ptScale('body') }}
                >
                  {isStatement
                    ? 'INV-0038 · Term 2 Exam Printing'
                    : 'A4 Duplex Exam Printing'}
                </td>
                <td
                  className="border border-slate-200 px-2 py-1 text-right font-mono tabular-nums text-slate-600"
                  style={{ fontSize: ptScale('body') }}
                >
                  {isStatement ? `${currencySymbol} 250,000.00` : '500'}
                </td>
                <td
                  className="border border-slate-200 px-2 py-1 text-right font-mono tabular-nums text-slate-900"
                  style={{ fontSize: ptScale('body') }}
                >
                  {`${currencySymbol} 250,000.00`}
                </td>
              </tr>
            </tbody>
          </table>
        </div>

        {/* Totals */}
        <div className="mt-2.5 flex justify-end">
          <div
            className="flex min-w-[140px] justify-between border-t-2 pt-1 font-bold"
            style={{ borderColor: accent, fontSize: ptScale('grandTotal') }}
          >
            <span>{isStatement ? 'Closing' : 'Total'}</span>
            <span className="font-mono tabular-nums">{currencySymbol} 250,000.00</span>
          </div>
        </div>

        {/* Footer */}
        <div
          className="mt-3 border-t border-slate-200 pt-1.5 text-slate-400"
          style={{ fontSize: ptScale('footer', 6.5) }}
        >
          {companyName || 'Prime Printing Press'} · Digitally generated sample preview
        </div>
      </div>
    </div>
  );
};
