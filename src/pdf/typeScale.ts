/**
 * Shared PDF typography scale, logo sizing tokens, validation helpers,
 * document design group classification, and canonical document titles /
 * recipient labels used across every PDF generator, preview, and HTML print route.
 *
 * Fixed 10pt design base hierarchy (never computed from a configurable default):
 *   - documentTitle:  16pt bold
 *   - companyName:    14pt bold
 *   - grandTotal:     12pt bold
 *   - sectionHeading: 11pt bold
 *   - body:           10pt regular (default for new companies; allowed range 9–14pt, 0.5pt step)
 *   - label:           9pt (bold for table headers, regular for metadata/labels)
 *   - footer:          8pt regular (footer, legal, verification)
 *
 * Logo width configuration:
 *   - Range: 15mm–60mm in 5mm increments
 *   - Default for new companies: 30mm
 *   - Converted to PDF points via 72 / 25.4 (~2.83464567 pt/mm)
 *
 * Thermal POS receipts use a separate compact scale without a hidden multiplier:
 *   - companyName:    12pt bold
 *   - total:          12pt bold
 *   - sectionHeading: 10pt bold
 *   - body:            9pt regular
 *   - label:           8pt
 *   - min:             8pt
 */

export const PRIME_BRAND_TEAL_HEX = '#146b60';

export const PDF_LINE_HEIGHT = 1.35;
export const PDF_DEFAULT_FONT_FAMILY = 'Helvetica' as const;

export const BODY_FONT_SIZE_MIN = 9;
export const BODY_FONT_SIZE_MAX = 14;
export const BODY_FONT_SIZE_STEP = 0.5;
export const DEFAULT_BODY_FONT_SIZE = 10;

export const COMPANY_NAME_FONT_SIZE_MIN = 12;
export const COMPANY_NAME_FONT_SIZE_MAX = 20;
export const DEFAULT_COMPANY_NAME_FONT_SIZE = 14;

export const LOGO_WIDTH_MM_MIN = 15;
export const LOGO_WIDTH_MM_MAX = 60;
export const LOGO_WIDTH_MM_STEP = 5;
export const DEFAULT_LOGO_WIDTH_MM = 30;
export const LEGACY_DEFAULT_LOGO_WIDTH_PT = 140;
export const PDF_POINTS_PER_MM = 72 / 25.4;

export const DOCUMENT_TEMPLATE_VERSION = 2;

export type DocumentDesignGroup = 'transaction' | 'statement_contract';

export const STATEMENT_CONTRACT_DOC_TYPES = new Set<string>([
  'ACCOUNT_STATEMENT',
  'ACCOUNT_STATEMENT_SUMMARY',
  'STATEMENT',
  'STATEMENT_SUMMARY',
  'PRINTING_CONTRACT',
  'CONTRACT_SCHEDULE',
  'CONTRACT_COMPLETION_RECEIPT',
  'CUSTOMER_AGREEMENT',
  'AGREEMENT',
  'CONTRACT',
]);

export function resolveDocumentDesignGroup(docType?: string | null): DocumentDesignGroup {
  const key = String(docType || '').trim().toUpperCase().replace(/[\s-]+/g, '_');
  if (STATEMENT_CONTRACT_DOC_TYPES.has(key)) {
    return 'statement_contract';
  }
  return 'transaction';
}

export function isThermalPosDocType(docType?: string | null): boolean {
  const key = String(docType || '').trim().toUpperCase().replace(/[\s-]+/g, '_');
  return key === 'POS_RECEIPT' || key === 'THERMAL_RECEIPT' || key === 'POS';
}

export const PDF_TYPE_SCALE = {
  documentTitle: 16,
  companyName: 14,
  grandTotal: 12,
  sectionHeading: 11,
  body: 10,
  label: 9,
  footer: 8,
} as const;

export type PdfTypeRole = keyof typeof PDF_TYPE_SCALE;

export const PDF_POS_TYPE_SCALE = {
  companyName: 12,
  total: 12,
  sectionHeading: 10,
  body: 9,
  label: 8,
  min: 8,
} as const;

/** Convert millimetres to PDF points (rounded to 2 decimal places). */
export function mmToPdfPt(mm: number): number {
  const numeric = Number(mm);
  if (!Number.isFinite(numeric)) {
    return Number((DEFAULT_LOGO_WIDTH_MM * PDF_POINTS_PER_MM).toFixed(2));
  }
  return Number((numeric * PDF_POINTS_PER_MM).toFixed(2));
}

/** Convert PDF points to millimetres (rounded to 2 decimal places). */
export function pdfPtToMm(pt: number): number {
  const numeric = Number(pt);
  if (!Number.isFinite(numeric)) return DEFAULT_LOGO_WIDTH_MM;
  return Number((numeric / PDF_POINTS_PER_MM).toFixed(2));
}

/**
 * Normalizes a persisted or user-supplied body font size into the supported
 * 9–14pt range snapped to 0.5pt increments. Valid explicit values including
 * 12pt and 12.5pt are preserved as-is.
 */
export function normalizeBodyFontSize(raw: unknown): number {
  if (raw === null || raw === undefined || raw === '') return DEFAULT_BODY_FONT_SIZE;
  const numeric = typeof raw === 'string' ? Number(raw.trim()) : Number(raw);
  if (!Number.isFinite(numeric)) return DEFAULT_BODY_FONT_SIZE;
  const snapped = Math.round(numeric / BODY_FONT_SIZE_STEP) * BODY_FONT_SIZE_STEP;
  return Number(Math.min(BODY_FONT_SIZE_MAX, Math.max(BODY_FONT_SIZE_MIN, snapped)).toFixed(1));
}

/**
 * Migration / legacy-only helper: before the 9–14pt upgrade, a saved value of
 * `12` represented the legacy default that rendered as `10pt`. Do NOT use this
 * on new explicit `transactionFontSize` / `statementFontSize` fields.
 */
export function normalizeLegacyBodyFontSize(raw: unknown): number {
  if (raw === null || raw === undefined || raw === '') return DEFAULT_BODY_FONT_SIZE;
  const numeric = typeof raw === 'string' ? Number(raw.trim()) : Number(raw);
  if (!Number.isFinite(numeric)) return DEFAULT_BODY_FONT_SIZE;
  if (Math.round(numeric) === 12) return DEFAULT_BODY_FONT_SIZE;
  return normalizeBodyFontSize(numeric);
}

/**
 * Strict validation helper for settings UI and server-side API validation.
 * Rejects empty, non-numeric, out-of-range (< 9 or > 14), and non-0.5pt step values.
 */
export function validateBodyFontSize(
  raw: unknown,
  label = 'Font size'
): { ok: true; value: number } | { ok: false; error: string } {
  if (raw === null || raw === undefined || (typeof raw === 'string' && raw.trim() === '')) {
    return {
      ok: false,
      error: `${label} is required and must be between ${BODY_FONT_SIZE_MIN}pt and ${BODY_FONT_SIZE_MAX}pt in ${BODY_FONT_SIZE_STEP}pt increments.`,
    };
  }
  const text = typeof raw === 'string' ? raw.trim() : String(raw);
  if (!/^-?\d+(?:\.\d+)?$/.test(text)) {
    return {
      ok: false,
      error: `${label} must be a valid number between ${BODY_FONT_SIZE_MIN}pt and ${BODY_FONT_SIZE_MAX}pt.`,
    };
  }
  const numeric = Number(text);
  if (!Number.isFinite(numeric)) {
    return {
      ok: false,
      error: `${label} must be a valid number between ${BODY_FONT_SIZE_MIN}pt and ${BODY_FONT_SIZE_MAX}pt.`,
    };
  }
  if (numeric < BODY_FONT_SIZE_MIN || numeric > BODY_FONT_SIZE_MAX) {
    return {
      ok: false,
      error: `${label} must be between ${BODY_FONT_SIZE_MIN}pt and ${BODY_FONT_SIZE_MAX}pt.`,
    };
  }
  const steps = numeric / BODY_FONT_SIZE_STEP;
  if (Math.abs(steps - Math.round(steps)) > 1e-6) {
    return {
      ok: false,
      error: `${label} must be in ${BODY_FONT_SIZE_STEP}pt increments (for example 9.5, 10, 12.5).`,
    };
  }
  return { ok: true, value: Number((Math.round(steps) * BODY_FONT_SIZE_STEP).toFixed(1)) };
}

/**
 * Normalizes a company logo width in millimetres into the 15–60mm range
 * snapped to 5mm increments.
 */
export function normalizeLogoWidthMm(raw: unknown, fallback: number = DEFAULT_LOGO_WIDTH_MM): number {
  if (raw === null || raw === undefined || raw === '') return fallback;
  const numeric = typeof raw === 'string' ? Number(raw.trim()) : Number(raw);
  if (!Number.isFinite(numeric)) return fallback;
  const snapped = Math.round(numeric / LOGO_WIDTH_MM_STEP) * LOGO_WIDTH_MM_STEP;
  return Math.min(LOGO_WIDTH_MM_MAX, Math.max(LOGO_WIDTH_MM_MIN, snapped));
}

/**
 * Converts a legacy point-based logo width (e.g. 140pt default) to the nearest
 * supported 5mm increment in 15–60mm so existing companies keep their visual size.
 */
export function normalizeLegacyLogoWidthPtToMm(rawPt: unknown): number {
  const numeric = Number(rawPt);
  if (!Number.isFinite(numeric) || numeric <= 0) {
    return normalizeLogoWidthMm(LEGACY_DEFAULT_LOGO_WIDTH_PT / PDF_POINTS_PER_MM);
  }
  return normalizeLogoWidthMm(numeric / PDF_POINTS_PER_MM);
}

/**
 * Strict validation helper for company logo width (15–60mm in 5mm steps).
 */
export function validateLogoWidthMm(
  raw: unknown,
  label = 'Logo width'
): { ok: true; value: number } | { ok: false; error: string } {
  if (raw === null || raw === undefined || (typeof raw === 'string' && raw.trim() === '')) {
    return {
      ok: false,
      error: `${label} is required and must be between ${LOGO_WIDTH_MM_MIN}mm and ${LOGO_WIDTH_MM_MAX}mm in ${LOGO_WIDTH_MM_STEP}mm increments.`,
    };
  }
  const text = typeof raw === 'string' ? raw.trim() : String(raw);
  if (!/^-?\d+(?:\.\d+)?$/.test(text)) {
    return {
      ok: false,
      error: `${label} must be a valid number between ${LOGO_WIDTH_MM_MIN}mm and ${LOGO_WIDTH_MM_MAX}mm.`,
    };
  }
  const numeric = Number(text);
  if (!Number.isFinite(numeric)) {
    return {
      ok: false,
      error: `${label} must be a valid number between ${LOGO_WIDTH_MM_MIN}mm and ${LOGO_WIDTH_MM_MAX}mm.`,
    };
  }
  if (numeric < LOGO_WIDTH_MM_MIN || numeric > LOGO_WIDTH_MM_MAX) {
    return {
      ok: false,
      error: `${label} must be between ${LOGO_WIDTH_MM_MIN}mm and ${LOGO_WIDTH_MM_MAX}mm.`,
    };
  }
  const steps = numeric / LOGO_WIDTH_MM_STEP;
  if (Math.abs(steps - Math.round(steps)) > 1e-6) {
    return {
      ok: false,
      error: `${label} must be in ${LOGO_WIDTH_MM_STEP}mm increments (for example 15, 30, 45, 60).`,
    };
  }
  return { ok: true, value: Math.round(steps) * LOGO_WIDTH_MM_STEP };
}

export function normalizeCompanyNameFontSize(raw: unknown): number {
  const numeric = Number(raw);
  if (!Number.isFinite(numeric)) return DEFAULT_COMPANY_NAME_FONT_SIZE;
  if (Math.round(numeric) === 18) return DEFAULT_COMPANY_NAME_FONT_SIZE;
  return Math.min(COMPANY_NAME_FONT_SIZE_MAX, Math.max(COMPANY_NAME_FONT_SIZE_MIN, numeric));
}

/**
 * Returns a unitless multiplier relative to the fixed 10pt design base.
 */
export function getPdfFontScale(bodyFontSize: unknown): number {
  return normalizeBodyFontSize(bodyFontSize) / PDF_TYPE_SCALE.body;
}

/**
 * Computes a role's effective point size scaled proportionally from the fixed
 * 10pt design base while honoring the minimum legible size (8pt by default).
 */
export function scaledRoleSize(
  role: PdfTypeRole,
  bodyFontSize: unknown,
  minSize: number = PDF_TYPE_SCALE.footer
): number {
  const size = PDF_TYPE_SCALE[role] * getPdfFontScale(bodyFontSize);
  return Number(Math.max(minSize, size).toFixed(2));
}

/**
 * Format a numeric font size cleanly (e.g. 10 -> "10", 12.5 -> "12.5").
 */
export function formatFontSizePt(value: number): string {
  const n = Number(value);
  if (!Number.isFinite(n)) return `${DEFAULT_BODY_FONT_SIZE}pt`;
  return `${Number.isInteger(n) ? n.toFixed(0) : Number(n.toFixed(1))}pt`;
}

/**
 * Canonical single title per document type (no trailing words like "Document").
 */
export const STANDARD_DOC_TITLES: Record<string, string> = {
  INVOICE: 'Invoice',
  QUOTATION: 'Quotation',
  ORDER: 'Sales Order',
  SALES_ORDER: 'Sales Order',
  PO: 'Purchase Order',
  BILL: 'Supplier Bill',
  CREDIT_MEMO: 'Credit Memo',
  SALES_RECEIPT: 'Sales Receipt',
  EXAMINATION_INVOICE: 'Examination Invoice',
  SUBSCRIPTION: 'Recurring Invoice',
  DELIVERY_NOTE: 'Delivery Note',
  RECEIPT: 'Payment Receipt',
  ADVANCE_PAYMENT_RECEIPT: 'Advance Payment Receipt',
  SUPPLIER_PAYMENT: 'Supplier Payment',
  SALES_EXCHANGE: 'Sales Exchange',
  ACCOUNT_STATEMENT: 'Account Statement',
  ACCOUNT_STATEMENT_SUMMARY: 'Account Statement',
  PRINTING_CONTRACT: 'Printing Contract',
  CONTRACT_SCHEDULE: 'Contract Schedule',
  CONTRACT_COMPLETION_RECEIPT: 'Contract Completion Receipt',
  FISCAL_REPORT: 'Fiscal Report',
  POS_RECEIPT: 'Sales Receipt',
  WORK_ORDER: 'Work Order',
  GOODS_RECEIPT: 'Goods Receipt',
  PURCHASE_REQUISITION: 'Purchase Requisition',
  VENDOR_CREDIT: 'Vendor Credit',
  EXPENSE_CLAIM: 'Expense Claim',
  JOURNAL_ENTRY: 'Journal Entry',
};

export function getStandardDocTitle(
  type: string,
  options?: { uppercase?: boolean; fallback?: string }
): string {
  const key = String(type || '').trim().toUpperCase();
  const base =
    STANDARD_DOC_TITLES[key] ||
    options?.fallback ||
    key
      .replace(/_/g, ' ')
      .toLowerCase()
      .replace(/\b\w/g, ch => ch.toUpperCase()) ||
    'Document';
  return options?.uppercase ? base.toUpperCase() : base;
}

/**
 * Canonical recipient label with consistent wording and no trailing colon.
 */
export function getStandardRecipientLabel(type: string): string {
  const key = String(type || '').trim().toUpperCase();
  if (key === 'PO' || key === 'BILL' || key === 'SUPPLIER_PAYMENT' || key === 'VENDOR_CREDIT' || key === 'GOODS_RECEIPT') {
    return 'Supplier';
  }
  if (key === 'CREDIT_MEMO') {
    return 'Credit To';
  }
  if (key === 'DELIVERY_NOTE') {
    return 'Deliver To';
  }
  return 'Bill To';
}
