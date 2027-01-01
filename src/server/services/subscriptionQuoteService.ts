/**
 * PrintFlow Manager — Custom Subscription Quotes Service
 *
 * Implements the full quote lifecycle under docs/SUBSCRIPTION_RULES.md:
 *   1. Tenant submits a quote request with requirements (seats, period, add-ons).
 *   2. Platform admin drafts an itemized quote (plan, seats, add-ons, custom, discount),
 *      period, validity date, terms, and optional internal notes (never exposed to tenants).
 *   3. Single platform superuser approval with explicit confirmation before sending
 *      (no second platform admin required; no monetary auto-approval thresholds).
 *      Records superuser ID, approval timestamp, quote revision, and approved amount.
 *   4. Approved quote is sent to the tenant; revisions create a new immutable row
 *      preserving full history.
 *   5. Tenant accepts (converting to EXACTLY ONE subscription_invoices row under
 *      advisory lock + idempotency key + partial unique indexes) or declines.
 *   6. Expiry sweep marks overdue sent quotes expired and emits idempotent notices.
 *   7. Renewal helper prepares a fresh draft quote linked via renewal_of_quote_id
 *      without guessing pricing.
 */

import crypto from 'node:crypto';
import { AccountingError } from './accountingEngine.ts';
import {
  createSubscriptionInvoice,
  writeSubscriptionAuditEvent,
  type ActorScope,
  type BillingCycle,
  type Queryable,
} from './subscriptionService.ts';
import {
  diffCalendarDaysInZone,
  enqueueSubscriptionNotification,
} from './subscriptionNotificationService.ts';
import {
  validateSuperuserQuoteApproval,
  canTransitionQuoteStatus,
  computeQuoteTotals,
  deriveEffectiveQuoteStatus,
  evaluateQuoteApprovalPolicy,
  getQuoteExpiryWarningBucket,
  isQuotePastValidity,
  validateQuotePeriod,
  type QuoteBillingCycle,
  type QuoteLineItemInput,
  type QuoteRequestStatus,
  type QuoteStatus,
} from './subscriptionQuoteMath.ts';

// ─── Types ───────────────────────────────────────────────────────────────────

export interface ActorInfo {
  userId: number;
  username: string;
  scope: ActorScope;
}

export interface QuoteAddonSpec {
  addonSlug: string;
  displayName?: string | null;
  quantity: number;
}

export interface QuoteLineItemRecord {
  id: number;
  sortOrder: number;
  itemType: string;
  itemKey: string | null;
  description: string;
  quantity: number;
  unitPrice: string;
  lineTotal: string;
  metadata: Record<string, unknown>;
}

export interface QuoteRequestRecord {
  id: number;
  companyId: number;
  companyName?: string | null;
  requestNumber: string;
  planId: number | null;
  planSlug: string | null;
  planDisplayName?: string | null;
  requestedBy: number;
  requestedByName?: string | null;
  requestedSeats: number | null;
  requestedPeriodMonths: number | null;
  requestedBillingCycle: QuoteBillingCycle;
  requestedAddons: QuoteAddonSpec[];
  requirements: string;
  contactName: string | null;
  contactEmail: string | null;
  status: QuoteRequestStatus;
  closedReason: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface TenantQuoteRecord {
  id: number;
  companyId: number;
  requestId: number | null;
  quoteGroupId: string;
  quoteNumber: string;
  revisionNumber: number;
  supersedesQuoteId: number | null;
  isLatestRevision: boolean;
  renewalOfQuoteId: number | null;
  planId: number;
  planSlug: string;
  planDisplayName?: string | null;
  billingCycle: QuoteBillingCycle;
  periodMonths: number;
  periodStart: string | null;
  periodEnd: string | null;
  includedSeats: number;
  extraSeats: number;
  addons: QuoteAddonSpec[];
  currency: string;
  subtotal: string;
  discountAmount: string;
  totalAmount: string;
  validUntil: string;
  termsAndConditions: string;
  status: QuoteStatus;
  effectiveStatus: QuoteStatus;
  declineReason: string | null;
  sentAt: string | null;
  acceptedAt: string | null;
  declinedAt: string | null;
  cancelledAt: string | null;
  cancellationReason: string | null;
  convertedInvoiceId: number | null;
  convertedInvoiceNumber?: string | null;
  convertedInvoiceStatus?: string | null;
  lineItems: QuoteLineItemRecord[];
  createdAt: string;
  updatedAt: string;
}

export interface PlatformQuoteRecord extends TenantQuoteRecord {
  companyName?: string | null;
  internalNotes: string | null;
  createdBy: number;
  createdByName?: string | null;
  submittedForApprovalBy: number | null;
  submittedForApprovalAt: string | null;
  approvedBy: number | null;
  approvedByName?: string | null;
  approvedAt: string | null;
  approvalConfirmedAt: string | null;
  approvedRevisionNumber: number | null;
  approvedAmount: string | null;
  approvalNotes: string | null;
  rejectedBy: number | null;
  rejectedAt: string | null;
  rejectionReason: string | null;
  sentBy: number | null;
  acceptedBy: number | null;
  declinedBy: number | null;
  cancelledBy: number | null;
  approvalPolicy: ReturnType<typeof evaluateQuoteApprovalPolicy>;
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

function hashRequest(payload: unknown): string {
  return crypto.createHash('sha256').update(JSON.stringify(payload ?? {})).digest('hex');
}

function normalizeIdempotencyKey(raw: string | null | undefined): string | null {
  const s = String(raw ?? '').trim();
  if (!s) return null;
  if (s.length > 128) {
    throw new AccountingError(400, 'Idempotency-Key must be 128 characters or fewer.', 'INVALID_IDEMPOTENCY_KEY');
  }
  return s;
}

function generateDocNumber(prefix: 'QREQ' | 'QUO', now: Date = new Date()): string {
  const stamp = now.toISOString().slice(0, 10).replace(/-/g, '');
  const rand = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `${prefix}-${stamp}-${rand}`;
}

function toIsoOrNull(value: unknown): string | null {
  if (!value) return null;
  const d = new Date(value as string | Date);
  return Number.isFinite(d.getTime()) ? d.toISOString() : null;
}

function parseAddonsJson(raw: unknown): QuoteAddonSpec[] {
  if (!Array.isArray(raw)) return [];
  const out: QuoteAddonSpec[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const rec = entry as Record<string, unknown>;
    const slug = String(rec.addonSlug ?? rec.slug ?? '').trim();
    if (!slug) continue;
    const qty = Number(rec.quantity ?? 1);
    out.push({
      addonSlug: slug.slice(0, 64),
      displayName: rec.displayName ? String(rec.displayName).trim().slice(0, 140) : null,
      quantity: Number.isInteger(qty) && qty > 0 ? qty : 1,
    });
  }
  return out;
}

function mapQuoteRequestRow(row: any): QuoteRequestRecord {
  return {
    id: Number(row.id),
    companyId: Number(row.company_id),
    companyName: row.company_name ?? null,
    requestNumber: String(row.request_number),
    planId: row.plan_id ? Number(row.plan_id) : null,
    planSlug: row.plan_slug ? String(row.plan_slug) : null,
    planDisplayName: row.plan_display_name ?? null,
    requestedBy: Number(row.requested_by),
    requestedByName: row.requested_by_name ?? null,
    requestedSeats: row.requested_seats !== null && row.requested_seats !== undefined ? Number(row.requested_seats) : null,
    requestedPeriodMonths:
      row.requested_period_months !== null && row.requested_period_months !== undefined
        ? Number(row.requested_period_months)
        : null,
    requestedBillingCycle: String(row.requested_billing_cycle || 'custom') as QuoteBillingCycle,
    requestedAddons: parseAddonsJson(row.requested_addons),
    requirements: String(row.requirements || ''),
    contactName: row.contact_name ? String(row.contact_name) : null,
    contactEmail: row.contact_email ? String(row.contact_email) : null,
    status: String(row.status) as QuoteRequestStatus,
    closedReason: row.closed_reason ? String(row.closed_reason) : null,
    createdAt: toIsoOrNull(row.created_at) ?? new Date().toISOString(),
    updatedAt: toIsoOrNull(row.updated_at) ?? new Date().toISOString(),
  };
}

function mapLineItemRow(row: any): QuoteLineItemRecord {
  return {
    id: Number(row.id),
    sortOrder: Number(row.sort_order ?? 0),
    itemType: String(row.item_type),
    itemKey: row.item_key ? String(row.item_key) : null,
    description: String(row.description),
    quantity: Number(row.quantity),
    unitPrice: String(row.unit_price),
    lineTotal: String(row.line_total),
    metadata: row.metadata && typeof row.metadata === 'object' ? (row.metadata as Record<string, unknown>) : {},
  };
}

/** Tenant projection — strictly strips all internal notes and internal approval metadata. */
function mapTenantQuoteRow(row: any, lines: QuoteLineItemRecord[], now: Date = new Date()): TenantQuoteRecord {
  const status = String(row.status) as QuoteStatus;
  const validUntil = toIsoOrNull(row.valid_until) ?? now.toISOString();
  return {
    id: Number(row.id),
    companyId: Number(row.company_id),
    requestId: row.request_id ? Number(row.request_id) : null,
    quoteGroupId: String(row.quote_group_id),
    quoteNumber: String(row.quote_number),
    revisionNumber: Number(row.revision_number ?? 1),
    supersedesQuoteId: row.supersedes_quote_id ? Number(row.supersedes_quote_id) : null,
    isLatestRevision: Boolean(row.is_latest_revision),
    renewalOfQuoteId: row.renewal_of_quote_id ? Number(row.renewal_of_quote_id) : null,
    planId: Number(row.plan_id),
    planSlug: String(row.plan_slug),
    planDisplayName: row.plan_display_name ?? null,
    billingCycle: String(row.billing_cycle) as QuoteBillingCycle,
    periodMonths: Number(row.period_months),
    periodStart: toIsoOrNull(row.period_start),
    periodEnd: toIsoOrNull(row.period_end),
    includedSeats: Number(row.included_seats ?? 0),
    extraSeats: Number(row.extra_seats ?? 0),
    addons: parseAddonsJson(row.addons_json),
    currency: String(row.currency || 'MWK'),
    subtotal: String(row.subtotal),
    discountAmount: String(row.discount_amount),
    totalAmount: String(row.total_amount),
    validUntil,
    termsAndConditions: String(row.terms_and_conditions || ''),
    status,
    effectiveStatus: deriveEffectiveQuoteStatus({ status, validUntil, now }),
    declineReason: row.decline_reason ? String(row.decline_reason) : null,
    sentAt: toIsoOrNull(row.sent_at),
    acceptedAt: toIsoOrNull(row.accepted_at),
    declinedAt: toIsoOrNull(row.declined_at),
    cancelledAt: toIsoOrNull(row.cancelled_at),
    cancellationReason: row.cancellation_reason ? String(row.cancellation_reason) : null,
    convertedInvoiceId: row.converted_invoice_id ? Number(row.converted_invoice_id) : null,
    convertedInvoiceNumber: row.converted_invoice_number ?? null,
    convertedInvoiceStatus: row.converted_invoice_status ?? null,
    lineItems: lines,
    createdAt: toIsoOrNull(row.created_at) ?? now.toISOString(),
    updatedAt: toIsoOrNull(row.updated_at) ?? now.toISOString(),
  };
}

function mapPlatformQuoteRow(row: any, lines: QuoteLineItemRecord[], now: Date = new Date()): PlatformQuoteRecord {
  const base = mapTenantQuoteRow(row, lines, now);
  return {
    ...base,
    companyName: row.company_name ?? null,
    internalNotes: row.internal_notes ? String(row.internal_notes) : null,
    createdBy: Number(row.created_by),
    createdByName: row.created_by_name ?? null,
    submittedForApprovalBy: row.submitted_for_approval_by ? Number(row.submitted_for_approval_by) : null,
    submittedForApprovalAt: toIsoOrNull(row.submitted_for_approval_at),
    approvedBy: row.approved_by ? Number(row.approved_by) : null,
    approvedByName: row.approved_by_name ?? null,
    approvedAt: toIsoOrNull(row.approved_at),
    approvalConfirmedAt: toIsoOrNull(row.approval_confirmed_at),
    approvedRevisionNumber:
      row.approved_revision_number !== null && row.approved_revision_number !== undefined
        ? Number(row.approved_revision_number)
        : null,
    approvedAmount: row.approved_amount !== null && row.approved_amount !== undefined ? String(row.approved_amount) : null,
    approvalNotes: row.approval_notes ? String(row.approval_notes) : null,
    rejectedBy: row.rejected_by ? Number(row.rejected_by) : null,
    rejectedAt: toIsoOrNull(row.rejected_at),
    rejectionReason: row.rejection_reason ? String(row.rejection_reason) : null,
    sentBy: row.sent_by ? Number(row.sent_by) : null,
    acceptedBy: row.accepted_by ? Number(row.accepted_by) : null,
    declinedBy: row.declined_by ? Number(row.declined_by) : null,
    cancelledBy: row.cancelled_by ? Number(row.cancelled_by) : null,
    approvalPolicy: evaluateQuoteApprovalPolicy(),
  };
}

async function loadLineItemsByQuoteIds(
  tx: Queryable,
  quoteIds: number[]
): Promise<Map<number, QuoteLineItemRecord[]>> {
  const map = new Map<number, QuoteLineItemRecord[]>();
  if (quoteIds.length === 0) return map;
  const res = await tx.query<any>(
    `SELECT * FROM subscription_quote_line_items
      WHERE quote_id = ANY($1::BIGINT[])
      ORDER BY sort_order ASC, id ASC`,
    [quoteIds]
  );
  for (const row of res.rows) {
    const qId = Number(row.quote_id);
    const list = map.get(qId) ?? [];
    list.push(mapLineItemRow(row));
    map.set(qId, list);
  }
  return map;
}

async function resolvePlanRow(
  tx: Queryable,
  params: { planId?: number | null; planSlug?: string | null }
): Promise<{ id: number; slug: string; display_name: string; currency: string; is_quote_only: boolean; max_users: number | null; allowances: Record<string, unknown> } | null> {
  if (params.planId) {
    const r = await tx.query<any>(
      `SELECT id, slug, display_name, currency, is_quote_only, max_users, allowances
         FROM subscription_plans WHERE id = $1 LIMIT 1`,
      [params.planId]
    );
    return r.rows[0] ?? null;
  }
  if (params.planSlug) {
    const slug = String(params.planSlug).trim().toLowerCase();
    const r = await tx.query<any>(
      `SELECT id, slug, display_name, currency, is_quote_only, max_users, allowances
         FROM subscription_plans WHERE LOWER(slug) = $1 LIMIT 1`,
      [slug]
    );
    return r.rows[0] ?? null;
  }
  return null;
}

// ─── Tenant Quote Request Operations ─────────────────────────────────────────

export async function createQuoteRequest(
  tx: Queryable,
  params: {
    companyId: number;
    planId?: number | null;
    planSlug?: string | null;
    requestedSeats?: number | null;
    requestedPeriodMonths?: number | null;
    requestedBillingCycle?: QuoteBillingCycle | null;
    requestedAddons?: QuoteAddonSpec[];
    requirements: string;
    contactName?: string | null;
    contactEmail?: string | null;
    idempotencyKey?: string | null;
    actor: ActorInfo;
    now?: Date;
  }
): Promise<QuoteRequestRecord> {
  const now = params.now ?? new Date();
  const requirements = String(params.requirements ?? '').trim();
  if (requirements.length < 5) {
    throw new AccountingError(400, 'Please describe your requirements (at least 5 characters).', 'INVALID_REQUIREMENTS');
  }
  const requestedSeats =
    params.requestedSeats !== undefined && params.requestedSeats !== null && String(params.requestedSeats).trim() !== ''
      ? Number(params.requestedSeats)
      : null;
  if (requestedSeats !== null && (!Number.isInteger(requestedSeats) || requestedSeats <= 0)) {
    throw new AccountingError(400, 'Requested seats must be a positive whole number.', 'INVALID_SEAT_COUNT');
  }
  const requestedPeriodMonths =
    params.requestedPeriodMonths !== undefined &&
    params.requestedPeriodMonths !== null &&
    String(params.requestedPeriodMonths).trim() !== ''
      ? Number(params.requestedPeriodMonths)
      : null;
  if (
    requestedPeriodMonths !== null &&
    (!Number.isInteger(requestedPeriodMonths) || requestedPeriodMonths < 1 || requestedPeriodMonths > 120)
  ) {
    throw new AccountingError(400, 'Requested period must be between 1 and 120 months.', 'INVALID_PERIOD_MONTHS');
  }
  const requestedBillingCycle: QuoteBillingCycle =
    params.requestedBillingCycle === 'monthly' || params.requestedBillingCycle === 'annual'
      ? params.requestedBillingCycle
      : 'custom';
  const requestedAddons = parseAddonsJson(params.requestedAddons ?? []);
  const contactName = params.contactName ? String(params.contactName).trim().slice(0, 160) : null;
  const contactEmail = params.contactEmail ? String(params.contactEmail).trim().slice(0, 255) : null;
  const idemKey = normalizeIdempotencyKey(params.idempotencyKey);
  const reqHash = hashRequest({
    companyId: params.companyId,
    planId: params.planId ?? null,
    planSlug: params.planSlug ?? null,
    requestedSeats,
    requestedPeriodMonths,
    requestedBillingCycle,
    requestedAddons,
    requirements,
  });

  if (idemKey) {
    await tx.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`quote_req:${params.companyId}:${idemKey}`]);
    const existing = await tx.query<any>(
      `SELECT r.*, sp.display_name AS plan_display_name, u.display_name AS requested_by_name
         FROM subscription_quote_requests r
         LEFT JOIN subscription_plans sp ON sp.id = r.plan_id
         LEFT JOIN users u ON u.id = r.requested_by
        WHERE r.company_id = $1 AND r.idempotency_key = $2
        LIMIT 1`,
      [params.companyId, idemKey]
    );
    if (existing.rows.length > 0) {
      if (existing.rows[0].idempotency_request_hash && existing.rows[0].idempotency_request_hash !== reqHash) {
        throw new AccountingError(
          409,
          'This Idempotency-Key was already used for a different quote request.',
          'IDEMPOTENCY_KEY_CONFLICT'
        );
      }
      return mapQuoteRequestRow(existing.rows[0]);
    }
  }

  let planId: number | null = null;
  let planSlug: string | null = params.planSlug ? String(params.planSlug).trim().toLowerCase() : null;
  if (params.planId || planSlug) {
    const plan = await resolvePlanRow(tx, { planId: params.planId, planSlug });
    if (!plan) {
      throw new AccountingError(404, 'Requested subscription plan not found.', 'PLAN_NOT_FOUND');
    }
    planId = Number(plan.id);
    planSlug = String(plan.slug);
  }

  const requestNumber = generateDocNumber('QREQ', now);
  const inserted = await tx.query<any>(
    `INSERT INTO subscription_quote_requests (
       company_id, request_number, plan_id, plan_slug, requested_by,
       requested_seats, requested_period_months, requested_billing_cycle,
       requested_addons, requirements, contact_name, contact_email,
       status, idempotency_key, idempotency_request_hash
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11,$12,'open',$13,$14)
     RETURNING *`,
    [
      params.companyId,
      requestNumber,
      planId,
      planSlug,
      params.actor.userId,
      requestedSeats,
      requestedPeriodMonths,
      requestedBillingCycle,
      JSON.stringify(requestedAddons),
      requirements,
      contactName,
      contactEmail,
      idemKey,
      idemKey ? reqHash : null,
    ]
  );
  const row = inserted.rows[0];

  await writeSubscriptionAuditEvent(tx, {
    companyId: params.companyId,
    actorUserId: params.actor.userId,
    actorUsername: params.actor.username,
    actorScope: params.actor.scope,
    eventType: 'QUOTE_REQUEST_SUBMITTED',
    entityType: 'subscription_quote_requests',
    entityId: Number(row.id),
    newState: {
      requestNumber,
      planSlug,
      requestedSeats,
      requestedPeriodMonths,
      requestedBillingCycle,
    },
  });

  await enqueueSubscriptionNotification(tx, {
    companyId: params.companyId,
    eventType: 'quote_request_submitted',
    eventIdempotencyKey: `quote_request_submitted:${row.id}`,
    entityType: 'subscription_quote_requests',
    entityId: Number(row.id),
    data: {
      requestNumber,
      planName: planSlug || 'Custom Plan',
      seatCount: requestedSeats,
      requirementsSummary: requirements.slice(0, 140),
    },
    now,
  });

  return mapQuoteRequestRow(row);
}

export async function listTenantQuoteRequests(
  tx: Queryable,
  companyId: number
): Promise<QuoteRequestRecord[]> {
  const res = await tx.query<any>(
    `SELECT r.*, sp.display_name AS plan_display_name, u.display_name AS requested_by_name
       FROM subscription_quote_requests r
       LEFT JOIN subscription_plans sp ON sp.id = r.plan_id
       LEFT JOIN users u ON u.id = r.requested_by
      WHERE r.company_id = $1
      ORDER BY r.created_at DESC, r.id DESC`,
    [companyId]
  );
  return res.rows.map(mapQuoteRequestRow);
}

export async function cancelQuoteRequest(
  tx: Queryable,
  params: { companyId: number; requestId: number; reason?: string | null; actor: ActorInfo }
): Promise<QuoteRequestRecord> {
  const res = await tx.query<any>(
    `SELECT * FROM subscription_quote_requests WHERE id = $1 AND company_id = $2 FOR UPDATE`,
    [params.requestId, params.companyId]
  );
  if (res.rows.length === 0) {
    throw new AccountingError(404, 'Quote request not found.', 'QUOTE_REQUEST_NOT_FOUND');
  }
  const cur = res.rows[0];
  if (cur.status !== 'open') {
    throw new AccountingError(409, `Only open quote requests can be cancelled (current status: ${cur.status}).`, 'QUOTE_REQUEST_NOT_OPEN');
  }
  const upd = await tx.query<any>(
    `UPDATE subscription_quote_requests
        SET status = 'cancelled', closed_reason = $3
      WHERE id = $1 AND company_id = $2
      RETURNING *`,
    [params.requestId, params.companyId, params.reason ? String(params.reason).trim().slice(0, 500) : 'Cancelled by tenant']
  );
  await writeSubscriptionAuditEvent(tx, {
    companyId: params.companyId,
    actorUserId: params.actor.userId,
    actorUsername: params.actor.username,
    actorScope: params.actor.scope,
    eventType: 'QUOTE_REQUEST_CANCELLED',
    entityType: 'subscription_quote_requests',
    entityId: params.requestId,
    previousState: { status: cur.status },
    newState: { status: 'cancelled' },
    reason: params.reason ?? null,
  });
  return mapQuoteRequestRow(upd.rows[0]);
}

// ─── Tenant Quote Read, Accept & Decline ─────────────────────────────────────

export async function listTenantQuotes(
  tx: Queryable,
  companyId: number,
  now: Date = new Date()
): Promise<TenantQuoteRecord[]> {
  // Tenants never see internal-only drafts, pending_approval, or un-sent approved quotes.
  const res = await tx.query<any>(
    `SELECT q.*,
            sp.display_name AS plan_display_name,
            si.invoice_number AS converted_invoice_number,
            si.status AS converted_invoice_status
       FROM subscription_quotes q
       JOIN subscription_plans sp ON sp.id = q.plan_id
       LEFT JOIN subscription_invoices si ON si.id = q.converted_invoice_id
      WHERE q.company_id = $1
        AND q.status IN ('sent', 'accepted', 'declined', 'expired', 'superseded', 'cancelled')
        AND q.sent_at IS NOT NULL
      ORDER BY q.created_at DESC, q.id DESC`,
    [companyId]
  );
  const ids = res.rows.map((r: any) => Number(r.id));
  const linesMap = await loadLineItemsByQuoteIds(tx, ids);
  return res.rows.map((r: any) => mapTenantQuoteRow(r, linesMap.get(Number(r.id)) ?? [], now));
}

export async function getTenantQuoteDetail(
  tx: Queryable,
  companyId: number,
  quoteId: number,
  now: Date = new Date()
): Promise<{ quote: TenantQuoteRecord; revisions: TenantQuoteRecord[] }> {
  const res = await tx.query<any>(
    `SELECT q.*,
            sp.display_name AS plan_display_name,
            si.invoice_number AS converted_invoice_number,
            si.status AS converted_invoice_status
       FROM subscription_quotes q
       JOIN subscription_plans sp ON sp.id = q.plan_id
       LEFT JOIN subscription_invoices si ON si.id = q.converted_invoice_id
      WHERE q.id = $1 AND q.company_id = $2
        AND q.status IN ('sent', 'accepted', 'declined', 'expired', 'superseded', 'cancelled')
        AND q.sent_at IS NOT NULL
      LIMIT 1`,
    [quoteId, companyId]
  );
  if (res.rows.length === 0) {
    throw new AccountingError(404, 'Quote not found.', 'QUOTE_NOT_FOUND');
  }
  const groupId = String(res.rows[0].quote_group_id);
  const revRes = await tx.query<any>(
    `SELECT q.*,
            sp.display_name AS plan_display_name,
            si.invoice_number AS converted_invoice_number,
            si.status AS converted_invoice_status
       FROM subscription_quotes q
       JOIN subscription_plans sp ON sp.id = q.plan_id
       LEFT JOIN subscription_invoices si ON si.id = q.converted_invoice_id
      WHERE q.quote_group_id = $1 AND q.company_id = $2
        AND q.status IN ('sent', 'accepted', 'declined', 'expired', 'superseded', 'cancelled')
        AND q.sent_at IS NOT NULL
      ORDER BY q.revision_number DESC`,
    [groupId, companyId]
  );
  const linesMap = await loadLineItemsByQuoteIds(
    tx,
    revRes.rows.map((r: any) => Number(r.id))
  );
  const revisions = revRes.rows.map((r: any) => mapTenantQuoteRow(r, linesMap.get(Number(r.id)) ?? [], now));
  const quote = revisions.find((r) => r.id === quoteId) ?? mapTenantQuoteRow(res.rows[0], linesMap.get(quoteId) ?? [], now);
  return { quote, revisions };
}

export async function acceptTenantQuote(
  tx: Queryable,
  params: {
    companyId: number;
    quoteId: number;
    idempotencyKey?: string | null;
    actor: ActorInfo;
    now?: Date;
  }
): Promise<{ quote: TenantQuoteRecord; invoice: any; replayed: boolean }> {
  const now = params.now ?? new Date();
  const idemKey = normalizeIdempotencyKey(params.idempotencyKey);

  // Lock #0: advisory lock keyed to quote so concurrent accepts serialize cleanly.
  await tx.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`quote_accept:${params.quoteId}`]);

  // Lock #2: quote row FOR UPDATE.
  const qRes = await tx.query<any>(
    `SELECT q.*, sp.display_name AS plan_display_name
       FROM subscription_quotes q
       JOIN subscription_plans sp ON sp.id = q.plan_id
      WHERE q.id = $1 AND q.company_id = $2
      FOR UPDATE OF q`,
    [params.quoteId, params.companyId]
  );
  if (qRes.rows.length === 0 || !qRes.rows[0].sent_at) {
    throw new AccountingError(404, 'Quote not found.', 'QUOTE_NOT_FOUND');
  }
  const qRow = qRes.rows[0];
  const reqHash = hashRequest({ companyId: params.companyId, quoteId: params.quoteId, action: 'accept' });

  // Already accepted? Return the exact same single invoice idempotently.
  if (qRow.status === 'accepted' && qRow.converted_invoice_id) {
    if (idemKey && qRow.idempotency_key && qRow.idempotency_key !== idemKey) {
      throw new AccountingError(
        409,
        'This quote has already been accepted and converted to an invoice.',
        'QUOTE_ALREADY_ACCEPTED'
      );
    }
    const invRes = await tx.query<any>(
      `SELECT * FROM subscription_invoices WHERE id = $1 AND company_id = $2 LIMIT 1`,
      [Number(qRow.converted_invoice_id), params.companyId]
    );
    const linesMap = await loadLineItemsByQuoteIds(tx, [params.quoteId]);
    return {
      quote: mapTenantQuoteRow(
        {
          ...qRow,
          converted_invoice_number: invRes.rows[0]?.invoice_number ?? null,
          converted_invoice_status: invRes.rows[0]?.status ?? null,
        },
        linesMap.get(params.quoteId) ?? [],
        now
      ),
      invoice: invRes.rows[0],
      replayed: true,
    };
  }

  if (qRow.status !== 'sent') {
    throw new AccountingError(
      409,
      `This quote cannot be accepted in its current status (${qRow.status}).`,
      'QUOTE_NOT_ACCEPTABLE'
    );
  }
  if (!qRow.is_latest_revision) {
    throw new AccountingError(
      409,
      'This quote revision has been superseded by a newer revision. Please review the latest quote.',
      'QUOTE_SUPERSEDED'
    );
  }
  if (isQuotePastValidity(qRow.valid_until, now)) {
    await tx.query(
      `UPDATE subscription_quotes SET status = 'expired' WHERE id = $1 AND status = 'sent'`,
      [params.quoteId]
    );
    await enqueueSubscriptionNotification(tx, {
      companyId: params.companyId,
      eventType: 'quote_expired',
      eventIdempotencyKey: `quote_expired:${params.quoteId}`,
      entityType: 'subscription_quotes',
      entityId: params.quoteId,
      data: {
        quoteNumber: String(qRow.quote_number),
        validUntil: toIsoOrNull(qRow.valid_until),
      },
      now,
    });
    throw new AccountingError(409, 'This quote has expired and can no longer be accepted.', 'QUOTE_EXPIRED');
  }

  // Ensure no other revision in the same quote group has already been accepted.
  const dupGroup = await tx.query<any>(
    `SELECT id, quote_number FROM subscription_quotes
      WHERE quote_group_id = $1 AND status = 'accepted' AND id <> $2 LIMIT 1`,
    [qRow.quote_group_id, params.quoteId]
  );
  if (dupGroup.rows.length > 0) {
    throw new AccountingError(
      409,
      `Another revision (${dupGroup.rows[0].quote_number}) of this quote has already been accepted.`,
      'QUOTE_GROUP_ALREADY_ACCEPTED'
    );
  }

  // Lock #3 (after quote lookup/advisory lock): ensure tenant has a subscription record.
  let subRes = await tx.query<any>(
    `SELECT * FROM subscriptions WHERE company_id = $1 FOR UPDATE`,
    [params.companyId]
  );
  if (subRes.rows.length === 0) {
    subRes = await tx.query<any>(
      `INSERT INTO subscriptions (
         company_id, plan_id, owner_user_id, status, billing_cycle,
         started_at, last_activation_source
       ) VALUES ($1, $2, $3, 'pending_payment', $4, $5, 'manual_payment')
       RETURNING *`,
      [
        params.companyId,
        Number(qRow.plan_id),
        params.actor.userId,
        String(qRow.billing_cycle),
        now.toISOString(),
      ]
    );
  }
  const sub = subRes.rows[0];

  const addons = parseAddonsJson(qRow.addons_json);
  const invoiceType: 'new' | 'renewal' = qRow.renewal_of_quote_id ? 'renewal' : 'new';
  const invoiceMetadata: Record<string, unknown> = {
    quoteId: Number(qRow.id),
    quoteNumber: String(qRow.quote_number),
    quoteVersion: Number(qRow.revision_number),
    quoteGroupId: String(qRow.quote_group_id),
    customTerms: String(qRow.terms_and_conditions || ''),
    periodMonths: Number(qRow.period_months),
    periodStart: toIsoOrNull(qRow.period_start),
    periodEnd: toIsoOrNull(qRow.period_end),
    includedSeats: Number(qRow.included_seats ?? 0),
    extraSeats: Number(qRow.extra_seats ?? 0),
    addons,
    renewalOfQuoteId: qRow.renewal_of_quote_id ? Number(qRow.renewal_of_quote_id) : null,
  };

  const invoice = await createSubscriptionInvoice(tx, {
    companyId: params.companyId,
    subscriptionId: Number(sub.id),
    invoiceType,
    planId: Number(qRow.plan_id),
    billingCycle: String(qRow.billing_cycle) as BillingCycle,
    subtotal: String(qRow.subtotal),
    prorationCredit: String(qRow.discount_amount),
    notes: `Generated from accepted custom quote ${qRow.quote_number} (Rev ${qRow.revision_number}).`,
    metadata: invoiceMetadata,
    createdBy: params.actor.userId,
    actorScope: params.actor.scope,
    priceSource: 'custom_quote',
    now,
    renewalPeriodStart: toIsoOrNull(qRow.period_start),
    renewalPeriodEnd: toIsoOrNull(qRow.period_end),
  });

  const upd = await tx.query<any>(
    `UPDATE subscription_quotes
        SET status = 'accepted',
            accepted_by = $2,
            accepted_at = $3,
            converted_invoice_id = $4,
            idempotency_key = COALESCE(idempotency_key, $5),
            idempotency_request_hash = COALESCE(idempotency_request_hash, $6)
      WHERE id = $1 AND status = 'sent'
      RETURNING *`,
    [params.quoteId, params.actor.userId, now.toISOString(), Number(invoice.id), idemKey, idemKey ? reqHash : null]
  );
  if (upd.rowCount !== 1) {
    throw new AccountingError(409, 'Quote state changed concurrently; acceptance rolled back.', 'QUOTE_STATE_CONFLICT');
  }

  if (qRow.request_id) {
    await tx.query(
      `UPDATE subscription_quote_requests
          SET status = 'closed', closed_reason = $2
        WHERE id = $1 AND company_id = $3 AND status IN ('open', 'quoted')`,
      [Number(qRow.request_id), `Quote ${qRow.quote_number} accepted (Invoice ${invoice.invoice_number}).`, params.companyId]
    );
  }

  await writeSubscriptionAuditEvent(tx, {
    companyId: params.companyId,
    actorUserId: params.actor.userId,
    actorUsername: params.actor.username,
    actorScope: params.actor.scope,
    eventType: 'QUOTE_ACCEPTED',
    entityType: 'subscription_quotes',
    entityId: params.quoteId,
    previousState: { status: 'sent' },
    newState: {
      status: 'accepted',
      quoteNumber: String(qRow.quote_number),
      revisionNumber: Number(qRow.revision_number),
      invoiceId: Number(invoice.id),
      invoiceNumber: String(invoice.invoice_number),
      totalAmount: String(qRow.total_amount),
    },
  });

  await enqueueSubscriptionNotification(tx, {
    companyId: params.companyId,
    subscriptionId: Number(sub.id),
    invoiceId: Number(invoice.id),
    eventType: 'quote_accepted',
    eventIdempotencyKey: `quote_accepted:${params.quoteId}`,
    entityType: 'subscription_quotes',
    entityId: params.quoteId,
    data: {
      quoteNumber: String(qRow.quote_number),
      quoteRevision: Number(qRow.revision_number),
      quoteTotal: String(qRow.total_amount),
      invoiceNumber: String(invoice.invoice_number),
      currency: String(qRow.currency || 'MWK'),
    },
    now,
  });

  const linesMap = await loadLineItemsByQuoteIds(tx, [params.quoteId]);
  return {
    quote: mapTenantQuoteRow(
      {
        ...upd.rows[0],
        plan_display_name: qRow.plan_display_name,
        converted_invoice_number: invoice.invoice_number,
        converted_invoice_status: invoice.status,
      },
      linesMap.get(params.quoteId) ?? [],
      now
    ),
    invoice,
    replayed: false,
  };
}

export async function declineTenantQuote(
  tx: Queryable,
  params: {
    companyId: number;
    quoteId: number;
    reason?: string | null;
    actor: ActorInfo;
    now?: Date;
  }
): Promise<TenantQuoteRecord> {
  const now = params.now ?? new Date();
  const qRes = await tx.query<any>(
    `SELECT q.*, sp.display_name AS plan_display_name
       FROM subscription_quotes q
       JOIN subscription_plans sp ON sp.id = q.plan_id
      WHERE q.id = $1 AND q.company_id = $2
      FOR UPDATE OF q`,
    [params.quoteId, params.companyId]
  );
  if (qRes.rows.length === 0 || !qRes.rows[0].sent_at) {
    throw new AccountingError(404, 'Quote not found.', 'QUOTE_NOT_FOUND');
  }
  const qRow = qRes.rows[0];
  if (!canTransitionQuoteStatus(qRow.status as QuoteStatus, 'declined')) {
    throw new AccountingError(
      409,
      `Quote cannot be declined in its current status (${qRow.status}).`,
      'QUOTE_NOT_DECLINABLE'
    );
  }
  const reason = params.reason ? String(params.reason).trim().slice(0, 1000) : null;
  const upd = await tx.query<any>(
    `UPDATE subscription_quotes
        SET status = 'declined',
            declined_by = $2,
            declined_at = $3,
            decline_reason = $4
      WHERE id = $1 AND status = 'sent'
      RETURNING *`,
    [params.quoteId, params.actor.userId, now.toISOString(), reason]
  );

  await writeSubscriptionAuditEvent(tx, {
    companyId: params.companyId,
    actorUserId: params.actor.userId,
    actorUsername: params.actor.username,
    actorScope: params.actor.scope,
    eventType: 'QUOTE_DECLINED',
    entityType: 'subscription_quotes',
    entityId: params.quoteId,
    previousState: { status: 'sent' },
    newState: { status: 'declined', quoteNumber: String(qRow.quote_number) },
    reason,
  });

  await enqueueSubscriptionNotification(tx, {
    companyId: params.companyId,
    eventType: 'quote_declined',
    eventIdempotencyKey: `quote_declined:${params.quoteId}`,
    entityType: 'subscription_quotes',
    entityId: params.quoteId,
    data: {
      quoteNumber: String(qRow.quote_number),
      declineReason: reason,
    },
    now,
  });

  const linesMap = await loadLineItemsByQuoteIds(tx, [params.quoteId]);
  return mapTenantQuoteRow(
    { ...upd.rows[0], plan_display_name: qRow.plan_display_name },
    linesMap.get(params.quoteId) ?? [],
    now
  );
}

// ─── Platform Admin Operations ───────────────────────────────────────────────

export async function listPlatformQuoteRequests(
  tx: Queryable,
  filter?: { status?: string | null; companyId?: number | null }
): Promise<QuoteRequestRecord[]> {
  const conds: string[] = [];
  const args: unknown[] = [];
  if (filter?.status) {
    args.push(String(filter.status));
    conds.push(`r.status = $${args.length}`);
  }
  if (filter?.companyId) {
    args.push(Number(filter.companyId));
    conds.push(`r.company_id = $${args.length}`);
  }
  const where = conds.length > 0 ? `WHERE ${conds.join(' AND ')}` : '';
  const res = await tx.query<any>(
    `SELECT r.*,
            c.name AS company_name,
            sp.display_name AS plan_display_name,
            u.display_name AS requested_by_name
       FROM subscription_quote_requests r
       JOIN companies c ON c.id = r.company_id
       LEFT JOIN subscription_plans sp ON sp.id = r.plan_id
       LEFT JOIN users u ON u.id = r.requested_by
       ${where}
      ORDER BY CASE r.status WHEN 'open' THEN 0 ELSE 1 END ASC, r.created_at DESC, r.id DESC`,
    args
  );
  return res.rows.map(mapQuoteRequestRow);
}

export async function listPlatformQuotes(
  tx: Queryable,
  filter?: { status?: string | null; companyId?: number | null; latestOnly?: boolean },
  now: Date = new Date()
): Promise<PlatformQuoteRecord[]> {
  const conds: string[] = [];
  const args: unknown[] = [];
  if (filter?.status) {
    args.push(String(filter.status));
    conds.push(`q.status = $${args.length}`);
  }
  if (filter?.companyId) {
    args.push(Number(filter.companyId));
    conds.push(`q.company_id = $${args.length}`);
  }
  if (filter?.latestOnly) {
    conds.push(`q.is_latest_revision = TRUE`);
  }
  const where = conds.length > 0 ? `WHERE ${conds.join(' AND ')}` : '';
  const res = await tx.query<any>(
    `SELECT q.*,
            c.name AS company_name,
            sp.display_name AS plan_display_name,
            si.invoice_number AS converted_invoice_number,
            si.status AS converted_invoice_status,
            uc.display_name AS created_by_name,
            ua.display_name AS approved_by_name
       FROM subscription_quotes q
       JOIN companies c ON c.id = q.company_id
       JOIN subscription_plans sp ON sp.id = q.plan_id
       LEFT JOIN subscription_invoices si ON si.id = q.converted_invoice_id
       LEFT JOIN users uc ON uc.id = q.created_by
       LEFT JOIN users ua ON ua.id = q.approved_by
       ${where}
      ORDER BY q.updated_at DESC, q.id DESC`,
    args
  );
  const linesMap = await loadLineItemsByQuoteIds(
    tx,
    res.rows.map((r: any) => Number(r.id))
  );
  return res.rows.map((r: any) => mapPlatformQuoteRow(r, linesMap.get(Number(r.id)) ?? [], now));
}

export async function getPlatformQuoteDetail(
  tx: Queryable,
  quoteId: number,
  now: Date = new Date()
): Promise<{ quote: PlatformQuoteRecord; revisions: PlatformQuoteRecord[] }> {
  const res = await tx.query<any>(
    `SELECT q.*,
            c.name AS company_name,
            sp.display_name AS plan_display_name,
            si.invoice_number AS converted_invoice_number,
            si.status AS converted_invoice_status,
            uc.display_name AS created_by_name,
            ua.display_name AS approved_by_name
       FROM subscription_quotes q
       JOIN companies c ON c.id = q.company_id
       JOIN subscription_plans sp ON sp.id = q.plan_id
       LEFT JOIN subscription_invoices si ON si.id = q.converted_invoice_id
       LEFT JOIN users uc ON uc.id = q.created_by
       LEFT JOIN users ua ON ua.id = q.approved_by
      WHERE q.id = $1
      LIMIT 1`,
    [quoteId]
  );
  if (res.rows.length === 0) {
    throw new AccountingError(404, 'Quote not found.', 'QUOTE_NOT_FOUND');
  }
  const groupId = String(res.rows[0].quote_group_id);
  const revRes = await tx.query<any>(
    `SELECT q.*,
            c.name AS company_name,
            sp.display_name AS plan_display_name,
            si.invoice_number AS converted_invoice_number,
            si.status AS converted_invoice_status,
            uc.display_name AS created_by_name,
            ua.display_name AS approved_by_name
       FROM subscription_quotes q
       JOIN companies c ON c.id = q.company_id
       JOIN subscription_plans sp ON sp.id = q.plan_id
       LEFT JOIN subscription_invoices si ON si.id = q.converted_invoice_id
       LEFT JOIN users uc ON uc.id = q.created_by
       LEFT JOIN users ua ON ua.id = q.approved_by
      WHERE q.quote_group_id = $1
      ORDER BY q.revision_number DESC`,
    [groupId]
  );
  const linesMap = await loadLineItemsByQuoteIds(
    tx,
    revRes.rows.map((r: any) => Number(r.id))
  );
  const revisions = revRes.rows.map((r: any) => mapPlatformQuoteRow(r, linesMap.get(Number(r.id)) ?? [], now));
  const quote = revisions.find((r) => r.id === quoteId) ?? mapPlatformQuoteRow(res.rows[0], linesMap.get(quoteId) ?? [], now);
  return { quote, revisions };
}

export async function createPlatformQuoteDraft(
  tx: Queryable,
  params: {
    companyId: number;
    requestId?: number | null;
    renewalOfQuoteId?: number | null;
    planId?: number | null;
    planSlug?: string | null;
    billingCycle: QuoteBillingCycle;
    periodMonths: number;
    periodStart?: string | null;
    periodEnd?: string | null;
    includedSeats?: number;
    extraSeats?: number;
    addons?: QuoteAddonSpec[];
    discountAmount?: string | number | null;
    validUntil: string;
    termsAndConditions: string;
    internalNotes?: string | null;
    lineItems: QuoteLineItemInput[];
    actor: ActorInfo;
    now?: Date;
  }
): Promise<PlatformQuoteRecord> {
  const now = params.now ?? new Date();
  const plan = await resolvePlanRow(tx, { planId: params.planId, planSlug: params.planSlug });
  if (!plan) {
    throw new AccountingError(404, 'Subscription plan not found.', 'PLAN_NOT_FOUND');
  }
  const period = validateQuotePeriod({
    periodMonths: params.periodMonths,
    periodStart: params.periodStart,
    periodEnd: params.periodEnd,
  });
  const validDate = new Date(params.validUntil);
  if (!Number.isFinite(validDate.getTime()) || validDate.getTime() <= now.getTime()) {
    throw new AccountingError(400, 'Quote validity date must be a future date.', 'INVALID_VALID_UNTIL');
  }
  let totals;
  try {
    totals = computeQuoteTotals(params.lineItems, params.discountAmount);
  } catch (err: any) {
    throw new AccountingError(400, err?.message || 'Invalid quote line items.', 'INVALID_QUOTE_LINES');
  }
  const includedSeats = Math.max(0, Number(params.includedSeats ?? plan.max_users ?? 0) || 0);
  const extraSeats = Math.max(0, Number(params.extraSeats ?? 0) || 0);
  const addons = parseAddonsJson(params.addons ?? []);
  const billingCycle: QuoteBillingCycle =
    params.billingCycle === 'monthly' || params.billingCycle === 'annual' ? params.billingCycle : 'custom';

  if (params.requestId) {
    const reqCheck = await tx.query<any>(
      `SELECT id, status FROM subscription_quote_requests WHERE id = $1 AND company_id = $2 FOR UPDATE`,
      [params.requestId, params.companyId]
    );
    if (reqCheck.rows.length === 0) {
      throw new AccountingError(404, 'Quote request not found for this company.', 'QUOTE_REQUEST_NOT_FOUND');
    }
    if (reqCheck.rows[0].status === 'open') {
      await tx.query(`UPDATE subscription_quote_requests SET status = 'quoted' WHERE id = $1`, [params.requestId]);
    }
  }

  const groupId = crypto.randomUUID();
  const quoteNumber = generateDocNumber('QUO', now);
  const ins = await tx.query<any>(
    `INSERT INTO subscription_quotes (
       company_id, request_id, quote_group_id, quote_number, revision_number,
       is_latest_revision, renewal_of_quote_id, plan_id, plan_slug,
       billing_cycle, period_months, period_start, period_end,
       included_seats, extra_seats, addons_json, currency,
       subtotal, discount_amount, total_amount, valid_until,
       terms_and_conditions, internal_notes, status, created_by
     ) VALUES (
       $1,$2,$3,$4,1,
       TRUE,$5,$6,$7,
       $8,$9,$10,$11,
       $12,$13,$14::jsonb,$15,
       $16::numeric(14,2),$17::numeric(14,2),$18::numeric(14,2),$19,
       $20,$21,'draft',$22
     ) RETURNING *`,
    [
      params.companyId,
      params.requestId ?? null,
      groupId,
      quoteNumber,
      params.renewalOfQuoteId ?? null,
      Number(plan.id),
      String(plan.slug),
      billingCycle,
      period.periodMonths,
      period.periodStart,
      period.periodEnd,
      includedSeats,
      extraSeats,
      JSON.stringify(addons),
      String(plan.currency || 'MWK'),
      totals.subtotal,
      totals.discountAmount,
      totals.totalAmount,
      validDate.toISOString(),
      String(params.termsAndConditions ?? '').trim(),
      params.internalNotes ? String(params.internalNotes).trim() : null,
      params.actor.userId,
    ]
  );
  const qRow = ins.rows[0];
  for (const line of totals.lineItems) {
    await tx.query(
      `INSERT INTO subscription_quote_line_items (
         company_id, quote_id, sort_order, item_type, item_key,
         description, quantity, unit_price, line_total, metadata
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::numeric(14,2),$9::numeric(14,2),$10::jsonb)`,
      [
        params.companyId,
        Number(qRow.id),
        line.sortOrder,
        line.itemType,
        line.itemKey,
        line.description,
        line.quantity,
        line.unitPrice,
        line.lineTotal,
        JSON.stringify(line.metadata),
      ]
    );
  }

  await writeSubscriptionAuditEvent(tx, {
    companyId: params.companyId,
    actorUserId: params.actor.userId,
    actorUsername: params.actor.username,
    actorScope: params.actor.scope,
    eventType: 'QUOTE_DRAFT_CREATED',
    entityType: 'subscription_quotes',
    entityId: Number(qRow.id),
    newState: {
      quoteNumber,
      revisionNumber: 1,
      planSlug: String(plan.slug),
      billingCycle,
      periodMonths: period.periodMonths,
      totalAmount: totals.totalAmount,
      requestId: params.requestId ?? null,
      renewalOfQuoteId: params.renewalOfQuoteId ?? null,
    },
  });

  const detail = await getPlatformQuoteDetail(tx, Number(qRow.id), now);
  return detail.quote;
}

export async function updatePlatformQuoteDraft(
  tx: Queryable,
  params: {
    quoteId: number;
    planId?: number | null;
    planSlug?: string | null;
    billingCycle?: QuoteBillingCycle;
    periodMonths?: number;
    periodStart?: string | null;
    periodEnd?: string | null;
    includedSeats?: number;
    extraSeats?: number;
    addons?: QuoteAddonSpec[];
    discountAmount?: string | number | null;
    validUntil?: string;
    termsAndConditions?: string;
    internalNotes?: string | null;
    lineItems?: QuoteLineItemInput[];
    actor: ActorInfo;
    now?: Date;
  }
): Promise<PlatformQuoteRecord> {
  const now = params.now ?? new Date();
  const curRes = await tx.query<any>(`SELECT * FROM subscription_quotes WHERE id = $1 FOR UPDATE`, [params.quoteId]);
  if (curRes.rows.length === 0) {
    throw new AccountingError(404, 'Quote not found.', 'QUOTE_NOT_FOUND');
  }
  const cur = curRes.rows[0];
  if (cur.status !== 'draft') {
    throw new AccountingError(
      409,
      'Only draft quotes can be edited directly. Create a new revision to modify a submitted or sent quote.',
      'QUOTE_NOT_DRAFT'
    );
  }
  const plan =
    params.planId || params.planSlug
      ? await resolvePlanRow(tx, { planId: params.planId, planSlug: params.planSlug })
      : await resolvePlanRow(tx, { planId: Number(cur.plan_id) });
  if (!plan) {
    throw new AccountingError(404, 'Subscription plan not found.', 'PLAN_NOT_FOUND');
  }
  const period = validateQuotePeriod({
    periodMonths: params.periodMonths ?? Number(cur.period_months),
    periodStart: params.periodStart !== undefined ? params.periodStart : toIsoOrNull(cur.period_start),
    periodEnd: params.periodEnd !== undefined ? params.periodEnd : toIsoOrNull(cur.period_end),
  });
  const validUntil = params.validUntil ? new Date(params.validUntil) : new Date(cur.valid_until);
  if (!Number.isFinite(validUntil.getTime()) || validUntil.getTime() <= now.getTime()) {
    throw new AccountingError(400, 'Quote validity date must be a future date.', 'INVALID_VALID_UNTIL');
  }
  const billingCycle: QuoteBillingCycle =
    params.billingCycle === 'monthly' || params.billingCycle === 'annual' || params.billingCycle === 'custom'
      ? params.billingCycle
      : (String(cur.billing_cycle) as QuoteBillingCycle);

  let totals;
  if (params.lineItems) {
    try {
      totals = computeQuoteTotals(params.lineItems, params.discountAmount);
    } catch (err: any) {
      throw new AccountingError(400, err?.message || 'Invalid quote line items.', 'INVALID_QUOTE_LINES');
    }
    await tx.query(`DELETE FROM subscription_quote_line_items WHERE quote_id = $1`, [params.quoteId]);
    for (const line of totals.lineItems) {
      await tx.query(
        `INSERT INTO subscription_quote_line_items (
           company_id, quote_id, sort_order, item_type, item_key,
           description, quantity, unit_price, line_total, metadata
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::numeric(14,2),$9::numeric(14,2),$10::jsonb)`,
        [
          Number(cur.company_id),
          params.quoteId,
          line.sortOrder,
          line.itemType,
          line.itemKey,
          line.description,
          line.quantity,
          line.unitPrice,
          line.lineTotal,
          JSON.stringify(line.metadata),
        ]
      );
    }
  }

  await tx.query(
    `UPDATE subscription_quotes
        SET plan_id = $2,
            plan_slug = $3,
            billing_cycle = $4,
            period_months = $5,
            period_start = $6,
            period_end = $7,
            included_seats = $8,
            extra_seats = $9,
            addons_json = $10::jsonb,
            subtotal = $11::numeric(14,2),
            discount_amount = $12::numeric(14,2),
            total_amount = $13::numeric(14,2),
            valid_until = $14,
            terms_and_conditions = $15,
            internal_notes = $16
      WHERE id = $1`,
    [
      params.quoteId,
      Number(plan.id),
      String(plan.slug),
      billingCycle,
      period.periodMonths,
      period.periodStart,
      period.periodEnd,
      params.includedSeats !== undefined ? Math.max(0, Number(params.includedSeats)) : Number(cur.included_seats),
      params.extraSeats !== undefined ? Math.max(0, Number(params.extraSeats)) : Number(cur.extra_seats),
      JSON.stringify(params.addons !== undefined ? parseAddonsJson(params.addons) : parseAddonsJson(cur.addons_json)),
      totals ? totals.subtotal : String(cur.subtotal),
      totals ? totals.discountAmount : String(cur.discount_amount),
      totals ? totals.totalAmount : String(cur.total_amount),
      validUntil.toISOString(),
      params.termsAndConditions !== undefined ? String(params.termsAndConditions).trim() : String(cur.terms_and_conditions),
      params.internalNotes !== undefined
        ? params.internalNotes
          ? String(params.internalNotes).trim()
          : null
        : cur.internal_notes,
    ]
  );

  await writeSubscriptionAuditEvent(tx, {
    companyId: Number(cur.company_id),
    actorUserId: params.actor.userId,
    actorUsername: params.actor.username,
    actorScope: params.actor.scope,
    eventType: 'QUOTE_DRAFT_UPDATED',
    entityType: 'subscription_quotes',
    entityId: params.quoteId,
    newState: { totalAmount: totals ? totals.totalAmount : String(cur.total_amount) },
  });

  return (await getPlatformQuoteDetail(tx, params.quoteId, now)).quote;
}

export async function revisePlatformQuote(
  tx: Queryable,
  params: {
    quoteId: number;
    planId?: number | null;
    planSlug?: string | null;
    billingCycle?: QuoteBillingCycle;
    periodMonths?: number;
    periodStart?: string | null;
    periodEnd?: string | null;
    includedSeats?: number;
    extraSeats?: number;
    addons?: QuoteAddonSpec[];
    discountAmount?: string | number | null;
    validUntil?: string;
    termsAndConditions?: string;
    internalNotes?: string | null;
    lineItems?: QuoteLineItemInput[];
    actor: ActorInfo;
    now?: Date;
  }
): Promise<PlatformQuoteRecord> {
  const now = params.now ?? new Date();
  const prevRes = await tx.query<any>(`SELECT * FROM subscription_quotes WHERE id = $1 FOR UPDATE`, [params.quoteId]);
  if (prevRes.rows.length === 0) {
    throw new AccountingError(404, 'Quote not found.', 'QUOTE_NOT_FOUND');
  }
  const prev = prevRes.rows[0];
  if (prev.status === 'accepted') {
    throw new AccountingError(
      409,
      'Accepted quotes cannot be revised. Create a renewal quote draft instead.',
      'QUOTE_ALREADY_ACCEPTED'
    );
  }

  // Always find the latest revision in the group to ensure sequential revision numbers.
  const latestRes = await tx.query<any>(
    `SELECT * FROM subscription_quotes
      WHERE quote_group_id = $1 AND is_latest_revision = TRUE
      FOR UPDATE`,
    [prev.quote_group_id]
  );
  const latest = latestRes.rows[0] ?? prev;
  const nextRevision = Number(latest.revision_number) + 1;

  const prevLinesRes = await tx.query<any>(
    `SELECT * FROM subscription_quote_line_items WHERE quote_id = $1 ORDER BY sort_order ASC, id ASC`,
    [prev.id]
  );
  const lineInputs: QuoteLineItemInput[] = params.lineItems ?? prevLinesRes.rows.map((l: any) => ({
    itemType: l.item_type,
    itemKey: l.item_key,
    description: l.description,
    quantity: Number(l.quantity),
    unitPrice: String(l.unit_price),
    metadata: l.metadata ?? {},
  }));

  let totals;
  try {
    totals = computeQuoteTotals(lineInputs, params.discountAmount);
  } catch (err: any) {
    throw new AccountingError(400, err?.message || 'Invalid quote line items.', 'INVALID_QUOTE_LINES');
  }

  const plan =
    params.planId || params.planSlug
      ? await resolvePlanRow(tx, { planId: params.planId, planSlug: params.planSlug })
      : await resolvePlanRow(tx, { planId: Number(prev.plan_id) });
  if (!plan) {
    throw new AccountingError(404, 'Subscription plan not found.', 'PLAN_NOT_FOUND');
  }
  const period = validateQuotePeriod({
    periodMonths: params.periodMonths ?? Number(prev.period_months),
    periodStart: params.periodStart !== undefined ? params.periodStart : toIsoOrNull(prev.period_start),
    periodEnd: params.periodEnd !== undefined ? params.periodEnd : toIsoOrNull(prev.period_end),
  });
  const defaultValidUntil = new Date(now.getTime() + 14 * 24 * 60 * 60 * 1000);
  const validDate = params.validUntil ? new Date(params.validUntil) : defaultValidUntil;
  if (!Number.isFinite(validDate.getTime()) || validDate.getTime() <= now.getTime()) {
    throw new AccountingError(400, 'Quote validity date must be a future date.', 'INVALID_VALID_UNTIL');
  }

  // Mark previous latest revision as superseded (if non-terminal) and non-latest.
  const latestIsTerminal = ['declined', 'expired', 'superseded', 'cancelled', 'accepted'].includes(latest.status);
  await tx.query(
    `UPDATE subscription_quotes
        SET is_latest_revision = FALSE,
            status = CASE WHEN $2 THEN status ELSE 'superseded' END
      WHERE id = $1`,
    [Number(latest.id), latestIsTerminal]
  );

  const quoteNumber = generateDocNumber('QUO', now);
  const ins = await tx.query<any>(
    `INSERT INTO subscription_quotes (
       company_id, request_id, quote_group_id, quote_number, revision_number,
       supersedes_quote_id, is_latest_revision, renewal_of_quote_id,
       plan_id, plan_slug, billing_cycle, period_months, period_start, period_end,
       included_seats, extra_seats, addons_json, currency,
       subtotal, discount_amount, total_amount, valid_until,
       terms_and_conditions, internal_notes, status, created_by
     ) VALUES (
       $1,$2,$3,$4,$5,
       $6,TRUE,$7,
       $8,$9,$10,$11,$12,$13,
       $14,$15,$16::jsonb,$17,
       $18::numeric(14,2),$19::numeric(14,2),$20::numeric(14,2),$21,
       $22,$23,'draft',$24
     ) RETURNING *`,
    [
      Number(prev.company_id),
      prev.request_id ? Number(prev.request_id) : null,
      String(prev.quote_group_id),
      quoteNumber,
      nextRevision,
      Number(latest.id),
      prev.renewal_of_quote_id ? Number(prev.renewal_of_quote_id) : null,
      Number(plan.id),
      String(plan.slug),
      params.billingCycle ?? String(prev.billing_cycle),
      period.periodMonths,
      period.periodStart,
      period.periodEnd,
      params.includedSeats !== undefined ? Math.max(0, Number(params.includedSeats)) : Number(prev.included_seats),
      params.extraSeats !== undefined ? Math.max(0, Number(params.extraSeats)) : Number(prev.extra_seats),
      JSON.stringify(params.addons !== undefined ? parseAddonsJson(params.addons) : parseAddonsJson(prev.addons_json)),
      String(plan.currency || prev.currency || 'MWK'),
      totals.subtotal,
      totals.discountAmount,
      totals.totalAmount,
      validDate.toISOString(),
      params.termsAndConditions !== undefined ? String(params.termsAndConditions).trim() : String(prev.terms_and_conditions),
      params.internalNotes !== undefined
        ? params.internalNotes
          ? String(params.internalNotes).trim()
          : null
        : prev.internal_notes,
      params.actor.userId,
    ]
  );
  const newQuoteId = Number(ins.rows[0].id);
  for (const line of totals.lineItems) {
    await tx.query(
      `INSERT INTO subscription_quote_line_items (
         company_id, quote_id, sort_order, item_type, item_key,
         description, quantity, unit_price, line_total, metadata
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::numeric(14,2),$9::numeric(14,2),$10::jsonb)`,
      [
        Number(prev.company_id),
        newQuoteId,
        line.sortOrder,
        line.itemType,
        line.itemKey,
        line.description,
        line.quantity,
        line.unitPrice,
        line.lineTotal,
        JSON.stringify(line.metadata),
      ]
    );
  }

  await writeSubscriptionAuditEvent(tx, {
    companyId: Number(prev.company_id),
    actorUserId: params.actor.userId,
    actorUsername: params.actor.username,
    actorScope: params.actor.scope,
    eventType: 'QUOTE_REVISED',
    entityType: 'subscription_quotes',
    entityId: newQuoteId,
    previousState: { quoteId: Number(latest.id), quoteNumber: String(latest.quote_number), revisionNumber: Number(latest.revision_number) },
    newState: { quoteId: newQuoteId, quoteNumber, revisionNumber: nextRevision, totalAmount: totals.totalAmount },
  });

  return (await getPlatformQuoteDetail(tx, newQuoteId, now)).quote;
}

export async function submitQuoteForApproval(
  tx: Queryable,
  params: { quoteId: number; actor: ActorInfo; now?: Date }
): Promise<PlatformQuoteRecord> {
  const now = params.now ?? new Date();
  const res = await tx.query<any>(`SELECT * FROM subscription_quotes WHERE id = $1 FOR UPDATE`, [params.quoteId]);
  if (res.rows.length === 0) {
    throw new AccountingError(404, 'Quote not found.', 'QUOTE_NOT_FOUND');
  }
  const q = res.rows[0];
  if (!canTransitionQuoteStatus(q.status as QuoteStatus, 'pending_approval')) {
    throw new AccountingError(409, `Only draft quotes can be submitted for approval (current status: ${q.status}).`, 'QUOTE_NOT_DRAFT');
  }
  if (Number(q.total_amount) <= 0) {
    throw new AccountingError(400, 'Quote total must be greater than zero before approval.', 'INVALID_QUOTE_TOTAL');
  }
  if (isQuotePastValidity(q.valid_until, now)) {
    throw new AccountingError(400, 'Quote validity date has already passed. Update it before submitting.', 'INVALID_VALID_UNTIL');
  }
  await tx.query(
    `UPDATE subscription_quotes
        SET status = 'pending_approval',
            submitted_for_approval_by = $2,
            submitted_for_approval_at = $3
      WHERE id = $1`,
    [params.quoteId, params.actor.userId, now.toISOString()]
  );
  await writeSubscriptionAuditEvent(tx, {
    companyId: Number(q.company_id),
    actorUserId: params.actor.userId,
    actorUsername: params.actor.username,
    actorScope: params.actor.scope,
    eventType: 'QUOTE_SUBMITTED_FOR_APPROVAL',
    entityType: 'subscription_quotes',
    entityId: params.quoteId,
    previousState: { status: q.status },
    newState: { status: 'pending_approval', quoteNumber: String(q.quote_number) },
  });
  return (await getPlatformQuoteDetail(tx, params.quoteId, now)).quote;
}

export async function approvePlatformQuote(
  tx: Queryable,
  params: {
    quoteId: number;
    confirmApproval: boolean;
    approvalNotes?: string | null;
    autoSend?: boolean;
    actor: ActorInfo;
    now?: Date;
  }
): Promise<PlatformQuoteRecord> {
  const now = params.now ?? new Date();
  const res = await tx.query<any>(`SELECT * FROM subscription_quotes WHERE id = $1 FOR UPDATE`, [params.quoteId]);
  if (res.rows.length === 0) {
    throw new AccountingError(404, 'Quote not found.', 'QUOTE_NOT_FOUND');
  }
  const q = res.rows[0];
  if (q.status !== 'pending_approval') {
    throw new AccountingError(409, `Quote must be pending_approval before approval (current status: ${q.status}).`, 'QUOTE_NOT_PENDING_APPROVAL');
  }

  // Re-verify active platform superuser membership in DB on every approval (never trust client role).
  const adminRes = await tx.query<{ id: number }>(
    `SELECT pa.id
       FROM platform_admins pa
       JOIN users u ON u.id = pa.user_id
      WHERE pa.user_id = $1
        AND pa.is_active = TRUE
        AND pa.revoked_at IS NULL
        AND u.is_active = TRUE
      LIMIT 1`,
    [params.actor.userId]
  );
  const approvalCheck = validateSuperuserQuoteApproval({
    isPlatformAdmin: adminRes.rows.length > 0,
    confirmApproval: params.confirmApproval === true,
  });
  if (!approvalCheck.allowed) {
    throw new AccountingError(
      approvalCheck.statusCode || 403,
      approvalCheck.message || 'Approval denied.',
      approvalCheck.code || 'APPROVAL_DENIED'
    );
  }

  const approvedRevisionNumber = Number(q.revision_number);
  const approvedAmount = String(q.total_amount);
  const approvedAtIso = now.toISOString();

  await tx.query(
    `UPDATE subscription_quotes
        SET status = 'approved',
            approved_by = $2,
            approved_at = $3,
            approval_confirmed_at = $3,
            approved_revision_number = $4,
            approved_amount = $5::NUMERIC(14,2),
            approval_notes = $6
      WHERE id = $1`,
    [
      params.quoteId,
      params.actor.userId,
      approvedAtIso,
      approvedRevisionNumber,
      approvedAmount,
      params.approvalNotes ? String(params.approvalNotes).trim().slice(0, 1000) : null,
    ]
  );

  await writeSubscriptionAuditEvent(tx, {
    companyId: Number(q.company_id),
    actorUserId: params.actor.userId,
    actorUsername: params.actor.username,
    actorScope: params.actor.scope,
    eventType: 'QUOTE_APPROVED',
    entityType: 'subscription_quotes',
    entityId: params.quoteId,
    previousState: { status: 'pending_approval' },
    newState: {
      status: 'approved',
      quoteNumber: String(q.quote_number),
      approvedBy: params.actor.userId,
      approvedByUsername: params.actor.username,
      approvedAt: approvedAtIso,
      approvalConfirmedAt: approvedAtIso,
      revisionNumber: approvedRevisionNumber,
      approvedAmount,
      currency: String(q.currency || 'MWK'),
    },
    reason: params.approvalNotes ?? 'Explicitly confirmed and approved by platform superuser',
  });

  if (params.autoSend) {
    return sendPlatformQuote(tx, { quoteId: params.quoteId, actor: params.actor, now });
  }
  return (await getPlatformQuoteDetail(tx, params.quoteId, now)).quote;
}

export async function rejectPlatformQuoteApproval(
  tx: Queryable,
  params: { quoteId: number; rejectionReason: string; actor: ActorInfo; now?: Date }
): Promise<PlatformQuoteRecord> {
  const now = params.now ?? new Date();
  const reason = String(params.rejectionReason ?? '').trim();
  if (!reason) {
    throw new AccountingError(400, 'Please provide a rejection reason.', 'REJECTION_REASON_REQUIRED');
  }
  const res = await tx.query<any>(`SELECT * FROM subscription_quotes WHERE id = $1 FOR UPDATE`, [params.quoteId]);
  if (res.rows.length === 0) {
    throw new AccountingError(404, 'Quote not found.', 'QUOTE_NOT_FOUND');
  }
  const q = res.rows[0];
  if (q.status !== 'pending_approval') {
    throw new AccountingError(409, `Only pending_approval quotes can be returned to draft (current status: ${q.status}).`, 'QUOTE_NOT_PENDING_APPROVAL');
  }
  // Return to draft via a fresh revision? Actually our DB immutability trigger forbids editing
  // non-draft quotes! So rejecting approval marks it 'cancelled' with rejection_reason and lets admin revise cleanly.
  await tx.query(
    `UPDATE subscription_quotes
        SET status = 'cancelled',
            rejected_by = $2,
            rejected_at = $3,
            rejection_reason = $4,
            cancelled_by = $2,
            cancelled_at = $3,
            cancellation_reason = $4
      WHERE id = $1`,
    [params.quoteId, params.actor.userId, now.toISOString(), reason.slice(0, 1000)]
  );
  await writeSubscriptionAuditEvent(tx, {
    companyId: Number(q.company_id),
    actorUserId: params.actor.userId,
    actorUsername: params.actor.username,
    actorScope: params.actor.scope,
    eventType: 'QUOTE_APPROVAL_REJECTED',
    entityType: 'subscription_quotes',
    entityId: params.quoteId,
    previousState: { status: 'pending_approval' },
    newState: { status: 'cancelled', quoteNumber: String(q.quote_number) },
    reason,
  });
  return (await getPlatformQuoteDetail(tx, params.quoteId, now)).quote;
}

export async function sendPlatformQuote(
  tx: Queryable,
  params: { quoteId: number; actor: ActorInfo; now?: Date }
): Promise<PlatformQuoteRecord> {
  const now = params.now ?? new Date();
  const res = await tx.query<any>(`SELECT * FROM subscription_quotes WHERE id = $1 FOR UPDATE`, [params.quoteId]);
  if (res.rows.length === 0) {
    throw new AccountingError(404, 'Quote not found.', 'QUOTE_NOT_FOUND');
  }
  const q = res.rows[0];
  if (q.status !== 'approved') {
    throw new AccountingError(
      409,
      'Quote must receive explicit approval confirmation before it can be sent to the tenant.',
      'QUOTE_APPROVAL_REQUIRED'
    );
  }
  if (!q.approved_by) {
    throw new AccountingError(409, 'Missing explicit approval record.', 'QUOTE_APPROVAL_REQUIRED');
  }
  if (isQuotePastValidity(q.valid_until, now)) {
    throw new AccountingError(409, 'Quote validity date has passed; create a new revision with a future date.', 'QUOTE_EXPIRED');
  }
  await tx.query(
    `UPDATE subscription_quotes
        SET status = 'sent', sent_by = $2, sent_at = $3
      WHERE id = $1`,
    [params.quoteId, params.actor.userId, now.toISOString()]
  );

  const eventType = Number(q.revision_number) > 1 ? 'quote_revised' : 'quote_sent';
  await writeSubscriptionAuditEvent(tx, {
    companyId: Number(q.company_id),
    actorUserId: params.actor.userId,
    actorUsername: params.actor.username,
    actorScope: params.actor.scope,
    eventType: 'QUOTE_SENT',
    entityType: 'subscription_quotes',
    entityId: params.quoteId,
    previousState: { status: 'approved' },
    newState: { status: 'sent', quoteNumber: String(q.quote_number), revisionNumber: Number(q.revision_number) },
  });

  await enqueueSubscriptionNotification(tx, {
    companyId: Number(q.company_id),
    eventType,
    eventIdempotencyKey: `${eventType}:${params.quoteId}`,
    entityType: 'subscription_quotes',
    entityId: params.quoteId,
    data: {
      quoteNumber: String(q.quote_number),
      quoteRevision: Number(q.revision_number),
      quoteTotal: String(q.total_amount),
      currency: String(q.currency || 'MWK'),
      validUntil: toIsoOrNull(q.valid_until),
    },
    now,
  });

  return (await getPlatformQuoteDetail(tx, params.quoteId, now)).quote;
}

export async function cancelPlatformQuote(
  tx: Queryable,
  params: { quoteId: number; reason?: string | null; actor: ActorInfo; now?: Date }
): Promise<PlatformQuoteRecord> {
  const now = params.now ?? new Date();
  const res = await tx.query<any>(`SELECT * FROM subscription_quotes WHERE id = $1 FOR UPDATE`, [params.quoteId]);
  if (res.rows.length === 0) {
    throw new AccountingError(404, 'Quote not found.', 'QUOTE_NOT_FOUND');
  }
  const q = res.rows[0];
  if (!canTransitionQuoteStatus(q.status as QuoteStatus, 'cancelled')) {
    throw new AccountingError(409, `Quote cannot be cancelled in its current status (${q.status}).`, 'QUOTE_NOT_CANCELLABLE');
  }
  const reason = params.reason ? String(params.reason).trim().slice(0, 1000) : 'Cancelled by platform administrator';
  await tx.query(
    `UPDATE subscription_quotes
        SET status = 'cancelled', cancelled_by = $2, cancelled_at = $3, cancellation_reason = $4
      WHERE id = $1`,
    [params.quoteId, params.actor.userId, now.toISOString(), reason]
  );
  await writeSubscriptionAuditEvent(tx, {
    companyId: Number(q.company_id),
    actorUserId: params.actor.userId,
    actorUsername: params.actor.username,
    actorScope: params.actor.scope,
    eventType: 'QUOTE_CANCELLED',
    entityType: 'subscription_quotes',
    entityId: params.quoteId,
    previousState: { status: q.status },
    newState: { status: 'cancelled', quoteNumber: String(q.quote_number) },
    reason,
  });
  return (await getPlatformQuoteDetail(tx, params.quoteId, now)).quote;
}

export async function createCustomTermRenewalQuoteDraft(
  tx: Queryable,
  params: {
    sourceQuoteId: number;
    validUntil?: string;
    internalNotes?: string | null;
    actor: ActorInfo;
    now?: Date;
  }
): Promise<PlatformQuoteRecord> {
  const now = params.now ?? new Date();
  const srcRes = await tx.query<any>(`SELECT * FROM subscription_quotes WHERE id = $1 LIMIT 1`, [params.sourceQuoteId]);
  if (srcRes.rows.length === 0) {
    throw new AccountingError(404, 'Source quote not found.', 'QUOTE_NOT_FOUND');
  }
  const src = srcRes.rows[0];
  if (src.status !== 'accepted') {
    throw new AccountingError(409, 'Only accepted custom quotes can be cloned into a renewal draft.', 'SOURCE_QUOTE_NOT_ACCEPTED');
  }
  const linesRes = await tx.query<any>(
    `SELECT * FROM subscription_quote_line_items WHERE quote_id = $1 ORDER BY sort_order ASC, id ASC`,
    [params.sourceQuoteId]
  );
  const validUntil = params.validUntil || new Date(now.getTime() + 14 * 24 * 60 * 60 * 1000).toISOString();
  return createPlatformQuoteDraft(tx, {
    companyId: Number(src.company_id),
    renewalOfQuoteId: Number(src.id),
    planId: Number(src.plan_id),
    billingCycle: String(src.billing_cycle) as QuoteBillingCycle,
    periodMonths: Number(src.period_months),
    includedSeats: Number(src.included_seats),
    extraSeats: Number(src.extra_seats),
    addons: parseAddonsJson(src.addons_json),
    validUntil,
    termsAndConditions: String(src.terms_and_conditions || ''),
    internalNotes:
      params.internalNotes ??
      `Renewal draft cloned from accepted quote ${src.quote_number} (Rev ${src.revision_number}). Review pricing before submitting for approval.`,
    lineItems: linesRes.rows.map((l: any) => ({
      itemType: l.item_type,
      itemKey: l.item_key,
      description: l.description,
      quantity: Number(l.quantity),
      unitPrice: String(l.unit_price),
      metadata: l.metadata ?? {},
    })),
    actor: params.actor,
    now,
  });
}

// ─── Expiry Sweep & Expiring-Soon Notices ────────────────────────────────────

export async function expireDueQuotesAndNotify(
  tx: Queryable,
  now: Date = new Date()
): Promise<{ expiredCount: number; expiringSoonNotified: number }> {
  const sentRes = await tx.query<any>(
    `SELECT id, company_id, quote_number, revision_number, valid_until, total_amount, currency
       FROM subscription_quotes
      WHERE status = 'sent' AND is_latest_revision = TRUE
      ORDER BY valid_until ASC
      FOR UPDATE`
  );
  let expiredCount = 0;
  let expiringSoonNotified = 0;
  for (const row of sentRes.rows) {
    const quoteId = Number(row.id);
    const companyId = Number(row.company_id);
    const validUntilIso = toIsoOrNull(row.valid_until);
    if (!validUntilIso) continue;
    if (isQuotePastValidity(validUntilIso, now)) {
      await tx.query(`UPDATE subscription_quotes SET status = 'expired' WHERE id = $1 AND status = 'sent'`, [quoteId]);
      expiredCount++;
      await writeSubscriptionAuditEvent(tx, {
        companyId,
        actorUserId: null,
        actorUsername: 'system',
        actorScope: 'system',
        eventType: 'QUOTE_EXPIRED',
        entityType: 'subscription_quotes',
        entityId: quoteId,
        previousState: { status: 'sent' },
        newState: { status: 'expired', quoteNumber: String(row.quote_number), validUntil: validUntilIso },
      });
      await enqueueSubscriptionNotification(tx, {
        companyId,
        eventType: 'quote_expired',
        eventIdempotencyKey: `quote_expired:${quoteId}`,
        entityType: 'subscription_quotes',
        entityId: quoteId,
        data: {
          quoteNumber: String(row.quote_number),
          validUntil: validUntilIso,
        },
        now,
      });
      continue;
    }

    const bucket = getQuoteExpiryWarningBucket(validUntilIso, now);
    if (bucket) {
      const daysRemaining = Math.max(0, diffCalendarDaysInZone(new Date(validUntilIso), now));
      await enqueueSubscriptionNotification(tx, {
        companyId,
        eventType: 'quote_expiring_soon',
        eventIdempotencyKey: `quote_expiring_soon:${quoteId}:${bucket}`,
        entityType: 'subscription_quotes',
        entityId: quoteId,
        data: {
          quoteNumber: String(row.quote_number),
          validUntil: validUntilIso,
          daysRemaining,
          quoteTotal: String(row.total_amount),
          currency: String(row.currency || 'MWK'),
        },
        now,
      });
      expiringSoonNotified++;
    }
  }
  return { expiredCount, expiringSoonNotified };
}

/**
 * Fetches the latest accepted quote for a company to annotate custom-term renewals
 * with authoritative provenance (no guessed pricing).
 */
export async function getLatestAcceptedQuoteForCompany(
  tx: Queryable,
  companyId: number
): Promise<{
  id: number;
  quoteNumber: string;
  revisionNumber: number;
  billingCycle: string;
  periodMonths: number;
  totalAmount: string;
  currency: string;
  extraSeats: number;
  termsAndConditions: string;
  acceptedAt: string | null;
} | null> {
  const res = await tx.query<any>(
    `SELECT id, quote_number, revision_number, billing_cycle, period_months,
            total_amount, currency, extra_seats, terms_and_conditions, accepted_at
       FROM subscription_quotes
      WHERE company_id = $1 AND status = 'accepted'
      ORDER BY accepted_at DESC NULLS LAST, id DESC
      LIMIT 1`,
    [companyId]
  );
  if (res.rows.length === 0) return null;
  const r = res.rows[0];
  return {
    id: Number(r.id),
    quoteNumber: String(r.quote_number),
    revisionNumber: Number(r.revision_number),
    billingCycle: String(r.billing_cycle),
    periodMonths: Number(r.period_months),
    totalAmount: String(r.total_amount),
    currency: String(r.currency || 'MWK'),
    extraSeats: Number(r.extra_seats ?? 0),
    termsAndConditions: String(r.terms_and_conditions || ''),
    acceptedAt: toIsoOrNull(r.accepted_at),
  };
}
