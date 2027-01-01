import crypto from 'node:crypto';
import type { Transaction } from '@electric-sql/pglite';
import { AccountingError } from './accountingEngine.ts';
import { enqueueSubscriptionNotification } from './subscriptionNotificationService.ts';
import {
  GRACE_PERIOD_DAYS,
  formatMoneyCents,
  parseMoneyCents,
  writeSubscriptionAuditEvent,
  getCompanySubscription,
  activateOrRenewSubscription,
  type BillingCycle,
} from './subscriptionService.ts';
import {
  issuePaymentReceipt,
  serializeSubSnapshot,
  type SubscriptionSnapshotState,
} from './subscriptionReceiptCore.ts';

type Queryable = Pick<Transaction, 'query'>;

export type ReversalReasonCode =
  | 'entered_in_error'
  | 'bounced'
  | 'fraudulent'
  | 'duplicate'
  | 'other';

const VALID_REVERSAL_CODES = new Set<ReversalReasonCode>([
  'entered_in_error',
  'bounced',
  'fraudulent',
  'duplicate',
  'other',
]);

function sha256(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function normalizeIdempotencyKey(raw: unknown): string | null {
  if (raw === undefined || raw === null) return null;
  const trimmed = String(raw).trim();
  if (!trimmed) return null;
  if (trimmed.length < 4 || trimmed.length > 128) {
    throw new AccountingError(
      400,
      'Idempotency key must be between 4 and 128 characters.',
      'INVALID_IDEMPOTENCY_KEY'
    );
  }
  return trimmed;
}

function parsePositiveCents(raw: unknown, field = 'amount'): bigint {
  const cents = parseMoneyCents(raw as any);
  if (cents <= 0n) {
    throw new AccountingError(400, `${field} must be greater than 0.00.`, 'INVALID_AMOUNT');
  }
  return cents;
}

async function acquireAdvisoryKey(tx: Queryable, namespace: string, key: string): Promise<void> {
  const digest = sha256(`${namespace}:${key}`);
  const intKey = BigInt.asIntN(64, BigInt(`0x${digest.slice(0, 16)}`));
  await tx.query(`SELECT pg_advisory_xact_lock($1::bigint)`, [intKey.toString()]);
}

// ─── Receipts ────────────────────────────────────────────────────────────────

export async function listReceiptsForCompany(tx: Queryable, companyId: number) {
  const res = await tx.query<any>(
    `SELECT r.*,
            COALESCE((
              SELECT SUM(rv.reversed_amount)
                FROM subscription_payment_reversals rv
               WHERE rv.payment_submission_id = r.payment_submission_id
                 AND rv.status = 'approved'
            ), 0)::NUMERIC(14,2) AS reversed_amount,
            COALESCE((
              SELECT SUM(rf.amount)
                FROM subscription_refunds rf
               WHERE rf.payment_submission_id = r.payment_submission_id
                 AND rf.status IN ('approved', 'paid')
            ), 0)::NUMERIC(14,2) AS refunded_amount
       FROM subscription_payment_receipts r
      WHERE r.company_id = $1
      ORDER BY r.issued_at DESC, r.id DESC`,
    [companyId]
  );
  return res.rows.map(r => ({
    ...r,
    is_reversed: parseMoneyCents(r.reversed_amount) > 0n,
  }));
}

export async function getReceiptPdfRow(
  tx: Queryable,
  opts: { receiptId?: number; paymentSubmissionId?: number; companyId?: number | null }
) {
  const conds: string[] = [];
  const params: unknown[] = [];
  if (opts.receiptId !== undefined) {
    params.push(opts.receiptId);
    conds.push(`r.id = $${params.length}`);
  } else if (opts.paymentSubmissionId !== undefined) {
    params.push(opts.paymentSubmissionId);
    conds.push(`r.payment_submission_id = $${params.length}`);
  } else {
    throw new AccountingError(400, 'Receipt identifier is required.', 'INVALID_RECEIPT_ID');
  }
  if (opts.companyId !== null && opts.companyId !== undefined) {
    params.push(opts.companyId);
    conds.push(`r.company_id = $${params.length}`);
  }

  const res = await tx.query<any>(
    `SELECT r.*,
            c.name AS company_name,
            c.legal_name AS company_legal_name,
            c.address AS company_address,
            c.phone AS company_phone,
            c.email AS company_email,
            COALESCE((
              SELECT SUM(rv.reversed_amount)
                FROM subscription_payment_reversals rv
               WHERE rv.payment_submission_id = r.payment_submission_id
                 AND rv.status = 'approved'
            ), 0)::NUMERIC(14,2) AS reversed_amount,
            COALESCE((
              SELECT SUM(rf.amount)
                FROM subscription_refunds rf
               WHERE rf.payment_submission_id = r.payment_submission_id
                 AND rf.status IN ('approved', 'paid')
            ), 0)::NUMERIC(14,2) AS refunded_amount
       FROM subscription_payment_receipts r
       LEFT JOIN companies c ON c.id = r.company_id
      WHERE ${conds.join(' AND ')}
      LIMIT 1`,
    params
  );
  if (res.rows.length === 0) {
    return null;
  }
  const row = res.rows[0];
  return {
    ...row,
    is_reversed: parseMoneyCents(row.reversed_amount) > 0n,
  };
}

// ─── Net Paid & Credit Balance Helpers (Exact BigInt Cents) ──────────────────

export async function getPaymentNetPaidCents(
  tx: Queryable,
  paymentSubmissionId: number
): Promise<{
  grossPaidCents: bigint;
  reversedCents: bigint;
  refundedPaidCents: bigint;
  refundReservedCents: bigint;
  netPaidCents: bigint;
  availableToRefundCents: bigint;
}> {
  const payRes = await tx.query<{ amount_paid: string; status: string }>(
    `SELECT amount_paid, status FROM subscription_payment_submissions WHERE id = $1 LIMIT 1`,
    [paymentSubmissionId]
  );
  if (payRes.rows.length === 0 || payRes.rows[0].status !== 'approved') {
    return {
      grossPaidCents: 0n,
      reversedCents: 0n,
      refundedPaidCents: 0n,
      refundReservedCents: 0n,
      netPaidCents: 0n,
      availableToRefundCents: 0n,
    };
  }
  const grossPaidCents = parseMoneyCents(payRes.rows[0].amount_paid);
  const [revRes, refRes] = await Promise.all([
    tx.query<{ amt: string }>(
      `SELECT COALESCE(SUM(reversed_amount), 0)::NUMERIC(14,2) AS amt
         FROM subscription_payment_reversals
        WHERE payment_submission_id = $1 AND status = 'approved'`,
      [paymentSubmissionId]
    ),
    tx.query<{ paid_amt: string; reserved_amt: string }>(
      `SELECT COALESCE(SUM(amount) FILTER (WHERE status = 'paid'), 0)::NUMERIC(14,2) AS paid_amt,
              COALESCE(SUM(amount) FILTER (WHERE status IN ('requested', 'approved')), 0)::NUMERIC(14,2) AS reserved_amt
         FROM subscription_refunds
        WHERE payment_submission_id = $1`,
      [paymentSubmissionId]
    ),
  ]);
  const reversedCents = parseMoneyCents(revRes.rows[0]?.amt ?? '0.00');
  const refundedPaidCents = parseMoneyCents(refRes.rows[0]?.paid_amt ?? '0.00');
  const refundReservedCents = parseMoneyCents(refRes.rows[0]?.reserved_amt ?? '0.00');
  const netPaidCents = grossPaidCents - reversedCents - refundedPaidCents;
  const availableToRefundCents = netPaidCents - refundReservedCents;
  return {
    grossPaidCents,
    reversedCents,
    refundedPaidCents,
    refundReservedCents,
    netPaidCents: netPaidCents > 0n ? netPaidCents : 0n,
    availableToRefundCents: availableToRefundCents > 0n ? availableToRefundCents : 0n,
  };
}

export async function getTenantCreditBalance(
  tx: Queryable,
  companyId: number
): Promise<{ currency: string; balanceCents: bigint; balance: string }> {
  // Also subtract any pending/approved credit-sourced refunds so concurrent refunds cannot overdraw credit.
  const [ledgerRes, reservedRes] = await Promise.all([
    tx.query<{ total: string }>(
      `SELECT COALESCE(SUM(amount_delta), 0)::NUMERIC(14,2) AS total
         FROM subscription_tenant_credits
        WHERE company_id = $1`,
      [companyId]
    ),
    tx.query<{ reserved: string }>(
      `SELECT COALESCE(SUM(amount), 0)::NUMERIC(14,2) AS reserved
         FROM subscription_refunds
        WHERE company_id = $1
          AND refund_source = 'tenant_credit'
          AND status IN ('requested', 'approved')`,
      [companyId]
    ),
  ]);
  const raw = parseMoneyCents(ledgerRes.rows[0]?.total ?? '0.00');
  const reserved = parseMoneyCents(reservedRes.rows[0]?.reserved ?? '0.00');
  const net = raw - reserved;
  const balanceCents = net > 0n ? net : 0n;
  return {
    currency: 'MWK',
    balanceCents,
    balance: formatMoneyCents(balanceCents),
  };
}

export async function listTenantCredits(tx: Queryable, companyId: number) {
  const [entriesRes, bal] = await Promise.all([
    tx.query<any>(
      `SELECT tc.*,
              si.invoice_number AS source_invoice_number,
              ai.invoice_number AS applied_invoice_number,
              u.username AS created_by_username
         FROM subscription_tenant_credits tc
         LEFT JOIN subscription_invoices si ON si.id = tc.source_invoice_id
         LEFT JOIN subscription_invoices ai ON ai.id = tc.applied_invoice_id
         LEFT JOIN users u ON u.id = tc.created_by
        WHERE tc.company_id = $1
        ORDER BY tc.created_at DESC, tc.id DESC`,
      [companyId]
    ),
    getTenantCreditBalance(tx, companyId),
  ]);
  return {
    balance: bal.balance,
    currency: bal.currency,
    entries: entriesRes.rows,
  };
}

// ─── Reversals (Single Platform Superuser Approval) ─────────────────────────

function snapshotsMatch(a: SubscriptionSnapshotState | null, b: SubscriptionSnapshotState | null): boolean {
  if (!a || !b) return false;
  return (
    a.plan_id === b.plan_id &&
    a.billing_cycle === b.billing_cycle &&
    a.current_period_end === b.current_period_end &&
    a.status === b.status &&
    Number(a.purchased_extra_seats ?? 0) === Number(b.purchased_extra_seats ?? 0)
  );
}

export async function requestPaymentReversal(
  tx: Queryable,
  params: {
    paymentSubmissionId: number;
    reasonCode: ReversalReasonCode;
    reason: string;
    idempotencyKey?: string | null;
    actor: { userId: number; username: string };
  }
) {
  const reasonCode = String(params.reasonCode || '').trim().toLowerCase() as ReversalReasonCode;
  if (!VALID_REVERSAL_CODES.has(reasonCode)) {
    throw new AccountingError(
      400,
      'Valid reversal reasonCode is required (entered_in_error, bounced, fraudulent, duplicate, other).',
      'INVALID_REVERSAL_REASON_CODE'
    );
  }
  const reason = String(params.reason || '').trim();
  if (reason.length < 3) {
    throw new AccountingError(400, 'Reversal reason must be at least 3 characters.', 'REVERSAL_REASON_REQUIRED');
  }
  const idempotencyKey = normalizeIdempotencyKey(params.idempotencyKey);
  const reqHash = sha256(
    JSON.stringify({
      paymentSubmissionId: params.paymentSubmissionId,
      reasonCode,
      reason,
    })
  );

  if (idempotencyKey) {
    await acquireAdvisoryKey(tx, 'reversal_req', idempotencyKey);
    const replay = await tx.query<any>(
      `SELECT * FROM subscription_payment_reversals WHERE idempotency_key = $1 LIMIT 1`,
      [idempotencyKey]
    );
    if (replay.rows.length > 0) {
      if (replay.rows[0].idempotency_request_hash === reqHash) {
        return { reversal: replay.rows[0], idempotentReplay: true };
      }
      throw new AccountingError(
        409,
        'Idempotency key already used for a different reversal request.',
        'IDEMPOTENCY_KEY_CONFLICT'
      );
    }
  }

  // Global lock order: #1 invoice -> #2 payment submission -> #3 reversal/subscription
  const lookup = await tx.query<{ company_id: number; invoice_id: number }>(
    `SELECT company_id, invoice_id FROM subscription_payment_submissions WHERE id = $1 LIMIT 1`,
    [params.paymentSubmissionId]
  );
  if (lookup.rows.length === 0) {
    throw new AccountingError(404, 'Payment submission not found.', 'PAYMENT_SUBMISSION_NOT_FOUND');
  }
  const companyId = Number(lookup.rows[0].company_id);
  const invoiceId = Number(lookup.rows[0].invoice_id);

  await tx.query(`SELECT id FROM subscription_invoices WHERE company_id = $1 AND id = $2 FOR UPDATE`, [
    companyId,
    invoiceId,
  ]);
  const payRes = await tx.query<any>(
    `SELECT * FROM subscription_payment_submissions WHERE id = $1 FOR UPDATE`,
    [params.paymentSubmissionId]
  );
  const pay = payRes.rows[0];
  if (!pay || pay.status !== 'approved') {
    throw new AccountingError(
      409,
      'Only approved payments can be reversed.',
      'PAYMENT_NOT_APPROVED'
    );
  }

  const existingRev = await tx.query<any>(
    `SELECT id, status FROM subscription_payment_reversals
      WHERE payment_submission_id = $1 AND status IN ('pending_approval', 'approved')
      LIMIT 1`,
    [params.paymentSubmissionId]
  );
  if (existingRev.rows.length > 0) {
    throw new AccountingError(
      409,
      existingRev.rows[0].status === 'approved'
        ? 'This payment has already been reversed.'
        : 'A reversal request is already pending approval for this payment.',
      'REVERSAL_ALREADY_EXISTS'
    );
  }

  const pendingRefundRes = await tx.query<{ cnt: string }>(
    `SELECT COUNT(*)::text AS cnt
       FROM subscription_refunds
      WHERE payment_submission_id = $1 AND status IN ('requested', 'approved')`,
    [params.paymentSubmissionId]
  );
  if (Number(pendingRefundRes.rows[0]?.cnt ?? 0) > 0) {
    throw new AccountingError(
      409,
      'Resolve or reject pending/approved refund requests on this payment before requesting a reversal.',
      'PENDING_REFUND_EXISTS'
    );
  }

  const net = await getPaymentNetPaidCents(tx, params.paymentSubmissionId);
  if (net.netPaidCents <= 0n) {
    throw new AccountingError(
      409,
      'No unrefunded balance remains to reverse on this payment.',
      'NOTHING_TO_REVERSE'
    );
  }

  const rcpRes = await tx.query<{ id: number }>(
    `SELECT id FROM subscription_payment_receipts WHERE payment_submission_id = $1 LIMIT 1`,
    [params.paymentSubmissionId]
  );
  const receiptId = rcpRes.rows[0] ? Number(rcpRes.rows[0].id) : null;

  const ins = await tx.query<any>(
    `INSERT INTO subscription_payment_reversals (
       company_id, subscription_id, invoice_id, payment_submission_id, receipt_id,
       reversal_reason_code, reason, reversed_amount, currency,
       status, requested_by, idempotency_key, idempotency_request_hash
     ) VALUES (
       $1, $2, $3, $4, $5,
       $6, $7, $8::NUMERIC(14,2), $9,
       'pending_approval', $10, $11, $12
     )
     RETURNING *`,
    [
      companyId,
      Number(pay.subscription_id),
      invoiceId,
      params.paymentSubmissionId,
      receiptId,
      reasonCode,
      reason,
      formatMoneyCents(net.netPaidCents),
      String(pay.currency || 'MWK'),
      params.actor.userId,
      idempotencyKey,
      reqHash,
    ]
  );
  const reversal = ins.rows[0];

  await writeSubscriptionAuditEvent(tx, {
    companyId,
    actorUserId: params.actor.userId,
    actorUsername: params.actor.username,
    actorScope: 'platform_admin',
    eventType: 'PAYMENT_REVERSAL_REQUESTED',
    entityType: 'subscription_payment_reversals',
    entityId: Number(reversal.id),
    newState: {
      paymentSubmissionId: params.paymentSubmissionId,
      invoiceId,
      reasonCode,
      reversedAmount: reversal.reversed_amount,
      status: 'pending_approval',
    },
    reason,
  });

  await enqueueSubscriptionNotification(tx, {
    companyId,
    subscriptionId: Number(reversal.subscription_id),
    invoiceId,
    paymentSubmissionId: params.paymentSubmissionId,
    eventType: 'payment_reversal_requested',
    eventRef: `REV-${reversal.id}`,
    eventIdempotencyKey: `rev:${reversal.id}:requested`,
    entityType: 'subscription_payment_reversals',
    entityId: Number(reversal.id),
    inAppLinkPath: `/subscription-billing?tab=billing&section=reversals&reversalId=${reversal.id}`,
    data: {
      amount: String(reversal.reversed_amount),
      currency: String(reversal.currency || 'MWK'),
      reversalReason: reason,
    },
  });

  return { reversal, idempotentReplay: false };
}

export async function decidePaymentReversal(
  tx: Queryable,
  params: {
    reversalId: number;
    decision: 'approve' | 'reject';
    decisionNotes?: string | null;
    actor: { userId: number; username: string };
  }
) {
  const lookup = await tx.query<any>(
    `SELECT id, company_id, invoice_id, payment_submission_id, subscription_id
       FROM subscription_payment_reversals WHERE id = $1 LIMIT 1`,
    [params.reversalId]
  );
  if (lookup.rows.length === 0) {
    throw new AccountingError(404, 'Reversal request not found.', 'REVERSAL_NOT_FOUND');
  }
  const companyId = Number(lookup.rows[0].company_id);
  const invoiceId = Number(lookup.rows[0].invoice_id);
  const paymentSubmissionId = Number(lookup.rows[0].payment_submission_id);
  const subscriptionId = Number(lookup.rows[0].subscription_id);

  // Global lock order: #1 invoice -> #2 payment -> #3 reversal -> #4 subscription
  const invRes = await tx.query<any>(
    `SELECT * FROM subscription_invoices WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, invoiceId]
  );
  const inv = invRes.rows[0];
  await tx.query(`SELECT id FROM subscription_payment_submissions WHERE id = $1 FOR UPDATE`, [
    paymentSubmissionId,
  ]);
  const revRes = await tx.query<any>(
    `SELECT * FROM subscription_payment_reversals WHERE id = $1 FOR UPDATE`,
    [params.reversalId]
  );
  const rev = revRes.rows[0];

  // Idempotent replay when already decided identically.
  if (params.decision === 'approve' && rev.status === 'approved') {
    const subscription = await getCompanySubscription(tx, companyId);
    return { reversal: rev, subscription, idempotentReplay: true };
  }
  if (params.decision === 'reject' && rev.status === 'rejected') {
    return { reversal: rev, subscription: null, idempotentReplay: true };
  }
  if (rev.status !== 'pending_approval') {
    throw new AccountingError(
      409,
      `Reversal request is already ${rev.status}.`,
      'REVERSAL_ALREADY_DECIDED'
    );
  }

  // Maker-checker policy: verify active platform_admins membership in DB and forbid self-decision.
  const adminChk = await tx.query<{ id: number }>(
    `SELECT pa.id
       FROM platform_admins pa
       JOIN users u ON u.id = pa.user_id
      WHERE pa.user_id = $1 AND pa.is_active = TRUE AND pa.revoked_at IS NULL AND u.is_active = TRUE
      LIMIT 1`,
    [params.actor.userId]
  );
  if (adminChk.rows.length === 0) {
    throw new AccountingError(
      403,
      'Platform superuser access is required to approve or reject payment reversals.',
      'PLATFORM_ADMIN_REQUIRED'
    );
  }
  if (Number(rev.requested_by) === Number(params.actor.userId)) {
    const cntRes = await tx.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt
         FROM platform_admins pa
         JOIN users u ON u.id = pa.user_id
        WHERE pa.is_active = TRUE AND pa.revoked_at IS NULL AND u.is_active = TRUE`
    );
    const activeAdmins = Number(cntRes.rows[0]?.cnt ?? 0);
    const msg =
      activeAdmins <= 1
        ? 'Only one active platform administrator exists. Maker-checker requires a second active platform administrator to approve or reject this payment reversal. Grant another platform administrator account first.'
        : 'Maker-checker policy forbids approving or rejecting a payment reversal that you requested. Another platform administrator must decide it.';
    throw new AccountingError(403, msg, 'SELF_APPROVAL_FORBIDDEN');
  }

  const notes = params.decisionNotes ? String(params.decisionNotes).trim() : null;

  if (params.decision === 'reject') {
    const upd = await tx.query<any>(
      `UPDATE subscription_payment_reversals
          SET status = 'rejected',
              approved_by = $2,
              approved_at = NOW(),
              decision_notes = $3
        WHERE id = $1 AND status = 'pending_approval'
        RETURNING *`,
      [params.reversalId, params.actor.userId, notes]
    );
    if (upd.rows.length === 0) {
      throw new AccountingError(
        409,
        'Reversal request was already decided concurrently.',
        'REVERSAL_ALREADY_DECIDED'
      );
    }
    await writeSubscriptionAuditEvent(tx, {
      companyId,
      actorUserId: params.actor.userId,
      actorUsername: params.actor.username,
      actorScope: 'platform_admin',
      eventType: 'PAYMENT_REVERSAL_REJECTED',
      entityType: 'subscription_payment_reversals',
      entityId: params.reversalId,
      previousState: { status: 'pending_approval' },
      newState: { status: 'rejected', paymentSubmissionId },
      reason: notes || rev.reason,
    });
    await enqueueSubscriptionNotification(tx, {
      companyId,
      subscriptionId,
      invoiceId,
      paymentSubmissionId,
      eventType: 'payment_reversal_rejected',
      eventRef: `REV-${params.reversalId}`,
      eventIdempotencyKey: `rev:${params.reversalId}:rejected`,
      entityType: 'subscription_payment_reversals',
      entityId: params.reversalId,
      inAppLinkPath: `/subscription-billing?tab=billing&section=reversals&reversalId=${params.reversalId}`,
      data: {
        invoiceNumber: inv?.invoice_number ? String(inv.invoice_number) : null,
        amount: String(rev.reversed_amount),
        currency: String(rev.currency || 'MWK'),
      },
    });
    return { reversal: upd.rows[0], subscription: null, idempotentReplay: false };
  }

  // Re-check that no pending/approved unpaid refund was created before reversal approval.
  const pendingRefundRes = await tx.query<{ cnt: string }>(
    `SELECT COUNT(*)::text AS cnt
       FROM subscription_refunds
      WHERE payment_submission_id = $1 AND status IN ('requested', 'approved')`,
    [paymentSubmissionId]
  );
  if (Number(pendingRefundRes.rows[0]?.cnt ?? 0) > 0) {
    throw new AccountingError(
      409,
      'Cannot approve reversal while pending or approved unpaid refund requests exist for this payment.',
      'PENDING_REFUND_EXISTS'
    );
  }

  // Lock #4: subscription row
  const subRes = await tx.query<any>(
    `SELECT * FROM subscriptions WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, subscriptionId]
  );
  const currentSub = subRes.rows[0];
  const preReversalSnap = serializeSubSnapshot(currentSub);

  // Pull receipt snapshots (captured inside verifyManualPayment) to determine exact revert vs post-upgrade fallback.
  const rcpRes = await tx.query<any>(
    `SELECT pre_approval_sub_snapshot, post_approval_sub_snapshot
       FROM subscription_payment_receipts
      WHERE payment_submission_id = $1
      LIMIT 1`,
    [paymentSubmissionId]
  );
  const preApprovalSnap = (rcpRes.rows[0]?.pre_approval_sub_snapshot ?? null) as SubscriptionSnapshotState | null;
  const postApprovalSnap = (rcpRes.rows[0]?.post_approval_sub_snapshot ?? null) as SubscriptionSnapshotState | null;

  const now = new Date();
  let reversalMode = 'read_only_grace';
  const isStandaloneAddonInvoice =
    inv?.invoice_type === 'addon' && inv?.metadata?.seatPurchase !== true;

  if (isStandaloneAddonInvoice) {
    // Standalone add-on reversal: revoke add-on entitlement(s) without reverting the base plan.
    reversalMode = 'addon_revoked';
    const { revokeAddonsForReversedPayment } = await import('./subscriptionAddonService.ts');
    await revokeAddonsForReversedPayment(tx, {
      companyId,
      invoice: inv,
      paymentSubmissionId,
      mode: 'reversed',
      actor: { userId: params.actor.userId, username: params.actor.username },
      reason: notes || rev.reason,
      now,
    });
  } else if (preApprovalSnap && snapshotsMatch(preReversalSnap, postApprovalSnap)) {
    // Exact revert: no subsequent upgrade/renewal has modified the subscription since this payment was approved.
    reversalMode = 'exact_revert';
    const graceEnds =
      preApprovalSnap.status === 'grace' && preApprovalSnap.grace_ends_at
        ? preApprovalSnap.grace_ends_at
        : preApprovalSnap.status === 'read_only'
          ? preApprovalSnap.grace_ends_at
          : null;
    await tx.query(
      `UPDATE subscriptions
          SET plan_id = $2,
              billing_cycle = $3,
              status = $4,
              trial_ends_at = $5::timestamptz,
              current_period_start = $6::timestamptz,
              current_period_end = $7::timestamptz,
              grace_ends_at = $8::timestamptz,
              cancel_at_period_end = $9,
              purchased_extra_seats = $11,
              pending_purchased_extra_seats = $12,
              pending_seats_effective_at = $13::timestamptz,
              updated_at = NOW()
        WHERE company_id = $1 AND id = $10`,
      [
        companyId,
        preApprovalSnap.plan_id,
        preApprovalSnap.billing_cycle,
        preApprovalSnap.status,
        preApprovalSnap.trial_ends_at,
        preApprovalSnap.current_period_start,
        preApprovalSnap.current_period_end,
        graceEnds,
        preApprovalSnap.cancel_at_period_end,
        subscriptionId,
        Number(preApprovalSnap.purchased_extra_seats ?? currentSub.purchased_extra_seats ?? 0),
        preApprovalSnap.pending_purchased_extra_seats ?? null,
        preApprovalSnap.pending_seats_effective_at ?? null,
      ]
    );
  } else if (preApprovalSnap && postApprovalSnap && !snapshotsMatch(preReversalSnap, postApprovalSnap)) {
    // A later upgrade or renewal happened after this payment!
    // Revert plan to preApprovalSnap if no OTHER unreversed paid upgrade is currently active,
    // and move immediately to read_only grace (grace ends at now so mutations are paused cleanly until settled).
    const otherPaidUpgrade = await tx.query<{ id: number }>(
      `SELECT i.id
         FROM subscription_invoices i
         JOIN subscription_payment_submissions p ON p.invoice_id = i.id AND p.status = 'approved'
        WHERE i.company_id = $1
          AND i.id <> $2
          AND i.invoice_type IN ('upgrade_proration', 'renewal', 'new')
          AND p.verified_at > (SELECT verified_at FROM subscription_payment_submissions WHERE id = $3)
          AND NOT EXISTS (
            SELECT 1 FROM subscription_payment_reversals rv
             WHERE rv.payment_submission_id = p.id AND rv.status = 'approved'
          )
        LIMIT 1`,
      [companyId, invoiceId, paymentSubmissionId]
    );
    if (otherPaidUpgrade.rows.length > 0) {
      // Preserve the subsequent legitimate paid upgrade's plan, but flag immediate read-only grace pending reconciliation.
      reversalMode = 'after_later_upgrade_read_only';
      await tx.query(
        `UPDATE subscriptions
            SET status = 'read_only',
                grace_ends_at = LEAST(COALESCE(grace_ends_at, $3::timestamptz), $3::timestamptz),
                updated_at = NOW()
          WHERE company_id = $1 AND id = $2`,
        [companyId, subscriptionId, now.toISOString()]
      );
    } else {
      reversalMode = 'exact_revert';
      await tx.query(
        `UPDATE subscriptions
            SET plan_id = $2,
                billing_cycle = $3,
                status = 'read_only',
                current_period_end = $4::timestamptz,
                grace_ends_at = $5::timestamptz,
                updated_at = NOW()
          WHERE company_id = $1 AND id = $6`,
        [
          companyId,
          preApprovalSnap.plan_id,
          preApprovalSnap.billing_cycle,
          now.toISOString(),
          now.toISOString(),
          subscriptionId,
        ]
      );
    }
  } else {
    // No snapshot (legacy approved payment): move immediately to read_only grace (no free access).
    reversalMode = 'read_only_grace';
    const graceWindowEnd = new Date(now.getTime() + GRACE_PERIOD_DAYS * 86_400_000);
    await tx.query(
      `UPDATE subscriptions
          SET status = 'read_only',
              grace_ends_at = COALESCE(grace_ends_at, $3::timestamptz),
              updated_at = NOW()
        WHERE company_id = $1 AND id = $2`,
      [companyId, subscriptionId, graceWindowEnd.toISOString()]
    );
  }

  // For renewal invoices carrying add-on lines, restore each add-on's prior expires_at.
  if (inv?.invoice_type === 'renewal') {
    const { revokeAddonsForReversedPayment } = await import('./subscriptionAddonService.ts');
    await revokeAddonsForReversedPayment(tx, {
      companyId,
      invoice: inv,
      paymentSubmissionId,
      mode: 'reversed',
      actor: { userId: params.actor.userId, username: params.actor.username },
      reason: notes || rev.reason,
      now,
    });
  }

  // Mark invoice status as 'reversed' (original snapshot & amounts remain immutable!).
  await tx.query(
    `UPDATE subscription_invoices
        SET status = 'reversed', updated_at = NOW()
      WHERE company_id = $1 AND id = $2`,
    [companyId, invoiceId]
  );

  const afterSubRes = await tx.query<any>(
    `SELECT * FROM subscriptions WHERE company_id = $1 AND id = $2`,
    [companyId, subscriptionId]
  );
  const postReversalSnap = serializeSubSnapshot(afterSubRes.rows[0]);

  const updRev = await tx.query<any>(
    `UPDATE subscription_payment_reversals
        SET status = 'approved',
            approved_by = $2,
            approved_at = NOW(),
            decision_notes = $3,
            reversal_mode = $4,
            pre_reversal_sub_snapshot = $5::jsonb,
            post_reversal_sub_snapshot = $6::jsonb
      WHERE id = $1 AND status = 'pending_approval'
      RETURNING *`,
    [
      params.reversalId,
      params.actor.userId,
      notes,
      reversalMode,
      JSON.stringify(preReversalSnap),
      JSON.stringify(postReversalSnap),
    ]
  );
  if (updRev.rows.length === 0) {
    throw new AccountingError(
      409,
      'Reversal request was already decided concurrently.',
      'REVERSAL_ALREADY_DECIDED'
    );
  }

  await writeSubscriptionAuditEvent(tx, {
    companyId,
    actorUserId: params.actor.userId,
    actorUsername: params.actor.username,
    actorScope: 'platform_admin',
    eventType: 'PAYMENT_REVERSED',
    entityType: 'subscription_payment_reversals',
    entityId: params.reversalId,
    previousState: {
      invoiceStatus: inv.status,
      subscription: preReversalSnap,
    },
    newState: {
      invoiceStatus: 'reversed',
      paymentSubmissionId,
      reversedAmount: rev.reversed_amount,
      reasonCode: rev.reversal_reason_code,
      reversalMode,
      subscription: postReversalSnap,
    },
    reason: notes || rev.reason,
  });

  await enqueueSubscriptionNotification(tx, {
    companyId,
    subscriptionId,
    invoiceId,
    paymentSubmissionId,
    eventType: 'payment_reversal_approved',
    eventRef: `REV-${params.reversalId}`,
    eventIdempotencyKey: `rev:${params.reversalId}:approved`,
    entityType: 'subscription_payment_reversals',
    entityId: params.reversalId,
    inAppLinkPath: `/subscription-billing?tab=billing&section=reversals&reversalId=${params.reversalId}`,
    data: {
      invoiceNumber: inv?.invoice_number ? String(inv.invoice_number) : null,
      amount: String(rev.reversed_amount),
      currency: String(rev.currency || 'MWK'),
      reversalReason: notes || String(rev.reason || ''),
    },
  });

  const subscription = await getCompanySubscription(tx, companyId);
  return { reversal: updRev.rows[0], subscription, idempotentReplay: false };
}

export async function listReversals(tx: Queryable, opts: { companyId?: number | null; status?: string | null } = {}) {
  const conds: string[] = [];
  const params: unknown[] = [];
  if (opts.companyId) {
    params.push(opts.companyId);
    conds.push(`rv.company_id = $${params.length}`);
  }
  if (opts.status) {
    params.push(opts.status);
    conds.push(`rv.status = $${params.length}`);
  }
  const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
  const res = await tx.query<any>(
    `SELECT rv.*,
            c.name AS company_name,
            i.invoice_number,
            p.normalized_reference AS payment_reference,
            rcp.receipt_number,
            req_u.username AS requested_by_username,
            app_u.username AS approved_by_username
       FROM subscription_payment_reversals rv
       JOIN companies c ON c.id = rv.company_id
       JOIN subscription_invoices i ON i.id = rv.invoice_id
       JOIN subscription_payment_submissions p ON p.id = rv.payment_submission_id
       LEFT JOIN subscription_payment_receipts rcp ON rcp.id = rv.receipt_id
       LEFT JOIN users req_u ON req_u.id = rv.requested_by
       LEFT JOIN users app_u ON app_u.id = rv.approved_by
      ${where}
      ORDER BY rv.requested_at DESC, rv.id DESC`,
    params
  );
  return res.rows;
}

// ─── Refunds (Partial & Full up to Net Paid; Maker-Checker Enforced) ─────────

export async function requestPaymentRefund(
  tx: Queryable,
  params: {
    refundSource: 'payment' | 'tenant_credit';
    companyId?: number;
    paymentSubmissionId?: number | null;
    amount: string | number;
    reason: string;
    idempotencyKey?: string | null;
    actor: { userId: number; username: string };
  }
) {
  const amountCents = parsePositiveCents(params.amount, 'Refund amount');
  const reason = String(params.reason || '').trim();
  if (reason.length < 3) {
    throw new AccountingError(400, 'Refund reason must be at least 3 characters.', 'REFUND_REASON_REQUIRED');
  }
  const idempotencyKey = normalizeIdempotencyKey(params.idempotencyKey);
  const reqHash = sha256(
    JSON.stringify({
      refundSource: params.refundSource,
      companyId: params.companyId ?? null,
      paymentSubmissionId: params.paymentSubmissionId ?? null,
      amount: formatMoneyCents(amountCents),
      reason,
    })
  );

  if (idempotencyKey) {
    await acquireAdvisoryKey(tx, 'refund_req', idempotencyKey);
    const replay = await tx.query<any>(
      `SELECT * FROM subscription_refunds WHERE idempotency_key = $1 LIMIT 1`,
      [idempotencyKey]
    );
    if (replay.rows.length > 0) {
      if (replay.rows[0].idempotency_request_hash === reqHash) {
        return { refund: replay.rows[0], idempotentReplay: true };
      }
      throw new AccountingError(
        409,
        'Idempotency key already used for a different refund request.',
        'IDEMPOTENCY_KEY_CONFLICT'
      );
    }
  }

  let companyId: number;
  let subscriptionId: number | null = null;
  let invoiceId: number | null = null;
  let paymentSubmissionId: number | null = null;
  let currency = 'MWK';

  if (params.refundSource === 'payment') {
    if (!params.paymentSubmissionId) {
      throw new AccountingError(400, 'paymentSubmissionId is required for payment refunds.', 'INVALID_PAYMENT_ID');
    }
    const lookup = await tx.query<any>(
      `SELECT id, company_id, subscription_id, invoice_id, currency, status
         FROM subscription_payment_submissions WHERE id = $1 LIMIT 1`,
      [params.paymentSubmissionId]
    );
    if (lookup.rows.length === 0) {
      throw new AccountingError(404, 'Payment submission not found.', 'PAYMENT_SUBMISSION_NOT_FOUND');
    }
    const row = lookup.rows[0];
    companyId = Number(row.company_id);
    subscriptionId = Number(row.subscription_id);
    invoiceId = Number(row.invoice_id);
    paymentSubmissionId = Number(row.id);
    currency = String(row.currency || 'MWK');

    // Lock invoice then payment before checking net paid.
    await tx.query(`SELECT id FROM subscription_invoices WHERE company_id = $1 AND id = $2 FOR UPDATE`, [
      companyId,
      invoiceId,
    ]);
    const lockedPay = await tx.query<any>(
      `SELECT status FROM subscription_payment_submissions WHERE id = $1 FOR UPDATE`,
      [paymentSubmissionId]
    );
    if (lockedPay.rows[0]?.status !== 'approved') {
      throw new AccountingError(409, 'Only approved payments can be refunded.', 'PAYMENT_NOT_APPROVED');
    }
    const net = await getPaymentNetPaidCents(tx, paymentSubmissionId);
    if (amountCents > net.availableToRefundCents) {
      throw new AccountingError(
        400,
        `Refund amount (${formatMoneyCents(amountCents)} ${currency}) exceeds available net paid balance (${formatMoneyCents(net.availableToRefundCents)} ${currency}).`,
        'REFUND_EXCEEDS_NET_PAID'
      );
    }
  } else if (params.refundSource === 'tenant_credit') {
    if (!params.companyId || params.companyId <= 0) {
      throw new AccountingError(400, 'companyId is required for tenant credit refunds.', 'INVALID_COMPANY_ID');
    }
    companyId = params.companyId;
    await acquireAdvisoryKey(tx, 'tenant_credit', String(companyId));
    const bal = await getTenantCreditBalance(tx, companyId);
    currency = bal.currency;
    if (amountCents > bal.balanceCents) {
      throw new AccountingError(
        400,
        `Refund amount (${formatMoneyCents(amountCents)} ${currency}) exceeds available tenant credit (${bal.balance} ${currency}).`,
        'REFUND_EXCEEDS_CREDIT'
      );
    }
  } else {
    throw new AccountingError(400, 'Invalid refundSource.', 'INVALID_REFUND_SOURCE');
  }

  const ins = await tx.query<any>(
    `INSERT INTO subscription_refunds (
       company_id, subscription_id, invoice_id, payment_submission_id,
       refund_source, amount, currency, reason, status, requested_by,
       idempotency_key, idempotency_request_hash
     ) VALUES (
       $1, $2, $3, $4,
       $5, $6::NUMERIC(14,2), $7, $8, 'requested', $9,
       $10, $11
     )
     RETURNING *`,
    [
      companyId,
      subscriptionId,
      invoiceId,
      paymentSubmissionId,
      params.refundSource,
      formatMoneyCents(amountCents),
      currency,
      reason,
      params.actor.userId,
      idempotencyKey,
      reqHash,
    ]
  );
  const refund = ins.rows[0];

  await writeSubscriptionAuditEvent(tx, {
    companyId,
    actorUserId: params.actor.userId,
    actorUsername: params.actor.username,
    actorScope: 'platform_admin',
    eventType: 'REFUND_REQUESTED',
    entityType: 'subscription_refunds',
    entityId: Number(refund.id),
    newState: {
      refundSource: params.refundSource,
      paymentSubmissionId,
      amount: refund.amount,
      currency,
      status: 'requested',
    },
    reason,
  });

  await enqueueSubscriptionNotification(tx, {
    companyId,
    invoiceId: refund.invoice_id ? Number(refund.invoice_id) : null,
    paymentSubmissionId,
    eventType: 'refund_requested',
    eventRef: `REF-${refund.id}`,
    eventIdempotencyKey: `ref:${refund.id}:requested`,
    entityType: 'subscription_refunds',
    entityId: Number(refund.id),
    inAppLinkPath: `/subscription-billing?tab=billing&section=refunds&refundId=${refund.id}`,
    data: {
      refundAmount: String(refund.amount),
      amount: String(refund.amount),
      currency,
    },
  });

  return { refund, idempotentReplay: false };
}

export async function decidePaymentRefund(
  tx: Queryable,
  params: {
    refundId: number;
    decision: 'approve' | 'reject';
    decisionNotes?: string | null;
    actor: { userId: number; username: string };
  }
) {
  const refLookup = await tx.query<any>(
    `SELECT id, company_id, invoice_id, payment_submission_id, refund_source
       FROM subscription_refunds WHERE id = $1 LIMIT 1`,
    [params.refundId]
  );
  if (refLookup.rows.length === 0) {
    throw new AccountingError(404, 'Refund request not found.', 'REFUND_NOT_FOUND');
  }
  const refMeta = refLookup.rows[0];
  if (refMeta.refund_source === 'payment' && refMeta.payment_submission_id && refMeta.invoice_id) {
    // Global lock order: #1 invoice -> #2 payment -> #3 refund
    await tx.query(`SELECT id FROM subscription_invoices WHERE company_id = $1 AND id = $2 FOR UPDATE`, [
      Number(refMeta.company_id),
      Number(refMeta.invoice_id),
    ]);
    await tx.query(`SELECT id FROM subscription_payment_submissions WHERE id = $1 FOR UPDATE`, [
      Number(refMeta.payment_submission_id),
    ]);
  } else if (refMeta.refund_source === 'tenant_credit') {
    await acquireAdvisoryKey(tx, 'tenant_credit', String(refMeta.company_id));
  }

  const refRes = await tx.query<any>(
    `SELECT * FROM subscription_refunds WHERE id = $1 FOR UPDATE`,
    [params.refundId]
  );
  if (refRes.rows.length === 0) {
    throw new AccountingError(404, 'Refund request not found.', 'REFUND_NOT_FOUND');
  }
  const refund = refRes.rows[0];

  if (params.decision === 'approve' && refund.status === 'approved') {
    return { refund, idempotentReplay: true };
  }
  if (params.decision === 'reject' && refund.status === 'rejected') {
    return { refund, idempotentReplay: true };
  }
  if (refund.status !== 'requested') {
    throw new AccountingError(
      409,
      `Refund is already ${refund.status}.`,
      'REFUND_ALREADY_DECIDED'
    );
  }

  // Maker-checker policy: verify active platform_admins membership in DB and forbid self-decision.
  const adminChk = await tx.query<{ id: number }>(
    `SELECT pa.id
       FROM platform_admins pa
       JOIN users u ON u.id = pa.user_id
      WHERE pa.user_id = $1 AND pa.is_active = TRUE AND pa.revoked_at IS NULL AND u.is_active = TRUE
      LIMIT 1`,
    [params.actor.userId]
  );
  if (adminChk.rows.length === 0) {
    throw new AccountingError(
      403,
      'Platform superuser access is required to approve or reject refunds.',
      'PLATFORM_ADMIN_REQUIRED'
    );
  }
  if (Number(refund.requested_by) === Number(params.actor.userId)) {
    const cntRes = await tx.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt
         FROM platform_admins pa
         JOIN users u ON u.id = pa.user_id
        WHERE pa.is_active = TRUE AND pa.revoked_at IS NULL AND u.is_active = TRUE`
    );
    const activeAdmins = Number(cntRes.rows[0]?.cnt ?? 0);
    const msg =
      activeAdmins <= 1
        ? 'Only one active platform administrator exists. Maker-checker requires a second active platform administrator to approve or reject this refund request. Grant another platform administrator account first.'
        : 'Maker-checker policy forbids approving or rejecting a refund request that you submitted. Another platform administrator must decide it.';
    throw new AccountingError(403, msg, 'SELF_APPROVAL_FORBIDDEN');
  }

  if (params.decision === 'approve' && refund.refund_source === 'payment' && refund.payment_submission_id) {
    const revExists = await tx.query<{ id: number }>(
      `SELECT id FROM subscription_payment_reversals
        WHERE payment_submission_id = $1 AND status = 'approved'
        LIMIT 1`,
      [Number(refund.payment_submission_id)]
    );
    if (revExists.rows.length > 0) {
      throw new AccountingError(
        409,
        'Cannot approve a refund for a payment that has already been reversed.',
        'PAYMENT_ALREADY_REVERSED'
      );
    }
  }

  const nextStatus = params.decision === 'approve' ? 'approved' : 'rejected';
  const notes = params.decisionNotes ? String(params.decisionNotes).trim() : null;
  const upd = await tx.query<any>(
    `UPDATE subscription_refunds
        SET status = $2,
            approved_by = $3,
            approved_at = NOW(),
            decision_notes = $4
      WHERE id = $1 AND status = 'requested'
      RETURNING *`,
    [params.refundId, nextStatus, params.actor.userId, notes]
  );
  if (upd.rows.length === 0) {
    throw new AccountingError(409, 'Refund was already decided concurrently.', 'REFUND_ALREADY_DECIDED');
  }

  await writeSubscriptionAuditEvent(tx, {
    companyId: Number(refund.company_id),
    actorUserId: params.actor.userId,
    actorUsername: params.actor.username,
    actorScope: 'platform_admin',
    eventType: nextStatus === 'approved' ? 'REFUND_APPROVED' : 'REFUND_REJECTED',
    entityType: 'subscription_refunds',
    entityId: params.refundId,
    previousState: { status: 'requested' },
    newState: { status: nextStatus, amount: refund.amount, currency: refund.currency },
    reason: notes || refund.reason,
  });

  await enqueueSubscriptionNotification(tx, {
    companyId: Number(refund.company_id),
    invoiceId: refund.invoice_id ? Number(refund.invoice_id) : null,
    paymentSubmissionId: refund.payment_submission_id ? Number(refund.payment_submission_id) : null,
    eventType: nextStatus === 'approved' ? 'refund_approved' : 'refund_rejected',
    eventRef: `REF-${params.refundId}`,
    eventIdempotencyKey: `ref:${params.refundId}:${nextStatus}`,
    entityType: 'subscription_refunds',
    entityId: params.refundId,
    inAppLinkPath: `/subscription-billing?tab=billing&section=refunds&refundId=${params.refundId}`,
    data: {
      refundAmount: String(refund.amount),
      amount: String(refund.amount),
      currency: String(refund.currency || 'MWK'),
      rejectionReason: nextStatus === 'rejected' ? notes || refund.reason : null,
    },
  });

  return { refund: upd.rows[0], idempotentReplay: false };
}

export async function recordManualRefundPayout(
  tx: Queryable,
  params: {
    refundId: number;
    payoutMethod: 'bank_transfer' | 'mobile_money';
    payoutReference: string;
    payoutNotes?: string | null;
    actor: { userId: number; username: string };
  }
) {
  const method = String(params.payoutMethod || '').trim().toLowerCase();
  if (method !== 'bank_transfer' && method !== 'mobile_money') {
    throw new AccountingError(
      400,
      'payoutMethod must be bank_transfer or mobile_money.',
      'INVALID_PAYOUT_METHOD'
    );
  }
  const reference = String(params.payoutReference || '').trim();
  if (reference.length < 3 || reference.length > 120) {
    throw new AccountingError(
      400,
      'A payout reference (3–120 characters) is required to record manual refund payout.',
      'PAYOUT_REFERENCE_REQUIRED'
    );
  }
  const notes = params.payoutNotes ? String(params.payoutNotes).trim() : null;

  const refLookup = await tx.query<any>(
    `SELECT id, company_id, invoice_id, payment_submission_id, refund_source
       FROM subscription_refunds WHERE id = $1 LIMIT 1`,
    [params.refundId]
  );
  if (refLookup.rows.length === 0) {
    throw new AccountingError(404, 'Refund request not found.', 'REFUND_NOT_FOUND');
  }
  const meta = refLookup.rows[0];
  if (meta.refund_source === 'payment' && meta.payment_submission_id && meta.invoice_id) {
    // Global lock order: #1 invoice -> #2 payment -> #3 refund
    await tx.query(`SELECT id FROM subscription_invoices WHERE company_id = $1 AND id = $2 FOR UPDATE`, [
      Number(meta.company_id),
      Number(meta.invoice_id),
    ]);
    await tx.query(`SELECT id FROM subscription_payment_submissions WHERE id = $1 FOR UPDATE`, [
      Number(meta.payment_submission_id),
    ]);
  } else if (meta.refund_source === 'tenant_credit') {
    await acquireAdvisoryKey(tx, 'tenant_credit', String(meta.company_id));
  }

  const refRes = await tx.query<any>(
    `SELECT * FROM subscription_refunds WHERE id = $1 FOR UPDATE`,
    [params.refundId]
  );
  const refund = refRes.rows[0];
  if (refund.status === 'paid') {
    if (refund.payout_reference === reference && refund.payout_method === method) {
      return { refund, idempotentReplay: true };
    }
    throw new AccountingError(409, 'Refund payout has already been recorded.', 'REFUND_ALREADY_PAID');
  }
  if (refund.status !== 'approved') {
    throw new AccountingError(
      409,
      `Refund must be approved before recording payout (current status: ${refund.status}).`,
      'REFUND_NOT_APPROVED'
    );
  }

  const isLegacySelfApproved =
    refund.approved_by !== null &&
    refund.approved_by !== undefined &&
    Number(refund.approved_by) === Number(refund.requested_by);
  if (isLegacySelfApproved && (!notes || notes.length < 10)) {
    throw new AccountingError(
      400,
      'This refund was historically self-approved prior to migration 0190. Provide payoutNotes (at least 10 characters) documenting payout verification to proceed without altering its historical approval record.',
      'LEGACY_PAYOUT_NOTE_REQUIRED'
    );
  }

  const companyId = Number(refund.company_id);
  const amountCents = parseMoneyCents(refund.amount);

  if (refund.refund_source === 'payment' && refund.payment_submission_id) {
    const net = await getPaymentNetPaidCents(tx, Number(refund.payment_submission_id));
    if (amountCents > net.netPaidCents) {
      throw new AccountingError(
        409,
        `Refund amount (${formatMoneyCents(amountCents)} ${refund.currency}) exceeds remaining net paid (${formatMoneyCents(net.netPaidCents)} ${refund.currency}).`,
        'REFUND_EXCEEDS_NET_PAID'
      );
    }
  } else if (refund.refund_source === 'tenant_credit') {
    const rawBalRes = await tx.query<{ total: string }>(
      `SELECT COALESCE(SUM(amount_delta), 0)::NUMERIC(14,2) AS total
         FROM subscription_tenant_credits
        WHERE company_id = $1`,
      [companyId]
    );
    const rawBalCents = parseMoneyCents(rawBalRes.rows[0]?.total ?? '0.00');
    if (amountCents > rawBalCents) {
      throw new AccountingError(
        409,
        `Refund amount (${formatMoneyCents(amountCents)} ${refund.currency}) exceeds available tenant credit ledger balance (${formatMoneyCents(rawBalCents)} ${refund.currency}).`,
        'REFUND_EXCEEDS_CREDIT'
      );
    }
  }

  const upd = await tx.query<any>(
    `UPDATE subscription_refunds
        SET status = 'paid',
            payout_method = $2,
            payout_reference = $3,
            payout_notes = $4,
            paid_by = $5,
            paid_at = NOW()
      WHERE id = $1 AND status = 'approved'
      RETURNING *`,
    [params.refundId, method, reference, notes, params.actor.userId]
  );
  if (upd.rows.length === 0) {
    throw new AccountingError(409, 'Refund payout was already recorded concurrently.', 'REFUND_ALREADY_PAID');
  }

  // If refund came from tenant credit, write negative ledger entry atomically.
  if (refund.refund_source === 'tenant_credit') {
    await tx.query(
      `INSERT INTO subscription_tenant_credits (
         company_id, entry_type, amount_delta, currency, refund_id,
         payment_method, payment_reference, notes, created_by
       ) VALUES ($1, 'credit_refunded', $2::NUMERIC(14,2), $3, $4, $5, $6, $7, $8)`,
      [
        companyId,
        formatMoneyCents(-amountCents),
        String(refund.currency || 'MWK'),
        params.refundId,
        method,
        reference,
        notes || refund.reason,
        params.actor.userId,
      ]
    );
  } else if (refund.refund_source === 'payment' && refund.payment_submission_id && refund.invoice_id) {
    // Only revoke/restore add-ons when the payment is FULLY refunded (remaining net paid == 0).
    // Partial refunds leave active add-ons untouched.
    const remaining = await getPaymentNetPaidCents(tx, Number(refund.payment_submission_id));
    if (remaining.netPaidCents === 0n) {
      const refInvRes = await tx.query<any>(
        `SELECT * FROM subscription_invoices WHERE company_id = $1 AND id = $2 LIMIT 1`,
        [companyId, Number(refund.invoice_id)]
      );
      const refInv = refInvRes.rows[0];
      if (
        refInv &&
        ((refInv.invoice_type === 'addon' && refInv.metadata?.seatPurchase !== true) ||
          refInv.invoice_type === 'renewal')
      ) {
        const { revokeAddonsForReversedPayment } = await import('./subscriptionAddonService.ts');
        await revokeAddonsForReversedPayment(tx, {
          companyId,
          invoice: refInv,
          paymentSubmissionId: Number(refund.payment_submission_id),
          mode: 'refunded',
          actor: { userId: params.actor.userId, username: params.actor.username },
          reason: notes || refund.reason,
        });
      }
    }
  }

  await writeSubscriptionAuditEvent(tx, {
    companyId,
    actorUserId: params.actor.userId,
    actorUsername: params.actor.username,
    actorScope: 'platform_admin',
    eventType: 'REFUND_PAID',
    entityType: 'subscription_refunds',
    entityId: params.refundId,
    previousState: { status: 'approved' },
    newState: {
      status: 'paid',
      amount: refund.amount,
      currency: refund.currency,
      payoutMethod: method,
      payoutReference: reference,
      ...(isLegacySelfApproved
        ? {
            legacySelfApproved: true,
            originalRequestedBy: Number(refund.requested_by),
            originalApprovedBy: Number(refund.approved_by),
            originalApprovedAt: refund.approved_at ? new Date(refund.approved_at).toISOString() : null,
            payoutRecordedBy: params.actor.userId,
          }
        : {}),
    },
    reason: notes || refund.reason,
  });

  await enqueueSubscriptionNotification(tx, {
    companyId,
    invoiceId: refund.invoice_id ? Number(refund.invoice_id) : null,
    paymentSubmissionId: refund.payment_submission_id ? Number(refund.payment_submission_id) : null,
    eventType: 'refund_paid',
    eventRef: `REF-${params.refundId}`,
    eventIdempotencyKey: `ref:${params.refundId}:paid`,
    entityType: 'subscription_refunds',
    entityId: params.refundId,
    inAppLinkPath: `/subscription-billing?tab=billing&section=refunds&refundId=${params.refundId}`,
    data: {
      refundAmount: String(refund.amount),
      amount: String(refund.amount),
      currency: String(refund.currency || 'MWK'),
      payoutMethod: method,
      payoutReference: reference,
    },
  });

  return { refund: upd.rows[0], idempotentReplay: false };
}

export async function listRefunds(tx: Queryable, opts: { companyId?: number | null; status?: string | null } = {}) {
  const conds: string[] = [];
  const params: unknown[] = [];
  if (opts.companyId) {
    params.push(opts.companyId);
    conds.push(`rf.company_id = $${params.length}`);
  }
  if (opts.status) {
    params.push(opts.status);
    conds.push(`rf.status = $${params.length}`);
  }
  const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
  const res = await tx.query<any>(
    `SELECT rf.*,
            c.name AS company_name,
            i.invoice_number,
            p.normalized_reference AS payment_reference,
            req_u.username AS requested_by_username,
            app_u.username AS approved_by_username,
            paid_u.username AS paid_by_username
       FROM subscription_refunds rf
       JOIN companies c ON c.id = rf.company_id
       LEFT JOIN subscription_invoices i ON i.id = rf.invoice_id
       LEFT JOIN subscription_payment_submissions p ON p.id = rf.payment_submission_id
       LEFT JOIN users req_u ON req_u.id = rf.requested_by
       LEFT JOIN users app_u ON app_u.id = rf.approved_by
       LEFT JOIN users paid_u ON paid_u.id = rf.paid_by
      ${where}
      ORDER BY rf.requested_at DESC, rf.id DESC`,
    params
  );
  return res.rows;
}

// ─── Explicit Overpayments, Underpayments & Tenant Credit Application ────────

/**
 * Records an explicit overpayment transfer against an open invoice:
 *   - Settles the invoice at its exact total_amount (creating a payment submission + immutable receipt).
 *   - Records the excess (amountReceived - invoiceTotal) as append-only tenant credit.
 */
export async function recordOverpaymentWithCredit(
  tx: Queryable,
  params: {
    companyId: number;
    invoiceId: number;
    amountReceived: string | number;
    paymentMethod: string;
    paymentReference: string;
    notes?: string | null;
    idempotencyKey?: string | null;
    actor: { userId: number; username: string };
  }
) {
  const receivedCents = parsePositiveCents(params.amountReceived, 'amountReceived');
  const rawRef = String(params.paymentReference || '').trim();
  const normalizedRef = rawRef.toUpperCase().replace(/\s+/g, '');
  if (!normalizedRef || normalizedRef.length < 3) {
    throw new AccountingError(400, 'Valid paymentReference is required.', 'INVALID_PAYMENT_REFERENCE');
  }
  const idempotencyKey = normalizeIdempotencyKey(params.idempotencyKey);
  const reqHash = sha256(
    JSON.stringify({
      companyId: params.companyId,
      invoiceId: params.invoiceId,
      received: formatMoneyCents(receivedCents),
      normalizedRef,
    })
  );

  if (idempotencyKey) {
    await acquireAdvisoryKey(tx, 'overpayment_credit', idempotencyKey);
    const replay = await tx.query<any>(
      `SELECT * FROM subscription_tenant_credits WHERE idempotency_key = $1 LIMIT 1`,
      [idempotencyKey]
    );
    if (replay.rows.length > 0) {
      if (replay.rows[0].idempotency_request_hash === reqHash) {
        const bal = await getTenantCreditBalance(tx, params.companyId);
        return { creditEntry: replay.rows[0], creditBalance: bal.balance, idempotentReplay: true };
      }
      throw new AccountingError(409, 'Idempotency key conflict.', 'IDEMPOTENCY_KEY_CONFLICT');
    }
  }

  // Lock invoice -> subscription
  const invRes = await tx.query<any>(
    `SELECT * FROM subscription_invoices WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [params.companyId, params.invoiceId]
  );
  if (invRes.rows.length === 0) {
    throw new AccountingError(404, 'Subscription invoice not found.', 'INVOICE_NOT_FOUND');
  }
  const inv = invRes.rows[0];
  if (inv.status !== 'open' && inv.status !== 'partially_paid' && inv.status !== 'rejected') {
    throw new AccountingError(409, `Invoice is not open for settlement (${inv.status}).`, 'INVOICE_NOT_PAYABLE');
  }
  const invoiceTotalCents = parseMoneyCents(inv.total_amount);
  const alreadyCreditedRes = await tx.query<{ sum: string }>(
    `SELECT COALESCE(SUM(-amount_delta), 0)::NUMERIC(14,2) AS sum
       FROM subscription_tenant_credits
      WHERE company_id = $1 AND applied_invoice_id = $2 AND entry_type = 'credit_applied'`,
    [params.companyId, params.invoiceId]
  );
  const alreadyAppliedCents = parseMoneyCents(alreadyCreditedRes.rows[0]?.sum ?? '0.00');
  const balanceDueCents = invoiceTotalCents - alreadyAppliedCents;

  if (receivedCents <= balanceDueCents) {
    throw new AccountingError(
      400,
      `Amount received (${formatMoneyCents(receivedCents)}) does not exceed the invoice balance due (${formatMoneyCents(balanceDueCents)}).`,
      'NOT_AN_OVERPAYMENT'
    );
  }

  const excessCents = receivedCents - balanceDueCents;
  const subBeforeRes = await tx.query<any>(
    `SELECT * FROM subscriptions WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [params.companyId, Number(inv.subscription_id)]
  );
  const preSnap = serializeSubSnapshot(subBeforeRes.rows[0]);

  // Insert approved payment submission for exact invoice balance due (keeps existing invariant intact!).
  const payIns = await tx.query<any>(
    `INSERT INTO subscription_payment_submissions (
       company_id, subscription_id, invoice_id, payment_method, payment_reference,
       normalized_reference, amount_paid, currency, status, submitted_by, verified_by,
       verified_at, notes
     ) VALUES (
       $1, $2, $3, $4, $5,
       $6, $7::NUMERIC(14,2), $8, 'approved', $9, $9,
       NOW(), $10
     )
     RETURNING *`,
    [
      params.companyId,
      Number(inv.subscription_id),
      params.invoiceId,
      String(params.paymentMethod || 'bank_transfer'),
      rawRef,
      normalizedRef,
      formatMoneyCents(balanceDueCents),
      String(inv.currency || 'MWK'),
      params.actor.userId,
      `Overpayment settled; excess ${formatMoneyCents(excessCents)} credited. ${params.notes || ''}`.trim(),
    ]
  );
  const payment = payIns.rows[0];

  await tx.query(
    `UPDATE subscription_invoices SET status = 'paid', paid_at = NOW() WHERE company_id = $1 AND id = $2`,
    [params.companyId, params.invoiceId]
  );

  let subscription = await getCompanySubscription(tx, params.companyId);
  if (inv.plan_id && ['new', 'renewal', 'upgrade_proration'].includes(inv.invoice_type)) {
    subscription = await activateOrRenewSubscription(tx, {
      companyId: params.companyId,
      planId: Number(inv.plan_id),
      billingCycle: (inv.billing_cycle || 'monthly') as BillingCycle,
      invoiceType: inv.invoice_type as 'new' | 'renewal' | 'upgrade_proration',
      activationSource: 'manual_payment',
      actor: { userId: params.actor.userId, username: params.actor.username, scope: 'platform_admin' },
    });
  }
  const postSnap = serializeSubSnapshot(subscription);

  const receipt = await issuePaymentReceipt(tx, {
    companyId: params.companyId,
    subscriptionId: Number(inv.subscription_id),
    invoiceId: params.invoiceId,
    paymentSubmissionId: Number(payment.id),
    receiptType: 'payment',
    amountReceived: formatMoneyCents(balanceDueCents),
    currency: String(inv.currency || 'MWK'),
    paymentMethod: String(params.paymentMethod || 'bank_transfer'),
    paymentReference: rawRef,
    issuedBy: params.actor.userId,
    invoiceNumber: String(inv.invoice_number),
    invoiceRow: inv,
    preApprovalSubSnapshot: preSnap,
    postApprovalSubSnapshot: postSnap,
  });

  const creditIns = await tx.query<any>(
    `INSERT INTO subscription_tenant_credits (
       company_id, entry_type, amount_delta, currency,
       source_invoice_id, source_payment_submission_id,
       payment_method, payment_reference, notes, created_by,
       idempotency_key, idempotency_request_hash
     ) VALUES (
       $1, 'overpayment_credit', $2::NUMERIC(14,2), $3,
       $4, $5,
       $6, $7, $8, $9,
       $10, $11
     )
     RETURNING *`,
    [
      params.companyId,
      formatMoneyCents(excessCents),
      String(inv.currency || 'MWK'),
      params.invoiceId,
      Number(payment.id),
      String(params.paymentMethod || 'bank_transfer'),
      rawRef,
      params.notes || `Overpayment excess from invoice ${inv.invoice_number}`,
      params.actor.userId,
      idempotencyKey,
      reqHash,
    ]
  );

  await writeSubscriptionAuditEvent(tx, {
    companyId: params.companyId,
    actorUserId: params.actor.userId,
    actorUsername: params.actor.username,
    actorScope: 'platform_admin',
    eventType: 'OVERPAYMENT_CREDIT_RECORDED',
    entityType: 'subscription_tenant_credits',
    entityId: Number(creditIns.rows[0].id),
    newState: {
      invoiceId: params.invoiceId,
      paymentSubmissionId: Number(payment.id),
      receiptNumber: receipt.receipt_number,
      received: formatMoneyCents(receivedCents),
      appliedToInvoice: formatMoneyCents(balanceDueCents),
      excessCredited: formatMoneyCents(excessCents),
    },
    reason: params.notes || 'Overpayment excess recorded as tenant credit',
  });

  const bal = await getTenantCreditBalance(tx, params.companyId);
  return {
    payment,
    receipt,
    creditEntry: creditIns.rows[0],
    creditBalance: bal.balance,
    subscription,
    idempotentReplay: false,
  };
}

/**
 * Explicitly records a partial / underpayment received against an open invoice without
 * prematurely activating the subscription. Marks invoice 'partially_paid', issues a
 * partial-payment receipt, and tracks the received amount as tenant credit so the
 * remaining shortfall is crystal clear.
 */
export async function recordUnderpaymentReceipt(
  tx: Queryable,
  params: {
    companyId: number;
    invoiceId: number;
    amountReceived: string | number;
    paymentMethod: string;
    paymentReference: string;
    notes?: string | null;
    idempotencyKey?: string | null;
    actor: { userId: number; username: string };
  }
) {
  const receivedCents = parsePositiveCents(params.amountReceived, 'amountReceived');
  const rawRef = String(params.paymentReference || '').trim();
  const normalizedRef = rawRef.toUpperCase().replace(/\s+/g, '');
  if (!normalizedRef || normalizedRef.length < 3) {
    throw new AccountingError(400, 'Valid paymentReference is required.', 'INVALID_PAYMENT_REFERENCE');
  }
  const idempotencyKey = normalizeIdempotencyKey(params.idempotencyKey);
  const reqHash = sha256(
    JSON.stringify({
      companyId: params.companyId,
      invoiceId: params.invoiceId,
      received: formatMoneyCents(receivedCents),
      normalizedRef,
    })
  );

  if (idempotencyKey) {
    await acquireAdvisoryKey(tx, 'underpayment_rcp', idempotencyKey);
    const replay = await tx.query<any>(
      `SELECT * FROM subscription_tenant_credits WHERE idempotency_key = $1 LIMIT 1`,
      [idempotencyKey]
    );
    if (replay.rows.length > 0) {
      if (replay.rows[0].idempotency_request_hash === reqHash) {
        return { creditEntry: replay.rows[0], idempotentReplay: true };
      }
      throw new AccountingError(409, 'Idempotency key conflict.', 'IDEMPOTENCY_KEY_CONFLICT');
    }
  }

  const invRes = await tx.query<any>(
    `SELECT * FROM subscription_invoices WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [params.companyId, params.invoiceId]
  );
  if (invRes.rows.length === 0) {
    throw new AccountingError(404, 'Subscription invoice not found.', 'INVOICE_NOT_FOUND');
  }
  const inv = invRes.rows[0];
  if (inv.status !== 'open' && inv.status !== 'partially_paid' && inv.status !== 'rejected') {
    throw new AccountingError(409, `Invoice cannot accept partial payment (${inv.status}).`, 'INVOICE_NOT_PAYABLE');
  }

  const invoiceTotalCents = parseMoneyCents(inv.total_amount);
  const [priorPartialRes, appliedCreditRes] = await Promise.all([
    tx.query<{ sum: string }>(
      `SELECT COALESCE(SUM(amount_delta), 0)::NUMERIC(14,2) AS sum
         FROM subscription_tenant_credits
        WHERE company_id = $1
          AND applied_invoice_id = $2
          AND entry_type = 'underpayment_receipt'`,
      [params.companyId, params.invoiceId]
    ),
    tx.query<{ sum: string }>(
      `SELECT COALESCE(SUM(-amount_delta), 0)::NUMERIC(14,2) AS sum
         FROM subscription_tenant_credits
        WHERE company_id = $1
          AND applied_invoice_id = $2
          AND entry_type = 'credit_applied'`,
      [params.companyId, params.invoiceId]
    ),
  ]);
  const priorPartialCents = parseMoneyCents(priorPartialRes.rows[0]?.sum ?? '0.00');
  const alreadyAppliedCents = parseMoneyCents(appliedCreditRes.rows[0]?.sum ?? '0.00');
  const settledSoFarCents = priorPartialCents > alreadyAppliedCents ? priorPartialCents : alreadyAppliedCents;
  const remainingBeforeCents = invoiceTotalCents - settledSoFarCents;

  if (receivedCents >= remainingBeforeCents) {
    throw new AccountingError(
      400,
      `Amount received (${formatMoneyCents(receivedCents)}) meets or exceeds remaining balance (${formatMoneyCents(remainingBeforeCents)}). Use exact payment or overpayment flow.`,
      'NOT_AN_UNDERPAYMENT'
    );
  }

  const remainingAfterCents = remainingBeforeCents - receivedCents;

  const receipt = await issuePaymentReceipt(tx, {
    companyId: params.companyId,
    subscriptionId: Number(inv.subscription_id),
    invoiceId: params.invoiceId,
    paymentSubmissionId: null,
    receiptType: 'partial_payment',
    amountReceived: formatMoneyCents(receivedCents),
    currency: String(inv.currency || 'MWK'),
    paymentMethod: String(params.paymentMethod || 'bank_transfer'),
    paymentReference: rawRef,
    issuedBy: params.actor.userId,
    invoiceNumber: String(inv.invoice_number),
    description: `Partial payment received toward ${inv.invoice_number}. Shortfall remaining: ${formatMoneyCents(remainingAfterCents)} ${inv.currency || 'MWK'}.`,
    invoiceRow: inv,
  });

  const creditIns = await tx.query<any>(
    `INSERT INTO subscription_tenant_credits (
       company_id, entry_type, amount_delta, currency,
       source_invoice_id, applied_invoice_id,
       payment_method, payment_reference, notes, created_by,
       idempotency_key, idempotency_request_hash
     ) VALUES (
       $1, 'underpayment_receipt', $2::NUMERIC(14,2), $3,
       $4, $4,
       $5, $6, $7, $8,
       $9, $10
     )
     RETURNING *`,
    [
      params.companyId,
      formatMoneyCents(receivedCents),
      String(inv.currency || 'MWK'),
      params.invoiceId,
      String(params.paymentMethod || 'bank_transfer'),
      rawRef,
      params.notes || `Partial payment received; remaining balance ${formatMoneyCents(remainingAfterCents)}`,
      params.actor.userId,
      idempotencyKey,
      reqHash,
    ]
  );

  await tx.query(
    `UPDATE subscription_invoices
        SET status = 'partially_paid', updated_at = NOW()
      WHERE company_id = $1 AND id = $2`,
    [params.companyId, params.invoiceId]
  );

  await writeSubscriptionAuditEvent(tx, {
    companyId: params.companyId,
    actorUserId: params.actor.userId,
    actorUsername: params.actor.username,
    actorScope: 'platform_admin',
    eventType: 'UNDERPAYMENT_RECORDED',
    entityType: 'subscription_tenant_credits',
    entityId: Number(creditIns.rows[0].id),
    newState: {
      invoiceId: params.invoiceId,
      receiptNumber: receipt.receipt_number,
      received: formatMoneyCents(receivedCents),
      shortfallRemaining: formatMoneyCents(remainingAfterCents),
      invoiceStatus: 'partially_paid',
    },
    reason: params.notes || 'Explicit underpayment recorded',
  });

  return {
    receipt,
    creditEntry: creditIns.rows[0],
    invoiceStatus: 'partially_paid',
    remainingBalance: formatMoneyCents(remainingAfterCents),
    idempotentReplay: false,
  };
}

/**
 * Applies available tenant credit toward an open/partially_paid invoice.
 * If the applied credit brings balance due to 0.00, marks invoice paid, issues a
 * credit-application receipt, and activates/renews the subscription!
 */
export async function applyTenantCreditToInvoice(
  tx: Queryable,
  params: {
    companyId: number;
    invoiceId: number;
    amount: string | number;
    notes?: string | null;
    idempotencyKey?: string | null;
    actor: { userId: number; username: string };
  }
) {
  const applyCents = parsePositiveCents(params.amount, 'Credit amount');
  const idempotencyKey = normalizeIdempotencyKey(params.idempotencyKey);
  const reqHash = sha256(
    JSON.stringify({
      companyId: params.companyId,
      invoiceId: params.invoiceId,
      amount: formatMoneyCents(applyCents),
    })
  );

  if (idempotencyKey) {
    await acquireAdvisoryKey(tx, 'credit_apply', idempotencyKey);
    const replay = await tx.query<any>(
      `SELECT * FROM subscription_tenant_credits WHERE idempotency_key = $1 LIMIT 1`,
      [idempotencyKey]
    );
    if (replay.rows.length > 0) {
      if (replay.rows[0].idempotency_request_hash === reqHash) {
        const bal = await getTenantCreditBalance(tx, params.companyId);
        return { creditEntry: replay.rows[0], creditBalance: bal.balance, idempotentReplay: true };
      }
      throw new AccountingError(409, 'Idempotency key conflict.', 'IDEMPOTENCY_KEY_CONFLICT');
    }
  }

  // Serialize credit balance modifications per company.
  await acquireAdvisoryKey(tx, 'tenant_credit', String(params.companyId));
  const invRes = await tx.query<any>(
    `SELECT * FROM subscription_invoices WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [params.companyId, params.invoiceId]
  );
  if (invRes.rows.length === 0) {
    throw new AccountingError(404, 'Subscription invoice not found.', 'INVOICE_NOT_FOUND');
  }
  const inv = invRes.rows[0];
  if (inv.status !== 'open' && inv.status !== 'partially_paid' && inv.status !== 'rejected') {
    throw new AccountingError(409, `Invoice cannot accept credit application (${inv.status}).`, 'INVOICE_NOT_PAYABLE');
  }

  const bal = await getTenantCreditBalance(tx, params.companyId);
  if (applyCents > bal.balanceCents) {
    throw new AccountingError(
      400,
      `Requested credit (${formatMoneyCents(applyCents)} ${bal.currency}) exceeds available tenant credit (${bal.balance} ${bal.currency}).`,
      'INSUFFICIENT_TENANT_CREDIT'
    );
  }

  const invoiceTotalCents = parseMoneyCents(inv.total_amount);
  const appliedSoFarRes = await tx.query<{ sum: string }>(
    `SELECT COALESCE(SUM(-amount_delta), 0)::NUMERIC(14,2) AS sum
       FROM subscription_tenant_credits
      WHERE company_id = $1 AND applied_invoice_id = $2 AND entry_type = 'credit_applied'`,
    [params.companyId, params.invoiceId]
  );
  const appliedSoFarCents = parseMoneyCents(appliedSoFarRes.rows[0]?.sum ?? '0.00');
  const balanceDueCents = invoiceTotalCents - appliedSoFarCents;
  if (applyCents > balanceDueCents) {
    throw new AccountingError(
      400,
      `Credit amount (${formatMoneyCents(applyCents)}) exceeds invoice balance due (${formatMoneyCents(balanceDueCents)}).`,
      'CREDIT_EXCEEDS_INVOICE_BALANCE'
    );
  }

  const remainingDueCents = balanceDueCents - applyCents;
  const settlesInvoice = remainingDueCents === 0n;

  const creditIns = await tx.query<any>(
    `INSERT INTO subscription_tenant_credits (
       company_id, entry_type, amount_delta, currency,
       applied_invoice_id, payment_method, notes, created_by,
       idempotency_key, idempotency_request_hash
     ) VALUES (
       $1, 'credit_applied', $2::NUMERIC(14,2), $3,
       $4, 'tenant_credit', $5, $6,
       $7, $8
     )
     RETURNING *`,
    [
      params.companyId,
      formatMoneyCents(-applyCents),
      String(inv.currency || 'MWK'),
      params.invoiceId,
      params.notes || `Applied tenant credit to invoice ${inv.invoice_number}`,
      params.actor.userId,
      idempotencyKey,
      reqHash,
    ]
  );

  let subscription = await getCompanySubscription(tx, params.companyId);
  const preSnap = serializeSubSnapshot(subscription);
  if (settlesInvoice) {
    await tx.query(
      `UPDATE subscription_invoices SET status = 'paid', paid_at = NOW() WHERE company_id = $1 AND id = $2`,
      [params.companyId, params.invoiceId]
    );
    if (inv.plan_id && ['new', 'renewal', 'upgrade_proration'].includes(inv.invoice_type)) {
      subscription = await activateOrRenewSubscription(tx, {
        companyId: params.companyId,
        planId: Number(inv.plan_id),
        billingCycle: (inv.billing_cycle || 'monthly') as BillingCycle,
        invoiceType: inv.invoice_type as 'new' | 'renewal' | 'upgrade_proration',
        activationSource: 'manual_payment',
        actor: { userId: params.actor.userId, username: params.actor.username, scope: 'platform_admin' },
      });
      if (inv.invoice_type === 'renewal' && subscription?.currentPeriodEnd) {
        const { extendAddonsFromPaidRenewalInvoice } = await import('./subscriptionAddonService.ts');
        await extendAddonsFromPaidRenewalInvoice(tx, {
          companyId: params.companyId,
          invoice: inv,
          newPeriodEndIso: subscription.currentPeriodEnd,
          actor: { userId: params.actor.userId, username: params.actor.username },
        });
      }
    } else if (inv.invoice_type === 'addon' && inv.metadata?.seatPurchase !== true) {
      const { activateAddonFromPaidInvoice } = await import('./subscriptionAddonService.ts');
      await activateAddonFromPaidInvoice(tx, {
        companyId: params.companyId,
        subscriptionId: Number(inv.subscription_id),
        invoice: inv,
        paymentSubmissionId: null,
        subscriptionCurrentPeriodEnd: subscription?.currentPeriodEnd ?? null,
        actor: { userId: params.actor.userId, username: params.actor.username },
      });
    }
  } else {
    await tx.query(
      `UPDATE subscription_invoices SET status = 'partially_paid', updated_at = NOW() WHERE company_id = $1 AND id = $2`,
      [params.companyId, params.invoiceId]
    );
  }
  const postSnap = serializeSubSnapshot(subscription);

  const receipt = await issuePaymentReceipt(tx, {
    companyId: params.companyId,
    subscriptionId: Number(inv.subscription_id),
    invoiceId: params.invoiceId,
    paymentSubmissionId: null,
    receiptType: 'credit_application',
    amountReceived: formatMoneyCents(applyCents),
    currency: String(inv.currency || 'MWK'),
    paymentMethod: 'tenant_credit',
    paymentReference: `CREDIT-${creditIns.rows[0].id}`,
    issuedBy: params.actor.userId,
    invoiceNumber: String(inv.invoice_number),
    invoiceRow: inv,
    preApprovalSubSnapshot: preSnap,
    postApprovalSubSnapshot: postSnap,
  });

  await writeSubscriptionAuditEvent(tx, {
    companyId: params.companyId,
    actorUserId: params.actor.userId,
    actorUsername: params.actor.username,
    actorScope: 'platform_admin',
    eventType: 'TENANT_CREDIT_APPLIED',
    entityType: 'subscription_tenant_credits',
    entityId: Number(creditIns.rows[0].id),
    newState: {
      invoiceId: params.invoiceId,
      appliedAmount: formatMoneyCents(applyCents),
      remainingDue: formatMoneyCents(remainingDueCents),
      settled: settlesInvoice,
      receiptNumber: receipt.receipt_number,
    },
    reason: params.notes || 'Tenant credit applied to invoice',
  });

  const nextBal = await getTenantCreditBalance(tx, params.companyId);
  return {
    creditEntry: creditIns.rows[0],
    receipt,
    settled: settlesInvoice,
    remainingDue: formatMoneyCents(remainingDueCents),
    creditBalance: nextBal.balance,
    subscription,
    idempotentReplay: false,
  };
}
