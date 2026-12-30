import React from 'react';
import path from 'node:path';
import { Font, renderToBuffer } from '@react-pdf/renderer';
import type { CompanyConfig } from '../../pdf/stubs/types.ts';
import type {
  CustomerSnapshot,
  SellerSnapshot,
} from './platformSellerProfileService.ts';

export interface SubscriptionReceiptPdfRow {
  id: number | string;
  company_id: number | string;
  subscription_id: number | string;
  invoice_id: number | string;
  payment_submission_id?: number | string | null;
  receipt_number: string;
  receipt_type: 'payment' | 'credit_application' | 'partial_payment' | string;
  amount_received: string | number;
  currency: string;
  payment_method: string;
  payment_reference?: string | null;
  issued_at: string | Date;
  invoice_number_snapshot: string;
  description_snapshot: string;
  seller_snapshot?: SellerSnapshot | null;
  customer_snapshot?: CustomerSnapshot | null;
  company_name?: string | null;
  company_legal_name?: string | null;
  company_address?: string | null;
  company_phone?: string | null;
  company_email?: string | null;
  reversed_amount?: string | number | null;
  refunded_amount?: string | number | null;
  is_reversed?: boolean;
}

let cachedPrimeDocument: typeof import('../../pdf/PrimeDocument.tsx').PrimeDocument | null = null;
let fontsRegistered = false;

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

function currencySymbolFor(currencyCode: string | null | undefined): string {
  const code = String(currencyCode || 'MWK').trim().toUpperCase();
  if (code === 'MWK') return 'K';
  if (code === 'USD') return '$';
  if (code === 'ZAR') return 'R';
  if (code === 'GBP') return '£';
  if (code === 'EUR') return '€';
  return code || 'K';
}

function toIsoDate(value: string | Date | null | undefined): string {
  if (!value) return new Date().toISOString().slice(0, 10);
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return String(value).slice(0, 10);
  return d.toISOString().slice(0, 10);
}

function toAmount(v: string | number | null | undefined): number {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
}

function formatMethodLabel(method: string): string {
  const m = String(method || '').trim().toLowerCase();
  if (m === 'bank_transfer') return 'Bank transfer';
  if (m === 'mobile_money') return 'Mobile money';
  if (m === 'tenant_credit') return 'Tenant credit';
  return m ? m.replace(/_/g, ' ') : 'Manual payment';
}

function buildSellerConfig(currency: string, seller?: SellerSnapshot | null): CompanyConfig {
  const legalName = seller?.legalName ? String(seller.legalName).trim() : 'PrintFlow Manager';
  return {
    companyName: legalName,
    legalName,
    address: seller?.address ? String(seller.address).trim() : '',
    phone: seller?.phone ? String(seller.phone).trim() : '',
    email: seller?.email ? String(seller.email).trim() : '',
    website: seller?.website ? String(seller.website).trim() : '',
    ein: seller?.tpin ? String(seller.tpin).trim() : '',
    currencySymbol: currency,
    showCompanyLogo: false,
  } as CompanyConfig;
}

export async function renderSubscriptionReceiptPdfBuffer(
  row: SubscriptionReceiptPdfRow
): Promise<{ buffer: Buffer; fileName: string }> {
  const PrimeDocument = await loadPrimeDocument();
  const currencyCode = String(row.currency || 'MWK').trim().toUpperCase();
  const currency = currencySymbolFor(currencyCode);
  const seller = row.seller_snapshot ?? null;
  const customer = row.customer_snapshot ?? null;
  const amountReceived = toAmount(row.amount_received);
  const reversedAmount = toAmount(row.reversed_amount);
  const refundedAmount = toAmount(row.refunded_amount);

  const customerName =
    String(customer?.legalName || customer?.name || row.company_legal_name || row.company_name || `Company #${row.company_id}`).trim();
  const customerAddress = String(customer?.address || customer?.postalAddress || row.company_address || '').trim() || undefined;
  const customerPhone = String(customer?.phone || row.company_phone || '').trim() || undefined;

  const typeLabel =
    row.receipt_type === 'credit_application'
      ? 'Tenant credit applied'
      : row.receipt_type === 'partial_payment'
        ? 'Partial payment received'
        : 'Subscription payment received';

  const statusNotes: string[] = [];
  if (row.is_reversed || reversedAmount > 0) {
    statusNotes.push(`NOTE: Payment reversed (${currencyCode} ${reversedAmount.toFixed(2)}). Original receipt retained unchanged for audit.`);
  }
  if (refundedAmount > 0) {
    statusNotes.push(`NOTE: Refund(s) recorded totaling ${currencyCode} ${refundedAmount.toFixed(2)}.`);
  }

  const data = {
    receiptNumber: String(row.receipt_number),
    date: toIsoDate(row.issued_at),
    customerName,
    address: customerAddress,
    phone: customerPhone,
    customerAddress,
    customerPhone,
    currency,
    currencyCode,
    amountReceived,
    amountApplied: amountReceived,
    paymentMethod: formatMethodLabel(row.payment_method),
    paymentReference: row.payment_reference ? String(row.payment_reference).trim() : undefined,
    notes: [`${typeLabel} for Invoice ${row.invoice_number_snapshot}. ${row.description_snapshot}`, ...statusNotes].join('\n'),
    allocations: [
      {
        invoiceNumber: String(row.invoice_number_snapshot),
        allocatedAmount: amountReceived,
        description: row.description_snapshot,
      },
    ],
    appliedInvoices: [String(row.invoice_number_snapshot)],
    currentBalance: 0,
    walletDeposit: 0,
  };

  const element = React.createElement(PrimeDocument, {
    type: 'RECEIPT',
    data,
    configOverride: buildSellerConfig(currency, seller),
    colorMode: 'brand',
  });
  const raw = await renderToBuffer(element as any);
  const safeNo = String(row.receipt_number || `receipt-${row.id}`).replace(/[^A-Za-z0-9._-]/g, '_');
  return {
    buffer: Buffer.from(raw),
    fileName: `payment-receipt-${safeNo}.pdf`,
  };
}
