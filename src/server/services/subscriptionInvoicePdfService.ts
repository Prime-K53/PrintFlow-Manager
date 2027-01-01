import React from 'react';
import path from 'node:path';
import { Font, renderToBuffer } from '@react-pdf/renderer';
import type { CompanyConfig } from '../../pdf/stubs/types.ts';
import type { SubscriptionDoc } from '../../pdf/schemas.ts';
import {
  buildInvoiceLineDescription,
  type CustomerSnapshot,
  type SellerPaymentInstructions,
  type SellerSnapshot,
} from './platformSellerProfileService.ts';

/**
 * Row shape queried strictly from subscription_invoices joined with
 * companies (legacy fallback only when customer_snapshot is NULL) and
 * subscription_plans (display label fallback only when line_description_snapshot
 * is NULL — never pricing columns).
 */
export interface SubscriptionInvoicePdfRow {
  id: number | string;
  company_id: number | string;
  subscription_id: number | string;
  invoice_number: string;
  invoice_type: string;
  plan_id?: number | string | null;
  plan_slug?: string | null;
  plan_display_name?: string | null;
  billing_cycle: string;
  currency: string;
  subtotal: string | number;
  proration_credit: string | number;
  total_amount: string | number;
  status: string;
  period_start?: string | Date | null;
  period_end?: string | Date | null;
  due_at?: string | Date | null;
  paid_at?: string | Date | null;
  notes?: string | null;
  metadata?: Record<string, unknown> | null;
  created_at: string | Date;
  seller_snapshot?: SellerSnapshot | null;
  customer_snapshot?: CustomerSnapshot | null;
  payment_instructions_snapshot?: SellerPaymentInstructions | null;
  line_description_snapshot?: string | null;
  snapshot_version?: number | null;
  snapshotted_at?: string | Date | null;
  company_name?: string | null;
  company_legal_name?: string | null;
  company_address?: string | null;
  company_postal_address?: string | null;
  company_city_state_zip?: string | null;
  company_phone?: string | null;
  company_email?: string | null;
  company_tax_id?: string | null;
}

export type SubscriptionInvoicePdfDocData = SubscriptionDoc & {
  isSubscriptionInvoice: true;
  invoiceType: string;
  discountLabel?: string;
  paidDate?: string;
  email?: string;
  paymentInstructions?: SellerPaymentInstructions;
  hasSnapshot: boolean;
};

let cachedPrimeDocument: typeof import('../../pdf/PrimeDocument.tsx').PrimeDocument | null = null;
let fontsRegistered = false;

/**
 * Registers PrimeMono from the local font asset before loading PrimeDocument
 * (matching src/pdf/companyLogo.test.tsx) so @react-pdf/font resolves the
 * filesystem path in Node instead of '/fonts/...'.
 */
async function loadPrimeDocument() {
  if (!fontsRegistered) {
    Font.register({
      family: 'PrimeMono',
      fonts: [{ src: path.join(process.cwd(), 'public', 'fonts', 'JetBrainsMono-Regular.ttf') }],
    });
    fontsRegistered = true;
  }
  if (!cachedPrimeDocument) {
    const mod = await import('../../pdf/PrimeDocument.tsx');
    cachedPrimeDocument = mod.PrimeDocument;
  }
  return cachedPrimeDocument;
}

function toIsoDate(value: string | Date | null | undefined): string | undefined {
  if (!value) return undefined;
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) {
    const raw = String(value).trim();
    return raw ? raw.slice(0, 10) : undefined;
  }
  return d.toISOString().slice(0, 10);
}

function toFiniteAmount(value: string | number | null | undefined): number {
  const num = Number(value ?? 0);
  if (!Number.isFinite(num) || num < 0) return 0;
  return Number(num.toFixed(2));
}

function normalizeDisplayCurrency(raw: string | null | undefined): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed || trimmed.toUpperCase() === 'MWK') return 'K';
  return trimmed;
}

function joinAddress(primary?: string | null, cityStateZip?: string | null): string {
  const parts = [String(primary || '').trim(), String(cityStateZip || '').trim()].filter(Boolean);
  const deduped: string[] = [];
  for (const part of parts) {
    if (!deduped.some(existing => existing.toLowerCase().includes(part.toLowerCase()))) {
      deduped.push(part);
    }
  }
  return deduped.join(', ');
}

function readSellerSnapshot(raw: unknown): SellerSnapshot | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const legalName = String(obj.legalName || '').trim();
  const address = String(obj.address || '').trim();
  const phone = String(obj.phone || '').trim();
  const email = String(obj.email || '').trim();
  const website = obj.website ? String(obj.website).trim() || null : null;
  const tpin = obj.tpin ? String(obj.tpin).trim() || null : null;
  if (!legalName && !address && !phone && !email && !website && !tpin) return null;
  return { legalName, address, phone, email, website, tpin };
}

function readCustomerSnapshot(raw: unknown): CustomerSnapshot | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  return {
    companyId: Number(obj.companyId || 0),
    name: obj.name ? String(obj.name).trim() || null : null,
    legalName: obj.legalName ? String(obj.legalName).trim() || null : null,
    address: obj.address ? String(obj.address).trim() || null : null,
    postalAddress: obj.postalAddress ? String(obj.postalAddress).trim() || null : null,
    cityStateZip: obj.cityStateZip ? String(obj.cityStateZip).trim() || null : null,
    phone: obj.phone ? String(obj.phone).trim() || null : null,
    email: obj.email ? String(obj.email).trim() || null : null,
    taxId: obj.taxId ? String(obj.taxId).trim() || null : null,
  };
}

function readPaymentInstructionsSnapshot(raw: unknown): SellerPaymentInstructions | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const bank = Array.isArray(obj.bank)
    ? obj.bank
        .filter((e): e is Record<string, unknown> => Boolean(e && typeof e === 'object' && !Array.isArray(e)))
        .map(e => ({
          bankName: String(e.bankName || '').trim(),
          accountName: String(e.accountName || '').trim(),
          accountNumber: String(e.accountNumber || '').trim(),
          branch: e.branch ? String(e.branch).trim() || null : null,
          swiftCode: e.swiftCode ? String(e.swiftCode).trim() || null : null,
        }))
        .filter(e => Boolean(e.bankName && e.accountName && e.accountNumber))
    : [];
  const mobileMoney = Array.isArray(obj.mobileMoney)
    ? obj.mobileMoney
        .filter((e): e is Record<string, unknown> => Boolean(e && typeof e === 'object' && !Array.isArray(e)))
        .map(e => ({
          provider: String(e.provider || '').trim(),
          accountName: e.accountName ? String(e.accountName).trim() || null : null,
          number: String(e.number || '').trim(),
        }))
        .filter(e => Boolean(e.provider && e.number))
    : [];
  if (bank.length === 0 && mobileMoney.length === 0) return null;
  return { bank, mobileMoney };
}

/**
 * Seller configuration reads strictly from the invoice's frozen seller_snapshot.
 * For legacy invoices without a snapshot, legalName, address, phone, email,
 * website, and tax ID remain strictly undefined (never live profile, never guessed).
 */
export function buildSubscriptionSellerConfig(
  currencySymbol: string,
  sellerSnapshot?: SellerSnapshot | null
): CompanyConfig {
  const snap = readSellerSnapshot(sellerSnapshot);
  return {
    companyName: 'PrintFlow Manager',
    legalName: snap?.legalName || undefined,
    address: snap?.address || undefined,
    phone: snap?.phone || undefined,
    email: snap?.email || undefined,
    website: snap?.website || undefined,
    ein: snap?.tpin || undefined,
    currencySymbol,
    baseCurrency: 'MWK',
    footer: 'PrintFlow Manager subscription invoice — generated from stored invoice records.',
    invoiceTemplates: {
      engine: 'Clean',
      showCompanyLogo: false,
      showDueDate: true,
      showPaymentTerms: false,
      showAccountSummary: false,
      showOutstandingAndWalletBalances: false,
    },
  };
}

/**
 * Pure mapper from a stored subscription invoice DB row to PrimeDocument's
 * SubscriptionDoc payload. Uses ONLY stored invoice financial amounts and
 * frozen snapshots when present — never reads current plan prices, never reads
 * the live seller profile for historical PDFs, and emits NO tax lines.
 */
export function buildSubscriptionInvoicePdfModel(row: SubscriptionInvoicePdfRow): {
  data: SubscriptionInvoicePdfDocData;
  config: CompanyConfig;
  fileName: string;
} {
  const currency = normalizeDisplayCurrency(row.currency);
  const subtotal = toFiniteAmount(row.subtotal);
  const prorationCredit = toFiniteAmount(row.proration_credit);
  const totalAmount = toFiniteAmount(row.total_amount);
  const normalizedStatus = String(row.status || 'open').trim().toLowerCase();
  const isPaid = normalizedStatus === 'paid';
  const issueDate = toIsoDate(row.created_at) || new Date().toISOString().slice(0, 10);
  const dueDate = toIsoDate(row.due_at);
  const paidDate = isPaid ? toIsoDate(row.paid_at) : undefined;
  const billingPeriodStart = toIsoDate(row.period_start);
  const billingPeriodEnd = toIsoDate(row.period_end);

  const sellerSnapshot = readSellerSnapshot(row.seller_snapshot);
  const customerSnapshot = readCustomerSnapshot(row.customer_snapshot);
  const paymentInstructionsSnapshot = readPaymentInstructionsSnapshot(row.payment_instructions_snapshot);
  const hasSnapshot =
    row.snapshot_version !== null && row.snapshot_version !== undefined
      ? true
      : Boolean(sellerSnapshot || customerSnapshot || paymentInstructionsSnapshot || row.line_description_snapshot);

  // Customer details: strictly prefer snapshot when present; only fall back to
  // companies row for legacy invoices created before Batch 2b.
  const clientName = customerSnapshot
    ? String(customerSnapshot.legalName || '').trim() ||
      String(customerSnapshot.name || '').trim() ||
      `Company #${row.company_id}`
    : String(row.company_legal_name || '').trim() ||
      String(row.company_name || '').trim() ||
      `Company #${row.company_id}`;

  const address = customerSnapshot
    ? joinAddress(
        customerSnapshot.address || customerSnapshot.postalAddress,
        customerSnapshot.cityStateZip
      )
    : joinAddress(row.company_address || row.company_postal_address, row.company_city_state_zip);

  const phone = customerSnapshot
    ? customerSnapshot.phone || undefined
    : String(row.company_phone || '').trim() || undefined;
  const email = customerSnapshot
    ? customerSnapshot.email || undefined
    : String(row.company_email || '').trim() || undefined;
  const customerTaxId = customerSnapshot
    ? customerSnapshot.taxId || undefined
    : String(row.company_tax_id || '').trim() || undefined;

  const lineDesc = String(row.line_description_snapshot || '').trim()
    ? String(row.line_description_snapshot).trim()
    : buildInvoiceLineDescription({
        invoiceType: row.invoice_type,
        planDisplayName: row.plan_display_name,
        planSlug: row.plan_slug,
        metadata: row.metadata ?? null,
        billingCycle: row.billing_cycle,
      });

  const items: SubscriptionInvoicePdfDocData['items'] = [
    {
      desc: lineDesc,
      qty: 1,
      price: subtotal,
      total: subtotal,
    },
  ];

  const data: SubscriptionInvoicePdfDocData = {
    number: String(row.invoice_number),
    invoiceNumber: String(row.invoice_number),
    date: issueDate,
    dueDate,
    paidDate,
    billingPeriodStart,
    billingPeriodEnd,
    frequency: String(row.billing_cycle || '').trim() || undefined,
    clientName,
    address: address || undefined,
    phone,
    email,
    customerTaxId,
    currency,
    currencyCode: String(row.currency || 'MWK').trim() || 'MWK',
    items,
    subtotal,
    discount: prorationCredit,
    discountType: prorationCredit > 0 ? 'amount' : null,
    discountLabel: prorationCredit > 0 ? 'Proration Credit' : undefined,
    tax: 0,
    taxAmount: 0,
    amountPaid: isPaid ? totalAmount : 0,
    balanceDue: isPaid ? 0 : totalAmount,
    totalAmount,
    status: normalizedStatus,
    notes: String(row.notes || '').trim() || undefined,
    isSubscriptionInvoice: true,
    invoiceType: String(row.invoice_type || ''),
    paymentInstructions: paymentInstructionsSnapshot || undefined,
    hasSnapshot,
  };

  const safeNumber = String(row.invoice_number || `invoice-${row.id}`).replace(
    /[^A-Za-z0-9._-]/g,
    '_'
  );

  return {
    data,
    config: buildSubscriptionSellerConfig(currency, sellerSnapshot),
    fileName: `subscription-invoice-${safeNumber}.pdf`,
  };
}

export async function renderSubscriptionInvoicePdfBuffer(
  row: SubscriptionInvoicePdfRow
): Promise<{ buffer: Buffer; fileName: string }> {
  const PrimeDocument = await loadPrimeDocument();
  const { data, config, fileName } = buildSubscriptionInvoicePdfModel(row);
  const element = React.createElement(PrimeDocument, {
    type: 'SUBSCRIPTION',
    data,
    configOverride: config,
    colorMode: 'brand',
  });
  const raw = await renderToBuffer(element as any);
  return {
    buffer: Buffer.from(raw),
    fileName,
  };
}
