import type { Transaction } from '@electric-sql/pglite';
import { AccountingError } from './accountingEngine.ts';

type Queryable = Pick<Transaction, 'query'>;

export interface BankPaymentInstruction {
  bankName: string;
  accountName: string;
  accountNumber: string;
  branch?: string | null;
  swiftCode?: string | null;
}

export interface MobileMoneyInstruction {
  provider: string;
  accountName?: string | null;
  number: string;
}

export interface SellerPaymentInstructions {
  bank: BankPaymentInstruction[];
  mobileMoney: MobileMoneyInstruction[];
}

export interface PlatformSellerProfile {
  legalName: string | null;
  address: string | null;
  phone: string | null;
  email: string | null;
  website: string | null;
  tpin: string | null;
  paymentInstructions: SellerPaymentInstructions;
  updatedBy: number | null;
  updatedAt: string | null;
}

export interface SellerSnapshot {
  legalName: string;
  address: string;
  phone: string;
  email: string;
  website: string | null;
  tpin: string | null;
}

export interface CustomerSnapshot {
  companyId: number;
  name: string | null;
  legalName: string | null;
  address: string | null;
  postalAddress: string | null;
  cityStateZip: string | null;
  phone: string | null;
  email: string | null;
  taxId: string | null;
}

export type RequiredSellerField =
  | 'legalName'
  | 'address'
  | 'phone'
  | 'email'
  | 'paymentInstructions';

export const REQUIRED_SELLER_FIELDS: readonly RequiredSellerField[] = [
  'legalName',
  'address',
  'phone',
  'email',
  'paymentInstructions',
] as const;

export const SELLER_FIELD_LABELS: Record<RequiredSellerField, string> = {
  legalName: 'Legal name',
  address: 'Address',
  phone: 'Phone',
  email: 'Email',
  paymentInstructions: 'Payment instructions (at least one bank or mobile money entry)',
};

export interface SellerProfileCompleteness {
  isComplete: boolean;
  requiredFields: readonly RequiredSellerField[];
  missingFields: RequiredSellerField[];
  missingLabels: string[];
  invalidFields?: string[];
  invalidLabels?: string[];
}

export interface InvoiceConfigurationSummary {
  currency: string;
  invoiceNumberFormat: string;
  taxTreatmentStatus: 'pending_business_confirmation';
  taxTreatmentNote: string;
  snapshotProtection: 'immutable_after_issuance';
  dueDaysDefault: number;
}

export interface SellerProfileAuditEvent {
  id: number;
  actor_user_id: number | null;
  actor_username: string | null;
  event_type: string;
  previous_state: Record<string, unknown> | null;
  new_state: Record<string, unknown> | null;
  reason: string | null;
  created_at: string;
}

export const SUBSCRIPTION_DEFAULT_CURRENCY = 'MWK';
export const SUBSCRIPTION_INVOICE_NUMBER_FORMAT = 'SUB-YYYYMMDD-XXXXXX';
export const SUBSCRIPTION_INVOICE_DUE_DAYS = 7;

export function getInvoiceConfigurationSummary(): InvoiceConfigurationSummary {
  return {
    currency: SUBSCRIPTION_DEFAULT_CURRENCY,
    invoiceNumberFormat: SUBSCRIPTION_INVOICE_NUMBER_FORMAT,
    taxTreatmentStatus: 'pending_business_confirmation',
    taxTreatmentNote:
      'No tax rate or VAT/withholding treatment is assumed automatically. Confirm TPIN display and Malawi tax requirements with your finance/tax advisor before issuing commercial invoices.',
    snapshotProtection: 'immutable_after_issuance',
    dueDaysDefault: SUBSCRIPTION_INVOICE_DUE_DAYS,
  };
}

const MAX_PAYMENT_ENTRIES = 10;
const MAX_FIELD_LEN = 240;
const MAX_ADDRESS_LEN = 600;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function cleanOptionalText(raw: unknown, fieldLabel: string, maxLen = MAX_FIELD_LEN): string | null {
  if (raw === undefined || raw === null) return null;
  const trimmed = String(raw).trim();
  if (!trimmed) return null;
  if (trimmed.length > maxLen) {
    throw new AccountingError(
      400,
      `${fieldLabel} must be at most ${maxLen} characters.`,
      'INVALID_SELLER_PROFILE'
    );
  }
  return trimmed;
}

function normalizeEmail(raw: unknown): string | null {
  const email = cleanOptionalText(raw, 'Email', 180);
  if (!email) return null;
  if (!EMAIL_RE.test(email)) {
    throw new AccountingError(400, 'Please enter a valid seller email address.', 'INVALID_SELLER_EMAIL');
  }
  return email;
}

function normalizeWebsite(raw: unknown): string | null {
  const website = cleanOptionalText(raw, 'Website', 240);
  if (!website) return null;
  if (/^(javascript|data|vbscript|file):/i.test(website)) {
    throw new AccountingError(400, 'Website URL scheme is not allowed.', 'INVALID_SELLER_WEBSITE');
  }
  if (/^https?:\/\//i.test(website)) {
    try {
      const parsed = new URL(website);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw new Error('bad protocol');
      }
      return parsed.toString();
    } catch {
      throw new AccountingError(400, 'Please enter a valid website URL.', 'INVALID_SELLER_WEBSITE');
    }
  }
  // Allow clean bare domain values like example.com (no spaces or control chars)
  if (/\s/.test(website) || !/^[A-Za-z0-9.-]+\.[A-Za-z]{2,}(\/.*)?$/.test(website)) {
    throw new AccountingError(
      400,
      'Website must be a valid domain or http(s) URL.',
      'INVALID_SELLER_WEBSITE'
    );
  }
  return website;
}

export function normalizePaymentInstructions(raw: unknown): SellerPaymentInstructions {
  if (raw === undefined || raw === null) {
    return { bank: [], mobileMoney: [] };
  }
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new AccountingError(
      400,
      'paymentInstructions must be an object containing bank and mobileMoney lists.',
      'INVALID_PAYMENT_INSTRUCTIONS'
    );
  }
  const obj = raw as Record<string, unknown>;
  const rawBank = obj.bank === undefined || obj.bank === null ? [] : obj.bank;
  const rawMobile = obj.mobileMoney === undefined || obj.mobileMoney === null ? [] : obj.mobileMoney;
  if (!Array.isArray(rawBank) || !Array.isArray(rawMobile)) {
    throw new AccountingError(
      400,
      'paymentInstructions.bank and paymentInstructions.mobileMoney must be arrays.',
      'INVALID_PAYMENT_INSTRUCTIONS'
    );
  }
  if (rawBank.length > MAX_PAYMENT_ENTRIES || rawMobile.length > MAX_PAYMENT_ENTRIES) {
    throw new AccountingError(
      400,
      `At most ${MAX_PAYMENT_ENTRIES} entries are allowed per payment method type.`,
      'INVALID_PAYMENT_INSTRUCTIONS'
    );
  }

  const bank: BankPaymentInstruction[] = [];
  for (let i = 0; i < rawBank.length; i += 1) {
    const entry = rawBank[i];
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new AccountingError(400, `Bank entry #${i + 1} is invalid.`, 'INVALID_PAYMENT_INSTRUCTIONS');
    }
    const e = entry as Record<string, unknown>;
    const bankName = cleanOptionalText(e.bankName, `Bank #${i + 1} name`, 120);
    const accountName = cleanOptionalText(e.accountName, `Bank #${i + 1} account name`, 160);
    const accountNumber = cleanOptionalText(e.accountNumber, `Bank #${i + 1} account number`, 80);
    const branch = cleanOptionalText(e.branch, `Bank #${i + 1} branch`, 120);
    const swiftCode = cleanOptionalText(e.swiftCode, `Bank #${i + 1} SWIFT code`, 40);
    // Drop completely blank placeholder rows; reject partially filled rows
    if (!bankName && !accountName && !accountNumber && !branch && !swiftCode) continue;
    if (!bankName || !accountName || !accountNumber) {
      throw new AccountingError(
        400,
        `Bank entry #${i + 1} requires bank name, account name, and account number.`,
        'INVALID_PAYMENT_INSTRUCTIONS'
      );
    }
    bank.push({ bankName, accountName, accountNumber, branch, swiftCode });
  }

  const mobileMoney: MobileMoneyInstruction[] = [];
  for (let i = 0; i < rawMobile.length; i += 1) {
    const entry = rawMobile[i];
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new AccountingError(
        400,
        `Mobile money entry #${i + 1} is invalid.`,
        'INVALID_PAYMENT_INSTRUCTIONS'
      );
    }
    const e = entry as Record<string, unknown>;
    const provider = cleanOptionalText(e.provider, `Mobile money #${i + 1} provider`, 80);
    const accountName = cleanOptionalText(e.accountName, `Mobile money #${i + 1} account name`, 160);
    const number = cleanOptionalText(e.number, `Mobile money #${i + 1} number`, 60);
    if (!provider && !accountName && !number) continue;
    if (!provider || !number) {
      throw new AccountingError(
        400,
        `Mobile money entry #${i + 1} requires provider and number.`,
        'INVALID_PAYMENT_INSTRUCTIONS'
      );
    }
    mobileMoney.push({ provider, accountName, number });
  }

  return { bank, mobileMoney };
}

export function emptySellerProfile(): PlatformSellerProfile {
  return {
    legalName: null,
    address: null,
    phone: null,
    email: null,
    website: null,
    tpin: null,
    paymentInstructions: { bank: [], mobileMoney: [] },
    updatedBy: null,
    updatedAt: null,
  };
}

function parseStoredPaymentInstructions(raw: unknown): SellerPaymentInstructions {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { bank: [], mobileMoney: [] };
  }
  const obj = raw as Record<string, unknown>;
  const bank: BankPaymentInstruction[] = Array.isArray(obj.bank)
    ? obj.bank
        .filter((e): e is Record<string, unknown> => Boolean(e && typeof e === 'object' && !Array.isArray(e)))
        .map(e => ({
          bankName: String(e.bankName || '').trim(),
          accountName: String(e.accountName || '').trim(),
          accountNumber: String(e.accountNumber || '').trim(),
          branch: e.branch ? String(e.branch).trim() : null,
          swiftCode: e.swiftCode ? String(e.swiftCode).trim() : null,
        }))
        .filter(e => Boolean(e.bankName && e.accountName && e.accountNumber))
    : [];
  const mobileMoney: MobileMoneyInstruction[] = Array.isArray(obj.mobileMoney)
    ? obj.mobileMoney
        .filter((e): e is Record<string, unknown> => Boolean(e && typeof e === 'object' && !Array.isArray(e)))
        .map(e => ({
          provider: String(e.provider || '').trim(),
          accountName: e.accountName ? String(e.accountName).trim() : null,
          number: String(e.number || '').trim(),
        }))
        .filter(e => Boolean(e.provider && e.number))
    : [];
  return { bank, mobileMoney };
}

export function mapSellerProfileRow(row: any | undefined): PlatformSellerProfile {
  if (!row) return emptySellerProfile();
  return {
    legalName: row.legal_name ? String(row.legal_name).trim() || null : null,
    address: row.address ? String(row.address).trim() || null : null,
    phone: row.phone ? String(row.phone).trim() || null : null,
    email: row.email ? String(row.email).trim() || null : null,
    website: row.website ? String(row.website).trim() || null : null,
    tpin: row.tpin ? String(row.tpin).trim() || null : null,
    paymentInstructions: parseStoredPaymentInstructions(row.payment_instructions),
    updatedBy: row.updated_by !== null && row.updated_by !== undefined ? Number(row.updated_by) : null,
    updatedAt: row.updated_at ? new Date(row.updated_at).toISOString() : null,
  };
}

export function evaluateSellerProfileCompleteness(
  profile: PlatformSellerProfile
): SellerProfileCompleteness {
  const missingFields: RequiredSellerField[] = [];
  const invalidFields: string[] = [];
  const invalidLabels: string[] = [];
  if (!profile.legalName?.trim()) missingFields.push('legalName');
  if (!profile.address?.trim()) missingFields.push('address');
  if (!profile.phone?.trim()) missingFields.push('phone');
  if (!profile.email?.trim()) {
    missingFields.push('email');
  } else if (!EMAIL_RE.test(profile.email.trim())) {
    invalidFields.push('email');
    invalidLabels.push('Email format is invalid');
  }
  if (profile.website?.trim()) {
    try {
      normalizeWebsite(profile.website);
    } catch {
      invalidFields.push('website');
      invalidLabels.push('Website URL is invalid');
    }
  }
  const hasBank = profile.paymentInstructions.bank.length > 0;
  const hasMobile = profile.paymentInstructions.mobileMoney.length > 0;
  if (!hasBank && !hasMobile) {
    missingFields.push('paymentInstructions');
  }
  return {
    isComplete: missingFields.length === 0 && invalidFields.length === 0,
    requiredFields: REQUIRED_SELLER_FIELDS,
    missingFields,
    missingLabels: missingFields.map(f => SELLER_FIELD_LABELS[f]),
    invalidFields,
    invalidLabels,
  };
}

export function assertSellerProfileCompleteForInvoicing(
  profile: PlatformSellerProfile
): { sellerSnapshot: SellerSnapshot; paymentInstructionsSnapshot: SellerPaymentInstructions } {
  const completeness = evaluateSellerProfileCompleteness(profile);
  if (!completeness.isComplete) {
    const problems = [
      ...(completeness.missingLabels.length > 0
        ? [`Missing: ${completeness.missingLabels.join(', ')}`]
        : []),
      ...(completeness.invalidLabels && completeness.invalidLabels.length > 0
        ? [`Invalid: ${completeness.invalidLabels.join(', ')}`]
        : []),
    ];
    throw new AccountingError(
      409,
      `New subscription invoices are blocked until the platform seller profile is complete. ${problems.join('. ')}.`,
      'SELLER_PROFILE_INCOMPLETE'
    );
  }
  return {
    sellerSnapshot: {
      legalName: profile.legalName!.trim(),
      address: profile.address!.trim(),
      phone: profile.phone!.trim(),
      email: profile.email!.trim(),
      website: profile.website?.trim() || null,
      tpin: profile.tpin?.trim() || null,
    },
    paymentInstructionsSnapshot: {
      bank: profile.paymentInstructions.bank.map(b => ({
        bankName: b.bankName,
        accountName: b.accountName,
        accountNumber: b.accountNumber,
        branch: b.branch ?? null,
        swiftCode: b.swiftCode ?? null,
      })),
      mobileMoney: profile.paymentInstructions.mobileMoney.map(m => ({
        provider: m.provider,
        accountName: m.accountName ?? null,
        number: m.number,
      })),
    },
  };
}

export function formatSubscriptionInvoiceTypeLabel(invoiceType: string): string {
  switch (String(invoiceType || '').trim().toLowerCase()) {
    case 'new':
      return 'New subscription';
    case 'renewal':
      return 'Subscription renewal';
    case 'upgrade_proration':
      return 'Upgrade proration';
    case 'addon':
      return 'Add-on';
    case 'top_up':
      return 'Top-up';
    default:
      return String(invoiceType || 'Subscription charge').replace(/_/g, ' ');
  }
}

export function buildInvoiceLineDescription(params: {
  invoiceType: string;
  planDisplayName?: string | null;
  planSlug?: string | null;
  metadata?: Record<string, unknown> | null;
  billingCycle?: string | null;
}): string {
  const typeLabel = formatSubscriptionInvoiceTypeLabel(params.invoiceType);
  const metadata =
    params.metadata && typeof params.metadata === 'object' ? params.metadata : null;
  const cycleLabel = String(params.billingCycle || '').trim();
  if (params.invoiceType === 'addon' && metadata && metadata.addonKind === 'extra_seats') {
    const qty = Number(metadata.seatQuantity ?? 0);
    const qtyLabel = qty > 0 ? `+${qty} seat${qty === 1 ? '' : 's'}` : 'Extra seats';
    const parts = [typeLabel, `Extra User Seats (${qtyLabel})`];
    if (cycleLabel) parts.push(`(${cycleLabel})`);
    return parts.join(' — ');
  }
  const metaSlug =
    metadata && typeof metadata.targetPlanSlug === 'string'
      ? metadata.targetPlanSlug.trim()
      : '';
  const planLabel = String(params.planDisplayName || params.planSlug || metaSlug || '').trim();
  const quoteNumber =
    metadata && typeof metadata.quoteNumber === 'string' ? metadata.quoteNumber.trim() : '';
  const parts = [typeLabel];
  if (planLabel) parts.push(planLabel);
  if (quoteNumber) {
    const rev = Number(metadata?.quoteVersion ?? 0);
    parts.push(`(Quote ${quoteNumber}${rev > 1 ? ` Rev ${rev}` : ''})`);
  } else if (cycleLabel) {
    parts.push(`(${cycleLabel})`);
  }
  const billedSeats =
    metadata && Number(metadata.purchasedSeatsBilled ?? 0) > 0
      ? Number(metadata.purchasedSeatsBilled)
      : 0;
  if (params.invoiceType === 'renewal' && billedSeats > 0) {
    parts.push(`+ ${billedSeats} purchased extra seat${billedSeats === 1 ? '' : 's'}`);
  }
  return parts.join(' — ');
}

export async function getPlatformSellerProfileRecord(tx: Queryable): Promise<PlatformSellerProfile> {
  const res = await tx.query<any>(
    `SELECT legal_name, address, phone, email, website, tpin, payment_instructions, updated_by, updated_at
       FROM platform_seller_profiles
      WHERE id = 1
      LIMIT 1`
  );
  return mapSellerProfileRow(res.rows[0]);
}

export async function getPlatformSellerProfileSummary(tx: Queryable): Promise<{
  profile: PlatformSellerProfile;
  completeness: SellerProfileCompleteness;
  legacyInvoicesWithoutSnapshotCount: number;
  invoiceConfig: InvoiceConfigurationSummary;
  auditEvents: SellerProfileAuditEvent[];
}> {
  const [profile, legacyCountRes, auditRes] = await Promise.all([
    getPlatformSellerProfileRecord(tx),
    tx.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt
         FROM subscription_invoices
        WHERE snapshot_version IS NULL`
    ),
    tx.query<any>(
      `SELECT id, actor_user_id, actor_username, event_type, previous_state, new_state, reason, created_at
         FROM subscription_audit_events
        WHERE entity_type = 'platform_seller_profiles'
          AND event_type = 'SELLER_PROFILE_UPDATED'
        ORDER BY id DESC
        LIMIT 25`
    ),
  ]);
  return {
    profile,
    completeness: evaluateSellerProfileCompleteness(profile),
    legacyInvoicesWithoutSnapshotCount: Number(legacyCountRes.rows[0]?.cnt ?? 0),
    invoiceConfig: getInvoiceConfigurationSummary(),
    auditEvents: auditRes.rows.map(r => ({
      id: Number(r.id),
      actor_user_id: r.actor_user_id !== null && r.actor_user_id !== undefined ? Number(r.actor_user_id) : null,
      actor_username: r.actor_username ? String(r.actor_username) : null,
      event_type: String(r.event_type),
      previous_state: (r.previous_state && typeof r.previous_state === 'object' ? r.previous_state : null) as Record<string, unknown> | null,
      new_state: (r.new_state && typeof r.new_state === 'object' ? r.new_state : null) as Record<string, unknown> | null,
      reason: r.reason ? String(r.reason) : null,
      created_at: r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at),
    })),
  };
}

export async function requireCompleteSellerProfileForInvoicing(
  tx: Queryable
): Promise<{ sellerSnapshot: SellerSnapshot; paymentInstructionsSnapshot: SellerPaymentInstructions }> {
  const profile = await getPlatformSellerProfileRecord(tx);
  return assertSellerProfileCompleteForInvoicing(profile);
}

export async function loadCustomerSnapshot(
  tx: Queryable,
  companyId: number
): Promise<CustomerSnapshot> {
  const res = await tx.query<any>(
    `SELECT id, name, legal_name, address, postal_address, city_state_zip, phone, email, tax_id_ein
       FROM companies
      WHERE id = $1
      LIMIT 1`,
    [companyId]
  );
  const row = res.rows[0];
  if (!row) {
    throw new AccountingError(404, 'Company not found for invoice snapshot.', 'COMPANY_NOT_FOUND');
  }
  return {
    companyId: Number(row.id),
    name: row.name ? String(row.name).trim() || null : null,
    legalName: row.legal_name ? String(row.legal_name).trim() || null : null,
    address: row.address ? String(row.address).trim() || null : null,
    postalAddress: row.postal_address ? String(row.postal_address).trim() || null : null,
    cityStateZip: row.city_state_zip ? String(row.city_state_zip).trim() || null : null,
    phone: row.phone ? String(row.phone).trim() || null : null,
    email: row.email ? String(row.email).trim() || null : null,
    taxId: row.tax_id_ein ? String(row.tax_id_ein).trim() || null : null,
  };
}

export interface UpsertPlatformSellerProfileInput {
  legalName?: unknown;
  address?: unknown;
  phone?: unknown;
  email?: unknown;
  website?: unknown;
  tpin?: unknown;
  paymentInstructions?: unknown;
}

const SELLER_PROFILE_STRING_FIELDS: ReadonlyArray<readonly [keyof UpsertPlatformSellerProfileInput, string]> = [
  ['legalName', 'Legal name'],
  ['address', 'Address'],
  ['phone', 'Phone'],
  ['email', 'Email'],
  ['website', 'Website'],
  ['tpin', 'TPIN'],
];

function assertStringFieldTypes(input: UpsertPlatformSellerProfileInput): void {
  for (const [field, label] of SELLER_PROFILE_STRING_FIELDS) {
    const value = input[field];
    if (value !== undefined && typeof value !== 'string') {
      throw new AccountingError(
        400,
        `${label} must be a string.`,
        'INVALID_SELLER_PROFILE'
      );
    }
  }
}

/** Validates the PUT body shape (plain object) and string field value types. */
export function validateSellerProfileRequestBody(body: unknown): UpsertPlatformSellerProfileInput {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new AccountingError(400, 'Request body must be a JSON object.', 'INVALID_SELLER_PROFILE');
  }
  const input = body as UpsertPlatformSellerProfileInput;
  assertStringFieldTypes(input);
  return input;
}

/** Validates an optional administrative reason for updating the seller profile. */
export function validateSellerProfileReason(raw: unknown): string | null {
  if (raw === undefined) return null;
  if (typeof raw !== 'string') {
    throw new AccountingError(400, 'Reason must be a string.', 'INVALID_SELLER_PROFILE');
  }
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.length > 500) {
    throw new AccountingError(
      400,
      'Reason must be at most 500 characters.',
      'INVALID_SELLER_PROFILE'
    );
  }
  return trimmed;
}

export async function upsertPlatformSellerProfile(
  tx: Queryable,
  input: UpsertPlatformSellerProfileInput,
  actor: { userId: number; username: string }
): Promise<{
  previous: PlatformSellerProfile;
  profile: PlatformSellerProfile;
  completeness: SellerProfileCompleteness;
}> {
  assertStringFieldTypes(input);
  const previous = await getPlatformSellerProfileRecord(tx);
  const legalName = cleanOptionalText(input.legalName, 'Legal name', 200);
  const address = cleanOptionalText(input.address, 'Address', MAX_ADDRESS_LEN);
  const phone = cleanOptionalText(input.phone, 'Phone', 80);
  const email = normalizeEmail(input.email);
  const website = normalizeWebsite(input.website);
  const tpin = cleanOptionalText(input.tpin, 'TPIN', 80);
  const paymentInstructions = normalizePaymentInstructions(input.paymentInstructions);

  const res = await tx.query<any>(
    `INSERT INTO platform_seller_profiles (
       id, legal_name, address, phone, email, website, tpin, payment_instructions, updated_by, updated_at
     ) VALUES (1, $1, $2, $3, $4, $5, $6, $7::jsonb, $8, NOW())
     ON CONFLICT (id) DO UPDATE SET
       legal_name = EXCLUDED.legal_name,
       address = EXCLUDED.address,
       phone = EXCLUDED.phone,
       email = EXCLUDED.email,
       website = EXCLUDED.website,
       tpin = EXCLUDED.tpin,
       payment_instructions = EXCLUDED.payment_instructions,
       updated_by = EXCLUDED.updated_by,
       updated_at = NOW()
     RETURNING legal_name, address, phone, email, website, tpin, payment_instructions, updated_by, updated_at`,
    [
      legalName,
      address,
      phone,
      email,
      website,
      tpin,
      JSON.stringify(paymentInstructions),
      actor.userId,
    ]
  );

  const profile = mapSellerProfileRow(res.rows[0]);
  return {
    previous,
    profile,
    completeness: evaluateSellerProfileCompleteness(profile),
  };
}
