import { describe, it, expect } from 'vitest';
import {
  BODY_FONT_SIZE_MAX,
  BODY_FONT_SIZE_MIN,
  BODY_FONT_SIZE_STEP,
  DEFAULT_BODY_FONT_SIZE,
  DEFAULT_LOGO_WIDTH_MM,
  LOGO_WIDTH_MM_MAX,
  LOGO_WIDTH_MM_MIN,
  LOGO_WIDTH_MM_STEP,
  PDF_LINE_HEIGHT,
  PDF_POS_TYPE_SCALE,
  PDF_TYPE_SCALE,
  PRIME_BRAND_TEAL_HEX,
  getPdfFontScale,
  getStandardDocTitle,
  getStandardRecipientLabel,
  mmToPdfPt,
  normalizeBodyFontSize,
  normalizeCompanyNameFontSize,
  normalizeLegacyBodyFontSize,
  normalizeLegacyLogoWidthPtToMm,
  resolveDocumentDesignGroup,
  scaledRoleSize,
  validateBodyFontSize,
  validateLogoWidthMm,
} from './typeScale';
import {
  DEFAULT_PRIME_TEMPLATE_SETTINGS,
  PRIME_PDF_FONT_OPTIONS,
  resolvePrimeTemplateSettings,
  resolvePrimeTemplateSettingsForDocument,
} from './templateConfig';
import { parseTrustProxy, resolveDatabaseSsl } from '../server/config';

describe('Shared PDF type scale and template normalization', () => {
  it('defines fixed 10pt A4 base and independent POS thermal scale', () => {
    expect(PDF_TYPE_SCALE).toEqual({
      documentTitle: 16,
      companyName: 14,
      grandTotal: 12,
      sectionHeading: 11,
      body: 10,
      label: 9,
      footer: 8,
    });
    expect(PDF_LINE_HEIGHT).toBe(1.35);
    expect(PDF_POS_TYPE_SCALE.body).toBe(9);
    expect(PDF_POS_TYPE_SCALE.min).toBe(8);
    expect(PDF_POS_TYPE_SCALE.total).toBe(12);
    expect(DEFAULT_BODY_FONT_SIZE).toBe(10);
    expect(BODY_FONT_SIZE_MIN).toBe(9);
    expect(BODY_FONT_SIZE_MAX).toBe(14);
    expect(BODY_FONT_SIZE_STEP).toBe(0.5);
    expect(DEFAULT_LOGO_WIDTH_MM).toBe(30);
    expect(LOGO_WIDTH_MM_MIN).toBe(15);
    expect(LOGO_WIDTH_MM_MAX).toBe(60);
    expect(LOGO_WIDTH_MM_STEP).toBe(5);
  });

  it('supports 9–14pt in 0.5pt increments including 12pt and 12.5pt while keeping legacy migration helper separate', () => {
    expect(normalizeBodyFontSize(undefined)).toBe(10);
    expect(normalizeBodyFontSize(9)).toBe(9);
    expect(normalizeBodyFontSize(9.5)).toBe(9.5);
    expect(normalizeBodyFontSize(12)).toBe(12);
    expect(normalizeBodyFontSize(12.5)).toBe(12.5);
    expect(normalizeBodyFontSize(14)).toBe(14);
    expect(normalizeBodyFontSize(16)).toBe(BODY_FONT_SIZE_MAX);
    expect(normalizeBodyFontSize(7)).toBe(BODY_FONT_SIZE_MIN);
    expect(getPdfFontScale(10)).toBe(1);
    expect(getPdfFontScale(12.5)).toBe(1.25);
    expect(scaledRoleSize('documentTitle', 12.5)).toBe(20);
    expect(scaledRoleSize('body', 12.5)).toBe(12.5);
    expect(scaledRoleSize('footer', 9)).toBe(8);
    expect(normalizeCompanyNameFontSize(18)).toBe(14);
    // Legacy migration helper maps pre-upgrade default 12pt -> 10pt
    expect(normalizeLegacyBodyFontSize(12)).toBe(10);
    expect(normalizeLegacyLogoWidthPtToMm(140)).toBe(50);
    expect(normalizeLegacyLogoWidthPtToMm(100)).toBe(35);
    expect(mmToPdfPt(30)).toBeCloseTo(85.04, 1);
  });

  it('validates font sizes and logo widths strictly without silent clamping', () => {
    expect(validateBodyFontSize('9').ok).toBe(true);
    expect(validateBodyFontSize('12.5')).toEqual({ ok: true, value: 12.5 });
    expect(validateBodyFontSize(14)).toEqual({ ok: true, value: 14 });
    expect(validateBodyFontSize(8.5).ok).toBe(false);
    expect(validateBodyFontSize(14.5).ok).toBe(false);
    expect(validateBodyFontSize(10.3).ok).toBe(false);
    expect(validateBodyFontSize('abc').ok).toBe(false);
    expect(validateBodyFontSize('').ok).toBe(false);

    expect(validateLogoWidthMm(15)).toEqual({ ok: true, value: 15 });
    expect(validateLogoWidthMm(30)).toEqual({ ok: true, value: 30 });
    expect(validateLogoWidthMm(60)).toEqual({ ok: true, value: 60 });
    expect(validateLogoWidthMm(10).ok).toBe(false);
    expect(validateLogoWidthMm(65).ok).toBe(false);
    expect(validateLogoWidthMm(22).ok).toBe(false);
    expect(validateLogoWidthMm('wide').ok).toBe(false);
  });

  it('removes Comic Sans MS, coerces saved Comic Sans to Helvetica, and preserves group independence', () => {
    expect(PRIME_PDF_FONT_OPTIONS.some(o => o.value === ('Comic Sans MS' as never))).toBe(false);
    expect(DEFAULT_PRIME_TEMPLATE_SETTINGS.accentColor).toBe(PRIME_BRAND_TEAL_HEX);
    const resolvedLegacy = resolvePrimeTemplateSettings({
      invoiceTemplates: { fontFamily: 'Comic Sans MS', bodyFontSize: 12 } as any,
    });
    expect(resolvedLegacy.fontFamily).toBe('Helvetica');
    expect(resolvedLegacy.bodyFontSize).toBe(10);
    expect(resolvedLegacy.logoWidthMm).toBe(30);

    const cfg = {
      invoiceTemplates: {
        transactionFontSize: 11,
        statementFontSize: 13,
        transactionLogoWidthMm: 25,
        statementLogoWidthMm: 50,
      },
    };
    const inv = resolvePrimeTemplateSettingsForDocument(cfg, 'INVOICE');
    const stmt = resolvePrimeTemplateSettingsForDocument(cfg, 'ACCOUNT_STATEMENT');
    const contract = resolvePrimeTemplateSettingsForDocument(cfg, 'PRINTING_CONTRACT');
    expect(resolveDocumentDesignGroup('INVOICE')).toBe('transaction');
    expect(resolveDocumentDesignGroup('PO')).toBe('transaction');
    expect(resolveDocumentDesignGroup('ACCOUNT_STATEMENT')).toBe('statement_contract');
    expect(resolveDocumentDesignGroup('PRINTING_CONTRACT')).toBe('statement_contract');
    expect(inv.bodyFontSize).toBe(11);
    expect(inv.logoWidthMm).toBe(25);
    expect(stmt.bodyFontSize).toBe(13);
    expect(stmt.logoWidthMm).toBe(50);
    expect(contract.bodyFontSize).toBe(13);
    expect(contract.logoWidthMm).toBe(50);
  });

  it('returns one canonical title and recipient label per document type', () => {
    expect(getStandardDocTitle('QUOTATION')).toBe('Quotation');
    expect(getStandardDocTitle('QUOTATION', { uppercase: true })).toBe('QUOTATION');
    expect(getStandardDocTitle('PO')).toBe('Purchase Order');
    expect(getStandardDocTitle('INVOICE')).toBe('Invoice');
    expect(getStandardRecipientLabel('PO')).toBe('Supplier');
    expect(getStandardRecipientLabel('BILL')).toBe('Supplier');
    expect(getStandardRecipientLabel('CREDIT_MEMO')).toBe('Credit To');
    expect(getStandardRecipientLabel('DELIVERY_NOTE')).toBe('Deliver To');
    expect(getStandardRecipientLabel('INVOICE')).toBe('Bill To');
  });
});

describe('Server security config helpers', () => {
  it('parses TRUST_PROXY strictly instead of always trusting proxy headers', () => {
    expect(parseTrustProxy(undefined)).toBe(false);
    expect(parseTrustProxy('')).toBe(false);
    expect(parseTrustProxy('false')).toBe(false);
    expect(parseTrustProxy('0')).toBe(false);
    expect(parseTrustProxy('true')).toBe(1);
    expect(parseTrustProxy('1')).toBe(1);
    expect(parseTrustProxy('2')).toBe(2);
    expect(parseTrustProxy('invalid')).toBe(false);
  });

  it('enforces TLS certificate verification by default for remote production databases', () => {
    const prevEnv = process.env.NODE_ENV;
    const prevReject = process.env.DATABASE_SSL_REJECT_UNAUTHORIZED;
    try {
      process.env.NODE_ENV = 'production';
      delete process.env.DATABASE_SSL_REJECT_UNAUTHORIZED;
      expect(resolveDatabaseSsl('postgresql://user:pw@db.example.com:5432/app', 'auto')).toEqual({
        rejectUnauthorized: true,
      });
      expect(resolveDatabaseSsl('postgresql://user:pw@localhost:5432/app', 'auto')).toBe(false);
    } finally {
      process.env.NODE_ENV = prevEnv;
      if (prevReject === undefined) delete process.env.DATABASE_SSL_REJECT_UNAUTHORIZED;
      else process.env.DATABASE_SSL_REJECT_UNAUTHORIZED = prevReject;
    }
  });
});
