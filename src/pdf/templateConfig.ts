import { logger } from './stubs/services/logger';
import type { CompanyConfig, DocumentRenderSnapshot, InvoiceTemplatesConfig } from './stubs/types.ts';
import { scopedTenantStorageKey } from '../services/http';
import {
  DEFAULT_DOCUMENT_SECURITY_FOOTER_SETTINGS,
  normalizeDocumentSecurityFooterSettings,
  type DocumentSecurityFooterSettings,
} from '../shared/documentSecurityFooterConfig';
import {
  BODY_FONT_SIZE_MAX,
  BODY_FONT_SIZE_MIN,
  COMPANY_NAME_FONT_SIZE_MAX,
  COMPANY_NAME_FONT_SIZE_MIN,
  DEFAULT_BODY_FONT_SIZE,
  DEFAULT_COMPANY_NAME_FONT_SIZE,
  DEFAULT_LOGO_WIDTH_MM,
  DOCUMENT_TEMPLATE_VERSION,
  PDF_DEFAULT_FONT_FAMILY,
  PRIME_BRAND_TEAL_HEX,
  getPdfFontScale,
  mmToPdfPt,
  normalizeBodyFontSize,
  normalizeCompanyNameFontSize,
  normalizeLegacyBodyFontSize,
  normalizeLegacyLogoWidthPtToMm,
  normalizeLogoWidthMm,
  resolveDocumentDesignGroup,
  type DocumentDesignGroup,
} from './typeScale';

export const PRIME_PDF_FONT_OPTIONS = [
  { value: 'Helvetica', label: 'Helvetica' },
  { value: 'Courier', label: 'Courier' },
  { value: 'Times-Roman', label: 'Times New Roman' },
  { value: 'Comic Sans MS', label: 'Comic Sans MS' },
] as const;

export type PrimePdfFontFamily = typeof PRIME_PDF_FONT_OPTIONS[number]['value'];

export type TemplateEngine = 'Standard' | 'Advanced' | 'Custom' | 'Classic' | 'Modern' | 'Professional' | 'Clean';

export interface PrimeTemplateSettings {
  engine: TemplateEngine;
  accentColor: string;
  companyNameFontSize: number;
  /** Resolved content body font size (pt) for the active document group. */
  bodyFontSize: number;
  /** Transaction documents content font size (pt), 9–14 in 0.5pt steps. */
  transactionFontSize: number;
  /** Statements and contracts content font size (pt), 9–14 in 0.5pt steps. */
  statementFontSize: number;
  fontFamily: PrimePdfFontFamily;
  /** Resolved company logo width in PDF points (derived from logoWidthMm). */
  logoWidth: number;
  /** Resolved company logo width in millimetres (15–60mm in 5mm steps). */
  logoWidthMm: number;
  /** Transaction documents logo width (mm). */
  transactionLogoWidthMm: number;
  /** Statements and contracts logo width (mm). */
  statementLogoWidthMm: number;
  /** Active document design group used to resolve bodyFontSize/logoWidthMm. */
  documentGroup: DocumentDesignGroup;
  /** Proportional font scale relative to the fixed 10pt design base. */
  fontScale: number;
  /** Whether resolved values came from an immutable historical snapshot. */
  fromSnapshot: boolean;
  templateVersion: number;
  showCompanyLogo: boolean;
  showSignature: boolean;
  showPaymentTerms: boolean;
  showDueDate: boolean;
  showOutstandingAndWalletBalances: boolean;
  showAccountSummary: boolean;
  showConversionHistory: boolean;
  securityFooter: DocumentSecurityFooterSettings;
}

export const DEFAULT_PRIME_TEMPLATE_SETTINGS: PrimeTemplateSettings = {
  engine: 'Classic',
  accentColor: PRIME_BRAND_TEAL_HEX,
  companyNameFontSize: DEFAULT_COMPANY_NAME_FONT_SIZE,
  bodyFontSize: DEFAULT_BODY_FONT_SIZE,
  transactionFontSize: DEFAULT_BODY_FONT_SIZE,
  statementFontSize: DEFAULT_BODY_FONT_SIZE,
  fontFamily: PDF_DEFAULT_FONT_FAMILY,
  logoWidth: mmToPdfPt(DEFAULT_LOGO_WIDTH_MM),
  logoWidthMm: DEFAULT_LOGO_WIDTH_MM,
  transactionLogoWidthMm: DEFAULT_LOGO_WIDTH_MM,
  statementLogoWidthMm: DEFAULT_LOGO_WIDTH_MM,
  documentGroup: 'transaction',
  fontScale: 1,
  fromSnapshot: false,
  templateVersion: DOCUMENT_TEMPLATE_VERSION,
  showCompanyLogo: true,
  showSignature: true,
  showPaymentTerms: true,
  showDueDate: true,
  showOutstandingAndWalletBalances: false,
  showAccountSummary: false,
  showConversionHistory: true,
  securityFooter: DEFAULT_DOCUMENT_SECURITY_FOOTER_SETTINGS,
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

function resolveConfiguredGroupValues(templateConfig: Partial<InvoiceTemplatesConfig>) {
  const hasExplicitTxFont =
    templateConfig.transactionFontSize !== undefined &&
    templateConfig.transactionFontSize !== null &&
    String(templateConfig.transactionFontSize).trim() !== '';
  const hasExplicitStmtFont =
    templateConfig.statementFontSize !== undefined &&
    templateConfig.statementFontSize !== null &&
    String(templateConfig.statementFontSize).trim() !== '';

  // Fall back to legacy bodyFontSize ONLY when the new explicit group key is absent.
  const legacyBody = hasExplicitTxFont || hasExplicitStmtFont
    ? DEFAULT_BODY_FONT_SIZE
    : normalizeLegacyBodyFontSize(templateConfig.bodyFontSize);

  const transactionFontSize = hasExplicitTxFont
    ? normalizeBodyFontSize(templateConfig.transactionFontSize)
    : legacyBody;
  const statementFontSize = hasExplicitStmtFont
    ? normalizeBodyFontSize(templateConfig.statementFontSize)
    : legacyBody;

  const hasExplicitTxLogo =
    templateConfig.transactionLogoWidthMm !== undefined &&
    templateConfig.transactionLogoWidthMm !== null &&
    String(templateConfig.transactionLogoWidthMm).trim() !== '';
  const hasExplicitStmtLogo =
    templateConfig.statementLogoWidthMm !== undefined &&
    templateConfig.statementLogoWidthMm !== null &&
    String(templateConfig.statementLogoWidthMm).trim() !== '';

  const fallbackLogoMm =
    templateConfig.logoWidth !== undefined && templateConfig.logoWidth !== null
      ? normalizeLegacyLogoWidthPtToMm(templateConfig.logoWidth)
      : DEFAULT_LOGO_WIDTH_MM;

  const transactionLogoWidthMm = hasExplicitTxLogo
    ? normalizeLogoWidthMm(templateConfig.transactionLogoWidthMm, DEFAULT_LOGO_WIDTH_MM)
    : fallbackLogoMm;
  const statementLogoWidthMm = hasExplicitStmtLogo
    ? normalizeLogoWidthMm(templateConfig.statementLogoWidthMm, DEFAULT_LOGO_WIDTH_MM)
    : fallbackLogoMm;

  return {
    transactionFontSize,
    statementFontSize,
    transactionLogoWidthMm,
    statementLogoWidthMm,
  };
}

/**
 * Resolves effective template settings for a specific document type, honoring
 * an immutable historical render snapshot whenever provided so issued/executed
 * documents reproduce their exact original typography and logo size.
 */
export const resolvePrimeTemplateSettingsForDocument = (
  companyConfig?: CompanyConfig | null,
  docType?: string | null,
  snapshot?: DocumentRenderSnapshot | null
): PrimeTemplateSettings => {
  const templateConfig: Partial<InvoiceTemplatesConfig> = companyConfig?.invoiceTemplates || {};
  const documentGroup: DocumentDesignGroup =
    snapshot?.documentGroup || resolveDocumentDesignGroup(docType);

  const grouped = resolveConfiguredGroupValues(templateConfig);

  const liveBodyFontSize =
    documentGroup === 'statement_contract'
      ? grouped.statementFontSize
      : grouped.transactionFontSize;
  const liveLogoWidthMm =
    documentGroup === 'statement_contract'
      ? grouped.statementLogoWidthMm
      : grouped.transactionLogoWidthMm;

  const hasSnapshot = Boolean(
    snapshot &&
      Number.isFinite(Number(snapshot.contentFontSize)) &&
      Number.isFinite(Number(snapshot.logoWidthMm))
  );

  const bodyFontSize = clampNumber(
    hasSnapshot ? normalizeBodyFontSize(snapshot!.contentFontSize) : liveBodyFontSize,
    BODY_FONT_SIZE_MIN,
    BODY_FONT_SIZE_MAX,
    DEFAULT_BODY_FONT_SIZE
  );

  const logoWidthMm = hasSnapshot
    ? normalizeLogoWidthMm(snapshot!.logoWidthMm, DEFAULT_LOGO_WIDTH_MM)
    : liveLogoWidthMm;

  const requestedFontFamily = String(
    (hasSnapshot && snapshot?.fontFamily) ||
      templateConfig.fontFamily ||
      DEFAULT_PRIME_TEMPLATE_SETTINGS.fontFamily
  ).trim();

  const companyNameFontSize = clampNumber(
    normalizeCompanyNameFontSize(
      (hasSnapshot && snapshot?.companyNameFontSize !== undefined
        ? snapshot.companyNameFontSize
        : templateConfig.companyNameFontSize) ?? DEFAULT_COMPANY_NAME_FONT_SIZE
    ),
    COMPANY_NAME_FONT_SIZE_MIN,
    COMPANY_NAME_FONT_SIZE_MAX,
    DEFAULT_PRIME_TEMPLATE_SETTINGS.companyNameFontSize
  );

  return {
    engine: (
      (hasSnapshot && snapshot?.engine) ||
      templateConfig.engine ||
      DEFAULT_PRIME_TEMPLATE_SETTINGS.engine
    ) as PrimeTemplateSettings['engine'],
    accentColor: normalizeAccentColor(
      (hasSnapshot && snapshot?.accentColor) || templateConfig.accentColor
    ),
    companyNameFontSize,
    bodyFontSize,
    transactionFontSize: grouped.transactionFontSize,
    statementFontSize: grouped.statementFontSize,
    fontFamily: normalizeFontFamily(requestedFontFamily),
    logoWidth: mmToPdfPt(logoWidthMm),
    logoWidthMm,
    transactionLogoWidthMm: grouped.transactionLogoWidthMm,
    statementLogoWidthMm: grouped.statementLogoWidthMm,
    documentGroup,
    fontScale: getPdfFontScale(bodyFontSize),
    fromSnapshot: hasSnapshot,
    templateVersion: hasSnapshot
      ? Number(snapshot?.templateVersion) || DOCUMENT_TEMPLATE_VERSION
      : DOCUMENT_TEMPLATE_VERSION,
    showCompanyLogo:
      hasSnapshot && snapshot?.showCompanyLogo !== undefined
        ? Boolean(snapshot.showCompanyLogo)
        : templateConfig.showCompanyLogo !== false,
    showSignature: templateConfig.showSignature !== false,
    showPaymentTerms: templateConfig.showPaymentTerms !== false,
    showDueDate: templateConfig.showDueDate !== false,
    showOutstandingAndWalletBalances: Boolean(templateConfig.showOutstandingAndWalletBalances),
    showAccountSummary: Boolean(templateConfig.showAccountSummary),
    showConversionHistory: templateConfig.showConversionHistory !== false,
    securityFooter: normalizeDocumentSecurityFooterSettings(
      templateConfig.securityFooter,
      normalizeAccentColor((hasSnapshot && snapshot?.accentColor) || templateConfig.accentColor)
    ),
  };
};

/**
 * Backward-compatible resolver defaulting to the `transaction` document group.
 */
export const resolvePrimeTemplateSettings = (
  companyConfig?: CompanyConfig | null
): PrimeTemplateSettings => {
  return resolvePrimeTemplateSettingsForDocument(companyConfig, 'INVOICE', null);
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
