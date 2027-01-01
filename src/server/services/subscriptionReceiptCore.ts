import crypto from 'node:crypto';
import type { Transaction } from '@electric-sql/pglite';
import {
  buildInvoiceLineDescription,
  type CustomerSnapshot,
  type SellerSnapshot,
} from './platformSellerProfileService.ts';

type Queryable = Pick<Transaction, 'query'>;

export interface SubscriptionSnapshotState {
  plan_id: number;
  billing_cycle: string;
  status: string;
  trial_ends_at: string | null;
  current_period_start: string | null;
  current_period_end: string | null;
  grace_ends_at: string | null;
  cancel_at_period_end: boolean;
  purchased_extra_seats?: number;
  pending_purchased_extra_seats?: number | null;
  pending_seats_effective_at?: string | null;
}

export function serializeSubSnapshot(row: any): SubscriptionSnapshotState | null {
  if (!row) return null;
  const iso = (v: unknown): string | null => {
    if (!v) return null;
    if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v.toISOString();
    const d = new Date(String(v));
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  };
  return {
    plan_id: Number(row.plan_id ?? row.planId),
    billing_cycle: String(row.billing_cycle ?? row.billingCycle ?? 'monthly'),
    status: String(row.status),
    trial_ends_at: iso(row.trial_ends_at ?? row.trialEndsAt),
    current_period_start: iso(row.current_period_start ?? row.currentPeriodStart),
    current_period_end: iso(row.current_period_end ?? row.currentPeriodEnd),
    grace_ends_at: iso(row.grace_ends_at ?? row.graceEndsAt),
    cancel_at_period_end: Boolean(row.cancel_at_period_end ?? row.cancelAtPeriodEnd ?? false),
    purchased_extra_seats: Number(row.purchased_extra_seats ?? row.purchasedExtraSeats ?? 0),
    pending_purchased_extra_seats:
      row.pending_purchased_extra_seats !== undefined && row.pending_purchased_extra_seats !== null
        ? Number(row.pending_purchased_extra_seats)
        : row.pendingPurchasedExtraSeats !== undefined && row.pendingPurchasedExtraSeats !== null
          ? Number(row.pendingPurchasedExtraSeats)
          : null,
    pending_seats_effective_at: iso(row.pending_seats_effective_at ?? row.pendingSeatsEffectiveAt),
  };
}

export function generateReceiptNumber(now: Date = new Date()): string {
  const y = now.getUTCFullYear();
  const m = String(now.getUTCMonth() + 1).padStart(2, '0');
  const d = String(now.getUTCDate()).padStart(2, '0');
  const suffix = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `RCP-${y}${m}${d}-${suffix}`;
}

function isReceiptNumberUniqueViolation(err: unknown): boolean {
  const e = err as { code?: string; constraint?: string; message?: string } | null;
  if (!e || e.code !== '23505') return false;
  const constraint = String(e.constraint || '').toLowerCase();
  const message = String(e.message || '').toLowerCase();
  return (
    constraint.includes('receipt_number') ||
    message.includes('receipt_number') ||
    message.includes('subscription_payment_receipts_receipt_number_key')
  );
}

export interface IssuePaymentReceiptParams {
  companyId: number;
  subscriptionId: number;
  invoiceId: number;
  paymentSubmissionId?: number | null;
  receiptType: 'payment' | 'credit_application' | 'partial_payment';
  amountReceived: string;
  currency: string;
  paymentMethod: string;
  paymentReference?: string | null;
  issuedBy: number | null;
  invoiceNumber: string;
  description?: string | null;
  invoiceRow?: any;
  sellerSnapshot?: SellerSnapshot | null;
  customerSnapshot?: CustomerSnapshot | null;
  preApprovalSubSnapshot?: SubscriptionSnapshotState | null;
  postApprovalSubSnapshot?: SubscriptionSnapshotState | null;
  now?: Date;
}

export async function issuePaymentReceipt(
  tx: Queryable,
  params: IssuePaymentReceiptParams
): Promise<any> {
  // Idempotent return if a receipt already exists for this payment submission.
  if (params.paymentSubmissionId) {
    const existing = await tx.query<any>(
      `SELECT * FROM subscription_payment_receipts
        WHERE company_id = $1 AND payment_submission_id = $2
        LIMIT 1`,
      [params.companyId, params.paymentSubmissionId]
    );
    if (existing.rows.length > 0) {
      return existing.rows[0];
    }
  }

  const desc =
    String(params.description || '').trim() ||
    (params.invoiceRow
      ? String(params.invoiceRow.line_description_snapshot || '').trim() ||
        buildInvoiceLineDescription({
          invoiceType: String(params.invoiceRow.invoice_type || 'new'),
          planDisplayName: params.invoiceRow.plan_display_name,
          planSlug: params.invoiceRow.plan_slug,
          metadata: params.invoiceRow.metadata ?? null,
          billingCycle: String(params.invoiceRow.billing_cycle || 'monthly'),
        })
      : `Subscription payment for invoice ${params.invoiceNumber}`);

  const sellerSnap = params.sellerSnapshot ?? params.invoiceRow?.seller_snapshot ?? null;
  const customerSnap = params.customerSnapshot ?? params.invoiceRow?.customer_snapshot ?? null;

  for (let attempt = 0; attempt < 8; attempt += 1) {
    const receiptNumber = generateReceiptNumber(params.now);
    const sp = 'sub_rcp_num_retry';
    await tx.query(`SAVEPOINT ${sp}`);
    try {
      const ins = await tx.query<any>(
        `INSERT INTO subscription_payment_receipts (
           company_id, subscription_id, invoice_id, payment_submission_id,
           receipt_number, receipt_type, amount_received, currency,
           payment_method, payment_reference, issued_by,
           invoice_number_snapshot, description_snapshot,
           seller_snapshot, customer_snapshot,
           pre_approval_sub_snapshot, post_approval_sub_snapshot
         ) VALUES (
           $1, $2, $3, $4,
           $5, $6, $7::NUMERIC(14,2), $8,
           $9, $10, $11,
           $12, $13,
           $14::jsonb, $15::jsonb,
           $16::jsonb, $17::jsonb
         )
         RETURNING *`,
        [
          params.companyId,
          params.subscriptionId,
          params.invoiceId,
          params.paymentSubmissionId ?? null,
          receiptNumber,
          params.receiptType,
          params.amountReceived,
          String(params.currency || 'MWK').toUpperCase(),
          String(params.paymentMethod || 'bank_transfer'),
          params.paymentReference ? String(params.paymentReference).trim() : null,
          params.issuedBy,
          String(params.invoiceNumber),
          desc,
          sellerSnap ? JSON.stringify(sellerSnap) : null,
          customerSnap ? JSON.stringify(customerSnap) : null,
          params.preApprovalSubSnapshot ? JSON.stringify(params.preApprovalSubSnapshot) : null,
          params.postApprovalSubSnapshot ? JSON.stringify(params.postApprovalSubSnapshot) : null,
        ]
      );
      await tx.query(`RELEASE SAVEPOINT ${sp}`);
      return ins.rows[0];
    } catch (err) {
      await tx.query(`ROLLBACK TO SAVEPOINT ${sp}`).catch(() => {});
      await tx.query(`RELEASE SAVEPOINT ${sp}`).catch(() => {});
      if (isReceiptNumberUniqueViolation(err) && attempt < 7) {
        continue;
      }
      throw err;
    }
  }
  throw new Error('Unable to allocate a unique receipt number after 8 attempts.');
}
