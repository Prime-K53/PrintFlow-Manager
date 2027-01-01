/**
 * Shared PDF typography scale, legacy setting normalization, and canonical
 * document titles / recipient labels used across every PDF generator.
 *
 * A4 standard business document hierarchy:
 *   - documentTitle:  16pt bold
 *   - companyName:    14pt bold
 *   - grandTotal:     12pt bold
 *   - sectionHeading: 11pt bold
 *   - body:           10pt regular (default body size, allowed range 9–11pt)
 *   - label:           9pt (bold for table headers, regular for metadata/labels)
 *   - footer:          8pt regular (footer, legal, verification)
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
export const BODY_FONT_SIZE_MAX = 11;
export const DEFAULT_BODY_FONT_SIZE = 10;

export const COMPANY_NAME_FONT_SIZE_MIN = 12;
export const COMPANY_NAME_FONT_SIZE_MAX = 20;
export const DEFAULT_COMPANY_NAME_FONT_SIZE = 14;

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

/**
 * Normalizes a persisted or user-supplied body font size into the supported
 * 9–11pt range. Legacy saved values of 12pt (the former default) map cleanly
 * to the new 10pt default so scaled documents do not render unexpectedly large.
 */
export function normalizeBodyFontSize(raw: unknown): number {
  const numeric = Number(raw);
  if (!Number.isFinite(numeric)) return DEFAULT_BODY_FONT_SIZE;
  if (Math.round(numeric) === 12) return DEFAULT_BODY_FONT_SIZE;
  return Math.min(BODY_FONT_SIZE_MAX, Math.max(BODY_FONT_SIZE_MIN, numeric));
}

export function normalizeCompanyNameFontSize(raw: unknown): number {
  const numeric = Number(raw);
  if (!Number.isFinite(numeric)) return DEFAULT_COMPANY_NAME_FONT_SIZE;
  if (Math.round(numeric) === 18) return DEFAULT_COMPANY_NAME_FONT_SIZE;
  return Math.min(COMPANY_NAME_FONT_SIZE_MAX, Math.max(COMPANY_NAME_FONT_SIZE_MIN, numeric));
}

/**
 * Returns a unitless multiplier relative to the 10pt default body size.
 */
export function getPdfFontScale(bodyFontSize: unknown): number {
  return normalizeBodyFontSize(bodyFontSize) / DEFAULT_BODY_FONT_SIZE;
}

/**
 * Computes a role's effective point size scaled by the user's body size while
 * honoring the minimum legible size (8pt by default).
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
