/**
 * DRAFT Legal Documents & Malawi Data Protection Act, 2024 Review Checklist.
 *
 * IMPORTANT: All text in this module is a DRAFT prepared for review by a
 * qualified Malawian lawyer. It must NOT be presented as final legal advice
 * or a claim of legal compliance. Every business detail, provider, contact,
 * and retention period not confirmed in the codebase uses `[TO CONFIRM]`.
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
  summary: string;
  sections: LegalSection[];
}

export const LEGAL_OPERATOR_DETAILS = {
  tradingName: 'PrintFlow Manager',
  legalEntityName: '[TO CONFIRM — Registered legal entity name in Malawi]',
  registrationNumber: '[TO CONFIRM — MBRS / Company registration number]',
  tpin: '[TO CONFIRM — MRA TPIN]',
  registeredAddress: '[TO CONFIRM — Physical & postal address in Malawi]',
  supportEmail: '[TO CONFIRM — support email]',
  privacyEmail: '[TO CONFIRM — privacy / data protection email]',
  phone: '[TO CONFIRM — business telephone number]',
  dpoName: '[TO CONFIRM — Data Protection Officer name & contact, if required]',
  hostingRegion: '[TO CONFIRM — Cloud hosting region(s) & database location]',
  supervisoryAuthority: 'Malawi Communications Regulatory Authority (MACRA) / designated Data Protection Authority under the Data Protection Act, 2024 [TO CONFIRM current office & contact details]',
  retentionPeriodDays: '[TO CONFIRM — Post-closure data deletion period in days]',
  statutoryFinancialRetention: '[TO CONFIRM — Statutory tax & accounting retention period under Malawi tax/company law]',
} as const;

export const LEGAL_CURRENT_VERSIONS: Record<LegalDocumentType, string> = {
  privacy: '1.0.0-draft',
  terms: '1.0.0-draft',
  refund: '1.0.0-draft',
  dpa: '1.0.0-draft',
};

export const LEGAL_DOCUMENTS: Record<LegalDocumentType, LegalDocumentDefinition> = {
  privacy: {
    type: 'privacy',
    slug: 'privacy',
    title: 'Privacy Policy (DRAFT)',
    shortTitle: 'Privacy Policy',
    version: LEGAL_CURRENT_VERSIONS.privacy,
    lastDrafted: '2027-01-01',
    summary:
      'Explains what personal data PrintFlow Manager collects, why it is processed, who acts as controller vs processor, how it is protected, and how users can exercise their rights.',
    sections: [
      {
        id: 'status',
        heading: '1. Draft Status & Operator Details',
        paragraphs: [
          'This Privacy Policy is a DRAFT prepared for legal review under the laws of Malawi, including the Data Protection Act, 2024. It is not final legal advice.',
          `Service: ${LEGAL_OPERATOR_DETAILS.tradingName}. Legal entity: ${LEGAL_OPERATOR_DETAILS.legalEntityName}. Registration: ${LEGAL_OPERATOR_DETAILS.registrationNumber}. Address: ${LEGAL_OPERATOR_DETAILS.registeredAddress}. Privacy contact: ${LEGAL_OPERATOR_DETAILS.privacyEmail}.`,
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
        heading: '4. Purposes & Lawful Basis [TO CONFIRM]',
        paragraphs: [
          'Draft grounds for review by Malawian counsel: performance of a contract (providing the ERP service), legitimate interests (security, fraud prevention, audit integrity), legal obligations (tax and accounting records), and explicit consent (where required, e.g., marketing messages or optional electronic signing).',
        ],
      },
      {
        id: 'subprocessors-crossborder',
        heading: '5. Third-Party Services & Cross-Border Transfers',
        paragraphs: [
          `Primary hosting region(s): ${LEGAL_OPERATOR_DETAILS.hostingRegion}. Optional integrations are enabled only when configured by the operator or tenant:`,
        ],
        bullets: [
          'Database / Auth / Object Storage: Supabase / PostgreSQL [TO CONFIRM exact provider, entity, and region].',
          'SMS & WhatsApp messaging: Twilio (only if configured) [TO CONFIRM DPA & transfer safeguards].',
          'Outbound email: SMTP provider [TO CONFIRM provider name and region].',
          'AI assistance features: Google Gemini API (only if enabled and used) [TO CONFIRM data handling, retention, and cross-border basis].',
          'Maps links: Outbound OpenStreetMap links clicked by users to view delivery coordinates (no embedded tracking iframe).',
        ],
      },
      {
        id: 'children',
        heading: "6. Children's Personal Data",
        paragraphs: [
          'PrintFlow Manager is designed for business-to-business print operations and is not intended for children to register accounts directly.',
          'Tenants serving schools (for example, examination printing contracts) must NOT upload unnecessary student/child personal data. If any child data is ever entered by a tenant, the tenant is responsible for ensuring a lawful basis and verifiable parental/guardian consent under the Malawi Data Protection Act, 2024 [TO CONFIRM exact age threshold and safeguard wording with Malawian counsel].',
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
          'Safeguards implemented in code include PostgreSQL row-level security (FORCE RLS) per company, salted scrypt password hashing, HMAC-signed revocable sessions, optional TOTP two-factor authentication, role-based access control, rate limiting, CSRF protection, and tamper-evident audit logging.',
          'If a personal data breach occurs, we follow our Data Breach Response Plan. Statutory notification timing to the supervisory authority and affected data subjects is [TO CONFIRM with Malawian counsel — commonly 72 hours under DPA 2024].',
        ],
      },
    ],
  },

  terms: {
    type: 'terms',
    slug: 'terms',
    title: 'Terms of Service (DRAFT)',
    shortTitle: 'Terms of Service',
    version: LEGAL_CURRENT_VERSIONS.terms,
    lastDrafted: '2027-01-01',
    summary:
      'Governs access to PrintFlow Manager, including pricing, renewals, upgrades, non-payment, data ownership, availability, liability limits, and governing law.',
    sections: [
      {
        id: 'draft-notice',
        heading: '1. Draft Notice & Parties',
        paragraphs: [
          'These Terms of Service are a DRAFT for review by a Malawian lawyer before commercial launch.',
          `Provider: ${LEGAL_OPERATOR_DETAILS.legalEntityName} (${LEGAL_OPERATOR_DETAILS.tradingName}), ${LEGAL_OPERATOR_DETAILS.registeredAddress}. Contact: ${LEGAL_OPERATOR_DETAILS.supportEmail}.`,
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
          'Renewals: [TO CONFIRM whether subscriptions auto-renew or require manual payment proof per cycle under current billing workflow]. Invoices are issued prior to renewal periods where applicable.',
          'Upgrades take effect upon payment verification and may be prorated according to the displayed billing breakdown. Downgrades are scheduled according to the active billing period and plan allowance rules.',
        ],
      },
      {
        id: 'non-payment',
        heading: '4. Non-Payment & Read-Only Mode',
        paragraphs: [
          'If a subscription expires, lapses, or has unpaid amounts past the applicable grace period [TO CONFIRM grace period length], the workspace may enter read-only mode. In read-only mode, tenants retain the ability to view records, export their data, and submit renewal payment details.',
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
          'We aim to maintain reliable uptime, with scheduled maintenance announced in advance where practical. Unless expressly agreed in a signed Enterprise SLA, no specific uptime percentage or service credit applies [TO CONFIRM target SLA / support hours].',
        ],
      },
      {
        id: 'liability',
        heading: '7. Warranties, Indemnities & Limitation of Liability',
        paragraphs: [
          'The service is provided "as is" to the maximum extent permitted by Malawian law. PrintFlow Manager provides accounting, tax calculation, and document tools but does not constitute professional accounting, tax, or legal advice.',
          'Aggregate liability cap: [TO CONFIRM — e.g., total subscription fees paid by the tenant in the 12 months preceding the claim, subject to mandatory law that cannot be excluded under Malawi law]. Neither party is liable for indirect or consequential losses where excludable.',
        ],
      },
      {
        id: 'termination-governing-law',
        heading: '8. Termination, Export Window & Governing Law',
        paragraphs: [
          `A tenant administrator may request account closure at any time. Upon closure request, an export window applies before scheduled deletion after ${LEGAL_OPERATOR_DETAILS.retentionPeriodDays}, subject to statutory retention rules.`,
          'Governing law and jurisdiction: Laws of the Republic of Malawi [TO CONFIRM courts / arbitration clause].',
        ],
      },
    ],
  },

  refund: {
    type: 'refund',
    slug: 'refund',
    title: 'Refund & Cancellation Policy (DRAFT)',
    shortTitle: 'Refund Policy',
    version: LEGAL_CURRENT_VERSIONS.refund,
    lastDrafted: '2027-01-01',
    summary:
      'Explains cancellation timing, renewal avoidance, refund eligibility, duplicate or mistaken payments, and post-cancellation data export access.',
    sections: [
      {
        id: 'draft-notice',
        heading: '1. Draft Notice',
        paragraphs: [
          'This Refund & Cancellation Policy is a DRAFT for review by a Malawian lawyer.',
          `Billing inquiries: ${LEGAL_OPERATOR_DETAILS.supportEmail} | ${LEGAL_OPERATOR_DETAILS.phone}.`,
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
        heading: '3. Refund Eligibility [TO CONFIRM]',
        paragraphs: [
          'Refund policy thresholds require business and legal confirmation before launch:',
        ],
        bullets: [
          'Duplicate or erroneous payments: refunded upon verification of bank or mobile-money proof [TO CONFIRM processing timeline, e.g., 14 business days].',
          'Unused partial months or annual plans: [TO CONFIRM whether pro-rata refunds or non-refundable policy applies].',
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
    title: 'Data Processing Agreement (DRAFT)',
    shortTitle: 'Data Processing Agreement',
    version: LEGAL_CURRENT_VERSIONS.dpa,
    lastDrafted: '2027-01-01',
    summary:
      'Sets out controller (tenant) and processor (PrintFlow Manager operator) obligations, security measures, sub-processors, breach notification, and deletion duties.',
    sections: [
      {
        id: 'roles',
        heading: '1. Draft Notice & Parties / Roles',
        paragraphs: [
          'This Data Processing Agreement ("DPA") is a DRAFT for review by a Malawian lawyer.',
          `With respect to business, customer, vendor, and employee personal data uploaded into a tenant workspace, the Tenant acts as the Data Controller and ${LEGAL_OPERATOR_DETAILS.legalEntityName} (operating ${LEGAL_OPERATOR_DETAILS.tradingName}) acts as the Data Processor.`,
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
        heading: '4. Authorised Sub-Processors [TO CONFIRM]',
        paragraphs: [
          'Current optional infrastructure categories used only when configured (confirm exact legal entities, countries, and executed DPAs before launch):',
        ],
        bullets: [
          'Database, Auth & Storage host: Supabase / managed PostgreSQL [TO CONFIRM].',
          'SMS / WhatsApp gateway: Twilio [TO CONFIRM].',
          'Transactional email relay: SMTP provider [TO CONFIRM].',
          'AI processing: Google Gemini API (only when AI features are enabled/invoked) [TO CONFIRM].',
        ],
      },
      {
        id: 'breach-assistance',
        heading: '5. Breach Notification & Data Subject Requests',
        paragraphs: [
          'The Processor will notify the Controller without undue delay upon becoming aware of a confirmed personal data breach affecting the Controller’s workspace [TO CONFIRM target notification SLA, e.g., within 48 hours to allow Controller 72-hour regulatory reporting].',
          'The Processor supports the Controller through self-service data export, record correction, customer PII anonymisation, and marketing consent withdrawal tools.',
        ],
      },
      {
        id: 'cross-border-deletion',
        heading: '6. Cross-Border Transfers, Return & Deletion',
        paragraphs: [
          `Transfers outside Malawi (if any): [TO CONFIRM adequacy / contractual safeguards / explicit consent mechanism under the Malawi Data Protection Act, 2024].`,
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
  status: 'to_confirm';
}

export const MALAWI_DPA_2024_OPEN_QUESTIONS: OpenLegalQuestion[] = [
  {
    id: 'macra-registration',
    topic: 'MACRA / Data Protection Authority Registration',
    question:
      'Must the platform operator register as a data controller and/or data processor of significant importance with MACRA (or the designated authority under the Malawi Data Protection Act, 2024)? Confirm registration fees, thresholds, and filing timeline.',
    status: 'to_confirm',
  },
  {
    id: 'dpo-designation',
    topic: 'Data Protection Officer (DPO)',
    question:
      'Is appointing a formal Data Protection Officer mandatory based on processing volume/scale (especially payroll, IDs, or school exam contracts)?',
    status: 'to_confirm',
  },
  {
    id: 'cross-border',
    topic: 'Cross-Border Data Transfers',
    question:
      'Confirm hosting regions for PostgreSQL/Supabase, backups, SMTP, Twilio, and Gemini API, and document the lawful cross-border transfer mechanism required under the Malawi Data Protection Act, 2024.',
    status: 'to_confirm',
  },
  {
    id: 'children-data',
    topic: "Children's Personal Data",
    question:
      'Tenants serving schools may run exam printing contracts. Confirm the exact age threshold and consent rules under Malawi law and contractual prohibitions on uploading student PII.',
    status: 'to_confirm',
  },
  {
    id: 'breach-window',
    topic: 'Personal Data Breach Notification Timing',
    question:
      'Confirm statutory notification deadlines to MACRA / Data Protection Authority (e.g., 72 hours) and affected data subjects, plus required report contents.',
    status: 'to_confirm',
  },
  {
    id: 'retention-periods',
    topic: 'Retention & Account Closure Periods',
    question:
      'Confirm exact post-closure export window, permanent deletion grace period, and statutory retention periods for Malawian tax (MRA), employment/payroll, and company accounting records.',
    status: 'to_confirm',
  },
  {
    id: 'business-identity',
    topic: 'Operator Business Identity & Contacts',
    question:
      'Replace all [TO CONFIRM] placeholders with registered legal entity name, MBRS number, MRA TPIN, physical/postal address in Malawi, support email, privacy email, and telephone number.',
    status: 'to_confirm',
  },
  {
    id: 'billing-terms',
    topic: 'Commercial Billing, Renewals & Refunds',
    question:
      'Confirm auto-renewal vs manual payment proof rules, non-payment grace period, refund eligibility for unused annual/monthly periods, liability cap, and dispute jurisdiction.',
    status: 'to_confirm',
  },
];
