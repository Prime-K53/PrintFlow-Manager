import type { DocumentDesignGroup } from '../typeScale';
import type { DocumentSecurityFooterSettings } from '../../shared/documentSecurityFooterConfig';

export interface DocumentRenderSnapshot {
  documentGroup?: DocumentDesignGroup;
  contentFontSize: number;
  logoWidthMm: number;
  fontFamily?: string;
  accentColor?: string;
  engine?: string;
  companyNameFontSize?: number;
  showCompanyLogo?: boolean;
  templateVersion?: number;
  capturedAt?: string;
}

export interface CompanyConfig {
  companyName?: string;
  legalName?: string;
  ein?: string;
  taxId?: string;
  tax_id_ein?: string;
  address?: string;
  addressLine1?: string;
  cityStateZip?: string;
  city?: string;
  country?: string;
  phone?: string;
  email?: string;
  website?: string;
  companyWebsite?: string;
  logo?: string;
  logoBase64?: string;
  signature?: string;
  signatureBase64?: string;
  footer?: string;
  receiptFooter?: string;
  currencySymbol?: string;
  baseCurrency?: string;
  invoiceTemplates?: InvoiceTemplatesConfig;
  transactionSettings?: {
    defaultPaymentTermsDays?: number;
    pos?: { receiptFooter?: string };
  };
}

export interface InvoiceTemplatesConfig {
  engine?: string;
  accentColor?: string;
  companyNameFontSize?: number;
  bodyFontSize?: number;
  transactionFontSize?: number;
  statementFontSize?: number;
  logoWidth?: number;
  transactionLogoWidthMm?: number;
  statementLogoWidthMm?: number;
  fontFamily?: string;
  showCompanyLogo?: boolean;
  showSignature?: boolean;
  showPaymentTerms?: boolean;
  showDueDate?: boolean;
  showOutstandingAndWalletBalances?: boolean;
  showAccountSummary?: boolean;
  showConversionHistory?: boolean;
  securityFooter?: Partial<DocumentSecurityFooterSettings>;
}