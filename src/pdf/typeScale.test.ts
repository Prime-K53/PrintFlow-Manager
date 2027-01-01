import { describe, it, expect } from 'vitest';
import {
  BODY_FONT_SIZE_MAX,
  BODY_FONT_SIZE_MIN,
  DEFAULT_BODY_FONT_SIZE,
  PDF_LINE_HEIGHT,
  PDF_POS_TYPE_SCALE,
  PDF_TYPE_SCALE,
  PRIME_BRAND_TEAL_HEX,
  getPdfFontScale,
  getStandardDocTitle,
  getStandardRecipientLabel,
  normalizeBodyFontSize,
  normalizeCompanyNameFontSize,
  scaledRoleSize,
} from './typeScale';
import {
  DEFAULT_PRIME_TEMPLATE_SETTINGS,
  PRIME_PDF_FONT_OPTIONS,
  resolvePrimeTemplateSettings,
} from './templateConfig';
import { parseTrustProxy, resolveDatabaseSsl } from '../server/config';

describe('Shared PDF type scale and template normalization', () => {
  it('defines standard A4 and POS thermal scales without hidden multipliers', () => {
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
  });

  it('clamps body font size to 9–11pt and migrates legacy saved 12pt to 10pt', () => {
    expect(normalizeBodyFontSize(undefined)).toBe(10);
    expect(normalizeBodyFontSize(12)).toBe(10);
    expect(normalizeBodyFontSize(16)).toBe(BODY_FONT_SIZE_MAX);
    expect(normalizeBodyFontSize(7)).toBe(BODY_FONT_SIZE_MIN);
    expect(normalizeBodyFontSize(9)).toBe(9);
    expect(normalizeBodyFontSize(11)).toBe(11);
    expect(getPdfFontScale(10)).toBe(1);
    expect(getPdfFontScale(12)).toBe(1);
    expect(scaledRoleSize('footer', 9)).toBe(8);
    expect(normalizeCompanyNameFontSize(18)).toBe(14);
  });

  it('removes Comic Sans MS, coerces saved Comic Sans to Helvetica, and defaults to brand teal', () => {
    expect(PRIME_PDF_FONT_OPTIONS.some(o => o.value === ('Comic Sans MS' as never))).toBe(false);
    expect(DEFAULT_PRIME_TEMPLATE_SETTINGS.accentColor).toBe(PRIME_BRAND_TEAL_HEX);
    const resolved = resolvePrimeTemplateSettings({
      invoiceTemplates: { fontFamily: 'Comic Sans MS', bodyFontSize: 12 } as any,
    });
    expect(resolved.fontFamily).toBe('Helvetica');
    expect(resolved.bodyFontSize).toBe(10);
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
