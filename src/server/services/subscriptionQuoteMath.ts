/**
 * Pure exact-math and state-machine helpers for custom subscription quotes.
 *
 * Uses BigInt minor units (cents / tambala) exclusively — zero floating-point math.
 * Enforces single platform superuser approval with explicit confirmation
 * (no second platform admin required; no monetary auto-approval thresholds).
 */

import { BILLING_TIMEZONE, diffCalendarDaysInZone } from './subscriptionNotificationService.ts';

export type QuoteRequestStatus = 'open' | 'quoted' | 'closed' | 'cancelled';

export type QuoteStatus =
  | 'draft'
  | 'pending_approval'
  | 'approved'
  | 'sent'
  | 'accepted'
  | 'declined'
  | 'expired'
  | 'superseded'
  | 'cancelled';

export type QuoteLineItemType = 'plan' | 'seats' | 'addon' | 'custom' | 'discount';
export type QuoteBillingCycle = 'monthly' | 'annual' | 'custom';

export interface QuoteLineItemInput {
  itemType: QuoteLineItemType;
  itemKey?: string | null;
  description: string;
  quantity: number;
  unitPrice: string | number;
  metadata?: Record<string, unknown> | null;
}

export interface ComputedQuoteLineItem {
  sortOrder: number;
  itemType: QuoteLineItemType;
  itemKey: string | null;
  description: string;
  quantity: number;
  unitPrice: string;
  lineTotal: string;
  unitPriceCents: bigint;
  lineTotalCents: bigint;
  metadata: Record<string, unknown>;
}

export interface ComputedQuoteTotals {
  lineItems: ComputedQuoteLineItem[];
  subtotalCents: bigint;
  discountCents: bigint;
  totalCents: bigint;
  subtotal: string;
  discountAmount: string;
  totalAmount: string;
}

export interface QuoteApprovalPolicy {
  mode: 'single_platform_superuser';
  requiresSecondAdmin: false;
  explicitConfirmationRequired: true;
  autoApproveThresholdConfigured: false;
  periodReopeningPolicy: 'platform_superuser_exceptional_only';
}

const VALID_LINE_TYPES = new Set<QuoteLineItemType>(['plan', 'seats', 'addon', 'custom', 'discount']);

export const QUOTE_TERMINAL_STATUSES = new Set<QuoteStatus>([
  'accepted',
  'declined',
  'expired',
  'superseded',
  'cancelled',
]);

export const QUOTE_EXPIRING_SOON_DAYS = 3;

export function parseQuoteMoneyCents(value: string | number | bigint | null | undefined): bigint {
  if (value === null || value === undefined || value === '') {
    throw new Error('Money amount is required');
  }
  if (typeof value === 'bigint') {
    if (value < 0n) throw new Error('Money amount cannot be negative');
    return value;
  }
  const raw = String(value).trim();
  if (!raw) throw new Error('Money amount is required');
  if (!/^\d+(\.\d{1,2})?$/.test(raw)) {
    throw new Error(`Invalid money amount format: ${raw}`);
  }
  const [whole, frac = ''] = raw.split('.');
  const centsStr = frac.padEnd(2, '0');
  return BigInt(whole) * 100n + BigInt(centsStr);
}

export function formatQuoteMoneyCents(cents: bigint): string {
  const negative = cents < 0n;
  const abs = negative ? -cents : cents;
  const whole = abs / 100n;
  const frac = (abs % 100n).toString().padStart(2, '0');
  return `${negative ? '-' : ''}${whole.toString()}.${frac}`;
}

/**
 * Computes exact line totals, subtotal, discount, and net total using BigInt minor units.
 * Discount line items contribute to `discountAmount` rather than inflating `subtotal`.
 */
export function computeQuoteTotals(
  rawLines: QuoteLineItemInput[],
  explicitDiscount?: string | number | null
): ComputedQuoteTotals {
  if (!Array.isArray(rawLines) || rawLines.length === 0) {
    throw new Error('A quote must include at least one line item.');
  }

  let subtotalCents = 0n;
  let lineDiscountCents = 0n;
  const lineItems: ComputedQuoteLineItem[] = [];

  for (let i = 0; i < rawLines.length; i++) {
    const line = rawLines[i];
    if (!VALID_LINE_TYPES.has(line.itemType)) {
      throw new Error(`Invalid quote line item type: ${String(line.itemType)}`);
    }
    const description = String(line.description ?? '').trim();
    if (!description) {
      throw new Error(`Line item ${i + 1} requires a description.`);
    }
    const qty = Number(line.quantity);
    if (!Number.isInteger(qty) || qty <= 0) {
      throw new Error(`Line item ${i + 1} quantity must be a positive integer.`);
    }
    const unitPriceCents = parseQuoteMoneyCents(line.unitPrice);
    const lineTotalCents = unitPriceCents * BigInt(qty);

    if (line.itemType === 'discount') {
      lineDiscountCents += lineTotalCents;
    } else {
      subtotalCents += lineTotalCents;
    }

    lineItems.push({
      sortOrder: i,
      itemType: line.itemType,
      itemKey: line.itemKey ? String(line.itemKey).trim().slice(0, 80) : null,
      description: description.slice(0, 240),
      quantity: qty,
      unitPrice: formatQuoteMoneyCents(unitPriceCents),
      lineTotal: formatQuoteMoneyCents(lineTotalCents),
      unitPriceCents,
      lineTotalCents,
      metadata:
        line.metadata && typeof line.metadata === 'object' && !Array.isArray(line.metadata)
          ? { ...line.metadata }
          : {},
    });
  }

  const extraDiscountCents =
    explicitDiscount !== undefined && explicitDiscount !== null && String(explicitDiscount).trim() !== ''
      ? parseQuoteMoneyCents(explicitDiscount)
      : 0n;
  const discountCents = lineDiscountCents + extraDiscountCents;

  if (subtotalCents <= 0n) {
    throw new Error('Quote subtotal must be greater than zero.');
  }
  if (discountCents > subtotalCents) {
    throw new Error('Quote discount cannot exceed subtotal.');
  }
  const totalCents = subtotalCents - discountCents;
  if (totalCents <= 0n) {
    throw new Error('Quote total amount must be greater than zero.');
  }

  return {
    lineItems,
    subtotalCents,
    discountCents,
    totalCents,
    subtotal: formatQuoteMoneyCents(subtotalCents),
    discountAmount: formatQuoteMoneyCents(discountCents),
    totalAmount: formatQuoteMoneyCents(totalCents),
  };
}

/**
 * PrintFlow Manager is operated by a single platform superuser (no second admin required).
 * Explicit approval confirmation is required before sending any quote.
 * No monetary auto-approval thresholds are configured.
 * Closed accounting periods stay locked by default and may only be reopened exceptionally
 * by the platform superuser with written justification, explicit confirmation, and audit history.
 */
export function evaluateQuoteApprovalPolicy(): QuoteApprovalPolicy {
  return {
    mode: 'single_platform_superuser',
    requiresSecondAdmin: false,
    explicitConfirmationRequired: true,
    autoApproveThresholdConfigured: false,
    periodReopeningPolicy: 'platform_superuser_exceptional_only',
  };
}

export function validateSuperuserQuoteApproval(params: {
  isPlatformAdmin: boolean;
  confirmApproval: boolean;
}): { allowed: boolean; statusCode?: number; code?: string; message?: string } {
  if (!params.isPlatformAdmin) {
    return {
      allowed: false,
      statusCode: 403,
      code: 'PLATFORM_ADMIN_REQUIRED',
      message: 'Only the platform superuser may approve custom quotes.',
    };
  }
  if (params.confirmApproval !== true) {
    return {
      allowed: false,
      statusCode: 400,
      code: 'APPROVAL_CONFIRMATION_REQUIRED',
      message: 'Explicit approval confirmation is required before approving this quote.',
    };
  }
  return { allowed: true };
}

export function isQuotePastValidity(validUntil: Date | string, now: Date = new Date()): boolean {
  const validMs = new Date(validUntil).getTime();
  if (!Number.isFinite(validMs)) return true;
  return now.getTime() > validMs;
}

export function deriveEffectiveQuoteStatus(params: {
  status: QuoteStatus;
  validUntil: Date | string;
  now?: Date;
}): QuoteStatus {
  const now = params.now ?? new Date();
  if (params.status === 'sent' && isQuotePastValidity(params.validUntil, now)) {
    return 'expired';
  }
  return params.status;
}

/**
 * Returns the expiring-soon warning bucket (`3d` or `1d`) in Africa/Blantyre calendar days,
 * or `null` when not in an expiring-soon window.
 */
export function getQuoteExpiryWarningBucket(
  validUntil: Date | string,
  now: Date = new Date(),
  timeZone: string = BILLING_TIMEZONE
): '3d' | '1d' | null {
  const validDate = new Date(validUntil);
  if (!Number.isFinite(validDate.getTime())) return null;
  if (isQuotePastValidity(validDate, now)) return null;
  const daysRemaining = diffCalendarDaysInZone(validDate, now, timeZone);
  if (daysRemaining <= 1 && daysRemaining >= 0) return '1d';
  if (daysRemaining <= QUOTE_EXPIRING_SOON_DAYS && daysRemaining > 1) return '3d';
  return null;
}

const ALLOWED_TRANSITIONS: Record<QuoteStatus, ReadonlySet<QuoteStatus>> = {
  draft: new Set<QuoteStatus>(['pending_approval', 'cancelled', 'superseded']),
  pending_approval: new Set<QuoteStatus>(['approved', 'draft', 'cancelled', 'superseded']),
  approved: new Set<QuoteStatus>(['sent', 'cancelled', 'superseded']),
  sent: new Set<QuoteStatus>(['accepted', 'declined', 'expired', 'superseded', 'cancelled']),
  accepted: new Set<QuoteStatus>([]),
  declined: new Set<QuoteStatus>([]),
  expired: new Set<QuoteStatus>([]),
  superseded: new Set<QuoteStatus>([]),
  cancelled: new Set<QuoteStatus>([]),
};

export function canTransitionQuoteStatus(from: QuoteStatus, to: QuoteStatus): boolean {
  return ALLOWED_TRANSITIONS[from]?.has(to) ?? false;
}

export function isQuoteEligibleForCustomRenewal(params: {
  planIsQuoteOnly: boolean;
  billingCycle: QuoteBillingCycle | string;
}): boolean {
  return Boolean(params.planIsQuoteOnly || params.billingCycle === 'custom');
}

export function validateQuotePeriod(params: {
  periodMonths: number;
  periodStart?: string | null;
  periodEnd?: string | null;
}): { periodMonths: number; periodStart: string | null; periodEnd: string | null } {
  const months = Number(params.periodMonths);
  if (!Number.isInteger(months) || months < 1 || months > 120) {
    throw new Error('Quote period must be between 1 and 120 months.');
  }
  const startRaw = params.periodStart ? String(params.periodStart).trim() : '';
  const endRaw = params.periodEnd ? String(params.periodEnd).trim() : '';
  if (!startRaw && !endRaw) {
    return { periodMonths: months, periodStart: null, periodEnd: null };
  }
  if ((startRaw && !endRaw) || (!startRaw && endRaw)) {
    throw new Error('Provide both custom period start and end dates, or leave both blank.');
  }
  const startDate = new Date(startRaw);
  const endDate = new Date(endRaw);
  if (!Number.isFinite(startDate.getTime()) || !Number.isFinite(endDate.getTime())) {
    throw new Error('Custom period dates must be valid timestamps.');
  }
  if (endDate.getTime() <= startDate.getTime()) {
    throw new Error('Custom period end date must be after the start date.');
  }
  return {
    periodMonths: months,
    periodStart: startDate.toISOString(),
    periodEnd: endDate.toISOString(),
  };
}
