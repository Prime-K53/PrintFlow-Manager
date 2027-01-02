/**
 * Shared configuration, validation, metrics, and HTML renderer for the
 * Prime ERP Document Security & Verification Footer.
 *
 * INVARIANT: The QR code is permanently visible across every display style,
 * company preference, and document channel. No configuration may disable it.
 */

export const DOCUMENT_SECURITY_FOOTER_STYLES = [
  'premium_compact',
  'qr_minimal',
  'badge_qr',
  'text_minimal',
] as const;

export type DocumentSecurityFooterStyle =
  (typeof DOCUMENT_SECURITY_FOOTER_STYLES)[number];

export const DOCUMENT_SECURITY_QR_SIZES = ['sm', 'md', 'lg'] as const;
export type DocumentSecurityQrSize = (typeof DOCUMENT_SECURITY_QR_SIZES)[number];

export const DOCUMENT_SECURITY_BADGE_APPEARANCES = [
  'subtle',
  'outline',
  'filled',
] as const;
export type DocumentSecurityBadgeAppearance =
  (typeof DOCUMENT_SECURITY_BADGE_APPEARANCES)[number];

export const DOCUMENT_SECURITY_ALIGNMENTS = ['spread', 'left', 'right'] as const;
export type DocumentSecurityFooterAlignment =
  (typeof DOCUMENT_SECURITY_ALIGNMENTS)[number];

export const DOCUMENT_SECURITY_COMPACTNESS_LEVELS = [
  'tight',
  'standard',
  'relaxed',
] as const;
export type DocumentSecurityCompactness =
  (typeof DOCUMENT_SECURITY_COMPACTNESS_LEVELS)[number];

export interface DocumentSecurityFooterSettings {
  style: DocumentSecurityFooterStyle;
  qrSize: DocumentSecurityQrSize;
  badgeAppearance: DocumentSecurityBadgeAppearance;
  accentColor: string;
  alignment: DocumentSecurityFooterAlignment;
  compactness: DocumentSecurityCompactness;
  showDocumentNumber: boolean;
  showCompanyName: boolean;
  showFingerprint: boolean;
  showSealedTimestamp: boolean;
  showVerificationCode: boolean;
  showSignatureValidity: boolean;
  /** Non-negotiable invariant: QR code is permanently visible. */
  readonly qrAlwaysVisible: true;
}

export const DEFAULT_SECURITY_NAVY_HEX = '#0f2744';
export const DEFAULT_SECURITY_EMERALD_HEX = '#0d6f4f';

export const SECURITY_ACCENT_SWATCHES = [
  { label: 'Deep Navy', hex: '#0f2744' },
  { label: 'Prime Emerald', hex: '#0d6f4f' },
  { label: 'Brand Teal', hex: '#146b60' },
  { label: 'Executive Slate', hex: '#334155' },
  { label: 'Midnight Blue', hex: '#1e3a5f' },
] as const;

export const DEFAULT_DOCUMENT_SECURITY_FOOTER_SETTINGS: DocumentSecurityFooterSettings = {
  style: 'premium_compact',
  qrSize: 'md',
  badgeAppearance: 'subtle',
  accentColor: DEFAULT_SECURITY_NAVY_HEX,
  alignment: 'spread',
  compactness: 'standard',
  showDocumentNumber: true,
  showCompanyName: true,
  showFingerprint: true,
  showSealedTimestamp: true,
  showVerificationCode: true,
  showSignatureValidity: true,
  qrAlwaysVisible: true,
};

export interface DocumentSecurityFooterStyleMeta {
  id: DocumentSecurityFooterStyle;
  label: string;
  tagline: string;
  description: string;
  targetHeightLabel: string;
  recommendedFor: string;
}

export const DOCUMENT_SECURITY_FOOTER_STYLE_META: DocumentSecurityFooterStyleMeta[] = [
  {
    id: 'premium_compact',
    label: 'Premium Compact',
    tagline: 'Default · Balanced',
    description:
      'Refined verification badge, document reference, company name, fingerprint, sealing timestamp, signature validity, and crisp QR at far right.',
    targetHeightLabel: '30–38 px + QR',
    recommendedFor: 'Invoices, statements, contracts',
  },
  {
    id: 'qr_minimal',
    label: 'QR Minimal',
    tagline: 'Ultra-lean',
    description:
      'Minimal verification statement paired with a permanently visible QR code on the right.',
    targetHeightLabel: '24–30 px + QR',
    recommendedFor: 'POS receipts, tight single-page docs',
  },
  {
    id: 'badge_qr',
    label: 'Badge + QR',
    tagline: 'Authoritative',
    description:
      'Refined verification shield emblem, status, document reference, sealing timestamp, signature validity, subtle vertical divider, and QR.',
    targetHeightLabel: '38–46 px + QR',
    recommendedFor: 'Official invoices, certificates, agreements',
  },
  {
    id: 'text_minimal',
    label: 'Text Minimal',
    tagline: 'Editorial',
    description:
      'Compact typographic verification statement with optional reference and timestamp, plus permanent QR on the right.',
    targetHeightLabel: '26–32 px + QR',
    recommendedFor: 'Delivery notes, quotations, purchase orders',
  },
];

const HEX_COLOR_RE = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i;

export function normalizeSecurityAccentColor(
  value: unknown,
  fallback: string = DEFAULT_SECURITY_NAVY_HEX
): string {
  const safeFallback = HEX_COLOR_RE.test(fallback) ? fallback : DEFAULT_SECURITY_NAVY_HEX;
  const clean = String(value ?? '').trim();
  return HEX_COLOR_RE.test(clean) ? clean.toLowerCase() : safeFallback.toLowerCase();
}

function asEnum<T extends string>(
  value: unknown,
  allowed: readonly T[],
  fallback: T
): T {
  const clean = String(value ?? '').trim() as T;
  return allowed.includes(clean) ? clean : fallback;
}

function asBool(value: unknown, fallback: boolean): boolean {
  if (typeof value === 'boolean') return value;
  if (value === 'true') return true;
  if (value === 'false') return false;
  return fallback;
}

/**
 * Normalizes any partial/untrusted company security footer config.
 * Permanently enforces `qrAlwaysVisible: true` regardless of caller input.
 */
export function normalizeDocumentSecurityFooterSettings(
  raw?: Partial<DocumentSecurityFooterSettings> | Record<string, unknown> | null,
  fallbackAccentColor?: string | null
): DocumentSecurityFooterSettings {
  const src = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const fallbackAccent = normalizeSecurityAccentColor(
    fallbackAccentColor,
    DEFAULT_SECURITY_NAVY_HEX
  );

  return {
    style: asEnum(
      src.style,
      DOCUMENT_SECURITY_FOOTER_STYLES,
      DEFAULT_DOCUMENT_SECURITY_FOOTER_SETTINGS.style
    ),
    qrSize: asEnum(
      src.qrSize,
      DOCUMENT_SECURITY_QR_SIZES,
      DEFAULT_DOCUMENT_SECURITY_FOOTER_SETTINGS.qrSize
    ),
    badgeAppearance: asEnum(
      src.badgeAppearance,
      DOCUMENT_SECURITY_BADGE_APPEARANCES,
      DEFAULT_DOCUMENT_SECURITY_FOOTER_SETTINGS.badgeAppearance
    ),
    accentColor: normalizeSecurityAccentColor(src.accentColor, fallbackAccent),
    alignment: asEnum(
      src.alignment,
      DOCUMENT_SECURITY_ALIGNMENTS,
      DEFAULT_DOCUMENT_SECURITY_FOOTER_SETTINGS.alignment
    ),
    compactness: asEnum(
      src.compactness,
      DOCUMENT_SECURITY_COMPACTNESS_LEVELS,
      DEFAULT_DOCUMENT_SECURITY_FOOTER_SETTINGS.compactness
    ),
    showDocumentNumber: asBool(
      src.showDocumentNumber,
      DEFAULT_DOCUMENT_SECURITY_FOOTER_SETTINGS.showDocumentNumber
    ),
    showCompanyName: asBool(
      src.showCompanyName,
      DEFAULT_DOCUMENT_SECURITY_FOOTER_SETTINGS.showCompanyName
    ),
    showFingerprint: asBool(
      src.showFingerprint,
      DEFAULT_DOCUMENT_SECURITY_FOOTER_SETTINGS.showFingerprint
    ),
    showSealedTimestamp: asBool(
      src.showSealedTimestamp,
      DEFAULT_DOCUMENT_SECURITY_FOOTER_SETTINGS.showSealedTimestamp
    ),
    showVerificationCode: asBool(
      src.showVerificationCode,
      DEFAULT_DOCUMENT_SECURITY_FOOTER_SETTINGS.showVerificationCode
    ),
    showSignatureValidity: asBool(
      src.showSignatureValidity,
      DEFAULT_DOCUMENT_SECURITY_FOOTER_SETTINGS.showSignatureValidity
    ),
    qrAlwaysVisible: true,
  };
}

/** PDF point dimensions for the QR container, tuned for sharp print scanning. */
export function resolvePdfQrBoxSize(
  qrSize: DocumentSecurityQrSize,
  style: DocumentSecurityFooterStyle,
  variant: 'default' | 'compact' = 'default'
): number {
  if (qrSize === 'sm') {
    return style === 'qr_minimal' ? 38 : variant === 'compact' ? 40 : 42;
  }
  if (qrSize === 'lg') {
    return style === 'badge_qr' ? 56 : 54;
  }
  // 'md' (default): keeps 46pt on default VerificationFooterBox and 44pt on compact.
  if (style === 'qr_minimal') return 42;
  if (style === 'badge_qr') return 48;
  return variant === 'compact' ? 44 : 46;
}

/** Screen / HTML print pixel dimensions for the QR container. */
export function resolveHtmlQrPx(
  qrSize: DocumentSecurityQrSize,
  style: DocumentSecurityFooterStyle
): number {
  if (qrSize === 'sm') return style === 'qr_minimal' ? 44 : 48;
  if (qrSize === 'lg') return style === 'badge_qr' ? 68 : 64;
  return style === 'qr_minimal' ? 48 : style === 'badge_qr' ? 60 : 56;
}

export function resolveCompactnessPaddingPt(compactness: DocumentSecurityCompactness): {
  top: number;
  bottom: number;
  gap: number;
} {
  if (compactness === 'tight') return { top: 4, bottom: 1, gap: 3 };
  if (compactness === 'relaxed') return { top: 8, bottom: 2, gap: 6 };
  return { top: 6, bottom: 1, gap: 4.5 };
}

function escapeHtml(raw: unknown): string {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function formatFooterTimestampShort(value?: string | null): string {
  const clean = String(value || '').trim();
  if (!clean) return '';
  const parsed = new Date(clean);
  if (Number.isNaN(parsed.getTime())) return clean;
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const day = String(parsed.getDate()).padStart(2, '0');
  const mon = months[parsed.getMonth()];
  const yr = parsed.getFullYear();
  const hh = String(parsed.getHours()).padStart(2, '0');
  const mm = String(parsed.getMinutes()).padStart(2, '0');
  return `${day} ${mon} ${yr} ${hh}:${mm}`;
}

export function formatFingerprintShort(hash?: string | null): string {
  const clean = String(hash || '').replace(/[^a-f0-9]/gi, '').toUpperCase();
  if (clean.length < 8) return '';
  return `${clean.slice(0, 4)} ${clean.slice(4, 8)}`;
}

export interface HtmlSecurityFooterInput {
  companyName: string;
  documentNumber?: string;
  documentHash?: string | null;
  sealedAt?: string | null;
  verificationCode?: string | null;
  qrDataUrl: string;
  unverifiableDraft?: boolean;
  settings?: Partial<DocumentSecurityFooterSettings> | null;
  forPrintOnly?: boolean;
}

/**
 * Renders the unified, XSS-safe HTML security footer for server-side print
 * documents (`/api/documents/:kind/:id/print`) and client verified printouts
 * (`printWorkspaceWithVerifiedQr`), matching all 4 PDF styles visually.
 */
export function renderHtmlSecurityFooter(input: HtmlSecurityFooterInput): string {
  const cfg = normalizeDocumentSecurityFooterSettings(input.settings);
  const isUnsealed = Boolean(input.unverifiableDraft);
  const qrPx = resolveHtmlQrPx(cfg.qrSize, cfg.style);
  const padTop = cfg.compactness === 'tight' ? 6 : cfg.compactness === 'relaxed' ? 12 : 8;
  const accent = escapeHtml(cfg.accentColor);
  const badgeColor = isUnsealed ? '#9a5b08' : DEFAULT_SECURITY_EMERALD_HEX;
  const badgeBg = isUnsealed
    ? '#fdf6e7'
    : cfg.badgeAppearance === 'filled'
      ? DEFAULT_SECURITY_EMERALD_HEX
      : cfg.badgeAppearance === 'outline'
        ? '#ffffff'
        : '#eaf6f1';
  const badgeFg = isUnsealed
    ? '#9a5b08'
    : cfg.badgeAppearance === 'filled'
      ? '#ffffff'
      : DEFAULT_SECURITY_EMERALD_HEX;
  const badgeBorder = isUnsealed ? '#e5c171' : cfg.badgeAppearance === 'subtle' ? '#a6dac5' : DEFAULT_SECURITY_EMERALD_HEX;

  const statusText = isUnsealed ? 'Not sealed yet' : 'Digitally verified';
  const ref = cfg.showDocumentNumber ? String(input.documentNumber || '').trim() : '';
  const company = cfg.showCompanyName ? String(input.companyName || '').trim() : '';
  const fp = !isUnsealed && cfg.showFingerprint ? formatFingerprintShort(input.documentHash) : '';
  const sealed = !isUnsealed && cfg.showSealedTimestamp ? formatFooterTimestampShort(input.sealedAt) : '';
  const code = !isUnsealed && cfg.showVerificationCode ? String(input.verificationCode || '').trim() : '';
  const sigText = cfg.showSignatureValidity ? 'Valid without a signature.' : '';

  const safeQr =
    typeof input.qrDataUrl === 'string' && input.qrDataUrl.startsWith('data:image/png;base64,')
      ? escapeHtml(input.qrDataUrl)
      : '';

  const shieldSvg = `<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="${badgeFg}" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="flex-shrink:0"><path d="M12 2.5L19.5 5.5v5.7c0 5-3.3 8.9-7.5 10.3C7.8 20.1 4.5 16.2 4.5 11.2V5.5L12 2.5z"/>${
    isUnsealed
      ? '<path d="M12 8.2v5"/><path d="M12 16.3h.01"/>'
      : '<path d="M8.8 12.1l2.2 2.2 4.4-4.6"/>'
  }</svg>`;

  const largeShieldSvg = `<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="${isUnsealed ? '#9a5b08' : accent}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="flex-shrink:0"><path d="M12 2.5L19.5 5.5v5.7c0 5-3.3 8.9-7.5 10.3C7.8 20.1 4.5 16.2 4.5 11.2V5.5L12 2.5z" fill="${isUnsealed ? '#fdf6e7' : '#f1f5f9'}"/>${
    isUnsealed
      ? '<path d="M12 8.2v5"/><path d="M12 16.3h.01"/>'
      : '<path d="M8.8 12.1l2.2 2.2 4.4-4.6" stroke="#0d6f4f" stroke-width="2.1"/>'
  }</svg>`;

  const qrBlock = `<div style="width:${qrPx}px;height:${qrPx}px;flex-shrink:0;background:#ffffff;border:1px solid #cbd5e1;border-radius:3px;padding:2px;display:flex;align-items:center;justify-content:center">${
    safeQr
      ? `<img src="${safeQr}" alt="Document verification QR code" width="${qrPx - 6}" height="${qrPx - 6}" style="display:block;width:${qrPx - 6}px;height:${qrPx - 6}px;image-rendering:pixelated" />`
      : `<span style="font-size:8px;color:#64748b;text-align:center;line-height:1.2">Seal to<br/>get QR</span>`
  }</div>`;

  const codePill =
    code
      ? `<span style="display:inline-block;background:${accent};color:#ffffff;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:9px;font-weight:700;letter-spacing:0.04em;padding:2px 6px;border-radius:3px;white-space:nowrap">${escapeHtml(code)}</span>`
      : '';

  const justify =
    cfg.alignment === 'left'
      ? 'flex-start'
      : cfg.alignment === 'right'
        ? 'flex-end'
        : 'space-between';

  const printWrapAttr = input.forPrintOnly ? ' data-verified-print-qr="1"' : '';
  const baseStyle = `display:flex;align-items:center;justify-content:${justify};gap:12px;border-top:1px solid #cbd5e1;margin-top:18px;padding-top:${padTop}px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#334155;break-inside:avoid;page-break-inside:avoid`;

  if (cfg.style === 'qr_minimal') {
    const bits = [statusText, ref, sealed ? `Sealed ${sealed}` : ''].filter(Boolean);
    return `<div${printWrapAttr} class="prime-sec-footer prime-sec-footer--qr-minimal" style="${baseStyle}">
      <div style="display:flex;align-items:center;gap:6px;min-width:0;flex:1;flex-wrap:wrap;font-size:10px;color:#475569">
        <span style="display:inline-flex;align-items:center;gap:4px;font-weight:600;color:${badgeColor}">${shieldSvg.replace(badgeFg, badgeColor)}${escapeHtml(bits[0])}</span>
        ${bits.slice(1).map(b => `<span style="color:#cbd5e1">·</span><span style="font-family:${b === ref ? 'ui-monospace,monospace' : 'inherit'};color:#334155">${escapeHtml(b)}</span>`).join('')}
        ${sigText ? `<span style="color:#cbd5e1">·</span><span style="color:#64748b">${escapeHtml(sigText)}</span>` : ''}
      </div>
      ${qrBlock}
    </div>`;
  }

  if (cfg.style === 'text_minimal') {
    const metaParts = [
      company,
      ref ? `Ref ${ref}` : '',
      sealed ? `Sealed ${sealed}` : '',
      fp ? `ID ${fp}` : '',
    ].filter(Boolean);
    return `<div${printWrapAttr} class="prime-sec-footer prime-sec-footer--text-minimal" style="${baseStyle}">
      <div style="min-width:0;flex:1;font-size:9.5px;line-height:1.4;color:#475569">
        <div style="font-weight:600;color:${accent}">${escapeHtml(statusText)}${sigText ? ` <span style="font-weight:400;color:#64748b">· ${escapeHtml(sigText)}</span>` : ''}</div>
        ${metaParts.length ? `<div style="margin-top:1px;color:#64748b">${metaParts.map(escapeHtml).join(' · ')}</div>` : ''}
      </div>
      ${codePill ? `<div style="flex-shrink:0">${codePill}</div>` : ''}
      ${qrBlock}
    </div>`;
  }

  if (cfg.style === 'badge_qr') {
    const metaParts = [
      ref ? `Ref ${ref}` : '',
      sealed ? `Sealed ${sealed}` : '',
      fp ? `Fingerprint ${fp}` : '',
    ].filter(Boolean);
    return `<div${printWrapAttr} class="prime-sec-footer prime-sec-footer--badge-qr" style="${baseStyle}">
      <div style="display:flex;align-items:center;gap:10px;min-width:0;flex:1">
        <div style="width:32px;height:32px;border-radius:6px;border:1px solid #cbd5e1;background:#f8fafc;display:flex;align-items:center;justify-content:center;flex-shrink:0">${largeShieldSvg}</div>
        <div style="min-width:0;flex:1">
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
            <span style="font-size:10.5px;font-weight:700;color:${badgeColor};letter-spacing:0.01em">${escapeHtml(statusText)}</span>
            ${company ? `<span style="color:#cbd5e1">·</span><span style="font-size:10px;font-weight:600;color:${accent}">${escapeHtml(company)}</span>` : ''}
          </div>
          ${metaParts.length ? `<div style="font-size:9px;color:#475569;margin-top:2px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace">${metaParts.map(escapeHtml).join(' · ')}</div>` : ''}
          ${sigText ? `<div style="font-size:9px;color:#64748b;margin-top:1px">${escapeHtml(sigText)}</div>` : ''}
        </div>
      </div>
      <div style="width:1px;align-self:stretch;background:#cbd5e1;margin:2px 0;flex-shrink:0"></div>
      <div style="display:flex;align-items:center;gap:8px;flex-shrink:0">
        <div style="text-align:right">
          <div style="font-size:8.5px;color:#64748b;margin-bottom:2px">Scan to verify</div>
          ${codePill}
        </div>
        ${qrBlock}
      </div>
    </div>`;
  }

  // Default: premium_compact
  const metaParts = [
    fp ? `Fingerprint ${fp}` : '',
    sealed ? `Sealed ${sealed}` : '',
    sigText,
  ].filter(Boolean);
  return `<div${printWrapAttr} class="prime-sec-footer prime-sec-footer--premium-compact" style="${baseStyle}">
    <div style="min-width:0;flex:1">
      <div style="display:flex;align-items:center;gap:7px;flex-wrap:wrap">
        <span style="display:inline-flex;align-items:center;gap:4px;padding:1.5px 7px;border-radius:999px;border:1px solid ${badgeBorder};background:${badgeBg};color:${badgeFg};font-size:9.5px;font-weight:700;white-space:nowrap">${shieldSvg}${escapeHtml(statusText)}</span>
        ${ref ? `<span style="font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:10px;font-weight:700;color:${accent}">${escapeHtml(ref)}</span>` : ''}
        ${company ? `<span style="font-size:10px;font-weight:600;color:#0f172a">${escapeHtml(company)}</span>` : ''}
      </div>
      ${metaParts.length ? `<div style="margin-top:3px;font-size:9px;color:#64748b;display:flex;align-items:center;gap:8px;flex-wrap:wrap">${metaParts.map(escapeHtml).join(' · ')}</div>` : ''}
    </div>
    <div style="width:1px;align-self:stretch;border-left:1px dashed #cbd5e1;margin:2px 0;flex-shrink:0"></div>
    <div style="display:flex;align-items:center;gap:8px;flex-shrink:0">
      <div style="text-align:center">
        <div style="font-size:8.5px;color:#475569;margin-bottom:2px">Scan the QR Code</div>
        ${codePill}
      </div>
      ${qrBlock}
    </div>
  </div>`;
}
