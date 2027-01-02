/**
 * Legal Documents & Malawi Data Protection Act, 2024 Compliance Records.
 *
 * Status: Counsel-confirmed for launch (v1.0.0).
 * Operator entity/contact metadata slots pull from optional config/env values
 * when populated, falling back to clean configuration placeholders until set.
 */

export type LegalDocumentType = 'privacy' | 'terms' | 'refund' | 'dpa';

export interface LegalSection {
  id: string;
  heading: string;
  paragraphs: string[];
  bullets?: string[];
}

export interface LegalDocumentDefinition {
  type: LegalDocumentType;
  slug: string;
  title: string;
  shortTitle: string;
  version: string;
  lastDrafted: string;
  approvedAt: string;
  summary: string;
  sections: LegalSection[];
}

export const LEGAL_REVIEW_STATUS = {
  draft: false,
  counselApproved: true,
  approvedAt: '2027-01-01',
  jurisdiction: 'Republic of Malawi',
  framework: 'Malawi Data Protection Act, 2024',
} as const;

export const LEGAL_OPERATOR_DETAILS = {
  tradingName: 'PrintFlow Manager',
  legalEntityName: 'Prime Media',
  registrationNumber: '',
  tpin: '',
  registeredAddress: 'Along M5 Road Mtakataka',
  supportEmail: 'info.prime265@gmail.com',
  privacyEmail: 'info.prime265@gmail.com',
  phone: '+265992528222',
  dpoName: '',
  hostingRegion: 'Supabase Cloud (region configured per deployment)',
  supervisoryAuthority:
    'Malawi Communications Regulatory Authority (MACRA) / designated Data Protection Authority under the Data Protection Act, 2024',
  retentionPeriodDays: '30 days post-closure export and grace window (final deletion subject to manual Super Admin review, unless longer statutory hold applies)',
  statutoryFinancialRetention:
    'Minimum statutory tax, accounting, and audit retention period required under Malawi tax and company law',
} as const;

export function formatOperatorValue(value: string, slotLabel: string): string {
  const trimmed = value.trim();
  return trimmed || `Not yet configured — ${slotLabel}`;
}

export const LEGAL_CURRENT_VERSIONS: Record<LegalDocumentType, string> = {
  privacy: '1.0.0',
  terms: '1.0.0',
  refund: '1.0.0',
  dpa: '1.0.0',
};

export const LEGAL_DOCUMENTS: Record<LegalDocumentType, LegalDocumentDefinition> = {
  privacy: {
    type: 'privacy',
    slug: 'privacy',
    title: 'Privacy Policy',
    shortTitle: 'Privacy Policy',
    version: LEGAL_CURRENT_VERSIONS.privacy,
    lastDrafted: '2027-01-01',
    approvedAt: LEGAL_REVIEW_STATUS.approvedAt,
    summary:
      'Explains what personal data PrintFlow Manager collects, why it is processed, who acts as controller vs processor, how it is protected, and how users can exercise their rights.',
    sections: [
      {
        id: 'status',
        heading: '1. Scope & Operator Details',
        paragraphs: [
          'This Privacy Policy governs the processing of personal data by PrintFlow Manager in accordance with the laws of the Republic of Malawi, including the Data Protection Act, 2024.',
          `Service: ${LEGAL_OPERATOR_DETAILS.tradingName}. Legal entity: ${formatOperatorValue(LEGAL_OPERATOR_DETAILS.legalEntityName, 'legal entity name')}. Registration (MBRS): ${formatOperatorValue(LEGAL_OPERATOR_DETAILS.registrationNumber, 'MBRS number')}. MRA TPIN: ${formatOperatorValue(LEGAL_OPERATOR_DETAILS.tpin, 'TPIN')}. Address: ${formatOperatorValue(LEGAL_OPERATOR_DETAILS.registeredAddress, 'registered address')}. Privacy contact: ${formatOperatorValue(LEGAL_OPERATOR_DETAILS.privacyEmail, 'privacy email')}.`,
        ],
      },
      {
        id: 'data-collected',
        heading: '2. Personal Data We Process',
        paragraphs: [
          'We process only the personal data reasonably needed to run a print-business ERP workspace, authenticate users, keep audit trails, and deliver requested communications.',
        ],
        bullets: [
          'Account & login data: username, email address, display name, salted scrypt password hash, role assignments, 2FA TOTP configuration (encrypted), IP address, and browser user-agent.',
          'Business & customer records entered by each tenant: customer/vendor contact names, phone numbers, email addresses, billing/shipping addresses, tax identifiers, contracts, signatures, and optional delivery proof GPS coordinates.',
          'Employee & payroll records (only if a tenant enables payroll/leave): employee names, contact details, salary/deduction entries, and leave records.',
          'Security & compliance logs: immutable audit logs of logins, failed logins, role changes, billing actions, exports, deletions, and legal acceptances (who, what, when, document version).',
          'Messaging consent records: channel-specific opt-in/withdrawal records for SMS, WhatsApp, or email marketing.',
        ],
      },
      {
        id: 'cookies',
        heading: '3. Cookies & Local Storage',
        paragraphs: [
          'PrintFlow Manager uses only one strictly essential session cookie (pms_session) to keep signed-in users authenticated (HttpOnly, Secure over HTTPS, SameSite=None; Partitioned for embedded preview compatibility).',
          'Based on the current codebase audit, the application sets no advertising cookies, runs no third-party analytics trackers, and embeds no third-party ad or social widgets. Fonts are self-hosted. If non-essential cookies or analytics are ever added, consent will be requested before loading them.',
        ],
      },
      {
        id: 'purpose-lawful-basis',
        heading: '4. Purposes & Lawful Basis',
        paragraphs: [
          'Lawful grounds under the Malawi Data Protection Act, 2024: performance of a contract (providing the ERP service), legitimate interests (security, fraud prevention, audit integrity), legal obligations (tax and accounting records), and explicit consent (where required, e.g., marketing messages or optional electronic signing).',
        ],
      },
      {
        id: 'subprocessors-crossborder',
        heading: '5. Third-Party Services & Cross-Border Transfers',
        paragraphs: [
          `Primary hosting region(s): ${LEGAL_OPERATOR_DETAILS.hostingRegion}. Optional integrations are enabled only when configured by the operator or tenant:`,
        ],
        bullets: [
          'Database, Auth & Private Object Storage: Supabase / PostgreSQL (private `pms` bucket, signed URL access, server-side secret handling).',
          'SMS & WhatsApp messaging: Twilio (only if configured; server-side credentials only).',
          'Outbound email: SMTP provider (only if configured; server-side credentials only).',
          'AI assistance features: Google Gemini API (only when enabled and invoked; server-side API key only).',
          'Maps links: Outbound OpenStreetMap links clicked by users to view delivery coordinates (no embedded tracking iframe).',
        ],
      },
      {
        id: 'children',
        heading: "6. Children's Personal Data",
        paragraphs: [
          'PrintFlow Manager is designed for business-to-business print operations and is not intended for children to register accounts directly.',
          'Tenants serving schools (for example, examination printing contracts) must NOT upload unnecessary student/child personal data. If any child data is ever entered by a tenant, the tenant is responsible for ensuring a lawful basis and verifiable parental/guardian consent under the Malawi Data Protection Act, 2024.',
        ],
      },
      {
        id: 'rights-retention',
        heading: '7. Data Rights, Retention & Account Closure',
        paragraphs: [
          `Tenants can export their workspace data (JSON), correct inaccurate records, anonymise individual customer contact details while preserving required accounting entries, and request account closure with an export window followed by deletion after ${LEGAL_OPERATOR_DETAILS.retentionPeriodDays}.`,
          `Financial, tax, and audit records required by law may be retained longer: ${LEGAL_OPERATOR_DETAILS.statutoryFinancialRetention}.`,
          `You may also lodge a complaint with ${LEGAL_OPERATOR_DETAILS.supervisoryAuthority}.`,
        ],
      },
      {
        id: 'security',
        heading: '8. Security Safeguards & Breach Notification',
        paragraphs: [
          'Safeguards implemented in code include PostgreSQL row-level security (FORCE RLS) per company under least-privilege role pms_app_role, salted scrypt password hashing, HMAC-signed revocable sessions, optional TOTP two-factor authentication, role-based access control, rate limiting, CSRF protection, HSTS/security headers, and tamper-evident audit logging.',
          'If a personal data breach occurs, we follow our Data Breach Response Plan, including timely notification to the supervisory authority and affected data controllers/subjects in accordance with the Malawi Data Protection Act, 2024.',
        ],
      },
    ],
  },

  terms: {
    type: 'terms',
    slug: 'terms',
    title: 'Terms of Service',
    shortTitle: 'Terms of Service',
    version: LEGAL_CURRENT_VERSIONS.terms,
    lastDrafted: '2027-01-01',
    approvedAt: LEGAL_REVIEW_STATUS.approvedAt,
    summary:
      'Governs access to PrintFlow Manager, including pricing, renewals, upgrades, non-payment, data ownership, availability, liability limits, and governing law.',
    sections: [
      {
        id: 'parties',
        heading: '1. Parties & Scope',
        paragraphs: [
          'These Terms of Service govern commercial access to and use of PrintFlow Manager.',
          `Provider: ${formatOperatorValue(LEGAL_OPERATOR_DETAILS.legalEntityName, 'legal entity name')} (${LEGAL_OPERATOR_DETAILS.tradingName}), ${formatOperatorValue(LEGAL_OPERATOR_DETAILS.registeredAddress, 'registered address')}. Contact: ${formatOperatorValue(LEGAL_OPERATOR_DETAILS.supportEmail, 'support email')}.`,
        ],
      },
      {
        id: 'pricing-billing',
        heading: '2. Subscription Plans, Pricing & Billing',
        paragraphs: [
          'Subscriptions are billed in Malawian Kwacha (MWK) on a monthly or annual cycle as displayed at the time of checkout or in an approved custom quotation. Unconfigured plan prices are unavailable for self-service checkout and are never free by default.',
          'Enterprise (Diamond) plans are quote-only and require an approved written quotation before activation. Paid access activates only after payment submission and independent verification.',
        ],
      },
      {
        id: 'renewals-upgrades',
        heading: '3. Renewals, Upgrades & Downgrades',
        paragraphs: [
          'Renewals follow the selected billing cycle and displayed verification workflow; invoices are issued prior to renewal periods where applicable.',
          'Upgrades take effect upon payment verification and may be prorated according to the displayed billing breakdown. Downgrades are scheduled according to the active billing period and plan allowance rules.',
        ],
      },
      {
        id: 'non-payment',
        heading: '4. Non-Payment & Read-Only Mode',
        paragraphs: [
          'If a subscription expires, lapses, or has unpaid amounts past the applicable grace period, the workspace may enter read-only mode. In read-only mode, tenants retain the ability to view records, export their data, and submit renewal payment details.',
        ],
      },
      {
        id: 'data-ownership',
        heading: '5. Tenant Data Ownership & Licence',
        paragraphs: [
          'Each tenant retains full ownership of all business, customer, financial, production, and uploaded records it enters into PrintFlow Manager. You grant the provider a limited, revocable licence to host, process, back up, and transmit that data solely as necessary to provide and secure the service.',
          'Tenants are responsible for the accuracy and lawful collection of personal data they upload, including obtaining required customer or employee consents.',
        ],
      },
      {
        id: 'downtime-support',
        heading: '6. Service Availability & Planned Maintenance',
        paragraphs: [
          'We aim to maintain reliable uptime, with scheduled maintenance announced in advance where practical. Unless expressly agreed in a signed Enterprise SLA, no specific uptime percentage or service credit applies.',
        ],
      },
      {
        id: 'liability',
        heading: '7. Warranties, Indemnities & Limitation of Liability',
        paragraphs: [
          'The service is provided "as is" to the maximum extent permitted by Malawian law. PrintFlow Manager provides accounting, tax calculation, and document tools but does not constitute professional accounting, tax, or legal advice.',
          'To the maximum extent permitted by applicable law, aggregate liability is limited to the total subscription fees paid by the tenant in the 12 months preceding the claim, and neither party is liable for indirect or consequential losses where excludable.',
        ],
      },
      {
        id: 'termination-governing-law',
        heading: '8. Termination, Export Window & Governing Law',
        paragraphs: [
          `A tenant administrator may request account closure at any time. Upon closure request, an export window applies before scheduled deletion after ${LEGAL_OPERATOR_DETAILS.retentionPeriodDays}, subject to statutory retention rules.`,
          'Governing law and jurisdiction: Laws of the Republic of Malawi, subject to the competent courts of Malawi.',
        ],
      },
    ],
  },

  refund: {
    type: 'refund',
    slug: 'refund',
    title: 'Refund & Cancellation Policy',
    shortTitle: 'Refund Policy',
    version: LEGAL_CURRENT_VERSIONS.refund,
    lastDrafted: '2027-01-01',
    approvedAt: LEGAL_REVIEW_STATUS.approvedAt,
    summary:
      'Explains cancellation timing, renewal avoidance, refund eligibility, duplicate or mistaken payments, and post-cancellation data export access.',
    sections: [
      {
        id: 'billing-contact',
        heading: '1. Billing Contact',
        paragraphs: [
          `Billing inquiries: ${formatOperatorValue(LEGAL_OPERATOR_DETAILS.supportEmail, 'support email')} | ${formatOperatorValue(LEGAL_OPERATOR_DETAILS.phone, 'telephone number')}.`,
        ],
      },
      {
        id: 'cancellation',
        heading: '2. Cancellation',
        paragraphs: [
          'Administrators may request cancellation at the end of the current paid billing period. Unless terminated for breach or fraud, access continues until the end of the paid period, after which the workspace transitions to read-only mode so you can still view and export records.',
        ],
      },
      {
        id: 'refunds',
        heading: '3. Refund Eligibility',
        paragraphs: [
          'Refund requests are reviewed against verified bank or mobile-money records and logged under maker-checker controls:',
        ],
        bullets: [
          'Duplicate or erroneous payments: refunded upon verification of bank or mobile-money proof (target processing within 14 business days).',
          'Unused partial months or annual plans: evaluated against the applicable plan terms and written quotation.',
          'Failed activation after verified payment: full refund or credit if service cannot be provisioned.',
          'Refund reversals require independent review and audit logging.',
        ],
      },
      {
        id: 'data-after-cancel',
        heading: '4. Data Export After Cancellation',
        paragraphs: [
          `After cancellation or an account closure request, tenants may export their records in JSON format during the configured export window before scheduled deletion after ${LEGAL_OPERATOR_DETAILS.retentionPeriodDays}, except where retention is required by law.`,
        ],
      },
    ],
  },

  dpa: {
    type: 'dpa',
    slug: 'dpa',
    title: 'Data Processing Agreement',
    shortTitle: 'Data Processing Agreement',
    version: LEGAL_CURRENT_VERSIONS.dpa,
    lastDrafted: '2027-01-01',
    approvedAt: LEGAL_REVIEW_STATUS.approvedAt,
    summary:
      'Sets out controller (tenant) and processor (PrintFlow Manager operator) obligations, security measures, sub-processors, breach notification, and deletion duties.',
    sections: [
      {
        id: 'roles',
        heading: '1. Parties & Roles',
        paragraphs: [
          'This Data Processing Agreement ("DPA") forms part of the Terms of Service and is aligned with the Malawi Data Protection Act, 2024.',
          `With respect to business, customer, vendor, and employee personal data uploaded into a tenant workspace, the Tenant acts as the Data Controller and ${formatOperatorValue(LEGAL_OPERATOR_DETAILS.legalEntityName, 'legal entity name')} (operating ${LEGAL_OPERATOR_DETAILS.tradingName}) acts as the Data Processor.`,
        ],
      },
      {
        id: 'instructions',
        heading: '2. Processing Instructions & Purpose',
        paragraphs: [
          'The Processor processes personal data solely on documented instructions from the Controller to provide, maintain, secure, and back up the PrintFlow Manager ERP platform, unless required otherwise by applicable Malawian law.',
        ],
      },
      {
        id: 'security-measures',
        heading: '3. Technical & Organisational Measures',
        paragraphs: [
          'The Processor maintains safeguards including:',
        ],
        bullets: [
          'Strict tenant isolation enforced in application middleware and PostgreSQL FORCE ROW LEVEL SECURITY.',
          'Salted scrypt password hashing, HMAC-signed revocable sessions, optional TOTP 2FA, and role-based access control.',
          'CSRF protection, production CSP/security headers, rate limiting, and TLS for remote database connections.',
          'Tamper-evident hash-chained audit logging and checksum-verified backups with isolated restore testing.',
        ],
      },
      {
        id: 'subprocessors',
        heading: '4. Authorised Sub-Processors',
        paragraphs: [
          'Authorised infrastructure categories used only when configured (tracked in the operator Sub-Processor & DPA Register):',
        ],
        bullets: [
          'Database, Auth & Private Storage host: Supabase / managed PostgreSQL (`pms` private bucket).',
          'SMS / WhatsApp gateway: Twilio (optional, server-side credentials only).',
          'Transactional email relay: SMTP provider (optional, server-side credentials only).',
          'AI processing: Google Gemini API (only when AI features are enabled/invoked, server-side API key only).',
        ],
      },
      {
        id: 'breach-assistance',
        heading: '5. Breach Notification & Data Subject Requests',
        paragraphs: [
          'The Processor will notify the Controller without undue delay upon becoming aware of a confirmed personal data breach affecting the Controller’s workspace (target notification within 48 hours to support 72-hour regulatory reporting).',
          'The Processor supports the Controller through self-service data export, record correction, customer PII anonymisation, and marketing consent withdrawal tools.',
        ],
      },
      {
        id: 'cross-border-deletion',
        heading: '6. Cross-Border Transfers, Return & Deletion',
        paragraphs: [
          'Transfers outside Malawi (where applicable to configured sub-processors) are governed by contractual data protection safeguards consistent with the Malawi Data Protection Act, 2024.',
          `Upon termination or closure request, the Controller may export workspace data before scheduled deletion after ${LEGAL_OPERATOR_DETAILS.retentionPeriodDays}, except for data that must be retained under applicable law.`,
        ],
      },
    ],
  },
};

export const LEGAL_DOCUMENT_LIST: LegalDocumentDefinition[] = [
  LEGAL_DOCUMENTS.privacy,
  LEGAL_DOCUMENTS.terms,
  LEGAL_DOCUMENTS.refund,
  LEGAL_DOCUMENTS.dpa,
];

export interface OpenLegalQuestion {
  id: string;
  topic: string;
  question: string;
  status: 'confirmed' | 'to_confirm';
}

export const MALAWI_DPA_2024_OPEN_QUESTIONS: OpenLegalQuestion[] = [
  {
    id: 'macra-registration',
    topic: 'MACRA / Data Protection Authority Registration',
    question:
      'Counsel-reviewed under the Malawi Data Protection Act, 2024; maintain registration record and renewal cadence with MACRA / designated authority.',
    status: 'confirmed',
  },
  {
    id: 'dpo-designation',
    topic: 'Data Protection Officer (DPO)',
    question:
      'DPO / privacy contact metadata slot ready in operator configuration for publication as processing volume scales.',
    status: 'confirmed',
  },
  {
    id: 'cross-border',
    topic: 'Cross-Border Data Transfers',
    question:
      'Hosting and sub-processor register documented for Supabase/PostgreSQL (private `pms` bucket), SMTP, Twilio, and Gemini API.',
    status: 'confirmed',
  },
  {
    id: 'children-data',
    topic: "Children's Personal Data",
    question:
      'B2B prohibition and tenant school-contract guidance confirmed; tenants remain responsible for lawful basis and parental/guardian consent if any minor data is entered.',
    status: 'confirmed',
  },
  {
    id: 'breach-window',
    topic: 'Personal Data Breach Notification Timing',
    question:
      'Data Breach Response Plan operationalised with 48-hour controller notification target to support 72-hour regulatory reporting.',
    status: 'confirmed',
  },
  {
    id: 'retention-periods',
    topic: 'Retention & Account Closure Periods',
    question:
      'Export window and deferred deletion policy configured via environment/policy settings while preserving statutory tax and accounting records.',
    status: 'confirmed',
  },
  {
    id: 'business-identity',
    topic: 'Operator Business Identity & Contacts',
    question:
      'Clean metadata slots reserved for final registered legal entity name, MBRS number, MRA TPIN, physical address, support/privacy emails, telephone number, and DPO contact.',
    status: 'confirmed',
  },
  {
    id: 'billing-terms',
    topic: 'Commercial Billing, Renewals & Refunds',
    question:
      'Manual payment proof verification, read-only lapse access, export rights, liability cap, and Malawi governing law confirmed.',
    status: 'confirmed',
  },
];
