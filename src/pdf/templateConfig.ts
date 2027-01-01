import { logger } from './stubs/services/logger';
import type { CompanyConfig, InvoiceTemplatesConfig } from './stubs/types.ts';
import { scopedTenantStorageKey } from '../services/http';
import {
  BODY_FONT_SIZE_MAX,
  BODY_FONT_SIZE_MIN,
  COMPANY_NAME_FONT_SIZE_MAX,
  COMPANY_NAME_FONT_SIZE_MIN,
  DEFAULT_BODY_FONT_SIZE,
  DEFAULT_COMPANY_NAME_FONT_SIZE,
  PDF_DEFAULT_FONT_FAMILY,
  PRIME_BRAND_TEAL_HEX,
  normalizeBodyFontSize,
  normalizeCompanyNameFontSize,
} from './typeScale';

export const PRIME_PDF_FONT_OPTIONS = [
  { value: 'Helvetica', label: 'Helvetica' },
  { value: 'Courier', label: 'Courier' },
  { value: 'Times-Roman', label: 'Times New Roman' },
] as const;

export type PrimePdfFontFamily = typeof PRIME_PDF_FONT_OPTIONS[number]['value'];

export type TemplateEngine = 'Standard' | 'Advanced' | 'Custom' | 'Classic' | 'Modern' | 'Professional' | 'Clean';

export interface PrimeTemplateSettings {
  engine: TemplateEngine;
  accentColor: string;
  companyNameFontSize: number;
  bodyFontSize: number;
  fontFamily: PrimePdfFontFamily;
  logoWidth: number;
  showCompanyLogo: boolean;
  showPaymentTerms: boolean;
  showDueDate: boolean;
  showOutstandingAndWalletBalances: boolean;
  showAccountSummary: boolean;
  showConversionHistory: boolean;
}

export const DEFAULT_PRIME_TEMPLATE_SETTINGS: PrimeTemplateSettings = {
  engine: 'Classic',
  accentColor: PRIME_BRAND_TEAL_HEX,
  companyNameFontSize: DEFAULT_COMPANY_NAME_FONT_SIZE,
  bodyFontSize: DEFAULT_BODY_FONT_SIZE,
  fontFamily: PDF_DEFAULT_FONT_FAMILY,
  logoWidth: 140,
  showCompanyLogo: true,
  showPaymentTerms: true,
  showDueDate: true,
  showOutstandingAndWalletBalances: false,
  showAccountSummary: false,
  showConversionHistory: true,
};

const clampNumber = (value: unknown, min: number, max: number, fallback: number) => {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return fallback;
  return Math.min(max, Math.max(min, numeric));
};

const normalizeAccentColor = (value?: string) => {
  const normalized = String(value || '').trim();
  return /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(normalized)
    ? normalized
    : DEFAULT_PRIME_TEMPLATE_SETTINGS.accentColor;
};

const normalizeFontFamily = (value?: string): PrimePdfFontFamily => {
  const normalized = String(value || '').trim();
  // Legacy "Comic Sans MS" settings coerce cleanly to Helvetica.
  const found = PRIME_PDF_FONT_OPTIONS.find(opt => opt.value === normalized);
  return found ? (found.value as PrimePdfFontFamily) : 'Helvetica';
};

export const getStoredCompanyConfig = (): CompanyConfig | null => {
  if (typeof window === 'undefined' || typeof localStorage === 'undefined') return null;

  const saved =
    localStorage.getItem(scopedTenantStorageKey('nexus_company_config')) ??
    localStorage.getItem('nexus_company_config');
  if (!saved) return null;

  try {
    return JSON.parse(saved);
  } catch (error) {
    logger.error('Failed to parse company config', error);
    return null;
  }
};

export const resolvePrimeTemplateSettings = (companyConfig?: CompanyConfig | null): PrimeTemplateSettings => {
  const templateConfig: Partial<InvoiceTemplatesConfig> = companyConfig?.invoiceTemplates || {};
  const requestedFontFamily = String(
    templateConfig.fontFamily || DEFAULT_PRIME_TEMPLATE_SETTINGS.fontFamily
  ).trim();

  return {
    engine: (templateConfig.engine || DEFAULT_PRIME_TEMPLATE_SETTINGS.engine) as PrimeTemplateSettings['engine'],
    accentColor: normalizeAccentColor(templateConfig.accentColor),
    companyNameFontSize: clampNumber(
      normalizeCompanyNameFontSize(templateConfig.companyNameFontSize),
      COMPANY_NAME_FONT_SIZE_MIN,
      COMPANY_NAME_FONT_SIZE_MAX,
      DEFAULT_PRIME_TEMPLATE_SETTINGS.companyNameFontSize
    ),
    bodyFontSize: clampNumber(
      normalizeBodyFontSize(templateConfig.bodyFontSize),
      BODY_FONT_SIZE_MIN,
      BODY_FONT_SIZE_MAX,
      DEFAULT_PRIME_TEMPLATE_SETTINGS.bodyFontSize
    ),
    fontFamily: normalizeFontFamily(requestedFontFamily),
    logoWidth: clampNumber(
      templateConfig.logoWidth,
      80,
      220,
      DEFAULT_PRIME_TEMPLATE_SETTINGS.logoWidth
    ),
    showCompanyLogo: templateConfig.showCompanyLogo !== false,
    showPaymentTerms: templateConfig.showPaymentTerms !== false,
    showDueDate: templateConfig.showDueDate !== false,
    showOutstandingAndWalletBalances: Boolean(templateConfig.showOutstandingAndWalletBalances),
    showAccountSummary: Boolean(templateConfig.showAccountSummary),
    showConversionHistory: templateConfig.showConversionHistory !== false,
  };
};

export const getDefaultPaymentTermsLabel = (companyConfig?: CompanyConfig | null) => {
  const termsDays = clampNumber(
    companyConfig?.transactionSettings?.defaultPaymentTermsDays,
    0,
    365,
    30
  );

  return termsDays === 0 ? 'Due on receipt' : `Net ${termsDays}`;
};
