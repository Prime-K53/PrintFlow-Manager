import type { ItemPictureDisplayMode, PosPictureLayout } from './itemPicture';
import {
  DEFAULT_DOCUMENT_SECURITY_FOOTER_SETTINGS,
  type DocumentSecurityFooterSettings,
} from './documentSecurityFooterConfig';

/**
 * Authoritative Master Settings & Configuration Centre Taxonomy & Schema.
 *
 * Defines the canonical 10-category, 36-destination settings architecture,
 * typed payloads, safe defaults, and validation boundaries shared between
 * server services, API contracts, and the Master Settings Centre UI.
 */

export type SettingsCategoryId =
  | '01_account_organization'
  | '02_financial_management'
  | '03_sales_customer'
  | '04_inventory_production'
  | '05_pricing_profitability'
  | '06_documents_automation'
  | '07_referral_program'
  | '08_ai_intelligence'
  | '09_governance_security'
  | '10_system_administration';

export type SettingsDestinationId =
  | 'organization_profile'
  | 'appearance'
  | 'general_operations'
  | 'financial_years'
  | 'currencies_exchange_rates'
  | 'chart_of_accounts'
  | 'payment_details'
  | 'sales_pos'
  | 'customers_suppliers'
  | 'discount_pricing_rules'
  | 'transaction_policies'
  | 'inventory'
  | 'locations_warehouses'
  | 'production_manufacturing'
  | 'finishing_options'
  | 'profit_markups'
  | 'pricing_rules'
  | 'transport_cost_allocation'
  | 'pdf_templates'
  | 'documents_numbering'
  | 'notifications'
  | 'integrations'
  | 'referral_configuration'
  | 'rewards_eligibility'
  | 'ai_providers_models'
  | 'ai_budgets_permissions'
  | 'ocr_document_intelligence'
  | 'ai_memory_automation'
  | 'users_permissions'
  | 'approvals_workflows'
  | 'audit_activity_logs'
  | 'security_data_protection'
  | 'privacy_compliance'
  | 'backup_recovery'
  | 'about_licensing'
  | 'system_diagnostics';

export interface SettingsDestinationMeta {
  id: SettingsDestinationId;
  number: number;
  title: string;
  categoryId: SettingsCategoryId;
  summary: string;
  keywords: string[];
  requiredPermission?: string;
}

export interface SettingsCategoryMeta {
  id: SettingsCategoryId;
  code: string;
  title: string;
  description: string;
  destinations: SettingsDestinationMeta[];
}

export const SETTINGS_CATEGORIES: SettingsCategoryMeta[] = [
  {
    id: '01_account_organization',
    code: '01',
    title: 'Account & Organization',
    description: 'Legal identity, regional formatting, visual theme, brand assets, and operational schedule.',
    destinations: [
      {
        id: 'organization_profile',
        number: 1,
        title: 'Organization Profile',
        categoryId: '01_account_organization',
        summary: 'Company name, registration/TPIN, contact details, addresses, timezone, locale, and date format.',
        keywords: ['company', 'legal', 'ein', 'tpin', 'address', 'timezone', 'locale', 'date', 'contact'],
      },
      {
        id: 'appearance',
        number: 2,
        title: 'Appearance',
        categoryId: '01_account_organization',
        summary: 'Workspace theme, brand accent color, company logo, authorised signature, and document branding.',
        keywords: ['theme', 'light', 'dark', 'logo', 'signature', 'brand', 'color', 'density'],
      },
      {
        id: 'general_operations',
        number: 3,
        title: 'General Operations',
        categoryId: '01_account_organization',
        summary: 'Business operating hours, working days, turnaround defaults, job handling, and delivery defaults.',
        keywords: ['hours', 'turnaround', 'delivery', 'job', 'priority', 'walk-in', 'operations'],
      },
    ],
  },
  {
    id: '02_financial_management',
    code: '02',
    title: 'Financial Management',
    description: 'Fiscal calendars, currencies, exchange rates, default ledger mappings, and payment accounts.',
    destinations: [
      {
        id: 'financial_years',
        number: 4,
        title: 'Financial Years',
        categoryId: '02_financial_management',
        summary: 'Fiscal year start month, opening/closing dates, period locking, and close checklist policy.',
        keywords: ['fiscal', 'year', 'period', 'closing', 'lock', 'retained earnings'],
      },
      {
        id: 'currencies_exchange_rates',
        number: 5,
        title: 'Currencies & Exchange Rates',
        categoryId: '02_financial_management',
        summary: 'Base currency, currency symbol, decimal precision, rounding mode, accounting method, and FX rates.',
        keywords: ['currency', 'mwk', 'usd', 'zmw', 'fx', 'exchange rate', 'rounding', 'decimals'],
      },
      {
        id: 'chart_of_accounts',
        number: 6,
        title: 'Chart of Accounts',
        categoryId: '02_financial_management',
        summary: 'Default ledger account mappings, control accounts, deposit accounts, and wallet liability account.',
        keywords: ['coa', 'accounts', 'ledger', 'control', 'wallet', '2310', 'ar', 'ap', 'cogs'],
      },
      {
        id: 'payment_details',
        number: 7,
        title: 'Payment Details',
        categoryId: '02_financial_management',
        summary: 'Bank accounts, mobile money wallets, payment instructions, reference formats, and accepted methods.',
        keywords: ['bank', 'mobile money', 'airtel', 'mpamba', 'instructions', 'payment methods'],
      },
    ],
  },
  {
    id: '03_sales_customer',
    code: '03',
    title: 'Sales & Customer Management',
    description: 'POS counter behaviour, customer/supplier account defaults, discounts, tax, and transaction rules.',
    destinations: [
      {
        id: 'sales_pos',
        number: 8,
        title: 'Sales & POS',
        categoryId: '03_sales_customer',
        summary: 'POS counter defaults, item picture visibility, receipt printing, WhatsApp receipt behaviour, barcode scanning, and shift controls.',
        keywords: ['pos', 'checkout', 'receipt', 'barcode', 'split', 'shift', 'walk-in', 'picture', 'pictures', 'image', 'photo', 'thumbnail'],
      },
      {
        id: 'customers_suppliers',
        number: 9,
        title: 'Customers & Suppliers',
        categoryId: '03_sales_customer',
        summary: 'Credit limits, default payment terms, customer classifications, school parent/department billing, and supplier defaults.',
        keywords: ['customer', 'supplier', 'vendor', 'credit limit', 'terms', 'school', 'department'],
      },
      {
        id: 'discount_pricing_rules',
        number: 10,
        title: 'Taxes & Tax Codes',
        categoryId: '03_sales_customer',
        summary: 'Default sales/VAT rate, tax calculation mode, and jurisdiction tax codes. Discount caps, stacking, and price rules live in Pricing Policies (#17).',
        keywords: ['tax', 'vat', 'tax code', 'jurisdiction', 'exclusive', 'inclusive'],
      },
      {
        id: 'transaction_policies',
        number: 11,
        title: 'Transaction Policies',
        categoryId: '03_sales_customer',
        summary: 'Credit sales eligibility, payment allocation order, cancellations, reversals, and refund approval windows.',
        keywords: ['credit sales', 'allocation', 'refund', 'void', 'reversal', 'cancellation'],
      },
    ],
  },
  {
    id: '04_inventory_production',
    code: '04',
    title: 'Inventory & Production',
    description: 'Stock policies, UOMs, warehouses, production/BOM workflows, wastage tolerances, and finishing catalog.',
    destinations: [
      {
        id: 'inventory',
        number: 12,
        title: 'Inventory',
        categoryId: '04_inventory_production',
        summary: 'Valuation method, stock thresholds, units of measure, negative stock guards, and consumable policies.',
        keywords: ['stock', 'valuation', 'uom', 'unit', 'reorder', 'consumable', 'adjustment', 'picture', 'image', 'photo'],
      },
      {
        id: 'locations_warehouses',
        number: 13,
        title: 'Locations & Warehouses',
        categoryId: '04_inventory_production',
        summary: 'Warehouses, press floors, retail counters, default location, and multi-site readiness.',
        keywords: ['warehouse', 'location', 'main', 'store', 'site', 'transfer'],
      },
      {
        id: 'production_manufacturing',
        number: 14,
        title: 'Production & Manufacturing',
        categoryId: '04_inventory_production',
        summary: 'BOM consumption rules, wastage allowances, QC checkpoints, print desk sheet rates, and job costing.',
        keywords: ['production', 'bom', 'wastage', 'qc', 'exam', 'job costing', 'typing', 'sheet'],
      },
      {
        id: 'finishing_options',
        number: 15,
        title: 'Finishing Options',
        categoryId: '04_inventory_production',
        summary: 'Binding, cutting, laminating, folding, default finishing prices, waste percentages, and QC rules.',
        keywords: ['finishing', 'binding', 'cutting', 'laminating', 'folding', 'stapling', 'spiral'],
      },
    ],
  },
  {
    id: '05_pricing_profitability',
    code: '05',
    title: 'Pricing & Profitability',
    description: 'Cost-plus/margin markups, customer/product pricing rules, margin floors, and transport cost allocation.',
    destinations: [
      {
        id: 'profit_markups',
        number: 16,
        title: 'Profit Markups',
        categoryId: '05_pricing_profitability',
        summary: 'Global, category, product, and service markup rules, calculation method, and line override controls.',
        keywords: ['markup', 'margin', 'cost-plus', 'profit', 'override'],
      },
      {
        id: 'pricing_rules',
        number: 17,
        title: 'Pricing Policies',
        categoryId: '05_pricing_profitability',
        summary: 'Global pricing policies: rule precedence, margin protection, stacking, promo compatibility, approvals, and branch inheritance.',
        keywords: ['pricing', 'policy', 'policies', 'floor', 'minimum price', 'margin protection', 'precedence', 'stacking', 'approval', 'below cost'],
      },
      {
        id: 'transport_cost_allocation',
        number: 18,
        title: 'Transport Reserve Settings',
        categoryId: '05_pricing_profitability',
        summary: 'Transport reserve percentage, expense categories, and rate-change history applied to new sales invoices.',
        keywords: ['transport', 'reserve', 'reserve percentage', 'fleet', 'fuel', 'categories', 'rate history'],
      },
    ],
  },
  {
    id: '06_documents_automation',
    code: '06',
    title: 'Documents & Automation',
    description: 'PDF layouts, sequential document numbering, notification triggers/channels, and external integrations.',
    destinations: [
      {
        id: 'pdf_templates',
        number: 19,
        title: 'PDF Templates',
        categoryId: '06_documents_automation',
        summary: 'Quotation, invoice, receipt, delivery note, credit note, and PO PDF styling, fonts, and visible blocks.',
        keywords: ['pdf', 'template', 'font', 'accent', 'footer', 'logo', 'wallet balance'],
      },
      {
        id: 'documents_numbering',
        number: 20,
        title: 'Documents & Numbering Policies',
        categoryId: '06_documents_automation',
        summary: 'Document prefixes, sequential zero-padding, quote validity, QR authenticity, and document terminology.',
        keywords: ['prefix', 'inv', 'numbering', 'sequence', 'qr', 'validity', 'terminology'],
      },
      {
        id: 'notifications',
        number: 21,
        title: 'Notifications',
        categoryId: '06_documents_automation',
        summary: 'Email, SMS, and WhatsApp event triggers, sender identities, templates, and quiet-hours policies.',
        keywords: ['email', 'sms', 'whatsapp', 'notification', 'alert', 'trigger', 'quiet hours'],
      },
      {
        id: 'integrations',
        number: 22,
        title: 'Integrations',
        categoryId: '06_documents_automation',
        summary: 'Bank feeds (SimpleFIN/OFX), Twilio messaging, SMTP relay, webhooks, and external connectors.',
        keywords: ['integration', 'twilio', 'smtp', 'bank feed', 'webhook', 'api'],
      },
    ],
  },
  {
    id: '07_referral_program',
    code: '07',
    title: 'Referral Program',
    description: 'Advocate rewards, new-customer discounts, spend-only wallet rules, eligibility, and fraud controls.',
    destinations: [
      {
        id: 'referral_configuration',
        number: 23,
        title: 'Referral Configuration',
        categoryId: '07_referral_program',
        summary: 'Program policy (5% new-customer discount, 5% referrer wallet reward, spend-only non-withdrawable wallet).',
        keywords: ['referral', '5%', 'wallet', 'spend-only', 'discount', 'reward'],
      },
      {
        id: 'rewards_eligibility',
        number: 24,
        title: 'Rewards & Eligibility',
        categoryId: '07_referral_program',
        summary: 'Minimum qualifying spend, per-order caps, attribution windows, item eligibility, and approval gates.',
        keywords: ['eligibility', 'campaign', 'cap', 'attribution', 'fraud', 'approval'],
      },
    ],
  },
  {
    id: '08_ai_intelligence',
    code: '08',
    title: 'AI & Intelligence',
    description: 'AI providers, model routing, budgets, maker-checker enforcement, OCR thresholds, and memory controls.',
    destinations: [
      {
        id: 'ai_providers_models',
        number: 25,
        title: 'AI Providers & Models',
        categoryId: '08_ai_intelligence',
        summary: 'Provider selection, model aliases, API credential status (server-side), and grounding preferences.',
        keywords: ['ai', 'gemini', 'openai', 'model', 'provider', 'grounding'],
      },
      {
        id: 'ai_budgets_permissions',
        number: 26,
        title: 'AI Budgets & Permissions',
        categoryId: '08_ai_intelligence',
        summary: 'Monthly token/spend limits, maker-checker action controls, and role authorization boundaries.',
        keywords: ['budget', 'tokens', 'maker-checker', 'permissions', 'approval'],
      },
      {
        id: 'ocr_document_intelligence',
        number: 27,
        title: 'OCR & Document Intelligence',
        categoryId: '08_ai_intelligence',
        summary: 'OCR confidence threshold, manual review gating, auto-draft policy, and scan retention days.',
        keywords: ['ocr', 'confidence', 'scanner', 'receipt', 'bill', 'threshold'],
      },
      {
        id: 'ai_memory_automation',
        number: 28,
        title: 'AI Memory & Automation',
        categoryId: '08_ai_intelligence',
        summary: 'Context-only memory indexing, wastage & anomaly alert thresholds, and retention purge controls.',
        keywords: ['memory', 'reindex', 'anomaly', 'wastage', 'retention', 'purge'],
      },
    ],
  },
  {
    id: '09_governance_security',
    code: '09',
    title: 'Governance & Security',
    description: 'Users, RBAC permissions, approval workflows, immutable audit logs, 2FA/session policies, and privacy.',
    destinations: [
      {
        id: 'users_permissions',
        number: 29,
        title: 'Users & Permissions',
        categoryId: '09_governance_security',
        summary: 'User accounts, invitations, company memberships, and role-based access control matrix.',
        keywords: ['users', 'roles', 'rbac', 'permissions', 'members', 'invite'],
      },
      {
        id: 'approvals_workflows',
        number: 30,
        title: 'Approvals & Workflows',
        categoryId: '09_governance_security',
        summary: 'Financial approval thresholds, dual-control sign-off rules, and workflow delegation.',
        keywords: ['approval', 'workflow', 'threshold', 'dual control', 'policy'],
      },
      {
        id: 'audit_activity_logs',
        number: 31,
        title: 'Audit & Activity Logs',
        categoryId: '09_governance_security',
        summary: 'Tamper-evident hash-chained ledger audit trail, AI audit logs, and compliance inspection.',
        keywords: ['audit', 'activity', 'hash chain', 'logs', 'compliance'],
      },
      {
        id: 'security_data_protection',
        number: 32,
        title: 'Security & Data Protection',
        categoryId: '09_governance_security',
        summary: 'Two-factor authentication (2FA), password complexity, session timeouts, and multi-tenant RLS guardrails.',
        keywords: ['2fa', 'password', 'session', 'timeout', 'security', 'rls'],
      },
      {
        id: 'privacy_compliance',
        number: 33,
        title: 'Privacy & Compliance',
        categoryId: '09_governance_security',
        summary: 'Customer communication consents, suppression lists, data retention periods, and statutory privacy policy.',
        keywords: ['privacy', 'consent', 'opt-out', 'retention', 'gdpr', 'compliance'],
      },
    ],
  },
  {
    id: '10_system_administration',
    code: '10',
    title: 'System Administration',
    description: 'Server backups, restore readiness, licensing/releases, and live database/queue diagnostics.',
    destinations: [
      {
        id: 'backup_recovery',
        number: 34,
        title: 'Backup & Recovery',
        categoryId: '10_system_administration',
        summary: 'Server SQL backup snapshots, automated backup retention, restore readiness, and browser cache tools.',
        keywords: ['backup', 'restore', 'snapshot', 'recovery', 'export'],
      },
      {
        id: 'about_licensing',
        number: 35,
        title: 'About & Licensing',
        categoryId: '10_system_administration',
        summary: 'Application version, release history, active subscription plan, and company workspace metadata.',
        keywords: ['about', 'version', 'license', 'subscription', 'releases'],
      },
      {
        id: 'system_diagnostics',
        number: 36,
        title: 'System Diagnostics',
        categoryId: '10_system_administration',
        summary: 'Database health, migration status, audit summary, queue metrics, and configuration integrity checks.',
        keywords: ['diagnostics', 'health', 'migrations', 'database', 'metrics'],
      },
    ],
  },
];

export type CompanyThemeValue = 'light' | 'dark' | 'classic' | 'slate' | 'midnight';

export interface OrganizationProfileSettings {
  name: string;
  legalName: string;
  registrationNumber: string;
  ein: string;
  tagline: string;
  phone: string;
  email: string;
  website: string;
  address: string;
  postalAddress: string;
  cityStateZip: string;
  timezone: string;
  locale: string;
  dateFormat: 'YYYY-MM-DD' | 'DD/MM/YYYY' | 'MM/DD/YYYY' | 'DD MMM YYYY';
}

export interface AppearanceSettings {
  theme: CompanyThemeValue;
  accentColor: string;
  logoBase64: string;
  signatureBase64: string;
  compactDensity: boolean;
  showDocumentWatermark: boolean;
  brandHeaderStyle: 'classic' | 'modern' | 'minimal';
}

export interface GeneralOperationsSettings {
  businessHoursWeekday: string;
  businessHoursSaturday: string;
  closedOnSundays: boolean;
  defaultJobPriority: 'low' | 'normal' | 'high' | 'urgent';
  defaultTurnaroundHours: number;
  autoAssignJobs: boolean;
  defaultDeliveryMethod: 'pickup' | 'local_delivery' | 'courier';
  requireCustomerPoForCreditJobs: boolean;
  allowWalkInQuickJobs: boolean;
}

export interface FinancialYearsSettings {
  fiscalYearStartMonth: number;
  closingDate: string;
  enforcePeriodChecklist: boolean;
  autoLockClosedPeriods: boolean;
  yearEndRetainedEarningsAccountCode: string;
}

export interface CurrenciesSettings {
  baseCurrency: string;
  currencySymbol: string;
  decimalPlaces: 2 | 3 | 4;
  roundingMode: 'HALF_EVEN' | 'HALF_UP';
  accountingMethod: 'accrual' | 'cash';
  allowMultiCurrency: boolean;
  autoApplyLatestFxRate: boolean;
}

export interface ChartOfAccountsSettings {
  defaultDepositAccountId: string;
  defaultArAccountCode: string;
  defaultApAccountCode: string;
  defaultSalesAccountCode: string;
  defaultCogsAccountCode: string;
  defaultInventoryAccountCode: string;
  defaultTaxPayableAccountCode: string;
  walletLiabilityAccountCode: string;
}

export interface PaymentDetailsSettings {
  defaultPaymentTerms: string;
  acceptedMethods: {
    cash: boolean;
    mobile_money: boolean;
    card: boolean;
    bank_transfer: boolean;
    wallet: boolean;
    on_account: boolean;
  };
  defaultPaymentInstructions: string;
  paymentReferenceFormat: string;
}

export interface SalesPosSettings {
  defaultWalkInName: string;
  defaultReceiptCopies: number;
  autoPrintReceipt: boolean;
  defaultSendWhatsAppReceipt: boolean;
  allowDiscountOverrideInPos: boolean;
  allowPriceOverrideInPos: boolean;
  requireShiftOpenForPos: boolean;
  barcodeScanAutoAdd: boolean;
  allowSplitPayments: boolean;
  itemPictureDisplayMode: ItemPictureDisplayMode;
  posPictureLayout: PosPictureLayout;
  showMissingPicturePlaceholder: boolean;
  autoOptimizeItemPictures: boolean;
  showPicturesInPosVariantPicker: boolean;
  posItemsPerRow: number;
}

export interface CustomersSuppliersSettings {
  defaultCustomerCreditLimit: number;
  defaultCustomerTerms: string;
  defaultSupplierTerms: string;
  defaultCustomerClassification: 'individual' | 'school' | 'corporate' | 'wholesale' | 'government' | 'reseller' | 'retail' | 'ngo';
  enforceCreditLimitOnInvoices: boolean;
  allowSchoolDepartmentSplitBilling: boolean;
  autoCreateCustomerWallet: boolean;
  requireSupplierTaxId: boolean;
  sigDefaultAnnualInterestPct: number;
}

export const PAYMENT_TERMS_OPTIONS = [
  'Due on Receipt',
  'Net 7',
  'Net 15',
  'Net 30',
  'Net 45',
  'Net 60',
] as const;

export interface DiscountTaxRulesSettings {
  salesTaxRate: number;
  defaultTaxCode: string;
  taxCalculationMode: 'exclusive' | 'inclusive';
  /** @deprecated Governed centrally under #17 Pricing Policies (pricingRules). Retained only for backward-compatible reads. */
  allowLineDiscounts: boolean;
  /** @deprecated Governed centrally under #17 Pricing Policies (pricingRules). Retained only for backward-compatible reads. */
  maxCashierDiscountPercent: number;
  /** @deprecated Governed centrally under #17 Pricing Policies (pricingRules). Retained only for backward-compatible reads. */
  maxManagerDiscountPercent: number;
  /** @deprecated Governed centrally under #17 Pricing Policies (pricingRules). Retained only for backward-compatible reads. */
  stackPromotionsWithReferral: boolean;
}

export interface TransactionPoliciesSettings {
  allowCreditSales: boolean;
  paymentAllocationOrder: 'oldest_first' | 'manual' | 'largest_first';
  allowInvoiceCancellationBeforePayment: boolean;
  requireApprovalForRefunds: boolean;
  refundWindowDays: number;
  voidWindowDays: number;
  requireReasonOnReversal: boolean;
}

export interface InventorySettings {
  valuationMethod: 'weighted_average' | 'fifo';
  allowNegativeStock: boolean;
  defaultLowStockThreshold: number;
  defaultReorderPoint: number;
  enforceStockCountApproval: boolean;
  autoClassifyConsumables: boolean;
  defaultConsumptionPosting: 'immediate_issue' | 'on_completion';
}

export interface LocationsSettings {
  defaultWarehouseCode: string;
  requireLocationOnTransfers: boolean;
  allowCrossLocationFulfillment: boolean;
  multiSiteEnabled: boolean;
}

export interface ContractAssessmentTypeSetting {
  id: string;
  name: string;
  pagesPerLearner: number;
  amountPerLearner: number;
}

export interface ProductionSettings {
  defaultWastageAllowancePct: number;
  requireBomCheckBeforeStart: boolean;
  requireQcBeforeCompletion: boolean;
  qcSampleRatePct: number;
  defaultExamTeacherCopies: number;
  autoConsumeMaterialOnCompletion: boolean;
  jobCostingMethod: 'actual' | 'standard';
  extraTypingFinishingPerPage: number;
  manualSellingPricePerSheet: number;
  assessmentTypes: ContractAssessmentTypeSetting[];
}

export interface FinishingSettings {
  requireFinishingApprovalForCustom: boolean;
  defaultFinishingTurnaroundHours: number;
}

export interface ProfitMarkupsSettings {
  defaultGlobalMarkupPct: number;
  defaultCalculationMethod: 'cost_plus' | 'gross_margin';
  allowLineItemMarkupOverride: boolean;
  warnBelowTargetMargin: boolean;
}

export type PricingPrecedenceMode =
  | 'deterministic_7_tier'
  | 'customer_specific'
  | 'tier_volume'
  | 'product_rule'
  | 'markup_default'
  | 'lowest_price';

export type DiscountStackingPolicy =
  | 'highest_precedence'
  | 'best_for_customer'
  | 'stack_compatible'
  | 'no_stacking';

export type PromotionCompatibilityPolicy =
  | 'exclusive'
  | 'stack_with_segment'
  | 'stack_with_volume'
  | 'stack_all_capped';

export type QuantityDiscountPolicy =
  | 'apply_best_tier'
  | 'apply_matching_bracket'
  | 'disabled';

export type AdjustmentApplicationOrder = 'before_discount' | 'after_discount';

export interface PricingRulesSettings {
  pricingPoliciesActive: boolean;
  enforceMinimumSellingPrice: boolean;
  defaultMinimumMarginPct: number;
  pricingPrecedence: PricingPrecedenceMode;
  blockBelowCostSales: boolean;
  allowBelowCostWithApproval: boolean;
  discountStackingPolicy: DiscountStackingPolicy;
  adjustmentApplicationOrder: AdjustmentApplicationOrder;
  maxStackedDiscountPct: number;
  allowManualDiscounts: boolean;
  maxManualDiscountPct: number;
  allowManualPriceOverrides: boolean;
  promotionCompatibility: PromotionCompatibilityPolicy;
  quantityDiscountPolicy: QuantityDiscountPolicy;
  approvalThresholdDiscountPct: number;
  approvalThresholdPriceReductionPct: number;
  approvalThresholdBelowMarginPct: number;
  requireMakerCheckerForApprovals: boolean;
  exceptionalPricingRoles: string[];
  defaultPricingBehavior: 'standard_price' | 'cost_plus_markup' | 'require_price_list';
  branchPolicyInheritance: 'inherit_head_office' | 'allow_branch_override';
  policyEffectiveFrom: string | null;
}

export interface TransportSettings {
  enableTransportAllocation: boolean;
  defaultAllocationMethod: 'flat_per_job' | 'per_km' | 'per_kg' | 'percent_of_subtotal' | 'zone';
  allocateTransportToJobCost: boolean;
  defaultDeliveryFee: number;
}

export interface PdfTemplatesSettings {
  engine: 'Standard' | 'Advanced' | 'Custom' | 'Classic' | 'Modern' | 'Professional' | 'Clean';
  accentColor: string;
  fontFamily: 'Helvetica' | 'Courier' | 'Times-Roman' | 'Comic Sans MS';
  companyNameFontSize: number;
  bodyFontSize: number;
  transactionFontSize: number;
  statementFontSize: number;
  logoWidth: number;
  transactionLogoWidthMm: number;
  statementLogoWidthMm: number;
  showCompanyLogo: boolean;
  showSignature: boolean;
  showPaymentTerms: boolean;
  showDueDate: boolean;
  showOutstandingAndWalletBalances: boolean;
  showAccountSummary: boolean;
  showConversionHistory: boolean;
  defaultFooterText: string;
  enabledDocuments: {
    quotation: boolean;
    invoice: boolean;
    receipt: boolean;
    deliveryNote: boolean;
    creditNote: boolean;
    purchaseOrder: boolean;
  };
  securityFooter?: DocumentSecurityFooterSettings;
}

export const DEFAULT_BUSINESS_PHASE = 8;

export type NumberingTemplateId =
  | 'phase_year'
  | 'full_year_month'
  | 'full_year'
  | 'sequential'
  | 'short_year_month'
  | 'company_prefix_year';

export type NumberingTransitionFrequency =
  | 'monthly'
  | 'calendar_yearly'
  | 'financial_year'
  | 'never';

export interface NumberingTemplateDefinition {
  id: NumberingTemplateId;
  code: 'A' | 'B' | 'C' | 'D' | 'E' | 'F';
  name: string;
  shortName: string;
  description: string;
  docPattern: string;
  skuPattern: string;
  sampleDoc: string;
  sampleSku: string;
  usesPhase: boolean;
  usesCompanyPrefix: boolean;
  recommendedFrequency: NumberingTransitionFrequency;
  defaultPadding: number;
}

export const NUMBERING_TEMPLATES: NumberingTemplateDefinition[] = [
  {
    id: 'phase_year',
    code: 'A',
    name: 'Phase + Year',
    shortName: 'Phase + FY',
    description: 'Combines your manual business phase with the active financial year.',
    docPattern: '{ID}-P{PHASE}{YY}-{SEQ}',
    skuPattern: 'P{PHASE}{YY}-SKU-{SEQ}',
    sampleDoc: 'INV-P827-0001',
    sampleSku: 'P827-SKU-0001',
    usesPhase: true,
    usesCompanyPrefix: false,
    recommendedFrequency: 'financial_year',
    defaultPadding: 4,
  },
  {
    id: 'full_year_month',
    code: 'B',
    name: 'Full Year + Month',
    shortName: 'YYYY-MM',
    description: 'Resets cleanly each calendar month with full year and month.',
    docPattern: '{ID}-{YYYY}-{MM}-{SEQ}',
    skuPattern: 'SKU-{YYYY}-{MM}-{SEQ}',
    sampleDoc: 'INV-2027-01-0001',
    sampleSku: 'SKU-2027-01-0001',
    usesPhase: false,
    usesCompanyPrefix: false,
    recommendedFrequency: 'monthly',
    defaultPadding: 4,
  },
  {
    id: 'full_year',
    code: 'C',
    name: 'Full Year',
    shortName: 'YYYY',
    description: 'Clean annual sequence stamped with the four-digit year.',
    docPattern: '{ID}-{YYYY}-{SEQ}',
    skuPattern: 'SKU-{YYYY}-{SEQ}',
    sampleDoc: 'INV-2027-0001',
    sampleSku: 'SKU-2027-0001',
    usesPhase: false,
    usesCompanyPrefix: false,
    recommendedFrequency: 'calendar_yearly',
    defaultPadding: 4,
  },
  {
    id: 'sequential',
    code: 'D',
    name: 'Sequential',
    shortName: 'Simple',
    description: 'Continuous running numbers with no date or period code.',
    docPattern: '{ID}-{SEQ}',
    skuPattern: 'SKU-{SEQ}',
    sampleDoc: 'INV-000001',
    sampleSku: 'SKU-000001',
    usesPhase: false,
    usesCompanyPrefix: false,
    recommendedFrequency: 'never',
    defaultPadding: 6,
  },
  {
    id: 'short_year_month',
    code: 'E',
    name: 'Short Year + Month',
    shortName: 'YYMM',
    description: 'Compact four-digit year-month code ideal for high-volume docs.',
    docPattern: '{ID}-{YY}{MM}-{SEQ}',
    skuPattern: 'SKU-{YY}{MM}-{SEQ}',
    sampleDoc: 'INV-2701-0001',
    sampleSku: 'SKU-2701-0001',
    usesPhase: false,
    usesCompanyPrefix: false,
    recommendedFrequency: 'monthly',
    defaultPadding: 4,
  },
  {
    id: 'company_prefix_year',
    code: 'F',
    name: 'Company Prefix + Year',
    shortName: 'CO-ID-YY',
    description: 'Leads with your company abbreviation before the document identity.',
    docPattern: '{CO}-{ID}-{YY}-{SEQ}',
    skuPattern: '{CO}-SKU-{YY}-{SEQ}',
    sampleDoc: 'PP-INV-27-0001',
    sampleSku: 'PP-SKU-27-0001',
    usesPhase: false,
    usesCompanyPrefix: true,
    recommendedFrequency: 'financial_year',
    defaultPadding: 4,
  },
];

export const NUMBERING_TRANSITION_FREQUENCIES: Array<{
  id: NumberingTransitionFrequency;
  label: string;
  description: string;
}> = [
  {
    id: 'monthly',
    label: 'Monthly',
    description: 'Starts a new period automatically on the 1st of each calendar month.',
  },
  {
    id: 'calendar_yearly',
    label: 'Calendar Yearly',
    description: 'Starts a new period automatically on January 1st each year.',
  },
  {
    id: 'financial_year',
    label: 'Financial Year',
    description: 'Transitions automatically whenever the tenant’s active ERP financial year changes.',
  },
  {
    id: 'never',
    label: 'Never',
    description: 'Continues running sequences without automatic period resets.',
  },
];

export interface ActiveFinancialYearSummary {
  id: number;
  code: string;
  label: string;
  year: number | null;
  shortYear: string | null;
  startDate: string;
  endDate: string;
  status: 'open' | 'soft_closed' | 'closed';
  designCode: string;
}

export interface NextNumberingPeriodPreview {
  periodKey: string;
  periodLabel: string;
  designCode: string;
  sampleInvoice: string;
  sampleSku: string;
}

export interface ActiveNumberingPeriod {
  template: NumberingTemplateId;
  transitionFrequency: NumberingTransitionFrequency;
  periodKey: string;
  periodLabel: string;
  year: number | null;
  shortYear: string | null;
  month: number | null;
  shortMonth: string | null;
  startDate: string | null;
  endDate: string | null;
  timezone: string;
  source: 'financial_year' | 'calendar' | 'never';
  financialYearId: number | null;
  financialYearCode: string | null;
  designCode: string;
  nextPeriodPreview: NextNumberingPeriodPreview | null;
}

export interface DocumentNumberingSettings {
  template: NumberingTemplateId;
  transitionFrequency: NumberingTransitionFrequency;
  phase: number;
  companyPrefix: string;
  unifiedDesign: string;
  invoicePrefix: string;
  salesReceiptPrefix: string;
  quotePrefix: string;
  creditNotePrefix: string;
  receiptPrefix: string;
  deliveryNotePrefix: string;
  purchaseOrderPrefix: string;
  billPrefix: string;
  jobPrefix: string;
  posPrefix: string;
  zeroPadding: number;
  resetYearly: boolean;
  quoteValidityDays: number;
  enableQrVerification: boolean;
  documentTerminology: {
    quoteLabel: string;
    invoiceLabel: string;
    receiptLabel: string;
    deliveryNoteLabel: string;
  };
}

export function normalizeBusinessPhase(raw: unknown, fallback = DEFAULT_BUSINESS_PHASE): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  const intVal = Math.trunc(n);
  if (intVal < 1) return fallback;
  return Math.min(999, intVal);
}

/**
 * Extracts the financial year strictly from an ERP financial_years record.
 * Never falls back to the computer's calendar year.
 */
export function extractFinancialYearDigits(
  fy:
    | {
        code?: string | null;
        label?: string | null;
        startDate?: string | null;
        endDate?: string | null;
      }
    | null
    | undefined
): { year: number | null; shortYear: string | null } {
  if (!fy) return { year: null, shortYear: null };
  const fromEnd = String(fy.endDate || '').trim().match(/^(\d{4})-\d{2}-\d{2}/);
  if (fromEnd) {
    const year = Number(fromEnd[1]);
    return { year, shortYear: String(year).slice(-2).padStart(2, '0') };
  }
  const fromStart = String(fy.startDate || '').trim().match(/^(\d{4})-\d{2}-\d{2}/);
  if (fromStart) {
    const year = Number(fromStart[1]);
    return { year, shortYear: String(year).slice(-2).padStart(2, '0') };
  }
  const fromCode = String(fy.code || '').match(/\b((?:19|20)\d{2})\b/);
  if (fromCode) {
    const year = Number(fromCode[1]);
    return { year, shortYear: String(year).slice(-2).padStart(2, '0') };
  }
  const fromLabel = String(fy.label || '').match(/\b((?:19|20)\d{2})\b/);
  if (fromLabel) {
    const year = Number(fromLabel[1]);
    return { year, shortYear: String(year).slice(-2).padStart(2, '0') };
  }
  return { year: null, shortYear: null };
}

/**
 * Builds the canonical automatic design code: P{PHASE}{FINANCIAL_YEAR_LAST_TWO_DIGITS}.
 * Examples: Phase 8 + FY 2027 = P827, Phase 9 + FY 2028 = P928, Phase 10 + FY 2029 = P1029.
 * Never substitutes the computer's calendar year when financialYear is unavailable.
 */
export function buildPhaseDesignCode(
  phase: number | null | undefined,
  financialYear: number | null | undefined
): string {
  if (financialYear === null || financialYear === undefined || !Number.isFinite(Number(financialYear))) {
    return '';
  }
  const fyInt = Math.trunc(Number(financialYear));
  if (fyInt < 1900 || fyInt > 9999) return '';
  const cleanPhase = normalizeBusinessPhase(phase);
  const shortYear = String(fyInt).slice(-2).padStart(2, '0');
  return `P${cleanPhase}${shortYear}`;
}

export function normalizeUnifiedDesign(raw: unknown): string {
  return String(raw ?? '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9/-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24);
}

export function formatUnifiedDocumentNumber(
  identityPrefix: string,
  unifiedDesign: string | null | undefined,
  sequence: number | string,
  zeroPadding = 4
): string {
  const cleanPrefix = String(identityPrefix || 'DOC')
    .trim()
    .toUpperCase()
    .replace(/-+$/g, '') || 'DOC';
  const cleanDesign = normalizeUnifiedDesign(unifiedDesign);
  const width = Math.min(8, Math.max(3, Number(zeroPadding) || 4));
  const seqStr =
    typeof sequence === 'number'
      ? String(Math.max(0, Math.trunc(sequence))).padStart(width, '0')
      : String(sequence).trim();
  return cleanDesign ? `${cleanPrefix}-${cleanDesign}-${seqStr}` : `${cleanPrefix}-${seqStr}`;
}

/**
 * Formats inventory SKUs using the special unified pattern: {DESIGN}-SKU-{SEQUENCE}.
 * Example: P827-SKU-0001.
 */
export function formatUnifiedSkuNumber(
  unifiedDesign: string | null | undefined,
  sequence: number | string,
  zeroPadding = 4
): string {
  const cleanDesign = normalizeUnifiedDesign(unifiedDesign);
  const width = Math.min(8, Math.max(3, Number(zeroPadding) || 4));
  const seqStr =
    typeof sequence === 'number'
      ? String(Math.max(0, Math.trunc(sequence))).padStart(width, '0')
      : String(sequence).trim();
  return cleanDesign ? `${cleanDesign}-SKU-${seqStr}` : `SKU-${seqStr}`;
}

const VALID_TEMPLATE_IDS = new Set<NumberingTemplateId>([
  'phase_year',
  'full_year_month',
  'full_year',
  'sequential',
  'short_year_month',
  'company_prefix_year',
]);

const VALID_FREQUENCY_IDS = new Set<NumberingTransitionFrequency>([
  'monthly',
  'calendar_yearly',
  'financial_year',
  'never',
]);

export function normalizeNumberingTemplate(
  raw: unknown,
  fallback: NumberingTemplateId = 'phase_year'
): NumberingTemplateId {
  const s = String(raw ?? '').trim().toLowerCase() as NumberingTemplateId;
  return VALID_TEMPLATE_IDS.has(s) ? s : fallback;
}

export function normalizeTransitionFrequency(
  raw: unknown,
  fallback: NumberingTransitionFrequency = 'financial_year'
): NumberingTransitionFrequency {
  const s = String(raw ?? '').trim().toLowerCase() as NumberingTransitionFrequency;
  return VALID_FREQUENCY_IDS.has(s) ? s : fallback;
}

export function normalizeCompanyAbbreviation(raw: unknown, fallbackName = ''): string {
  const cleaned = String(raw ?? '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 10);
  if (cleaned) return cleaned;
  const fromName = String(fallbackName || '')
    .replace(/[^A-Za-z0-9\s]/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map(word => word[0].toUpperCase())
    .join('')
    .slice(0, 4);
  return fromName || 'CO';
}

export function getNumberingTemplateDefinition(
  template: NumberingTemplateId | string | null | undefined
): NumberingTemplateDefinition {
  const id = normalizeNumberingTemplate(template);
  return NUMBERING_TEMPLATES.find(t => t.id === id) || NUMBERING_TEMPLATES[0];
}

/**
 * Resolves calendar year/month/day in the tenant's configured IANA timezone.
 */
export function getTenantLocalDateParts(
  timezone: string | null | undefined,
  referenceDate: Date = new Date()
): { year: number; shortYear: string; month: number; shortMonth: string; day: number; timezone: string } {
  const fallbackTz = 'UTC';
  const requestedTz = String(timezone || '').trim() || 'Africa/Blantyre';
  let resolvedTz = requestedTz;
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: requestedTz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(referenceDate);
  } catch {
    resolvedTz = fallbackTz;
    parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: fallbackTz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(referenceDate);
  }
  const map = new Map(parts.map(p => [p.type, p.value]));
  const year = Number(map.get('year')) || referenceDate.getUTCFullYear();
  const month = Number(map.get('month')) || referenceDate.getUTCMonth() + 1;
  const day = Number(map.get('day')) || referenceDate.getUTCDate();
  return {
    year,
    shortYear: String(year).slice(-2).padStart(2, '0'),
    month,
    shortMonth: String(month).padStart(2, '0'),
    day,
    timezone: resolvedTz,
  };
}

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

function escapeRegexLiteral(raw: string): string {
  return raw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function formatSeqValue(sequence: number | string, zeroPadding: number): string {
  const width = Math.min(8, Math.max(3, Number(zeroPadding) || 4));
  return typeof sequence === 'number'
    ? String(Math.max(0, Math.trunc(sequence))).padStart(width, '0')
    : String(sequence).trim();
}

export interface NumberingFormatInput {
  template: NumberingTemplateId;
  identityPrefix?: string;
  designCode?: string | null;
  phase?: number | null;
  companyPrefix?: string | null;
  year?: number | null;
  month?: number | null;
  sequence: number | string;
  zeroPadding?: number;
}

/**
 * Single centralized formatter for all standard documents across templates A-F.
 */
export function formatDocumentNumberWithConfig(input: NumberingFormatInput): string {
  const template = normalizeNumberingTemplate(input.template);
  const cleanId =
    String(input.identityPrefix || 'DOC')
      .trim()
      .toUpperCase()
      .replace(/-+$/g, '') || 'DOC';
  const seqStr = formatSeqValue(input.sequence, input.zeroPadding ?? 4);
  const yearNum = input.year && Number.isFinite(Number(input.year)) ? Math.trunc(Number(input.year)) : null;
  const yyyy = yearNum ? String(yearNum) : '';
  const yy = yearNum ? String(yearNum).slice(-2).padStart(2, '0') : '';
  const monthNum =
    input.month && Number.isFinite(Number(input.month))
      ? Math.min(12, Math.max(1, Math.trunc(Number(input.month))))
      : null;
  const mm = monthNum ? String(monthNum).padStart(2, '0') : '';
  const cleanCompany = normalizeCompanyAbbreviation(input.companyPrefix || '');

  switch (template) {
    case 'phase_year': {
      const design = normalizeUnifiedDesign(
        input.designCode || buildPhaseDesignCode(input.phase, yearNum)
      );
      return design ? `${cleanId}-${design}-${seqStr}` : `${cleanId}-${seqStr}`;
    }
    case 'full_year_month':
      return yyyy && mm ? `${cleanId}-${yyyy}-${mm}-${seqStr}` : `${cleanId}-${seqStr}`;
    case 'full_year':
      return yyyy ? `${cleanId}-${yyyy}-${seqStr}` : `${cleanId}-${seqStr}`;
    case 'sequential':
      return `${cleanId}-${seqStr}`;
    case 'short_year_month':
      return yy && mm ? `${cleanId}-${yy}${mm}-${seqStr}` : `${cleanId}-${seqStr}`;
    case 'company_prefix_year':
      return yy ? `${cleanCompany}-${cleanId}-${yy}-${seqStr}` : `${cleanCompany}-${cleanId}-${seqStr}`;
  }
}

/**
 * Single centralized formatter for Inventory SKUs across templates A-F.
 * For Phase + Year (Design A), SKU always follows P{PHASE}{YY}-SKU-{SEQUENCE}.
 */
export function formatSkuNumberWithConfig(input: Omit<NumberingFormatInput, 'identityPrefix'>): string {
  const template = normalizeNumberingTemplate(input.template);
  const seqStr = formatSeqValue(input.sequence, input.zeroPadding ?? 4);
  const yearNum = input.year && Number.isFinite(Number(input.year)) ? Math.trunc(Number(input.year)) : null;
  const yyyy = yearNum ? String(yearNum) : '';
  const yy = yearNum ? String(yearNum).slice(-2).padStart(2, '0') : '';
  const monthNum =
    input.month && Number.isFinite(Number(input.month))
      ? Math.min(12, Math.max(1, Math.trunc(Number(input.month))))
      : null;
  const mm = monthNum ? String(monthNum).padStart(2, '0') : '';
  const cleanCompany = normalizeCompanyAbbreviation(input.companyPrefix || '');

  switch (template) {
    case 'phase_year': {
      const design = normalizeUnifiedDesign(
        input.designCode || buildPhaseDesignCode(input.phase, yearNum)
      );
      return design ? `${design}-SKU-${seqStr}` : `SKU-${seqStr}`;
    }
    case 'full_year_month':
      return yyyy && mm ? `SKU-${yyyy}-${mm}-${seqStr}` : `SKU-${seqStr}`;
    case 'full_year':
      return yyyy ? `SKU-${yyyy}-${seqStr}` : `SKU-${seqStr}`;
    case 'sequential':
      return `SKU-${seqStr}`;
    case 'short_year_month':
      return yy && mm ? `SKU-${yy}${mm}-${seqStr}` : `SKU-${seqStr}`;
    case 'company_prefix_year':
      return yy ? `${cleanCompany}-SKU-${yy}-${seqStr}` : `${cleanCompany}-SKU-${seqStr}`;
  }
}

/**
 * Builds the PostgreSQL regex capturing the numeric sequence tail for a document pattern.
 */
export function buildDocumentNumberMatchRegex(input: Omit<NumberingFormatInput, 'sequence'>): string {
  const sample = formatDocumentNumberWithConfig({
    ...input,
    sequence: '__SEQ__',
  });
  return `^${escapeRegexLiteral(sample).replace('__SEQ__', '([0-9]+)')}$`;
}

/**
 * Builds the PostgreSQL regex capturing the numeric sequence tail for an SKU pattern.
 */
export function buildSkuNumberMatchRegex(
  input: Omit<NumberingFormatInput, 'identityPrefix' | 'sequence'>
): string {
  const sample = formatSkuNumberWithConfig({
    ...input,
    sequence: '__SEQ__',
  });
  return `^${escapeRegexLiteral(sample).replace('__SEQ__', '([0-9]+)')}$`;
}

/**
 * Computes the complete active period context (display tokens, sequence bucket key,
 * and next-period preview) for a tenant configuration.
 *
 * Strictly preserves:
 * - For `financial_year` frequency or `phase_year` template, financial year is obtained
 *   solely from the ERP's active `financial_years` record (never the computer's calendar year).
 * - For `monthly` and `calendar_yearly`, dates use the tenant's configured IANA timezone.
 */
export function resolveNumberingPeriodContext(params: {
  template: NumberingTemplateId;
  transitionFrequency: NumberingTransitionFrequency;
  phase?: number | null;
  companyPrefix?: string | null;
  zeroPadding?: number;
  invoicePrefix?: string;
  timezone?: string | null;
  activeFinancialYear?: ActiveFinancialYearSummary | null;
  referenceDate?: Date;
}): ActiveNumberingPeriod {
  const template = normalizeNumberingTemplate(params.template);
  const transitionFrequency = normalizeTransitionFrequency(params.transitionFrequency);
  const phase = normalizeBusinessPhase(params.phase ?? DEFAULT_BUSINESS_PHASE);
  const companyPrefix = normalizeCompanyAbbreviation(params.companyPrefix || '');
  const zeroPadding = Math.min(8, Math.max(3, Number(params.zeroPadding) || 4));
  const invoicePrefix = (params.invoicePrefix || 'INV').trim().toUpperCase() || 'INV';
  const local = getTenantLocalDateParts(params.timezone, params.referenceDate);
  const fy = params.activeFinancialYear || null;

  const fyYear = fy?.year ?? null;
  const fyShortYear = fyYear ? String(fyYear).slice(-2).padStart(2, '0') : null;

  // Determine the display year & month strictly by source policy.
  let year: number | null = null;
  let shortYear: string | null = null;
  let month: number | null = null;
  let shortMonth: string | null = null;
  let startDate: string | null = null;
  let endDate: string | null = null;
  let source: 'financial_year' | 'calendar' | 'never' = 'calendar';
  let periodLabel = '';
  let periodKey = '';
  let designCode = '';

  if (template === 'phase_year') {
    // Phase + Year always pulls its FY component from the ERP financial year.
    year = fyYear;
    shortYear = fyShortYear;
    startDate = fy?.startDate ?? null;
    endDate = fy?.endDate ?? null;
    source = transitionFrequency === 'never' ? 'never' : 'financial_year';
    designCode = year ? buildPhaseDesignCode(phase, year) : '';
    if (!designCode) {
      periodKey = 'AWAITING_FY';
      periodLabel = 'No active financial year configured';
    } else if (transitionFrequency === 'monthly') {
      month = local.month;
      shortMonth = local.shortMonth;
      periodKey = `${designCode}-M${local.year}${local.shortMonth}`;
      periodLabel = `${designCode} · ${MONTH_NAMES[local.month - 1]} ${local.year}`;
    } else if (transitionFrequency === 'calendar_yearly') {
      periodKey = `${designCode}-CY${local.year}`;
      periodLabel = `${designCode} · Calendar ${local.year}`;
    } else if (transitionFrequency === 'never') {
      periodKey = `${designCode}-NEVER`;
      periodLabel = `${designCode} · Continuous (no reset)`;
    } else {
      // Backward-compatible sequence key matching migration 0186 (e.g. 'P827').
      periodKey = designCode;
      periodLabel = `FY ${year}${fy?.code && fy.code !== `FY${year}` ? ` (${fy.code})` : ''}`;
    }
  } else if (transitionFrequency === 'financial_year') {
    year = fyYear;
    shortYear = fyShortYear;
    month = local.month;
    shortMonth = local.shortMonth;
    startDate = fy?.startDate ?? null;
    endDate = fy?.endDate ?? null;
    source = 'financial_year';
    if (!year) {
      periodKey = `${template}:AWAITING_FY`;
      periodLabel = 'No active financial year configured';
      designCode = '';
    } else if (template === 'full_year') {
      periodKey = `FY${year}`;
      designCode = String(year);
      periodLabel = `FY ${year}`;
    } else if (template === 'full_year_month') {
      periodKey = `FY${year}-${shortMonth}`;
      designCode = `${year}-${shortMonth}`;
      periodLabel = `FY ${year} · ${MONTH_NAMES[local.month - 1]}`;
    } else if (template === 'short_year_month') {
      periodKey = `FY${shortYear}${shortMonth}`;
      designCode = `${shortYear}${shortMonth}`;
      periodLabel = `FY ${year} · ${MONTH_NAMES[local.month - 1]}`;
    } else if (template === 'company_prefix_year') {
      periodKey = `${companyPrefix}-FY${shortYear}`;
      designCode = `${companyPrefix}-${shortYear}`;
      periodLabel = `${companyPrefix} · FY ${year}`;
    } else {
      periodKey = `SEQ-FY${year}`;
      designCode = '';
      periodLabel = `FY ${year} (Sequential)`;
    }
  } else if (transitionFrequency === 'monthly') {
    year = local.year;
    shortYear = local.shortYear;
    month = local.month;
    shortMonth = local.shortMonth;
    source = 'calendar';
    const lastDay = new Date(Date.UTC(local.year, local.month, 0)).getUTCDate();
    startDate = `${local.year}-${local.shortMonth}-01`;
    endDate = `${local.year}-${local.shortMonth}-${String(lastDay).padStart(2, '0')}`;
    periodLabel = `${MONTH_NAMES[local.month - 1]} ${local.year}`;
    if (template === 'full_year_month') {
      periodKey = `${local.year}-${local.shortMonth}`;
      designCode = `${local.year}-${local.shortMonth}`;
    } else if (template === 'short_year_month') {
      periodKey = `${local.shortYear}${local.shortMonth}`;
      designCode = `${local.shortYear}${local.shortMonth}`;
    } else if (template === 'full_year') {
      periodKey = `${local.year}-${local.shortMonth}`;
      designCode = String(local.year);
    } else if (template === 'company_prefix_year') {
      periodKey = `${companyPrefix}-${local.year}-${local.shortMonth}`;
      designCode = `${companyPrefix}-${local.shortYear}`;
    } else {
      periodKey = `SEQ-${local.year}-${local.shortMonth}`;
      designCode = '';
    }
  } else if (transitionFrequency === 'calendar_yearly') {
    year = local.year;
    shortYear = local.shortYear;
    month = local.month;
    shortMonth = local.shortMonth;
    source = 'calendar';
    startDate = `${local.year}-01-01`;
    endDate = `${local.year}-12-31`;
    periodLabel = `Calendar Year ${local.year}`;
    if (template === 'full_year') {
      periodKey = String(local.year);
      designCode = String(local.year);
    } else if (template === 'full_year_month') {
      periodKey = `CY${local.year}-${local.shortMonth}`;
      designCode = `${local.year}-${local.shortMonth}`;
    } else if (template === 'short_year_month') {
      periodKey = `CY${local.shortYear}${local.shortMonth}`;
      designCode = `${local.shortYear}${local.shortMonth}`;
    } else if (template === 'company_prefix_year') {
      periodKey = `${companyPrefix}-${local.shortYear}`;
      designCode = `${companyPrefix}-${local.shortYear}`;
    } else {
      periodKey = `SEQ-CY${local.year}`;
      designCode = '';
    }
  } else {
    // 'never' — continuous sequence with no automatic period resets.
    source = 'never';
    year = fyYear ?? local.year;
    shortYear = String(year).slice(-2).padStart(2, '0');
    month = local.month;
    shortMonth = local.shortMonth;
    periodLabel = 'Continuous (Never resets)';
    if (template === 'sequential') {
      periodKey = 'SEQ';
      designCode = '';
    } else if (template === 'company_prefix_year') {
      periodKey = `${companyPrefix}-NEVER`;
      designCode = `${companyPrefix}-${shortYear}`;
    } else if (template === 'full_year') {
      periodKey = `FY${year}-NEVER`;
      designCode = String(year);
    } else if (template === 'full_year_month') {
      periodKey = `YM-NEVER`;
      designCode = `${year}-${shortMonth}`;
    } else {
      periodKey = `SY-NEVER`;
      designCode = `${shortYear}${shortMonth}`;
    }
  }

  // Compute Next Period Preview when an automatic transition is enabled.
  let nextPeriodPreview: NextNumberingPeriodPreview | null = null;
  if (transitionFrequency === 'monthly') {
    const nextMonthNum = local.month === 12 ? 1 : local.month + 1;
    const nextYearNum = local.month === 12 ? local.year + 1 : local.year;
    const nextShortMonth = String(nextMonthNum).padStart(2, '0');
    const nextShortYear = String(nextYearNum).slice(-2).padStart(2, '0');
    const nextDesign =
      template === 'phase_year'
        ? designCode
        : template === 'full_year_month'
        ? `${nextYearNum}-${nextShortMonth}`
        : template === 'short_year_month'
        ? `${nextShortYear}${nextShortMonth}`
        : template === 'full_year'
        ? String(nextYearNum)
        : template === 'company_prefix_year'
        ? `${companyPrefix}-${nextShortYear}`
        : '';
    nextPeriodPreview = {
      periodKey:
        template === 'phase_year'
          ? `${designCode}-M${nextYearNum}${nextShortMonth}`
          : `${nextYearNum}-${nextShortMonth}`,
      periodLabel: `${MONTH_NAMES[nextMonthNum - 1]} ${nextYearNum}`,
      designCode: nextDesign,
      sampleInvoice: formatDocumentNumberWithConfig({
        template,
        identityPrefix: invoicePrefix,
        designCode: nextDesign,
        phase,
        companyPrefix,
        year: template === 'phase_year' ? year : nextYearNum,
        month: nextMonthNum,
        sequence: 1,
        zeroPadding,
      }),
      sampleSku: formatSkuNumberWithConfig({
        template,
        designCode: nextDesign,
        phase,
        companyPrefix,
        year: template === 'phase_year' ? year : nextYearNum,
        month: nextMonthNum,
        sequence: 1,
        zeroPadding,
      }),
    };
  } else if (transitionFrequency === 'calendar_yearly') {
    const nextYearNum = local.year + 1;
    const nextShortYear = String(nextYearNum).slice(-2).padStart(2, '0');
    const nextDesign =
      template === 'phase_year'
        ? designCode
        : template === 'full_year'
        ? String(nextYearNum)
        : template === 'full_year_month'
        ? `${nextYearNum}-01`
        : template === 'short_year_month'
        ? `${nextShortYear}01`
        : template === 'company_prefix_year'
        ? `${companyPrefix}-${nextShortYear}`
        : '';
    nextPeriodPreview = {
      periodKey: String(nextYearNum),
      periodLabel: `Calendar Year ${nextYearNum}`,
      designCode: nextDesign,
      sampleInvoice: formatDocumentNumberWithConfig({
        template,
        identityPrefix: invoicePrefix,
        designCode: nextDesign,
        phase,
        companyPrefix,
        year: template === 'phase_year' ? year : nextYearNum,
        month: 1,
        sequence: 1,
        zeroPadding,
      }),
      sampleSku: formatSkuNumberWithConfig({
        template,
        designCode: nextDesign,
        phase,
        companyPrefix,
        year: template === 'phase_year' ? year : nextYearNum,
        month: 1,
        sequence: 1,
        zeroPadding,
      }),
    };
  } else if (transitionFrequency === 'financial_year' && year !== null) {
    const nextFyYear = year + 1;
    const nextShortYear = String(nextFyYear).slice(-2).padStart(2, '0');
    const nextDesign =
      template === 'phase_year'
        ? buildPhaseDesignCode(phase, nextFyYear)
        : template === 'full_year'
        ? String(nextFyYear)
        : template === 'full_year_month'
        ? `${nextFyYear}-${shortMonth || '01'}`
        : template === 'short_year_month'
        ? `${nextShortYear}${shortMonth || '01'}`
        : template === 'company_prefix_year'
        ? `${companyPrefix}-${nextShortYear}`
        : '';
    nextPeriodPreview = {
      periodKey: template === 'phase_year' ? nextDesign : `FY${nextFyYear}`,
      periodLabel: `Next FY (${nextFyYear})`,
      designCode: nextDesign,
      sampleInvoice: formatDocumentNumberWithConfig({
        template,
        identityPrefix: invoicePrefix,
        designCode: nextDesign,
        phase,
        companyPrefix,
        year: nextFyYear,
        month: month || 1,
        sequence: 1,
        zeroPadding,
      }),
      sampleSku: formatSkuNumberWithConfig({
        template,
        designCode: nextDesign,
        phase,
        companyPrefix,
        year: nextFyYear,
        month: month || 1,
        sequence: 1,
        zeroPadding,
      }),
    };
  }

  return {
    template,
    transitionFrequency,
    periodKey,
    periodLabel,
    year,
    shortYear,
    month,
    shortMonth,
    startDate,
    endDate,
    timezone: local.timezone,
    source,
    financialYearId: fy?.id ?? null,
    financialYearCode: fy?.code ?? null,
    designCode,
    nextPeriodPreview,
  };
}

/**
 * Detects duplicate identity prefixes across distinct document platforms.
 */
export function findDuplicateIdentityPrefixes(
  dn: Pick<
    DocumentNumberingSettings,
    | 'invoicePrefix'
    | 'salesReceiptPrefix'
    | 'quotePrefix'
    | 'creditNotePrefix'
    | 'receiptPrefix'
    | 'deliveryNotePrefix'
    | 'purchaseOrderPrefix'
    | 'billPrefix'
    | 'jobPrefix'
    | 'posPrefix'
  >
): Array<{ prefix: string; platforms: string[] }> {
  const entries: Array<[string, string]> = [
    ['Invoices', dn.invoicePrefix],
    ['Sales Receipts', dn.salesReceiptPrefix],
    ['Quotations', dn.quotePrefix],
    ['Credit Memos', dn.creditNotePrefix],
    ['Receipts', dn.receiptPrefix],
    ['Delivery Notes', dn.deliveryNotePrefix],
    ['Purchase Orders', dn.purchaseOrderPrefix],
    ['Vendor Bills', dn.billPrefix],
    ['Printing Jobs', dn.jobPrefix],
    ['POS Orders', dn.posPrefix],
  ];
  const byPrefix = new Map<string, string[]>();
  for (const [label, raw] of entries) {
    const clean = String(raw || '').trim().toUpperCase().replace(/-+$/g, '');
    if (!clean) continue;
    const list = byPrefix.get(clean) || [];
    list.push(label);
    byPrefix.set(clean, list);
  }
  return Array.from(byPrefix.entries())
    .filter(([, platforms]) => platforms.length > 1)
    .map(([prefix, platforms]) => ({ prefix, platforms }));
}

export interface NotificationsSettings {
  enableEmailNotifications: boolean;
  enableSmsNotifications: boolean;
  enableWhatsAppNotifications: boolean;
  senderName: string;
  senderEmail: string;
  replyToEmail: string;
  whatsappBusinessNumber: string;
  quietHoursStart: string;
  quietHoursEnd: string;
  eventTriggers: {
    invoice_issued: boolean;
    payment_received: boolean;
    invoice_overdue: boolean;
    quote_sent: boolean;
    job_ready: boolean;
    approval_required: boolean;
    low_stock_alert: boolean;
    daily_digest: boolean;
  };
}

export interface IntegrationsSettings {
  smsProvider: 'twilio' | 'disabled';
  smtpHost: string;
  smtpPort: number;
  smtpFrom: string;
  bankFeedProvider: 'manual' | 'simplefin' | 'ofx';
  webhookUrl: string;
  apiAccessEnabled: boolean;
}

export interface ReferralProgramSettings {
  enabled: boolean;
  refereeDiscountPercent: number;
  referrerRewardPercent: number;
  /** Non-negotiable business rule: wallet balance is spend-only. */
  walletSpendOnly: true;
  /** Non-negotiable business rule: wallet balance is non-withdrawable. */
  walletNonWithdrawable: true;
  minQualifyingSpend: number;
  maxReferrerRewardPerOrder: number | null;
  maxRefereeDiscountPerOrder: number | null;
  attributionWindowDays: number;
  rewardApprovalThreshold: number | null;
  requireFirstOrderOnly: boolean;
  preventSelfReferral: boolean;
  rewardTrigger: 'on_paid' | 'on_invoiced';
  eligibleItemTypes: string[];
}

export interface AiIntelligenceSettings {
  ocrConfidenceThreshold: number;
  ocrAutoCreateDraft: boolean;
  ocrRetentionDays: number;
  anomalyWastageThresholdPct: number;
  anomalyNegativeMarginAlert: boolean;
  anomalyOverdueDaysThreshold: number;
  aiMemoryAutoIndex: boolean;
  aiMemoryContextOnly: boolean;
  aiMakerCheckerEnforced: boolean;
  aiAbstainWhenUngrounded: boolean;
}

export interface SecurityPolicySettings {
  require2faForAdmins: boolean;
  minPasswordLength: number;
  requirePasswordComplexity: boolean;
  sessionTimeoutMinutes: number;
  maxFailedLoginAttempts: number;
  auditHashVerificationEnabled: boolean;
}

export interface PrivacyComplianceSettings {
  financialRetentionYears: number;
  auditRetentionYears: number;
  communicationLogRetentionDays: number;
  enforceMarketingOptInConsent: boolean;
  privacyNoticeText: string;
  dataControllerEmail: string;
  complianceSpecVersion?: string;
  ownerSignOffAt?: string;
  ownerSignOffBy?: string;
  payrollBankClearingFormat?: 'csv' | 'txt';
}

export interface SystemAdminSettings {
  autoBackupEnabled: boolean;
  backupFrequencyHours: number;
  backupRetentionCount: number;
  includeAttachmentsInBackup: boolean;
}

export interface MasterSettingsBundle {
  organization: OrganizationProfileSettings;
  appearance: AppearanceSettings;
  operations: GeneralOperationsSettings;
  financialYears: FinancialYearsSettings;
  currencies: CurrenciesSettings;
  chartOfAccounts: ChartOfAccountsSettings;
  paymentDetails: PaymentDetailsSettings;
  salesPos: SalesPosSettings;
  customersSuppliers: CustomersSuppliersSettings;
  discountsTax: DiscountTaxRulesSettings;
  transactionPolicies: TransactionPoliciesSettings;
  inventory: InventorySettings;
  locations: LocationsSettings;
  production: ProductionSettings;
  finishing: FinishingSettings;
  profitMarkups: ProfitMarkupsSettings;
  pricingRules: PricingRulesSettings;
  transport: TransportSettings;
  pdfTemplates: PdfTemplatesSettings;
  documentNumbering: DocumentNumberingSettings;
  notifications: NotificationsSettings;
  integrations: IntegrationsSettings;
  referral: ReferralProgramSettings;
  ai: AiIntelligenceSettings;
  security: SecurityPolicySettings;
  privacy: PrivacyComplianceSettings;
  systemAdmin: SystemAdminSettings;
}

export type MasterSettingsSectionKey = keyof MasterSettingsBundle;

export const DEFAULT_MASTER_SETTINGS: Omit<MasterSettingsBundle, 'organization' | 'appearance' | 'financialYears' | 'currencies'> & {
  organization: Omit<OrganizationProfileSettings, 'name' | 'legalName' | 'ein' | 'address' | 'cityStateZip' | 'phone' | 'email' | 'website'>;
  appearance: Omit<AppearanceSettings, 'theme' | 'accentColor' | 'logoBase64' | 'signatureBase64'>;
  financialYears: Omit<FinancialYearsSettings, 'fiscalYearStartMonth' | 'closingDate' | 'enforcePeriodChecklist'>;
  currencies: Omit<CurrenciesSettings, 'baseCurrency' | 'currencySymbol' | 'decimalPlaces' | 'roundingMode' | 'accountingMethod'>;
} = {
  organization: {
    registrationNumber: '',
    tagline: '',
    postalAddress: '',
    timezone: 'Africa/Blantyre',
    locale: 'en-MW',
    dateFormat: 'YYYY-MM-DD',
  },
  appearance: {
    compactDensity: false,
    showDocumentWatermark: false,
    brandHeaderStyle: 'classic',
  },
  operations: {
    businessHoursWeekday: '08:00 - 17:00',
    businessHoursSaturday: '08:30 - 13:00',
    closedOnSundays: true,
    defaultJobPriority: 'normal',
    defaultTurnaroundHours: 24,
    autoAssignJobs: false,
    defaultDeliveryMethod: 'pickup',
    requireCustomerPoForCreditJobs: false,
    allowWalkInQuickJobs: true,
  },
  financialYears: {
    autoLockClosedPeriods: true,
    yearEndRetainedEarningsAccountCode: '3200',
  },
  currencies: {
    allowMultiCurrency: true,
    autoApplyLatestFxRate: true,
  },
  chartOfAccounts: {
    defaultDepositAccountId: '',
    defaultArAccountCode: '1100',
    defaultApAccountCode: '2000',
    defaultSalesAccountCode: '4000',
    defaultCogsAccountCode: '5000',
    defaultInventoryAccountCode: '1200',
    defaultTaxPayableAccountCode: '2200',
    walletLiabilityAccountCode: '2310',
  },
  paymentDetails: {
    defaultPaymentTerms: 'Due on Receipt',
    acceptedMethods: {
      cash: true,
      mobile_money: true,
      card: true,
      bank_transfer: true,
      wallet: true,
      on_account: true,
    },
    defaultPaymentInstructions: 'Quote invoice or job reference when making bank or mobile money transfers.',
    paymentReferenceFormat: '{DOC_PREFIX}-{DOC_NUMBER}',
  },
  salesPos: {
    defaultWalkInName: 'Walk-In Cash Customer',
    defaultReceiptCopies: 1,
    autoPrintReceipt: false,
    defaultSendWhatsAppReceipt: true,
    allowDiscountOverrideInPos: true,
    allowPriceOverrideInPos: false,
    requireShiftOpenForPos: false,
    barcodeScanAutoAdd: true,
    allowSplitPayments: true,
    itemPictureDisplayMode: 'pos_and_inventory',
    posPictureLayout: 'thumbnail',
    showMissingPicturePlaceholder: false,
    autoOptimizeItemPictures: true,
    showPicturesInPosVariantPicker: true,
    posItemsPerRow: 3,
  },
  customersSuppliers: {
    defaultCustomerCreditLimit: 0,
    defaultCustomerTerms: 'Due on Receipt',
    defaultSupplierTerms: 'Net 30',
    defaultCustomerClassification: 'individual',
    enforceCreditLimitOnInvoices: true,
    allowSchoolDepartmentSplitBilling: true,
    autoCreateCustomerWallet: true,
    requireSupplierTaxId: false,
    sigDefaultAnnualInterestPct: 20,
  },
  discountsTax: {
    salesTaxRate: 0,
    defaultTaxCode: '',
    taxCalculationMode: 'exclusive',
    allowLineDiscounts: true,
    maxCashierDiscountPercent: 5,
    maxManagerDiscountPercent: 25,
    stackPromotionsWithReferral: false,
  },
  transactionPolicies: {
    allowCreditSales: true,
    paymentAllocationOrder: 'oldest_first',
    allowInvoiceCancellationBeforePayment: true,
    requireApprovalForRefunds: true,
    refundWindowDays: 30,
    voidWindowDays: 14,
    requireReasonOnReversal: true,
  },
  inventory: {
    valuationMethod: 'fifo',
    allowNegativeStock: false,
    defaultLowStockThreshold: 10,
    defaultReorderPoint: 20,
    enforceStockCountApproval: true,
    autoClassifyConsumables: true,
    defaultConsumptionPosting: 'immediate_issue',
  },
  locations: {
    defaultWarehouseCode: 'MAIN',
    requireLocationOnTransfers: true,
    allowCrossLocationFulfillment: true,
    multiSiteEnabled: false,
  },
  production: {
    defaultWastageAllowancePct: 10,
    requireBomCheckBeforeStart: false,
    requireQcBeforeCompletion: true,
    qcSampleRatePct: 10,
    defaultExamTeacherCopies: 2,
    autoConsumeMaterialOnCompletion: true,
    jobCostingMethod: 'actual',
    extraTypingFinishingPerPage: 0,
    manualSellingPricePerSheet: 0,
    assessmentTypes: [
      { id: 'assess_4p', name: 'Four pages', pagesPerLearner: 4, amountPerLearner: 1000 },
      { id: 'assess_6p', name: 'Six pages', pagesPerLearner: 6, amountPerLearner: 1500 },
      { id: 'assess_8p', name: 'Eight pages', pagesPerLearner: 8, amountPerLearner: 2000 },
      { id: 'assess_10p', name: '10 pages', pagesPerLearner: 10, amountPerLearner: 2500 },
      { id: 'assess_12p_plus', name: '12 or more pages per learner', pagesPerLearner: 12, amountPerLearner: 3000 },
    ],
  },
  finishing: {
    requireFinishingApprovalForCustom: false,
    defaultFinishingTurnaroundHours: 8,
  },
  profitMarkups: {
    defaultGlobalMarkupPct: 30,
    defaultCalculationMethod: 'cost_plus',
    allowLineItemMarkupOverride: true,
    warnBelowTargetMargin: true,
  },
  pricingRules: {
    pricingPoliciesActive: true,
    enforceMinimumSellingPrice: true,
    defaultMinimumMarginPct: 12,
    pricingPrecedence: 'deterministic_7_tier',
    blockBelowCostSales: false,
    allowBelowCostWithApproval: true,
    discountStackingPolicy: 'highest_precedence',
    adjustmentApplicationOrder: 'before_discount',
    maxStackedDiscountPct: 35,
    allowManualDiscounts: true,
    maxManualDiscountPct: 25,
    allowManualPriceOverrides: true,
    promotionCompatibility: 'exclusive',
    quantityDiscountPolicy: 'apply_best_tier',
    approvalThresholdDiscountPct: 15,
    approvalThresholdPriceReductionPct: 15,
    approvalThresholdBelowMarginPct: 15,
    requireMakerCheckerForApprovals: true,
    exceptionalPricingRoles: ['Administrator', 'Accountant'],
    defaultPricingBehavior: 'standard_price',
    branchPolicyInheritance: 'inherit_head_office',
    policyEffectiveFrom: null,
  },
  transport: {
    enableTransportAllocation: true,
    defaultAllocationMethod: 'flat_per_job',
    allocateTransportToJobCost: true,
    defaultDeliveryFee: 0,
  },
  pdfTemplates: {
    engine: 'Classic',
    accentColor: '#146b60',
    fontFamily: 'Helvetica',
    companyNameFontSize: 14,
    bodyFontSize: 10,
    transactionFontSize: 10,
    statementFontSize: 10,
    logoWidth: 85,
    transactionLogoWidthMm: 30,
    statementLogoWidthMm: 30,
    showCompanyLogo: true,
    showSignature: true,
    showPaymentTerms: true,
    showDueDate: true,
    showOutstandingAndWalletBalances: false,
    showAccountSummary: false,
    showConversionHistory: true,
    defaultFooterText: '',
    enabledDocuments: {
      quotation: true,
      invoice: true,
      receipt: true,
      deliveryNote: true,
      creditNote: true,
      purchaseOrder: true,
    },
    securityFooter: DEFAULT_DOCUMENT_SECURITY_FOOTER_SETTINGS,
  },
  documentNumbering: {
    template: 'phase_year',
    transitionFrequency: 'financial_year',
    phase: DEFAULT_BUSINESS_PHASE,
    companyPrefix: 'CO',
    unifiedDesign: '',
    invoicePrefix: 'INV',
    salesReceiptPrefix: 'SR',
    quotePrefix: 'EST',
    creditNotePrefix: 'CM',
    receiptPrefix: 'RCP',
    deliveryNotePrefix: 'DN',
    purchaseOrderPrefix: 'PO',
    billPrefix: 'BILL',
    jobPrefix: 'JOB',
    posPrefix: 'POS',
    zeroPadding: 4,
    resetYearly: true,
    quoteValidityDays: 30,
    enableQrVerification: true,
    documentTerminology: {
      quoteLabel: 'Quotation',
      invoiceLabel: 'Invoice',
      receiptLabel: 'Receipt',
      deliveryNoteLabel: 'Delivery Note',
    },
  },
  notifications: {
    enableEmailNotifications: true,
    enableSmsNotifications: false,
    enableWhatsAppNotifications: true,
    senderName: '',
    senderEmail: '',
    replyToEmail: '',
    whatsappBusinessNumber: '',
    quietHoursStart: '21:00',
    quietHoursEnd: '07:00',
    eventTriggers: {
      invoice_issued: true,
      payment_received: true,
      invoice_overdue: true,
      quote_sent: true,
      job_ready: true,
      approval_required: true,
      low_stock_alert: true,
      daily_digest: false,
    },
  },
  integrations: {
    smsProvider: 'twilio',
    smtpHost: '',
    smtpPort: 587,
    smtpFrom: '',
    bankFeedProvider: 'manual',
    webhookUrl: '',
    apiAccessEnabled: true,
  },
  referral: {
    enabled: true,
    refereeDiscountPercent: 5,
    referrerRewardPercent: 5,
    walletSpendOnly: true,
    walletNonWithdrawable: true,
    minQualifyingSpend: 100,
    maxReferrerRewardPerOrder: 100,
    maxRefereeDiscountPerOrder: 100,
    attributionWindowDays: 90,
    rewardApprovalThreshold: 250,
    requireFirstOrderOnly: true,
    preventSelfReferral: true,
    rewardTrigger: 'on_paid',
    eligibleItemTypes: ['stationery', 'printing_service', 'printed_product'],
  },
  ai: {
    ocrConfidenceThreshold: 0.6,
    ocrAutoCreateDraft: false,
    ocrRetentionDays: 90,
    anomalyWastageThresholdPct: 10,
    anomalyNegativeMarginAlert: true,
    anomalyOverdueDaysThreshold: 7,
    aiMemoryAutoIndex: true,
    aiMemoryContextOnly: true,
    aiMakerCheckerEnforced: true,
    aiAbstainWhenUngrounded: true,
  },
  security: {
    require2faForAdmins: false,
    minPasswordLength: 10,
    requirePasswordComplexity: true,
    sessionTimeoutMinutes: 480,
    maxFailedLoginAttempts: 5,
    auditHashVerificationEnabled: true,
  },
  privacy: {
    financialRetentionYears: 7,
    auditRetentionYears: 7,
    communicationLogRetentionDays: 365,
    enforceMarketingOptInConsent: true,
    privacyNoticeText: 'Customer contact and transaction data are processed solely for order fulfillment, statutory accounting, and consented updates.',
    dataControllerEmail: '',
    complianceSpecVersion: '2026.1-mw-baseline',
    ownerSignOffAt: '',
    ownerSignOffBy: '',
    payrollBankClearingFormat: 'csv',
  },
  systemAdmin: {
    autoBackupEnabled: true,
    backupFrequencyHours: 24,
    backupRetentionCount: 14,
    includeAttachmentsInBackup: true,
  },
};

export function parsePaymentTermsDays(termsLabel: string | null | undefined, fallbackDays = 30): number {
  const s = String(termsLabel || '').trim().toLowerCase();
  if (!s) return fallbackDays;
  if (s.includes('receipt') || s === 'cod' || s === 'cash') return 0;
  const match = s.match(/(\d{1,3})/);
  if (match) {
    const days = Number(match[1]);
    if (Number.isFinite(days) && days >= 0 && days <= 365) return days;
  }
  return fallbackDays;
}
