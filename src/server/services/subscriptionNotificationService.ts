/**
 * PrintFlow Manager — Operational Subscription Notification Service (Phase 7B.3)
 *
 * Implements a durable, system-scoped transactional outbox for subscription
 * lifecycle, invoice, and manual payment notifications:
 *   - Enqueue runs inside the authoritative business transaction using a
 *     SAVEPOINT so a notification error can NEVER roll back or corrupt a
 *     committed financial or subscription transition.
 *   - Delivery runs strictly outside financial transactions with row-level
 *     locking (`FOR UPDATE SKIP LOCKED`), expiring claim leases (`locked_until`)
 *     for safe worker restart recovery, bounded timeouts, bounded exponential
 *     backoff, and explicit transient vs permanent failure classification.
 *   - Reuses the existing `nodemailer` dependency and `SMTP_*` environment
 *     configuration. Never reports delivery success when unconfigured.
 *   - Branded PrintFlow Manager HTML + plain-text templates escape all
 *     interpolated values, strip header control characters, omit internal
 *     paths/evidence filenames/secrets/admin notes, and never emit misleading
 *     payment-success wording before authoritative approval.
 */
import crypto from 'node:crypto';
import nodemailer from 'nodemailer';
import type { ServerDatabase } from '../db.ts';
import { AccountingError } from './accountingEngine.ts';
import { writeSubscriptionAuditEvent, type Queryable } from './subscriptionService.ts';

// ─── Types & Constants ───────────────────────────────────────────────────────

export type SubscriptionNotificationCategory = 'lifecycle' | 'payment' | 'invoice' | 'quote';

export type SubscriptionNotificationEventType =
  // Lifecycle
  | 'subscription_activated'
  | 'trial_started'
  | 'trial_approaching_expiry'
  | 'trial_expired'
  | 'grace_period_started'
  | 'grace_period_approaching_expiry'
  | 'subscription_suspended'
  | 'subscription_reactivated'
  | 'subscription_expired'
  | 'subscription_cancelled'
  | 'subscription_resumed'
  | 'subscription_plan_upgraded'
  // Payments
  | 'payment_evidence_submitted'
  | 'payment_approved'
  | 'payment_rejected'
  | 'payment_overdue'
  | 'payment_allocated'
  // Invoices
  | 'invoice_issued'
  | 'invoice_approaching_due_date'
  | 'invoice_overdue'
  | 'invoice_paid'
  // Pricing
  | 'price_change_scheduled'
  | 'price_decrease_effective'
  // Scheduled renewals & adjustments
  | 'renewal_upcoming'
  | 'refund_requested'
  | 'refund_approved'
  | 'refund_rejected'
  | 'refund_paid'
  | 'payment_reversal_requested'
  | 'payment_reversal_approved'
  | 'payment_reversal_rejected'
  // Custom quotes
  | 'quote_request_submitted'
  | 'quote_sent'
  | 'quote_revised'
  | 'quote_accepted'
  | 'quote_declined'
  | 'quote_expiring_soon'
  | 'quote_expired'
  | 'quote_renewal_due';

export type OutboxDeliveryStatus =
  | 'pending'
  | 'processing'
  | 'sent'
  | 'failed_retryable'
  | 'failed_permanent'
  | 'skipped_unconfigured'
  | 'suppressed';

export type NotificationFailureCategory =
  | 'unconfigured'
  | 'transient'
  | 'permanent'
  | 'invalid_recipient'
  | 'timeout'
  | 'suppressed'
  | 'unknown';

export interface NotificationAttemptEntry {
  attempt: number;
  at: string;
  outcome: 'sent' | 'failed_retryable' | 'failed_permanent' | 'skipped_unconfigured' | 'suppressed';
  provider: string;
  providerMessageId?: string | null;
  failureCategory?: NotificationFailureCategory | null;
  error?: string | null;
  nextRetryAt?: string | null;
}

export interface EmailProviderStatus {
  configured: boolean;
  provider: string;
  mode: 'smtp' | 'custom_adapter' | 'unconfigured';
  missingEnv: string[];
  hasAuth: boolean;
  partialAuth: boolean;
  fromConfigured: boolean;
  replyToConfigured: boolean;
  portValid: boolean;
  secure: boolean;
  maxAttempts: number;
  retryBaseMs: number;
  sendTimeoutMs: number;
}

export interface NotificationSendRequest {
  outboxId: number;
  to: string;
  replyTo: string | null;
  subject: string;
  text: string;
  html: string;
  idempotencyKey: string;
  eventType: SubscriptionNotificationEventType | 'smtp_readiness_test' | 'password_recovery' | 'staff_invitation' | 'email_verification';
}

export interface NotificationSendResult {
  ok: boolean;
  provider: string;
  providerMessageId?: string | null;
  failureCategory?: NotificationFailureCategory;
  error?: string | null;
}

export interface SubscriptionEmailSender {
  readonly providerName: string;
  isConfigured(): boolean;
  getStatus(): EmailProviderStatus;
  send(req: NotificationSendRequest): Promise<NotificationSendResult>;
}

export interface NotificationContextData {
  companyName?: string | null;
  planName?: string | null;
  previousPlanName?: string | null;
  billingCycle?: string | null;
  invoiceNumber?: string | null;
  invoiceType?: string | null;
  amount?: string | null;
  currency?: string | null;
  dueAt?: string | null;
  paidAt?: string | null;
  periodStart?: string | null;
  periodEnd?: string | null;
  trialEndsAt?: string | null;
  graceEndsAt?: string | null;
  paymentMethod?: string | null;
  paymentReference?: string | null;
  rejectionReason?: string | null;
  daysRemaining?: number | null;
  activationSource?: string | null;
  previousAmount?: string | null;
  effectiveFrom?: string | null;
  grandfatherNote?: string | null;
  renewalDate?: string | null;
  refundAmount?: string | null;
  payoutMethod?: string | null;
  payoutReference?: string | null;
  reversalReason?: string | null;
  renewalInvoicingEnabled?: boolean | null;
  chargedAmount?: string | null;
  seatQuantity?: number | null;
  purchasedExtraSeats?: number | null;
  quoteNumber?: string | null;
  quoteRevision?: number | null;
  validUntil?: string | null;
  quoteTotal?: string | null;
  declineReason?: string | null;
  requestNumber?: string | null;
  requirementsSummary?: string | null;
  seatCount?: number | null;
}

export interface ResolvedNotificationRecipient {
  email: string;
  userId: number | null;
  role: 'owner' | 'billing_admin' | 'company_admin' | 'company_contact';
  displayName?: string | null;
  valid: boolean;
  reason?: string;
}

export interface NotificationOutboxRecord {
  id: number;
  companyId: number;
  companyName?: string | null;
  subscriptionId: number | null;
  invoiceId: number | null;
  paymentSubmissionId: number | null;
  eventType: SubscriptionNotificationEventType;
  category: SubscriptionNotificationCategory;
  eventRef: string | null;
  recipientEmail: string;
  recipientUserId: number | null;
  recipientRole: string | null;
  isEssential: boolean;
  idempotencyKey: string;
  subject: string;
  bodyText?: string;
  replyTo: string | null;
  payloadJson: Record<string, unknown>;
  status: OutboxDeliveryStatus;
  attemptCount: number;
  maxAttempts: number;
  lastAttemptAt: string | null;
  nextAttemptAt: string | null;
  lockedUntil: string | null;
  lockedBy: string | null;
  sentAt: string | null;
  provider: string | null;
  providerMessageId: string | null;
  failureCategory: NotificationFailureCategory | null;
  lastError: string | null;
  isPermanentFailure: boolean;
  attemptHistory: NotificationAttemptEntry[];
  createdAt: string;
  updatedAt: string;
}

export interface NotificationSummaryCounts {
  total: number;
  pending: number;
  processing: number;
  sent: number;
  failedRetryable: number;
  failedPermanent: number;
  skippedUnconfigured: number;
  suppressed: number;
}

export interface NotificationWorkerSummary {
  claimed: number;
  sent: number;
  failedRetryable: number;
  failedPermanent: number;
  skippedUnconfigured: number;
  suppressed: number;
}

export const TRIAL_APPROACHING_EXPIRY_DAYS = 3;
export const GRACE_APPROACHING_EXPIRY_DAYS = 2;
export const INVOICE_APPROACHING_DUE_DAYS = 3;
export const DEFAULT_CLAIM_TTL_MS = 5 * 60 * 1000;
export const DEFAULT_MAX_RETRY_DELAY_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_BATCH_SIZE = 25;
export const UNCONFIGURED_RECHECK_MS = 15 * 60 * 1000;
const DEFAULT_MAX_ATTEMPTS_ENV = () =>
  Math.max(1, Math.min(20, Number.parseInt(process.env.SMTP_MAX_ATTEMPTS || '5', 10) || 5));
const DEFAULT_RETRY_BASE_MS_ENV = () =>
  Math.max(1_000, Math.min(3_600_000, Number.parseInt(process.env.SMTP_RETRY_BASE_MS || '60000', 10) || 60_000));
const DEFAULT_SEND_TIMEOUT_MS_ENV = () =>
  Math.max(1_000, Math.min(60_000, Number.parseInt(process.env.SMTP_SEND_TIMEOUT_MS || '15000', 10) || 15_000));

export const BILLING_TIMEZONE = 'Africa/Blantyre';

export function getZonedDateKey(date: Date, timeZone: string = BILLING_TIMEZONE): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

/**
 * Computes whole calendar days from `now` to `target` in the given IANA timezone.
 * Returns positive when `target` is on a future calendar day, 0 on the same day,
 * and negative when `target` is on a past calendar day.
 */
export function diffCalendarDaysInZone(
  target: Date,
  now: Date,
  timeZone: string = BILLING_TIMEZONE
): number {
  const [ty, tm, td] = getZonedDateKey(target, timeZone).split('-').map(Number);
  const [ny, nm, nd] = getZonedDateKey(now, timeZone).split('-').map(Number);
  const targetUtc = Date.UTC(ty, tm - 1, td);
  const nowUtc = Date.UTC(ny, nm - 1, nd);
  return Math.round((targetUtc - nowUtc) / (24 * 60 * 60 * 1000));
}

export function getRenewalLeadDays(env: NodeJS.ProcessEnv = process.env): number {
  const raw = Number.parseInt(env.SUBSCRIPTION_RENEWAL_LEAD_DAYS || '7', 10);
  if (!Number.isFinite(raw)) return 7;
  return Math.max(1, Math.min(60, raw));
}

export function getRenewalNoticeDays(env: NodeJS.ProcessEnv = process.env): number {
  const raw = Number.parseInt(env.SUBSCRIPTION_RENEWAL_NOTICE_DAYS || String(getRenewalLeadDays(env)), 10);
  if (!Number.isFinite(raw)) return getRenewalLeadDays(env);
  return Math.max(1, Math.min(60, raw));
}

const EVENT_CATEGORY_MAP: Record<SubscriptionNotificationEventType, SubscriptionNotificationCategory> = {
  subscription_activated: 'lifecycle',
  trial_started: 'lifecycle',
  trial_approaching_expiry: 'lifecycle',
  trial_expired: 'lifecycle',
  grace_period_started: 'lifecycle',
  grace_period_approaching_expiry: 'lifecycle',
  subscription_suspended: 'lifecycle',
  subscription_reactivated: 'lifecycle',
  subscription_expired: 'lifecycle',
  subscription_cancelled: 'lifecycle',
  subscription_resumed: 'lifecycle',
  subscription_plan_upgraded: 'lifecycle',
  payment_evidence_submitted: 'payment',
  payment_approved: 'payment',
  payment_rejected: 'payment',
  payment_overdue: 'payment',
  payment_allocated: 'payment',
  invoice_issued: 'invoice',
  invoice_approaching_due_date: 'invoice',
  invoice_overdue: 'invoice',
  invoice_paid: 'invoice',
  price_change_scheduled: 'lifecycle',
  price_decrease_effective: 'lifecycle',
  renewal_upcoming: 'lifecycle',
  refund_requested: 'payment',
  refund_approved: 'payment',
  refund_rejected: 'payment',
  refund_paid: 'payment',
  payment_reversal_requested: 'payment',
  payment_reversal_approved: 'payment',
  payment_reversal_rejected: 'payment',
  quote_request_submitted: 'quote',
  quote_sent: 'quote',
  quote_revised: 'quote',
  quote_accepted: 'quote',
  quote_declined: 'quote',
  quote_expiring_soon: 'quote',
  quote_expired: 'quote',
  quote_renewal_due: 'quote',
};

const ALLOWED_PAYLOAD_KEYS = new Set<string>([
  'companyName',
  'planName',
  'previousPlanName',
  'billingCycle',
  'invoiceNumber',
  'invoiceType',
  'amount',
  'currency',
  'dueAt',
  'paidAt',
  'periodStart',
  'periodEnd',
  'trialEndsAt',
  'graceEndsAt',
  'paymentMethod',
  'paymentReference',
  'rejectionReason',
  'daysRemaining',
  'activationSource',
  'previousAmount',
  'effectiveFrom',
  'grandfatherNote',
  'renewalDate',
  'refundAmount',
  'payoutMethod',
  'payoutReference',
  'reversalReason',
  'seatQuantity',
  'purchasedExtraSeats',
  'quoteNumber',
  'quoteRevision',
  'validUntil',
  'quoteTotal',
  'declineReason',
  'requestNumber',
  'requirementsSummary',
  'seatCount',
]);

// ─── Security & Sanitization Helpers ─────────────────────────────────────────

const HEADER_CTL_RE = /[\r\n\u0000-\u001f\u007f]/g;
const SINGLE_EMAIL_RE =
  /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;

/** Strips CR/LF and ASCII control characters to prevent email header injection. */
export function stripHeaderCtl(value: unknown, maxLen = 255): string {
  const cleaned = String(value ?? '').replace(HEADER_CTL_RE, ' ').replace(/\s+/g, ' ').trim();
  return cleaned.length > maxLen ? cleaned.slice(0, maxLen) : cleaned;
}

/** Escapes HTML special characters for safe email template interpolation. */
export function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Strictly validates a single recipient email mailbox (blocks header/multi-recipient injection). */
export function validateEmailAddress(raw: unknown): {
  valid: boolean;
  email: string;
  reason?: string;
} {
  if (typeof raw !== 'string') {
    return { valid: false, email: '', reason: 'missing_email' };
  }
  if (/[\r\n\u0000-\u001f\u007f]/.test(raw)) {
    return { valid: false, email: raw.trim().slice(0, 120), reason: 'control_characters' };
  }
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return { valid: false, email: '', reason: 'empty_email' };
  if (trimmed.length > 254) return { valid: false, email: trimmed.slice(0, 254), reason: 'too_long' };
  if (/[,;<>()[\]\\"\s]/.test(trimmed)) {
    return { valid: false, email: trimmed, reason: 'disallowed_characters' };
  }
  const parts = trimmed.split('@');
  if (parts.length !== 2 || parts[0].length > 64 || parts[0].startsWith('.') || parts[0].endsWith('.') || parts[0].includes('..')) {
    return { valid: false, email: trimmed, reason: 'invalid_format' };
  }
  if (!SINGLE_EMAIL_RE.test(trimmed)) {
    return { valid: false, email: trimmed, reason: 'invalid_format' };
  }
  return { valid: true, email: trimmed };
}

/** Redacts likely secrets, credentials, or URLs with embedded auth before logging or storing errors. */
export function sanitizeNotificationError(err: unknown): string {
  let raw = err instanceof Error ? err.message : String(err ?? 'Unknown notification error');
  raw = stripHeaderCtl(raw, 400);
  raw = raw
    .replace(/(pass(?:word)?|secret|token|apikey|api_key|auth(?:orization)?)\s*[:=]\s*[^\s,;]+/gi, '$1=[REDACTED]')
    .replace(/:\/\/[^/\s:@]+:[^/\s@]+@/g, '://[REDACTED]@')
    .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, 'Bearer [REDACTED]');
  return raw || 'Unknown notification error';
}

/** Strictly allowlists non-sensitive metadata persisted in outbox `payload_json`. */
export function sanitizePayloadForStorage(data: NotificationContextData): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(data || {})) {
    if (!ALLOWED_PAYLOAD_KEYS.has(key)) continue;
    if (value === undefined || value === null || value === '') continue;
    if (typeof value === 'number' && Number.isFinite(value)) {
      out[key] = value;
    } else if (typeof value === 'string') {
      out[key] = stripHeaderCtl(value, key === 'rejectionReason' ? 500 : 180);
    }
  }
  return out;
}

function formatDateLabel(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return null;
  return getZonedDateKey(d, BILLING_TIMEZONE);
}

function formatAmountLabel(amount: string | null | undefined, currency: string | null | undefined): string | null {
  if (!amount) return null;
  const cleanAmount = stripHeaderCtl(amount, 40);
  const cleanCurrency = stripHeaderCtl(currency || 'MWK', 8).toUpperCase();
  return `${cleanCurrency} ${cleanAmount}`;
}

export function computeRetryDelayMs(
  attemptCount: number,
  baseMs = DEFAULT_RETRY_BASE_MS_ENV(),
  maxMs = DEFAULT_MAX_RETRY_DELAY_MS
): number {
  const exp = Math.max(0, Math.min(attemptCount - 1, 10));
  return Math.min(baseMs * 2 ** exp, maxMs);
}

/** Classifies SMTP/provider errors into transient, timeout, permanent, or unconfigured. */
export function classifyEmailError(err: unknown): NotificationFailureCategory {
  const e = err as { code?: string; responseCode?: number; name?: string; message?: string } | null;
  const code = String(e?.code || '').toUpperCase();
  const respCode = Number(e?.responseCode || 0);
  const msg = String(e?.message || '').toLowerCase();

  if (code === 'SMTP_NOT_CONFIGURED' || msg.includes('not configured')) {
    return 'unconfigured';
  }
  if (
    code === 'ETIMEDOUT' ||
    code === 'ESOCKETTIMEDOUT' ||
    code === 'EMAIL_TIMEOUT' ||
    e?.name === 'AbortError' ||
    msg.includes('timed out') ||
    msg.includes('timeout')
  ) {
    return 'timeout';
  }
  if (
    code === 'EAUTH' ||
    code === 'EENVELOPE' ||
    respCode === 535 ||
    respCode === 550 ||
    respCode === 551 ||
    respCode === 552 ||
    respCode === 553 ||
    respCode === 554 ||
    msg.includes('invalid recipient') ||
    msg.includes('mailbox unavailable') ||
    msg.includes('authentication failed')
  ) {
    return 'permanent';
  }
  if (
    code === 'ECONNRESET' ||
    code === 'ECONNREFUSED' ||
    code === 'EPIPE' ||
    code === 'EAI_AGAIN' ||
    code === 'ENOTFOUND' ||
    (respCode >= 400 && respCode < 500)
  ) {
    return 'transient';
  }
  return 'transient';
}

function isAbortOrTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      const err = new Error(`Email send timed out after ${timeoutMs}ms`) as Error & { code?: string };
      err.code = 'EMAIL_TIMEOUT';
      reject(err);
    }, timeoutMs);
    timer.unref?.();
    promise.then(
      val => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(val);
      },
      err => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

// ─── SMTP Provider Abstraction (reuses nodemailer + SMTP_* env vars) ─────────

export function getSmtpProviderStatus(env: NodeJS.ProcessEnv = process.env): EmailProviderStatus {
  const host = (env.SMTP_HOST || '').trim();
  const rawPort = (env.SMTP_PORT || '587').trim();
  const port = Number(rawPort);
  const portValid = Number.isInteger(port) && port > 0 && port <= 65535;
  const user = (env.SMTP_USER || '').trim();
  const pass = (env.SMTP_PASS || '').trim();
  const from = (env.SMTP_FROM || '').trim();
  const replyTo = (env.SMTP_REPLY_TO || '').trim();
  const hasUser = Boolean(user);
  const hasPass = Boolean(pass);
  const partialAuth = hasUser !== hasPass;
  const missingEnv: string[] = [];
  if (!host) missingEnv.push('SMTP_HOST');
  if (!portValid) missingEnv.push('SMTP_PORT');
  if (partialAuth) {
    if (!hasUser) missingEnv.push('SMTP_USER');
    if (!hasPass) missingEnv.push('SMTP_PASS');
  }
  const hasValidFrom = from ? validateEmailAddress(from.includes('<') ? from.match(/<([^>]+)>/)?.[1] ?? '' : from).valid : false;
  const fromConfigured = Boolean(from && hasValidFrom) || Boolean(user && validateEmailAddress(user).valid);
  const replyToConfigured = Boolean(replyTo && validateEmailAddress(replyTo).valid);
  const configured = Boolean(host && portValid && !partialAuth && fromConfigured);

  return {
    configured,
    provider: 'smtp',
    mode: configured ? 'smtp' : 'unconfigured',
    missingEnv,
    hasAuth: hasUser && hasPass,
    partialAuth,
    fromConfigured,
    replyToConfigured,
    portValid,
    secure: portValid && port === 465,
    maxAttempts: Math.max(1, Math.min(20, Number.parseInt(env.SMTP_MAX_ATTEMPTS || '5', 10) || 5)),
    retryBaseMs: Math.max(1_000, Math.min(3_600_000, Number.parseInt(env.SMTP_RETRY_BASE_MS || '60000', 10) || 60_000)),
    sendTimeoutMs: Math.max(1_000, Math.min(60_000, Number.parseInt(env.SMTP_SEND_TIMEOUT_MS || '15000', 10) || 15_000)),
  };
}

function resolveSenderFromEnv(env: NodeJS.ProcessEnv = process.env): string {
  const from = (env.SMTP_FROM || '').trim();
  if (from) return stripHeaderCtl(from, 255);
  const user = (env.SMTP_USER || '').trim();
  if (user) return stripHeaderCtl(user, 255);
  return 'noreply@printflow.local';
}

function resolveReplyToFromEnv(fallback: string | null | undefined, env: NodeJS.ProcessEnv = process.env): string | null {
  const envReplyTo = (env.SMTP_REPLY_TO || '').trim();
  if (envReplyTo) {
    const check = validateEmailAddress(envReplyTo);
    if (check.valid) return check.email;
  }
  if (fallback) {
    const check = validateEmailAddress(fallback);
    if (check.valid) return check.email;
  }
  return null;
}

export const defaultSmtpEmailSender: SubscriptionEmailSender = {
  providerName: 'smtp',
  isConfigured() {
    return getSmtpProviderStatus().configured;
  },
  getStatus() {
    return getSmtpProviderStatus();
  },
  async send(req: NotificationSendRequest): Promise<NotificationSendResult> {
    const status = getSmtpProviderStatus();
    if (!status.configured) {
      return {
        ok: false,
        provider: 'smtp',
        failureCategory: 'unconfigured',
        error: `SMTP provider not configured (missing/invalid: ${status.missingEnv.join(', ') || 'sender address'})`,
      };
    }

    const recipientCheck = validateEmailAddress(req.to);
    if (!recipientCheck.valid) {
      return {
        ok: false,
        provider: 'smtp',
        failureCategory: 'invalid_recipient',
        error: `Invalid recipient email address (${recipientCheck.reason || 'invalid_format'})`,
      };
    }

    const host = (process.env.SMTP_HOST || '').trim();
    const port = Number((process.env.SMTP_PORT || '587').trim());
    const user = (process.env.SMTP_USER || '').trim();
    const pass = (process.env.SMTP_PASS || '').trim();
    const from = resolveSenderFromEnv();
    const replyTo = req.replyTo ? validateEmailAddress(req.replyTo) : null;

    const transport = nodemailer.createTransport({
      host,
      port,
      secure: port === 465,
      auth: user && pass ? { user, pass } : undefined,
      connectionTimeout: Math.min(10_000, status.sendTimeoutMs),
      greetingTimeout: Math.min(10_000, status.sendTimeoutMs),
      socketTimeout: status.sendTimeoutMs,
    });

    try {
      const info = await isAbortOrTimeout(
        transport.sendMail({
          from,
          to: recipientCheck.email,
          replyTo: replyTo?.valid ? replyTo.email : undefined,
          subject: stripHeaderCtl(req.subject, 255),
          text: req.text,
          html: req.html,
          headers: {
            'X-PrintFlow-Event': stripHeaderCtl(req.eventType, 64),
            'X-PrintFlow-Idempotency-Key': stripHeaderCtl(req.idempotencyKey, 180),
          },
        }),
        status.sendTimeoutMs
      );
      const accepted = Array.isArray((info as any)?.accepted) ? (info as any).accepted : null;
      const rejected = Array.isArray((info as any)?.rejected) ? (info as any).rejected : [];
      if (rejected.length > 0 && (!accepted || accepted.length === 0)) {
        return {
          ok: false,
          provider: 'smtp',
          failureCategory: 'permanent',
          error: 'SMTP server rejected recipient address',
        };
      }
      return {
        ok: true,
        provider: 'smtp',
        providerMessageId: info?.messageId ? stripHeaderCtl(info.messageId, 255) : null,
      };
    } catch (err) {
      return {
        ok: false,
        provider: 'smtp',
        failureCategory: classifyEmailError(err),
        error: sanitizeNotificationError(err),
      };
    }
  },
};

export interface PlatformTestEmailResult {
  ok: boolean;
  status: 'sent' | 'unconfigured' | 'failed';
  to: string;
  provider: EmailProviderStatus;
  providerMessageId: string | null;
  error: string | null;
}

/** Sends a diagnostic test email through the configured SMTP sender without leaking credentials. */
export async function sendPlatformTestEmail(params: {
  to: unknown;
  requestedBy: string;
  sender?: SubscriptionEmailSender;
}): Promise<PlatformTestEmailResult> {
  const emailCheck = validateEmailAddress(String(params.to ?? '').trim());
  if (!emailCheck.valid) {
    throw new AccountingError(
      400,
      'Please enter a valid recipient email address for the SMTP test.',
      'INVALID_TEST_EMAIL'
    );
  }
  const sender = params.sender ?? defaultSmtpEmailSender;
  const provider = sender.getStatus();
  if (!provider.configured || !sender.isConfigured()) {
    return {
      ok: false,
      status: 'unconfigured',
      to: emailCheck.email,
      provider,
      providerMessageId: null,
      error: `SMTP is not configured (missing/invalid: ${provider.missingEnv.join(', ') || 'SMTP_FROM'}).`,
    };
  }
  const timestamp = new Date().toISOString();
  const res = await sender.send({
    outboxId: 0,
    to: emailCheck.email,
    replyTo: resolveReplyToFromEnv(null),
    subject: 'PrintFlow Manager — SMTP readiness test',
    text: `This is a diagnostic test email confirming outbound SMTP delivery is working.\nRequested by: ${params.requestedBy}\nTimestamp: ${timestamp}\n`,
    html: `<p>This is a diagnostic test email confirming outbound SMTP delivery is working.</p><p><strong>Requested by:</strong> ${escapeHtml(params.requestedBy)}<br/><strong>Timestamp:</strong> ${escapeHtml(timestamp)}</p>`,
    eventType: 'smtp_readiness_test',
    idempotencyKey: `smtp-test:${crypto.randomUUID()}`,
  });
  if (res.ok) {
    return {
      ok: true,
      status: 'sent',
      to: emailCheck.email,
      provider,
      providerMessageId: res.providerMessageId ?? null,
      error: null,
    };
  }
  return {
    ok: false,
    status: res.failureCategory === 'unconfigured' ? 'unconfigured' : 'failed',
    to: emailCheck.email,
    provider,
    providerMessageId: null,
    error: res.error || 'SMTP test delivery failed.',
  };
}

// ─── Branded PrintFlow Manager Notification Templates ────────────────────────

export interface RenderedNotificationTemplate {
  subject: string;
  bodyText: string;
  bodyHtml: string;
}

interface TemplateDescriptor {
  subject: string;
  heading: string;
  summary: string;
  nextAction: string;
  accentTone: 'neutral' | 'success' | 'warning' | 'danger';
  details: Array<{ label: string; value: string }>;
}

function buildTemplateDescriptor(
  eventType: SubscriptionNotificationEventType,
  rawData: NotificationContextData
): TemplateDescriptor {
  const data = sanitizePayloadForStorage(rawData) as NotificationContextData;
  const company = data.companyName || 'your organization';
  const plan = data.planName || 'your subscription plan';
  const cycle = data.billingCycle ? ` (${data.billingCycle})` : '';
  const invNo = data.invoiceNumber || null;
  const amountLabel = formatAmountLabel(data.amount, data.currency);
  const dueDate = formatDateLabel(data.dueAt);
  const paidDate = formatDateLabel(data.paidAt);
  const periodEnd = formatDateLabel(data.periodEnd);
  const trialEnds = formatDateLabel(data.trialEndsAt);
  const graceEnds = formatDateLabel(data.graceEndsAt);
  const daysRemaining = typeof data.daysRemaining === 'number' ? data.daysRemaining : null;

  const details: Array<{ label: string; value: string }> = [];
  if (data.companyName) details.push({ label: 'Organization', value: data.companyName });
  if (data.planName) details.push({ label: 'Plan', value: `${data.planName}${cycle}` });
  if (data.previousPlanName && eventType === 'subscription_plan_upgraded') {
    details.push({ label: 'Previous plan', value: data.previousPlanName });
  }
  if (invNo) details.push({ label: 'Invoice reference', value: invNo });
  if (amountLabel) details.push({ label: 'Amount', value: amountLabel });
  if (data.paymentMethod) details.push({ label: 'Payment method', value: data.paymentMethod });
  if (data.paymentReference) details.push({ label: 'Payment reference', value: data.paymentReference });
  if (dueDate) details.push({ label: 'Due date', value: dueDate });
  if (paidDate) details.push({ label: 'Paid date', value: paidDate });
  if (trialEnds) details.push({ label: 'Trial ends', value: trialEnds });
  if (graceEnds) details.push({ label: 'Grace period ends', value: graceEnds });
  if (periodEnd) details.push({ label: 'Current period ends', value: periodEnd });
  if (data.rejectionReason && eventType === 'payment_rejected') {
    details.push({ label: 'Recorded reason', value: data.rejectionReason });
  }

  switch (eventType) {
    case 'trial_started':
      return {
        subject: `PrintFlow Manager — Trial started for ${company}`,
        heading: 'Your trial period has started',
        summary: `A trial subscription on ${plan} is now active for ${company}.${trialEnds ? ` It is scheduled to end on ${trialEnds}.` : ''}`,
        nextAction: 'Explore PrintFlow Manager and choose a plan in your billing dashboard before the trial ends.',
        accentTone: 'neutral',
        details,
      };
    case 'trial_approaching_expiry':
      return {
        subject: `PrintFlow Manager — Trial ending soon${daysRemaining !== null ? ` (${daysRemaining} day${daysRemaining === 1 ? '' : 's'} left)` : ''}`,
        heading: 'Your trial period is ending soon',
        summary: `The trial for ${company} on ${plan} is approaching its end${trialEnds ? ` on ${trialEnds}` : ''}.`,
        nextAction: 'Open your billing dashboard to request an invoice and arrange payment to avoid interruption.',
        accentTone: 'warning',
        details,
      };
    case 'trial_expired':
      return {
        subject: `PrintFlow Manager — Trial expired for ${company}`,
        heading: 'Your trial period has ended',
        summary: `The trial period for ${company} on ${plan} has expired.${graceEnds ? ` A grace period is available until ${graceEnds}.` : ''}`,
        nextAction: 'Please review your plan options and submit payment via the billing dashboard to continue full access.',
        accentTone: 'warning',
        details,
      };
    case 'grace_period_started':
      return {
        subject: `PrintFlow Manager — Grace period started for ${company}`,
        heading: 'Grace period has started',
        summary: `Your subscription for ${company} has entered its grace period.${graceEnds ? ` Full access continues until ${graceEnds}.` : ''}`,
        nextAction: 'Renew your subscription and submit payment verification before the grace period ends to avoid read-only mode.',
        accentTone: 'warning',
        details,
      };
    case 'grace_period_approaching_expiry':
      return {
        subject: `PrintFlow Manager — Grace period ending soon for ${company}`,
        heading: 'Your grace period is ending soon',
        summary: `The grace period for ${company} on ${plan} is approaching its end${graceEnds ? ` on ${graceEnds}` : ''}.`,
        nextAction: 'Submit your renewal payment right away to prevent your workspace from moving into read-only mode.',
        accentTone: 'danger',
        details,
      };
    case 'subscription_activated':
      return {
        subject: `PrintFlow Manager — Subscription activated (${plan})`,
        heading: 'Subscription activated',
        summary: `Your subscription for ${company} is now active on ${plan}${cycle}.${periodEnd ? ` The current period runs through ${periodEnd}.` : ''}`,
        nextAction: 'No further action is required. You can view your subscription status and invoices in the billing dashboard.',
        accentTone: 'success',
        details,
      };
    case 'subscription_plan_upgraded':
      return {
        subject: `PrintFlow Manager — Subscription upgraded to ${plan}`,
        heading: 'Your plan has been upgraded',
        summary: `Your subscription for ${company} has been upgraded to ${plan}${cycle}.${periodEnd ? ` The updated period ends on ${periodEnd}.` : ''}`,
        nextAction: 'New plan entitlements are now available in your workspace. Refresh your browser if any features do not appear immediately.',
        accentTone: 'success',
        details,
      };
    case 'subscription_suspended':
      return {
        subject: `PrintFlow Manager — Subscription suspended for ${company}`,
        heading: 'Subscription suspended',
        summary: `The subscription for ${company} has been suspended by platform administration. Write access is currently restricted.`,
        nextAction: 'Please contact PrintFlow Manager support to resolve the account status and arrange reactivation.',
        accentTone: 'danger',
        details,
      };
    case 'subscription_reactivated':
      return {
        subject: `PrintFlow Manager — Subscription reactivated for ${company}`,
        heading: 'Subscription reactivated',
        summary: `Your subscription for ${company} on ${plan} has been reactivated.${periodEnd ? ` The current period runs through ${periodEnd}.` : ''}`,
        nextAction: 'Full workspace access corresponding to your active plan has been restored.',
        accentTone: 'success',
        details,
      };
    case 'subscription_expired':
      return {
        subject: `PrintFlow Manager — Subscription expired for ${company}`,
        heading: 'Subscription expired — read-only mode active',
        summary: `The subscription and grace period for ${company} have expired. Your workspace is currently in read-only mode so historical records remain safe.`,
        nextAction: 'Open your billing dashboard to start or renew a subscription and restore full access.',
        accentTone: 'danger',
        details,
      };
    case 'subscription_cancelled':
      return {
        subject: `PrintFlow Manager — Subscription cancelled for ${company}`,
        heading: 'Subscription cancelled',
        summary: `The subscription for ${company} has been cancelled. Your historical records remain protected in read-only mode.`,
        nextAction: 'Contact PrintFlow Manager support or visit the billing dashboard if you wish to restart your subscription.',
        accentTone: 'neutral',
        details,
      };
    case 'subscription_resumed':
      return {
        subject: `PrintFlow Manager — Subscription resumed for ${company}`,
        heading: 'Subscription resumed',
        summary: `The scheduled cancellation for ${company} on ${plan} has been withdrawn at no charge.${periodEnd ? ` Your current period remains through ${periodEnd} and has not been extended.` : ''}`,
        nextAction:
          data.renewalInvoicingEnabled === false
            ? 'No payment is required today. Your trial remains active until its original end date with no duplicate invoice created.'
            : 'No payment is required today. Automatic renewal invoicing has been re-enabled for your next billing period.',
        accentTone: 'success',
        details,
      };
    case 'payment_evidence_submitted':
      return {
        subject: `PrintFlow Manager — Payment submission received (pending verification)${invNo ? ` — ${invNo}` : ''}`,
        heading: 'Payment submission received — awaiting verification',
        summary: `We have received your manual payment submission${invNo ? ` for invoice ${invNo}` : ''}${amountLabel ? ` (${amountLabel})` : ''}. Your payment is pending verification and has not yet been approved or applied.`,
        nextAction: 'Our team will verify the submitted payment details and notify you once it is approved or if further information is needed.',
        accentTone: 'neutral',
        details,
      };
    case 'payment_approved':
      return {
        subject: `PrintFlow Manager — Payment approved${invNo ? ` — ${invNo}` : ''}`,
        heading: 'Payment approved',
        summary: `Your manual payment${amountLabel ? ` of ${amountLabel}` : ''}${invNo ? ` for invoice ${invNo}` : ''} has been verified and approved.`,
        nextAction: 'No further payment action is needed. Your updated invoice status is available in your billing dashboard.',
        accentTone: 'success',
        details,
      };
    case 'payment_allocated':
      return {
        subject: `PrintFlow Manager — Payment allocated to ${plan}`,
        heading: 'Payment applied to your subscription',
        summary: `Your approved payment${invNo ? ` (${invNo})` : ''} has been allocated to ${company}'s subscription on ${plan}${cycle}.${periodEnd ? ` Coverage extends through ${periodEnd}.` : ''}`,
        nextAction: 'You can review your active coverage dates and download your paid invoice PDF from the billing dashboard.',
        accentTone: 'success',
        details,
      };
    case 'payment_rejected':
      return {
        subject: `PrintFlow Manager — Payment submission rejected${invNo ? ` — ${invNo}` : ''}`,
        heading: 'Payment submission rejected',
        summary: `Your manual payment submission${invNo ? ` for invoice ${invNo}` : ''} could not be approved.${data.rejectionReason ? ` Reason: ${data.rejectionReason}` : ''}`,
        nextAction: 'Please review the reason above and submit corrected payment details through your billing dashboard.',
        accentTone: 'danger',
        details,
      };
    case 'payment_overdue':
      return {
        subject: `PrintFlow Manager — Payment overdue${invNo ? ` — ${invNo}` : ''}`,
        heading: 'Payment overdue',
        summary: `Payment${amountLabel ? ` of ${amountLabel}` : ''}${invNo ? ` for invoice ${invNo}` : ''} is past its recorded due date${dueDate ? ` (${dueDate})` : ''}.`,
        nextAction: 'Please complete payment and submit verification in the billing dashboard to prevent service disruption.',
        accentTone: 'danger',
        details,
      };
    case 'invoice_issued':
      return {
        subject: `PrintFlow Manager — Invoice issued${invNo ? `: ${invNo}` : ''}`,
        heading: 'New subscription invoice issued',
        summary: `Invoice${invNo ? ` ${invNo}` : ''}${amountLabel ? ` for ${amountLabel}` : ''} has been issued for ${company}${dueDate ? ` with a due date of ${dueDate}` : ''}.`,
        nextAction: 'Open your billing dashboard to download the invoice PDF, view payment instructions, and submit payment proof after paying.',
        accentTone: 'neutral',
        details,
      };
    case 'invoice_approaching_due_date':
      return {
        subject: `PrintFlow Manager — Invoice due soon${invNo ? `: ${invNo}` : ''}`,
        heading: 'Subscription invoice approaching due date',
        summary: `Invoice${invNo ? ` ${invNo}` : ''}${amountLabel ? ` for ${amountLabel}` : ''} is due soon${dueDate ? ` on ${dueDate}` : ''}.`,
        nextAction: 'Please arrange payment and upload proof in your billing dashboard before the due date.',
        accentTone: 'warning',
        details,
      };
    case 'invoice_overdue':
      return {
        subject: `PrintFlow Manager — Invoice overdue${invNo ? `: ${invNo}` : ''}`,
        heading: 'Subscription invoice is overdue',
        summary: `Invoice${invNo ? ` ${invNo}` : ''}${amountLabel ? ` for ${amountLabel}` : ''} is unpaid past its recorded due date${dueDate ? ` (${dueDate})` : ''}.`,
        nextAction: 'Open your billing dashboard to download the invoice and submit payment verification.',
        accentTone: 'danger',
        details,
      };
    case 'invoice_paid':
      return {
        subject: `PrintFlow Manager — Invoice marked as paid${invNo ? `: ${invNo}` : ''}`,
        heading: 'Invoice paid',
        summary: `Invoice${invNo ? ` ${invNo}` : ''}${amountLabel ? ` (${amountLabel})` : ''} has been marked as paid${paidDate ? ` on ${paidDate}` : ''}.`,
        nextAction: 'You can download the paid invoice PDF anytime from your billing dashboard.',
        accentTone: 'success',
        details,
      };
    case 'price_change_scheduled': {
      const prevLabel = data.previousAmount ? `${data.currency || 'MWK'} ${data.previousAmount}` : null;
      const effDate = data.effectiveFrom ? data.effectiveFrom.slice(0, 10) : 'a future date';
      if (prevLabel) details.push({ label: 'Previous price', value: prevLabel });
      if (amountLabel) details.push({ label: 'New price', value: amountLabel });
      details.push({ label: 'Effective date', value: effDate });
      if (data.grandfatherNote) details.push({ label: 'Your current price', value: data.grandfatherNote });
      return {
        subject: `PrintFlow Manager — Upcoming price change${data.planName ? `: ${data.planName}` : ''}`,
        heading: 'Scheduled subscription price change',
        summary: `The price for ${data.planName || 'your subscription plan'}${data.billingCycle ? ` (${data.billingCycle})` : ''} is scheduled to change${prevLabel ? ` from ${prevLabel}` : ''}${amountLabel ? ` to ${amountLabel}` : ''} effective ${effDate}.`,
        nextAction:
          data.grandfatherNote ||
          'Active subscriptions remain on their current price until the next renewal on or after the effective date.',
        accentTone: 'warning',
        details,
      };
    }
    case 'price_decrease_effective': {
      const prevLabel = data.previousAmount ? `${data.currency || 'MWK'} ${data.previousAmount}` : null;
      if (prevLabel) details.push({ label: 'Previous price', value: prevLabel });
      if (amountLabel) details.push({ label: 'New price', value: amountLabel });
      return {
        subject: `PrintFlow Manager — Price reduced${data.planName ? `: ${data.planName}` : ''}`,
        heading: 'Subscription price reduced',
        summary: `Good news — the price for ${data.planName || 'your subscription plan'}${data.billingCycle ? ` (${data.billingCycle})` : ''} has been reduced${prevLabel ? ` from ${prevLabel}` : ''}${amountLabel ? ` to ${amountLabel}` : ''}, effective immediately.`,
        nextAction: 'The lower price will apply automatically to new invoices and upcoming renewals.',
        accentTone: 'success',
        details,
      };
    }
    case 'renewal_upcoming': {
      const renewDate = formatDateLabel(data.renewalDate || data.periodEnd);
      if (renewDate) details.push({ label: 'Renewal date', value: renewDate });
      return {
        subject: `PrintFlow Manager — Upcoming renewal${daysRemaining !== null ? ` in ${daysRemaining} day${daysRemaining === 1 ? '' : 's'}` : ''}${invNo ? ` (${invNo})` : ''}`,
        heading: 'Your subscription renewal is coming up',
        summary: `Your subscription for ${company} on ${plan}${cycle} is scheduled to renew${renewDate ? ` on ${renewDate}` : ' soon'}${invNo ? `. Renewal invoice ${invNo}` : ''}${amountLabel ? ` (${amountLabel})` : ''}${invNo ? ' is available in your billing dashboard.' : '.'}`,
        nextAction: 'Review your renewal invoice and submit payment proof before the renewal date to avoid interruption.',
        accentTone: daysRemaining !== null && daysRemaining <= 1 ? 'danger' : 'warning',
        details,
      };
    }
    case 'refund_requested': {
      const refundLabel = formatAmountLabel(data.refundAmount || data.amount, data.currency);
      if (refundLabel) details.push({ label: 'Refund amount', value: refundLabel });
      return {
        subject: `PrintFlow Manager — Refund request received${invNo ? ` (${invNo})` : ''}`,
        heading: 'Refund request submitted for review',
        summary: `A refund request${refundLabel ? ` of ${refundLabel}` : ''} has been opened for ${company} and is awaiting independent approval.`,
        nextAction: 'You will receive another update once the refund has been reviewed and paid out.',
        accentTone: 'neutral',
        details,
      };
    }
    case 'refund_approved': {
      const refundLabel = formatAmountLabel(data.refundAmount || data.amount, data.currency);
      if (refundLabel) details.push({ label: 'Approved refund', value: refundLabel });
      return {
        subject: `PrintFlow Manager — Refund approved${invNo ? ` (${invNo})` : ''}`,
        heading: 'Refund approved',
        summary: `A refund${refundLabel ? ` of ${refundLabel}` : ''} for ${company} has been approved and is queued for manual payout.`,
        nextAction: 'We will notify you with the payout reference once the transfer is completed.',
        accentTone: 'success',
        details,
      };
    }
    case 'refund_rejected': {
      const refundLabel = formatAmountLabel(data.refundAmount || data.amount, data.currency);
      if (refundLabel) details.push({ label: 'Refund amount', value: refundLabel });
      if (data.rejectionReason) details.push({ label: 'Recorded reason', value: data.rejectionReason });
      return {
        subject: `PrintFlow Manager — Refund request declined${invNo ? ` (${invNo})` : ''}`,
        heading: 'Refund request declined',
        summary: `The refund request${refundLabel ? ` of ${refundLabel}` : ''} for ${company} was declined.${data.rejectionReason ? ` Reason: ${data.rejectionReason}` : ''}`,
        nextAction: 'Review the billing history or contact support if you have questions about this decision.',
        accentTone: 'warning',
        details,
      };
    }
    case 'refund_paid': {
      const refundLabel = formatAmountLabel(data.refundAmount || data.amount, data.currency);
      if (refundLabel) details.push({ label: 'Refund paid', value: refundLabel });
      if (data.payoutMethod) details.push({ label: 'Payout method', value: data.payoutMethod });
      if (data.payoutReference) details.push({ label: 'Payout reference', value: data.payoutReference });
      return {
        subject: `PrintFlow Manager — Refund paid${invNo ? ` (${invNo})` : ''}`,
        heading: 'Refund payout completed',
        summary: `Your refund${refundLabel ? ` of ${refundLabel}` : ''} for ${company} has been paid out${data.payoutReference ? ` (reference ${data.payoutReference})` : ''}.`,
        nextAction: 'View the completed refund record in your billing history.',
        accentTone: 'success',
        details,
      };
    }
    case 'payment_reversal_requested': {
      if (data.reversalReason) details.push({ label: 'Reason', value: data.reversalReason });
      return {
        subject: `PrintFlow Manager — Payment reversal under review${invNo ? ` (${invNo})` : ''}`,
        heading: 'Payment reversal requested',
        summary: `A reversal request for payment${invNo ? ` on invoice ${invNo}` : ''}${amountLabel ? ` (${amountLabel})` : ''} has been submitted for independent review.`,
        nextAction: 'Your billing history reflects this review status. No action is needed unless contacted by support.',
        accentTone: 'warning',
        details,
      };
    }
    case 'payment_reversal_approved': {
      if (data.reversalReason) details.push({ label: 'Reason', value: data.reversalReason });
      return {
        subject: `PrintFlow Manager — Payment reversed${invNo ? ` (${invNo})` : ''}`,
        heading: 'Payment has been reversed',
        summary: `A previously approved payment${invNo ? ` for invoice ${invNo}` : ''}${amountLabel ? ` (${amountLabel})` : ''} has been reversed.${data.reversalReason ? ` Reason: ${data.reversalReason}` : ''} Your subscription balance and access status have been updated.`,
        nextAction: 'Open your billing dashboard right away to review your current subscription status and settle any balance due.',
        accentTone: 'danger',
        details,
      };
    }
    case 'payment_reversal_rejected': {
      return {
        subject: `PrintFlow Manager — Payment reversal request declined${invNo ? ` (${invNo})` : ''}`,
        heading: 'Payment reversal request declined',
        summary: `The reversal review for payment${invNo ? ` on invoice ${invNo}` : ''}${amountLabel ? ` (${amountLabel})` : ''} was declined. Your approved payment remains intact.`,
        nextAction: 'No action is required.',
        accentTone: 'neutral',
        details,
      };
    }
    case 'quote_request_submitted': {
      if (data.requestNumber) details.push({ label: 'Request reference', value: data.requestNumber });
      if (data.seatCount && data.seatCount > 0) details.push({ label: 'Requested seats', value: String(data.seatCount) });
      if (data.requirementsSummary) details.push({ label: 'Summary', value: data.requirementsSummary });
      return {
        subject: `PrintFlow Manager — Custom quote request received${data.requestNumber ? ` (${data.requestNumber})` : ''}`,
        heading: 'Custom quote request received',
        summary: `We have received ${company}'s custom quote request${data.requestNumber ? ` (${data.requestNumber})` : ''}. Our team will review your requirements and prepare an itemized proposal.`,
        nextAction: 'Track your request status under Subscription & Billing → Quotes.',
        accentTone: 'neutral',
        details,
      };
    }
    case 'quote_sent':
    case 'quote_revised': {
      const qNo = data.quoteNumber || null;
      const rev = data.quoteRevision && data.quoteRevision > 1 ? ` (Rev ${data.quoteRevision})` : '';
      const qTotal = formatAmountLabel(data.quoteTotal || data.amount, data.currency);
      if (qNo) details.push({ label: 'Quote number', value: `${qNo}${rev}` });
      if (qTotal) details.push({ label: 'Total amount', value: qTotal });
      if (data.validUntil) details.push({ label: 'Valid until', value: data.validUntil.slice(0, 10) });
      const isRevised = eventType === 'quote_revised';
      return {
        subject: `PrintFlow Manager — ${isRevised ? 'Revised custom quote ready' : 'Custom quote ready'}${qNo ? ` (${qNo}${rev})` : ''}`,
        heading: isRevised ? 'Revised custom quote ready for review' : 'Custom quote ready for review',
        summary: isRevised
          ? `A revised custom quote${qNo ? ` ${qNo}${rev}` : ''} has been sent to ${company}. The previous revision has been superseded.`
          : `An approved custom quote${qNo ? ` ${qNo}` : ''} is ready for ${company} to review.`,
        nextAction: 'Open Subscription & Billing → Quotes to review the line items and terms, then accept or decline before the expiry date.',
        accentTone: 'neutral',
        details,
      };
    }
    case 'quote_accepted': {
      const qNo = data.quoteNumber || null;
      const qTotal = formatAmountLabel(data.quoteTotal || data.amount, data.currency);
      if (qNo) details.push({ label: 'Quote number', value: qNo });
      if (qTotal) details.push({ label: 'Invoice total', value: qTotal });
      return {
        subject: `PrintFlow Manager — Quote accepted & invoice issued${qNo ? ` (${qNo})` : ''}`,
        heading: 'Custom quote accepted',
        summary: `${company} accepted quote${qNo ? ` ${qNo}` : ''}. An invoice${invNo ? ` (${invNo})` : ''} has been issued for manual payment verification.`,
        nextAction: 'Open Subscription & Billing → Invoices & Payments to submit payment details and proof of transfer.',
        accentTone: 'success',
        details,
      };
    }
    case 'quote_declined': {
      const qNo = data.quoteNumber || null;
      if (qNo) details.push({ label: 'Quote number', value: qNo });
      if (data.declineReason) details.push({ label: 'Reason', value: data.declineReason });
      return {
        subject: `PrintFlow Manager — Custom quote declined${qNo ? ` (${qNo})` : ''}`,
        heading: 'Custom quote declined',
        summary: `Quote${qNo ? ` ${qNo}` : ''} for ${company} has been marked as declined.`,
        nextAction: 'Submit a new quote request anytime if your requirements change.',
        accentTone: 'warning',
        details,
      };
    }
    case 'quote_expiring_soon': {
      const qNo = data.quoteNumber || null;
      if (qNo) details.push({ label: 'Quote number', value: qNo });
      if (data.validUntil) details.push({ label: 'Expires on', value: data.validUntil.slice(0, 10) });
      return {
        subject: `PrintFlow Manager — Custom quote expiring soon${qNo ? ` (${qNo})` : ''}`,
        heading: 'Custom quote expiring soon',
        summary: `Quote${qNo ? ` ${qNo}` : ''} for ${company} will expire soon${data.daysRemaining != null ? ` (in ${data.daysRemaining} day${data.daysRemaining === 1 ? '' : 's'})` : ''}.`,
        nextAction: 'Open Subscription & Billing → Quotes to accept or request a revised proposal before expiry.',
        accentTone: 'warning',
        details,
      };
    }
    case 'quote_expired': {
      const qNo = data.quoteNumber || null;
      if (qNo) details.push({ label: 'Quote number', value: qNo });
      if (data.validUntil) details.push({ label: 'Expired on', value: data.validUntil.slice(0, 10) });
      return {
        subject: `PrintFlow Manager — Custom quote expired${qNo ? ` (${qNo})` : ''}`,
        heading: 'Custom quote expired',
        summary: `Quote${qNo ? ` ${qNo}` : ''} for ${company} has passed its validity date and can no longer be accepted.`,
        nextAction: 'Request a refreshed quote under Subscription & Billing → Quotes to continue.',
        accentTone: 'danger',
        details,
      };
    }
    case 'quote_renewal_due': {
      const qNo = data.quoteNumber || null;
      if (qNo) details.push({ label: 'Previous quote', value: qNo });
      if (data.renewalDate) details.push({ label: 'Current period ends', value: data.renewalDate.slice(0, 10) });
      return {
        subject: `PrintFlow Manager — Custom-term renewal review required`,
        heading: 'Custom-term renewal quote needed',
        summary: `${company}'s custom subscription term is approaching renewal${data.renewalDate ? ` on ${data.renewalDate.slice(0, 10)}` : ''}. Because your plan uses custom negotiated terms, a new approved quote is required before invoicing.`,
        nextAction: 'Submit a renewal quote request under Subscription & Billing → Quotes or await a renewal proposal from the platform team.',
        accentTone: 'warning',
        details,
      };
    }
  }
}

const TONE_ACCENT_COLOR: Record<TemplateDescriptor['accentTone'], string> = {
  neutral: '#0f5c5c',
  success: '#166534',
  warning: '#92400e',
  danger: '#991b1b',
};

export function renderSubscriptionNotificationTemplate(
  eventType: SubscriptionNotificationEventType,
  data: NotificationContextData
): RenderedNotificationTemplate {
  const desc = buildTemplateDescriptor(eventType, data);
  const subject = stripHeaderCtl(desc.subject, 255);
  const accent = TONE_ACCENT_COLOR[desc.accentTone];

  const textLines: string[] = [
    'PrintFlow Manager',
    '========================================',
    '',
    desc.heading,
    '',
    desc.summary,
  ];
  if (desc.details.length > 0) {
    textLines.push('', 'Details:');
    for (const row of desc.details) {
      textLines.push(`- ${row.label}: ${row.value}`);
    }
  }
  textLines.push(
    '',
    'Next action:',
    desc.nextAction,
    '',
    '---',
    'This is an essential transactional notification regarding your PrintFlow Manager subscription.'
  );

  const detailRowsHtml = desc.details
    .map(
      row =>
        `<tr><td style="padding:6px 12px 6px 0;color:#475569;font-size:13px;vertical-align:top;white-space:nowrap;">${escapeHtml(row.label)}</td>` +
        `<td style="padding:6px 0;color:#0f172a;font-size:13px;font-weight:600;vertical-align:top;">${escapeHtml(row.value)}</td></tr>`
    )
    .join('');

  const bodyHtml = [
    '<!doctype html>',
    '<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>',
    '<body style="margin:0;padding:24px;background:#f8fafc;font-family:Inter,-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif;color:#0f172a;">',
    '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:580px;margin:0 auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:8px;overflow:hidden;">',
    `<tr><td style="background:${accent};padding:16px 24px;color:#ffffff;font-size:15px;font-weight:600;">PrintFlow Manager</td></tr>`,
    '<tr><td style="padding:24px;">',
    `<h1 style="margin:0 0 12px;font-size:18px;line-height:1.35;color:#0f172a;">${escapeHtml(desc.heading)}</h1>`,
    `<p style="margin:0 0 16px;font-size:14px;line-height:1.55;color:#334155;">${escapeHtml(desc.summary)}</p>`,
    detailRowsHtml
      ? `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin:0 0 16px;padding:12px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:6px;">${detailRowsHtml}</table>`
      : '',
    `<p style="margin:0 0 4px;font-size:12px;font-weight:600;text-transform:uppercase;letter-spacing:0.04em;color:#475569;">Next action</p>`,
    `<p style="margin:0;font-size:14px;line-height:1.5;color:#334155;">${escapeHtml(desc.nextAction)}</p>`,
    '</td></tr>',
    '<tr><td style="padding:14px 24px;background:#f8fafc;border-top:1px solid #e2e8f0;font-size:12px;color:#64748b;">',
    'This is an essential transactional notification regarding your PrintFlow Manager subscription. Please do not reply with sensitive banking passwords or private credentials.',
    '</td></tr>',
    '</table></body></html>',
  ].join('');

  return { subject, bodyText: textLines.join('\n'), bodyHtml };
}

// ─── Recipient Resolution ────────────────────────────────────────────────────

/**
 * Resolves deduplicated recipients authorized to receive transactional billing
 * notices for a company:
 *   1. Subscription owner user email
 *   2. Active delegated company billing admins
 *   3. Fallback (if none found): active company Administrator members, then company email
 *
 * Invalid email addresses are preserved with `valid: false` so the outbox can
 * record a suppressed entry visible to platform admins instead of silently dropping it.
 * Optional marketing opt-outs NEVER suppress essential transactional notices.
 */
export async function resolveSubscriptionRecipients(
  tx: Queryable,
  companyId: number,
  options: { isEssential?: boolean } = {}
): Promise<ResolvedNotificationRecipient[]> {
  const candidates: Array<{
    rawEmail: string | null | undefined;
    userId: number | null;
    role: ResolvedNotificationRecipient['role'];
    displayName: string | null;
  }> = [];

  // 1. Subscription owner
  const ownerRes = await tx.query<{ id: number; email: string | null; display_name: string | null }>(
    `SELECT u.id, u.email, u.display_name
       FROM subscriptions s
       JOIN users u ON u.id = s.owner_user_id
      WHERE s.company_id = $1 AND u.is_active = TRUE
      LIMIT 1`,
    [companyId]
  );
  for (const r of ownerRes.rows) {
    candidates.push({
      rawEmail: r.email,
      userId: Number(r.id),
      role: 'owner',
      displayName: r.display_name,
    });
  }

  // 2. Active delegated company billing admins
  const billingRes = await tx.query<{ id: number; email: string | null; display_name: string | null }>(
    `SELECT u.id, u.email, u.display_name
       FROM company_billing_admins cba
       JOIN company_memberships m ON m.company_id = cba.company_id AND m.user_id = cba.user_id
       JOIN users u ON u.id = cba.user_id
      WHERE cba.company_id = $1
        AND cba.is_active = TRUE
        AND m.is_active = TRUE
        AND u.is_active = TRUE
      ORDER BY u.id ASC`,
    [companyId]
  );
  for (const r of billingRes.rows) {
    candidates.push({
      rawEmail: r.email,
      userId: Number(r.id),
      role: 'billing_admin',
      displayName: r.display_name,
    });
  }

  // 3. Fallback to active company Administrator / company profile email if no valid owner/billing admin yet
  const hasAnyValidPrimary = candidates.some(c => validateEmailAddress(c.rawEmail).valid);
  if (!hasAnyValidPrimary) {
    const adminRes = await tx.query<{ id: number; email: string | null; display_name: string | null }>(
      `SELECT u.id, u.email, u.display_name
         FROM company_memberships m
         JOIN users u ON u.id = m.user_id
        WHERE m.company_id = $1 AND m.role = 'Administrator' AND m.is_active = TRUE AND u.is_active = TRUE
        ORDER BY m.id ASC
        LIMIT 3`,
      [companyId]
    );
    for (const r of adminRes.rows) {
      candidates.push({
        rawEmail: r.email,
        userId: Number(r.id),
        role: 'company_admin',
        displayName: r.display_name,
      });
    }

    const compRes = await tx.query<{ email: string | null; name: string | null }>(
      `SELECT email, name FROM companies WHERE id = $1 LIMIT 1`,
      [companyId]
    );
    if (compRes.rows[0]?.email) {
      candidates.push({
        rawEmail: compRes.rows[0].email,
        userId: null,
        role: 'company_contact',
        displayName: compRes.rows[0].name,
      });
    }
  }

  // Deduplicate case-insensitively across valid addresses; keep invalid entries for visibility
  // (never silently discard malformed addresses). Note: essential notices ignore marketing prefs.
  void options.isEssential;
  const seen = new Set<string>();
  const resolved: ResolvedNotificationRecipient[] = [];

  for (const c of candidates) {
    const check = validateEmailAddress(c.rawEmail);
    if (!check.valid) {
      if (typeof c.rawEmail === 'string' && c.rawEmail.trim().length > 0) {
        const key = `invalid:${stripHeaderCtl(c.rawEmail, 120).toLowerCase()}`;
        if (!seen.has(key)) {
          seen.add(key);
          resolved.push({
            email: stripHeaderCtl(c.rawEmail, 255),
            userId: c.userId,
            role: c.role,
            displayName: c.displayName,
            valid: false,
            reason: check.reason || 'invalid_format',
          });
        }
      }
      continue;
    }
    if (seen.has(check.email)) continue;
    seen.add(check.email);
    resolved.push({
      email: check.email,
      userId: c.userId,
      role: c.role,
      displayName: c.displayName,
      valid: true,
    });
  }

  return resolved;
}

// ─── Transactional Outbox Enqueue (SAVEPOINT-isolated) ───────────────────────

export interface EnqueueNotificationParams {
  companyId: number;
  subscriptionId?: number | null;
  invoiceId?: number | null;
  paymentSubmissionId?: number | null;
  eventType: SubscriptionNotificationEventType;
  eventRef?: string | null;
  /** Stable per-business-event uniqueness prefix; combined with recipient email. */
  eventIdempotencyKey: string;
  data: NotificationContextData;
  isEssential?: boolean;
  /** Optional explicit recipient list (server-only internal callers/tests, never untrusted input). */
  recipients?: ResolvedNotificationRecipient[];
  maxAttempts?: number;
  /** Optional record reference for in-app billing notification deep links. */
  entityType?: string | null;
  entityId?: number | null;
  inAppLinkPath?: string | null;
  skipInApp?: boolean;
  /** Optional controllable clock timestamp for deterministic tests. */
  now?: Date;
}

export type InAppBillingNotificationCategory =
  | 'invoice'
  | 'renewal'
  | 'payment'
  | 'lifecycle'
  | 'refund'
  | 'reversal'
  | 'quote';

export type InAppBillingNotificationSeverity = 'info' | 'success' | 'warning' | 'danger';

export interface InAppBillingNotificationRow {
  id: number;
  companyId: number;
  subscriptionId: number | null;
  invoiceId: number | null;
  paymentSubmissionId: number | null;
  eventType: string;
  category: InAppBillingNotificationCategory;
  severity: InAppBillingNotificationSeverity;
  title: string;
  body: string;
  entityType: string | null;
  entityId: number | null;
  linkPath: string;
  isRead: boolean;
  readAt: string | null;
  createdAt: string;
}

function sanitizeRelativeBillingLink(raw: string | null | undefined, fallback: string): string {
  const candidate = String(raw ?? '').trim();
  if (!candidate) return fallback;
  if (!candidate.startsWith('/subscription-billing')) return fallback;
  if (/[\r\n\u0000-\u001f\u007f\\]/.test(candidate)) return fallback;
  if (/^(javascript|data|vbscript|https?):/i.test(candidate)) return fallback;
  return candidate.slice(0, 240);
}

function resolveInAppMeta(
  eventType: SubscriptionNotificationEventType,
  params: EnqueueNotificationParams,
  desc: TemplateDescriptor
): {
  category: InAppBillingNotificationCategory;
  severity: InAppBillingNotificationSeverity;
  entityType: string | null;
  entityId: number | null;
  linkPath: string;
} | null {
  const severity: InAppBillingNotificationSeverity =
    desc.accentTone === 'danger'
      ? 'danger'
      : desc.accentTone === 'warning'
        ? 'warning'
        : desc.accentTone === 'success'
          ? 'success'
          : 'info';

  const invId = params.invoiceId ?? null;
  const payId = params.paymentSubmissionId ?? null;
  const subId = params.subscriptionId ?? null;
  const defaultEntityType = params.entityType ?? (invId ? 'subscription_invoices' : payId ? 'subscription_payment_submissions' : subId ? 'subscriptions' : null);
  const defaultEntityId = params.entityId ?? invId ?? payId ?? subId ?? null;

  let category: InAppBillingNotificationCategory;
  let defaultLink = '/subscription-billing?tab=overview';

  if (eventType === 'renewal_upcoming') {
    category = 'renewal';
    defaultLink = invId
      ? `/subscription-billing?tab=billing&invoiceId=${invId}`
      : '/subscription-billing?tab=billing';
  } else if (
    eventType === 'invoice_issued' ||
    eventType === 'invoice_approaching_due_date' ||
    eventType === 'invoice_overdue' ||
    eventType === 'invoice_paid'
  ) {
    category = 'invoice';
    defaultLink = invId
      ? `/subscription-billing?tab=billing&invoiceId=${invId}`
      : '/subscription-billing?tab=billing';
  } else if (
    eventType === 'refund_requested' ||
    eventType === 'refund_approved' ||
    eventType === 'refund_rejected' ||
    eventType === 'refund_paid'
  ) {
    category = 'refund';
    defaultLink = defaultEntityId
      ? `/subscription-billing?tab=billing&section=refunds&refundId=${defaultEntityId}`
      : '/subscription-billing?tab=billing&section=refunds';
  } else if (
    eventType === 'payment_reversal_requested' ||
    eventType === 'payment_reversal_approved' ||
    eventType === 'payment_reversal_rejected'
  ) {
    category = 'reversal';
    defaultLink = defaultEntityId
      ? `/subscription-billing?tab=billing&section=reversals&reversalId=${defaultEntityId}`
      : '/subscription-billing?tab=billing&section=reversals';
  } else if (
    eventType === 'payment_approved' ||
    eventType === 'payment_rejected' ||
    eventType === 'payment_evidence_submitted' ||
    eventType === 'payment_overdue' ||
    eventType === 'payment_allocated'
  ) {
    category = 'payment';
    defaultLink = invId
      ? `/subscription-billing?tab=billing&invoiceId=${invId}`
      : '/subscription-billing?tab=billing';
  } else if (
    eventType === 'quote_request_submitted' ||
    eventType === 'quote_sent' ||
    eventType === 'quote_revised' ||
    eventType === 'quote_accepted' ||
    eventType === 'quote_declined' ||
    eventType === 'quote_expiring_soon' ||
    eventType === 'quote_expired' ||
    eventType === 'quote_renewal_due'
  ) {
    category = 'quote';
    defaultLink =
      eventType === 'quote_accepted' && invId
        ? `/subscription-billing?tab=billing&invoiceId=${invId}`
        : defaultEntityId && eventType !== 'quote_request_submitted' && eventType !== 'quote_renewal_due'
          ? `/subscription-billing?tab=quotes&quoteId=${defaultEntityId}`
          : '/subscription-billing?tab=quotes';
  } else {
    category = 'lifecycle';
    defaultLink =
      eventType === 'price_change_scheduled' || eventType === 'price_decrease_effective'
        ? '/subscription-billing?tab=plans'
        : '/subscription-billing?tab=overview';
  }

  return {
    category,
    severity,
    entityType: defaultEntityType,
    entityId: defaultEntityId,
    linkPath: sanitizeRelativeBillingLink(params.inAppLinkPath, defaultLink),
  };
}

export async function enqueueInAppBillingNotification(
  tx: Queryable,
  params: {
    companyId: number;
    subscriptionId?: number | null;
    invoiceId?: number | null;
    paymentSubmissionId?: number | null;
    eventType: string;
    category: InAppBillingNotificationCategory;
    severity: InAppBillingNotificationSeverity;
    title: string;
    body: string;
    entityType?: string | null;
    entityId?: number | null;
    linkPath: string;
    idempotencyKey: string;
    createdAt?: Date;
  }
): Promise<{ created: boolean }> {
  const safeLink = sanitizeRelativeBillingLink(params.linkPath, '/subscription-billing?tab=overview');
  const res = await tx.query<{ id: number }>(
    `INSERT INTO public.subscription_in_app_notifications (
       company_id, subscription_id, invoice_id, payment_submission_id,
       event_type, category, severity, title, body,
       entity_type, entity_id, link_path, idempotency_key, created_at
     ) VALUES (
       $1, $2, $3, $4,
       $5, $6, $7, $8, $9,
       $10, $11, $12, $13, COALESCE($14::timestamptz, NOW())
     )
     ON CONFLICT (idempotency_key) DO NOTHING
     RETURNING id`,
    [
      params.companyId,
      params.subscriptionId ?? null,
      params.invoiceId ?? null,
      params.paymentSubmissionId ?? null,
      stripHeaderCtl(params.eventType, 64),
      params.category,
      params.severity,
      stripHeaderCtl(params.title, 180),
      String(params.body || '').slice(0, 2000),
      params.entityType ? stripHeaderCtl(params.entityType, 64) : null,
      params.entityId ?? null,
      safeLink,
      stripHeaderCtl(params.idempotencyKey, 180),
      params.createdAt ? params.createdAt.toISOString() : null,
    ]
  );
  return { created: res.rows.length > 0 };
}

export async function listTenantInAppNotifications(
  tx: Queryable,
  params: {
    companyId: number;
    userId: number;
    unreadOnly?: boolean;
    limit?: number;
    offset?: number;
  }
): Promise<{ notifications: InAppBillingNotificationRow[]; unreadCount: number; total: number }> {
  const limit = Math.max(1, Math.min(100, params.limit ?? 30));
  const offset = Math.max(0, params.offset ?? 0);
  const unreadCond = params.unreadOnly ? 'AND r.notification_id IS NULL' : '';

  const countRes = await tx.query<{ total: string; unread: string }>(
    `SELECT COUNT(*)::text AS total,
            COUNT(*) FILTER (WHERE r.notification_id IS NULL)::text AS unread
       FROM public.subscription_in_app_notifications n
       LEFT JOIN public.subscription_in_app_notification_reads r
         ON r.notification_id = n.id AND r.user_id = $2 AND r.company_id = $1
      WHERE n.company_id = $1`,
    [params.companyId, params.userId]
  );

  const rowsRes = await tx.query<any>(
    `SELECT n.*,
            (r.notification_id IS NOT NULL) AS is_read,
            r.read_at
       FROM public.subscription_in_app_notifications n
       LEFT JOIN public.subscription_in_app_notification_reads r
         ON r.notification_id = n.id AND r.user_id = $2 AND r.company_id = $1
      WHERE n.company_id = $1 ${unreadCond}
      ORDER BY n.created_at DESC, n.id DESC
      LIMIT $3 OFFSET $4`,
    [params.companyId, params.userId, limit, offset]
  );

  return {
    notifications: rowsRes.rows.map((r: any) => ({
      id: Number(r.id),
      companyId: Number(r.company_id),
      subscriptionId: r.subscription_id ? Number(r.subscription_id) : null,
      invoiceId: r.invoice_id ? Number(r.invoice_id) : null,
      paymentSubmissionId: r.payment_submission_id ? Number(r.payment_submission_id) : null,
      eventType: String(r.event_type),
      category: String(r.category) as InAppBillingNotificationCategory,
      severity: String(r.severity) as InAppBillingNotificationSeverity,
      title: String(r.title),
      body: String(r.body),
      entityType: r.entity_type ?? null,
      entityId: r.entity_id ? Number(r.entity_id) : null,
      linkPath: String(r.link_path),
      isRead: Boolean(r.is_read),
      readAt: r.read_at ? new Date(r.read_at).toISOString() : null,
      createdAt: new Date(r.created_at).toISOString(),
    })),
    unreadCount: Number(countRes.rows[0]?.unread ?? 0),
    total: Number(countRes.rows[0]?.total ?? 0),
  };
}

export async function markTenantInAppNotificationRead(
  tx: Queryable,
  params: { companyId: number; userId: number; notificationId: number }
): Promise<{ marked: boolean; unreadCount: number }> {
  const exists = await tx.query<{ id: number }>(
    `SELECT id FROM public.subscription_in_app_notifications WHERE company_id = $1 AND id = $2 LIMIT 1`,
    [params.companyId, params.notificationId]
  );
  if (exists.rows.length === 0) {
    throw new AccountingError(404, 'Billing notification not found.', 'NOTIFICATION_NOT_FOUND');
  }
  await tx.query(
    `INSERT INTO public.subscription_in_app_notification_reads (notification_id, company_id, user_id, read_at)
     VALUES ($1, $2, $3, NOW())
     ON CONFLICT (notification_id, user_id) DO NOTHING`,
    [params.notificationId, params.companyId, params.userId]
  );
  const unreadRes = await tx.query<{ unread: string }>(
    `SELECT COUNT(*)::text AS unread
       FROM public.subscription_in_app_notifications n
       LEFT JOIN public.subscription_in_app_notification_reads r
         ON r.notification_id = n.id AND r.user_id = $2 AND r.company_id = $1
      WHERE n.company_id = $1 AND r.notification_id IS NULL`,
    [params.companyId, params.userId]
  );
  return { marked: true, unreadCount: Number(unreadRes.rows[0]?.unread ?? 0) };
}

export async function markAllTenantInAppNotificationsRead(
  tx: Queryable,
  params: { companyId: number; userId: number }
): Promise<{ markedCount: number }> {
  const res = await tx.query(
    `INSERT INTO public.subscription_in_app_notification_reads (notification_id, company_id, user_id, read_at)
     SELECT n.id, n.company_id, $2, NOW()
       FROM public.subscription_in_app_notifications n
       LEFT JOIN public.subscription_in_app_notification_reads r
         ON r.notification_id = n.id AND r.user_id = $2 AND r.company_id = $1
      WHERE n.company_id = $1 AND r.notification_id IS NULL
     ON CONFLICT (notification_id, user_id) DO NOTHING`,
    [params.companyId, params.userId]
  );
  return { markedCount: Number(res.rowCount ?? 0) };
}

async function resolveDefaultReplyTo(tx: Queryable): Promise<string | null> {
  try {
    const envReply = (process.env.SMTP_REPLY_TO || '').trim();
    if (envReply) return resolveReplyToFromEnv(null);
    const sellerRes = await tx.query<{ email: string | null }>(
      `SELECT email FROM platform_seller_profiles WHERE id = 1 LIMIT 1`
    );
    return resolveReplyToFromEnv(sellerRes.rows[0]?.email ?? null);
  } catch {
    return resolveReplyToFromEnv(null);
  }
}

/**
 * Enqueues one outbox row per deduplicated recipient using `SAVEPOINT` isolation.
 * A notification failure (e.g., template or DB constraint issue) rolls back ONLY
 * the savepoint and NEVER aborts the caller's financial or lifecycle transaction.
 */
export async function enqueueSubscriptionNotification(
  tx: Queryable,
  params: EnqueueNotificationParams
): Promise<{ enqueued: number; suppressed: number; skippedError: string | null }> {
  const spName = `sub_notif_sp_${crypto.randomBytes(4).toString('hex')}`;
  let savepointActive = false;
  try {
    await tx.query(`SAVEPOINT ${spName}`);
    savepointActive = true;

    const companyRes = await tx.query<{ name: string | null }>(
      `SELECT name FROM companies WHERE id = $1 LIMIT 1`,
      [params.companyId]
    );
    const enrichedData: NotificationContextData = {
      companyName: params.data.companyName ?? companyRes.rows[0]?.name ?? null,
      ...params.data,
    };

    const isEssential = params.isEssential !== false;
    const recipients =
      params.recipients && params.recipients.length > 0
        ? params.recipients
        : await resolveSubscriptionRecipients(tx, params.companyId, { isEssential });

    if (recipients.length === 0) {
      await tx.query(`RELEASE SAVEPOINT ${spName}`);
      return { enqueued: 0, suppressed: 0, skippedError: null };
    }

    const desc = buildTemplateDescriptor(params.eventType, enrichedData);
    const template = renderSubscriptionNotificationTemplate(params.eventType, enrichedData);
    const safePayload = sanitizePayloadForStorage(enrichedData);
    const replyTo = await resolveDefaultReplyTo(tx);
    const category = EVENT_CATEGORY_MAP[params.eventType];
    const maxAttempts = Math.max(1, Math.min(20, params.maxAttempts ?? DEFAULT_MAX_ATTEMPTS_ENV()));
    const eventRef = params.eventRef ? stripHeaderCtl(params.eventRef, 120) : null;
    const nowIso = params.now ? params.now.toISOString() : null;

    if (!params.skipInApp) {
      const inAppMeta = resolveInAppMeta(params.eventType, params, desc);
      if (inAppMeta) {
        const inAppKey = `inapp:${params.eventType}:${crypto
          .createHash('sha256')
          .update(`${params.companyId}:${params.eventIdempotencyKey}:${params.eventType}`)
          .digest('hex')
          .slice(0, 48)}`;
        await enqueueInAppBillingNotification(tx, {
          companyId: params.companyId,
          subscriptionId: params.subscriptionId ?? null,
          invoiceId: params.invoiceId ?? null,
          paymentSubmissionId: params.paymentSubmissionId ?? null,
          eventType: params.eventType,
          category: inAppMeta.category,
          severity: inAppMeta.severity,
          title: desc.heading,
          body: desc.summary,
          entityType: inAppMeta.entityType,
          entityId: inAppMeta.entityId,
          linkPath: inAppMeta.linkPath,
          idempotencyKey: inAppKey,
          createdAt: params.now,
        });
      }
    }

    let enqueued = 0;
    let suppressed = 0;
    const seenKeys = new Set<string>();

    for (const recipient of recipients) {
      const check = validateEmailAddress(recipient.email);
      const emailKey = (check.valid ? check.email : stripHeaderCtl(recipient.email, 255).toLowerCase()) || 'unknown';
      const idemKey = crypto
        .createHash('sha256')
        .update(`${params.eventIdempotencyKey}:${params.eventType}:${emailKey}`)
        .digest('hex');
      const fullKey = `${params.eventType}:${idemKey.slice(0, 48)}`;
      if (seenKeys.has(fullKey)) continue;
      seenKeys.add(fullKey);

      const status: OutboxDeliveryStatus = check.valid ? 'pending' : 'suppressed';
      const failureCategory: NotificationFailureCategory | null = check.valid ? null : 'invalid_recipient';
      const lastError = check.valid ? null : `Recipient email invalid (${check.reason || 'invalid_format'})`;
      const isPerm = !check.valid;

      const ins = await tx.query<{ id: number }>(
        `INSERT INTO public.subscription_notification_outbox (
           company_id, subscription_id, invoice_id, payment_submission_id,
           event_type, category, event_ref,
           recipient_email, recipient_user_id, recipient_role,
           is_essential, idempotency_key,
           subject, body_text, body_html, reply_to, payload_json,
           status, max_attempts, next_attempt_at, failure_category, last_error, is_permanent_failure
         ) VALUES (
           $1, $2, $3, $4,
           $5, $6, $7,
           $8, $9, $10,
           $11, $12,
           $13, $14, $15, $16, $17::jsonb,
           $18, $19, COALESCE($20::timestamptz, NOW()), $21, $22, $23
         )
         ON CONFLICT (idempotency_key) DO NOTHING
         RETURNING id`,
        [
          params.companyId,
          params.subscriptionId ?? null,
          params.invoiceId ?? null,
          params.paymentSubmissionId ?? null,
          params.eventType,
          category,
          eventRef,
          check.valid ? check.email : stripHeaderCtl(recipient.email, 255),
          recipient.userId ?? null,
          recipient.role,
          isEssential,
          fullKey,
          template.subject,
          template.bodyText,
          template.bodyHtml,
          replyTo,
          JSON.stringify(safePayload),
          status,
          maxAttempts,
          nowIso,
          failureCategory,
          lastError,
          isPerm,
        ]
      );
      if (ins.rows.length > 0) {
        if (check.valid) enqueued += 1;
        else suppressed += 1;
      }
    }

    await tx.query(`RELEASE SAVEPOINT ${spName}`);
    return { enqueued, suppressed, skippedError: null };
  } catch (err) {
    if (savepointActive) {
      await tx.query(`ROLLBACK TO SAVEPOINT ${spName}`).catch(() => {});
      await tx.query(`RELEASE SAVEPOINT ${spName}`).catch(() => {});
    }
    const safeErr = sanitizeNotificationError(err);
    console.error(`[sub-notifications] enqueue failed safely for ${params.eventType} (company=${params.companyId}): ${safeErr}`);
    return { enqueued: 0, suppressed: 0, skippedError: safeErr };
  }
}

// ─── Reminder Sweep (approaching expiry, due soon, overdue) ──────────────────

export async function enqueueDueSubscriptionReminders(
  tx: Queryable,
  companyId: number,
  now: Date = new Date(),
  options: { renewalNoticeDays?: number } = {}
): Promise<{ enqueued: number }> {
  let enqueued = 0;
  const nowMs = now.getTime();
  const renewalNoticeDays = options.renewalNoticeDays ?? getRenewalNoticeDays();

  const subRes = await tx.query<any>(
    `SELECT s.id, s.status, s.billing_cycle, s.trial_ends_at,
            s.current_period_start, s.current_period_end,
            s.grace_ends_at, s.cancel_at_period_end,
            s.pending_plan_id, s.pending_billing_cycle,
            sp.display_name AS plan_display_name, sp.name AS plan_name,
            sp.is_quote_only AS plan_is_quote_only,
            psp.display_name AS pending_plan_display_name, psp.name AS pending_plan_name
       FROM subscriptions s
       JOIN subscription_plans sp ON sp.id = s.plan_id
       LEFT JOIN subscription_plans psp ON psp.id = s.pending_plan_id
      WHERE s.company_id = $1
      LIMIT 1`,
    [companyId]
  );

  if (subRes.rows.length > 0) {
    const sub = subRes.rows[0];
    const planName = String(sub.plan_display_name || sub.plan_name || 'Subscription');

    if (sub.status === 'trial' && sub.trial_ends_at) {
      const endsAt = new Date(sub.trial_ends_at);
      const msLeft = endsAt.getTime() - nowMs;
      const daysLeft = diffCalendarDaysInZone(endsAt, now, BILLING_TIMEZONE);
      if (msLeft > 0 && daysLeft <= TRIAL_APPROACHING_EXPIRY_DAYS) {
        const res = await enqueueSubscriptionNotification(tx, {
          companyId,
          subscriptionId: Number(sub.id),
          eventType: 'trial_approaching_expiry',
          eventRef: `SUB-${sub.id}`,
          eventIdempotencyKey: `sub:${sub.id}:trial_approaching:${getZonedDateKey(endsAt, BILLING_TIMEZONE)}`,
          now,
          data: {
            planName,
            billingCycle: sub.billing_cycle,
            trialEndsAt: endsAt.toISOString(),
            daysRemaining: Math.max(0, daysLeft),
          },
        });
        enqueued += res.enqueued;
      }
    }

    if (sub.status === 'grace' && sub.grace_ends_at) {
      const endsAt = new Date(sub.grace_ends_at);
      const msLeft = endsAt.getTime() - nowMs;
      const daysLeft = diffCalendarDaysInZone(endsAt, now, BILLING_TIMEZONE);
      if (msLeft > 0 && daysLeft <= GRACE_APPROACHING_EXPIRY_DAYS) {
        const res = await enqueueSubscriptionNotification(tx, {
          companyId,
          subscriptionId: Number(sub.id),
          eventType: 'grace_period_approaching_expiry',
          eventRef: `SUB-${sub.id}`,
          eventIdempotencyKey: `sub:${sub.id}:grace_approaching:${getZonedDateKey(endsAt, BILLING_TIMEZONE)}`,
          now,
          data: {
            planName,
            billingCycle: sub.billing_cycle,
            graceEndsAt: endsAt.toISOString(),
            daysRemaining: Math.max(0, daysLeft),
          },
        });
        enqueued += res.enqueued;
      }
    }

    // Advance renewal notice for active, non-cancelled subscriptions using Africa/Blantyre day boundaries.
    const periodStart = sub.current_period_start ? new Date(sub.current_period_start) : null;
    const periodEnd = sub.current_period_end ? new Date(sub.current_period_end) : null;
    const hasPrepaidFuture =
      periodStart &&
      periodEnd &&
      periodStart.getTime() > nowMs &&
      periodEnd.getTime() > periodStart.getTime();
    if (
      sub.status === 'active' &&
      !Boolean(sub.cancel_at_period_end) &&
      periodEnd &&
      !Number.isNaN(periodEnd.getTime()) &&
      !hasPrepaidFuture &&
      !Boolean(sub.plan_is_quote_only) &&
      sub.billing_cycle !== 'custom'
    ) {
      const daysLeft = diffCalendarDaysInZone(periodEnd, now, BILLING_TIMEZONE);
      if (daysLeft >= 0 && daysLeft <= renewalNoticeDays) {
        const bucket = daysLeft <= 1 ? '1d' : daysLeft <= 3 ? '3d' : 'advance';
        const periodEndKey = getZonedDateKey(periodEnd, BILLING_TIMEZONE);
        // Attach the renewal invoice if one was already generated for this period
        const renInvRes = await tx.query<{ id: number; invoice_number: string; total_amount: string; currency: string }>(
          `SELECT id, invoice_number, total_amount, currency
             FROM subscription_invoices
            WHERE company_id = $1
              AND subscription_id = $2
              AND invoice_type = 'renewal'
              AND status NOT IN ('void', 'cancelled')
              AND renewal_period_start = $3::timestamptz
            ORDER BY id DESC
            LIMIT 1`,
          [companyId, Number(sub.id), periodEnd.toISOString()]
        );
        const renInv = renInvRes.rows[0] ?? null;
        // Never send a renewal reminder if this upcoming period is already paid.
        if (!renInv) {
          // Check if no invoice exists yet, still send the advance notice unless a paid renewal covers it
          const res = await enqueueSubscriptionNotification(tx, {
            companyId,
            subscriptionId: Number(sub.id),
            eventType: 'renewal_upcoming',
            eventRef: `SUB-${sub.id}`,
            eventIdempotencyKey: `sub:${sub.id}:renewal_notice:${periodEndKey}:${bucket}`,
            now,
            data: {
              planName: String(sub.pending_plan_display_name || sub.pending_plan_name || planName),
              billingCycle: sub.pending_billing_cycle || sub.billing_cycle,
              periodEnd: periodEnd.toISOString(),
              renewalDate: periodEnd.toISOString(),
              daysRemaining: daysLeft,
            },
          });
          enqueued += res.enqueued;
        } else {
          const paidCheck = await tx.query<{ status: string }>(
            `SELECT status FROM subscription_invoices WHERE id = $1 LIMIT 1`,
            [renInv.id]
          );
          if (paidCheck.rows[0]?.status !== 'paid' && paidCheck.rows[0]?.status !== 'pending_verification') {
            const res = await enqueueSubscriptionNotification(tx, {
              companyId,
              subscriptionId: Number(sub.id),
              invoiceId: Number(renInv.id),
              eventType: 'renewal_upcoming',
              eventRef: String(renInv.invoice_number),
              eventIdempotencyKey: `sub:${sub.id}:renewal_notice:${periodEndKey}:${bucket}`,
              now,
              data: {
                planName: String(sub.pending_plan_display_name || sub.pending_plan_name || planName),
                billingCycle: sub.pending_billing_cycle || sub.billing_cycle,
                invoiceNumber: renInv.invoice_number,
                amount: String(renInv.total_amount),
                currency: String(renInv.currency || 'MWK'),
                periodEnd: periodEnd.toISOString(),
                renewalDate: periodEnd.toISOString(),
                daysRemaining: daysLeft,
              },
            });
            enqueued += res.enqueued;
          }
        }
      }
    }
  }

  // Invoice reminders — strictly skip pending_verification/paid/void/cancelled/reversed so we never send contradictory nudges
  const invRes = await tx.query<any>(
    `SELECT i.id, i.subscription_id, i.invoice_number, i.invoice_type, i.billing_cycle,
            i.currency, i.total_amount, i.status, i.due_at,
            sp.display_name AS plan_display_name, sp.name AS plan_name
       FROM subscription_invoices i
       LEFT JOIN subscription_plans sp ON sp.id = i.plan_id
      WHERE i.company_id = $1
        AND i.status IN ('open', 'rejected', 'partially_paid')
        AND i.due_at IS NOT NULL
      ORDER BY i.id ASC
      LIMIT 50`,
    [companyId]
  );

  for (const inv of invRes.rows) {
    const dueAt = new Date(inv.due_at);
    if (Number.isNaN(dueAt.getTime())) continue;
    const daysLeft = diffCalendarDaysInZone(dueAt, now, BILLING_TIMEZONE);
    const dueDateKey = getZonedDateKey(dueAt, BILLING_TIMEZONE);
    const commonData: NotificationContextData = {
      planName: inv.plan_display_name || inv.plan_name || null,
      billingCycle: inv.billing_cycle,
      invoiceNumber: inv.invoice_number,
      invoiceType: inv.invoice_type,
      amount: String(inv.total_amount),
      currency: String(inv.currency || 'MWK'),
      dueAt: dueAt.toISOString(),
    };

    if (daysLeft >= 0 && daysLeft <= INVOICE_APPROACHING_DUE_DAYS) {
      const res = await enqueueSubscriptionNotification(tx, {
        companyId,
        subscriptionId: Number(inv.subscription_id),
        invoiceId: Number(inv.id),
        eventType: 'invoice_approaching_due_date',
        eventRef: String(inv.invoice_number),
        eventIdempotencyKey: `inv:${inv.id}:approaching:${dueDateKey}`,
        now,
        data: { ...commonData, daysRemaining: daysLeft },
      });
      enqueued += res.enqueued;
    } else if (daysLeft < 0) {
      const invOverdue = await enqueueSubscriptionNotification(tx, {
        companyId,
        subscriptionId: Number(inv.subscription_id),
        invoiceId: Number(inv.id),
        eventType: 'invoice_overdue',
        eventRef: String(inv.invoice_number),
        eventIdempotencyKey: `inv:${inv.id}:overdue:${dueDateKey}`,
        now,
        data: commonData,
      });
      const payOverdue = await enqueueSubscriptionNotification(tx, {
        companyId,
        subscriptionId: Number(inv.subscription_id),
        invoiceId: Number(inv.id),
        eventType: 'payment_overdue',
        eventRef: String(inv.invoice_number),
        eventIdempotencyKey: `pay_overdue:inv:${inv.id}:${dueDateKey}`,
        now,
        data: commonData,
      });
      enqueued += invOverdue.enqueued + payOverdue.enqueued;
    }
  }

  return { enqueued };
}

// ─── Outbox Worker (runs strictly outside financial transactions) ────────────

interface ClaimedOutboxRow {
  id: number;
  company_id: number;
  event_type: SubscriptionNotificationEventType;
  recipient_email: string;
  reply_to: string | null;
  subject: string;
  body_text: string;
  body_html: string;
  idempotency_key: string;
  attempt_count: number;
  max_attempts: number;
  attempt_history: NotificationAttemptEntry[] | null;
}

export async function claimAndProcessNotificationBatch(
  db: ServerDatabase,
  options: {
    workerId?: string;
    batchSize?: number;
    claimTtlMs?: number;
    sender?: SubscriptionEmailSender;
    retryBaseMs?: number;
    now?: Date;
  } = {}
): Promise<NotificationWorkerSummary> {
  const summary: NotificationWorkerSummary = {
    claimed: 0,
    sent: 0,
    failedRetryable: 0,
    failedPermanent: 0,
    skippedUnconfigured: 0,
    suppressed: 0,
  };

  const workerId = stripHeaderCtl(options.workerId || `worker-${process.pid}-${crypto.randomBytes(3).toString('hex')}`, 128);
  const batchSize = Math.max(1, Math.min(100, options.batchSize ?? DEFAULT_BATCH_SIZE));
  const claimTtlMs = Math.max(5_000, options.claimTtlMs ?? DEFAULT_CLAIM_TTL_MS);
  const sender = options.sender ?? defaultSmtpEmailSender;
  const now = options.now ?? new Date();
  const claimUntilIso = new Date(now.getTime() + claimTtlMs).toISOString();
  const providerConfigured = sender.isConfigured();

  // Step 1: Atomically claim due rows (including stale leases left by crashed/restarted workers)
  const claimedRows = await db.withSystemDb(async tx => {
    const res = await tx.query<ClaimedOutboxRow>(
      `SELECT id, company_id, event_type, recipient_email, reply_to,
              subject, body_text, body_html, idempotency_key,
              attempt_count, max_attempts, attempt_history
         FROM public.subscription_notification_outbox
        WHERE (
                status IN ('pending', 'failed_retryable')
                AND next_attempt_at <= $1::timestamptz
              )
           OR (
                $2::boolean = TRUE
                AND status = 'skipped_unconfigured'
                AND next_attempt_at <= $1::timestamptz
              )
           OR (
                status = 'processing'
                AND (locked_until IS NULL OR locked_until <= $1::timestamptz)
              )
        ORDER BY next_attempt_at ASC, id ASC
        LIMIT $3
        FOR UPDATE SKIP LOCKED`,
      [now.toISOString(), providerConfigured, batchSize]
    );

    if (res.rows.length > 0) {
      await tx.query(
        `UPDATE public.subscription_notification_outbox
            SET status = 'processing',
                locked_by = $2,
                locked_until = $3::timestamptz
          WHERE id = ANY($1::bigint[])`,
        [res.rows.map(r => Number(r.id)), workerId, claimUntilIso]
      );
    }
    return res.rows;
  });

  summary.claimed = claimedRows.length;
  if (claimedRows.length === 0) return summary;

  // Step 2: Deliver outside DB transaction; never hold locks across network I/O
  for (const row of claimedRows) {
    const rowId = Number(row.id);
    const attemptAtIso = now.toISOString();
    const existingHistory = Array.isArray(row.attempt_history) ? [...row.attempt_history] : [];

    // Validate recipient strictly before invoking provider
    const emailCheck = validateEmailAddress(row.recipient_email);
    if (!emailCheck.valid) {
      const errMsg = `Invalid recipient email (${emailCheck.reason || 'invalid_format'})`;
      const entry: NotificationAttemptEntry = {
        attempt: Number(row.attempt_count || 0) + 1,
        at: attemptAtIso,
        outcome: 'suppressed',
        provider: sender.providerName,
        failureCategory: 'invalid_recipient',
        error: errMsg,
      };
      await db.withSystemDb(tx =>
        tx.query(
          `UPDATE public.subscription_notification_outbox
              SET status = 'suppressed',
                  attempt_count = $3,
                  last_attempt_at = $4::timestamptz,
                  locked_until = NULL,
                  locked_by = NULL,
                  failure_category = 'invalid_recipient',
                  last_error = $5,
                  is_permanent_failure = TRUE,
                  attempt_history = $6::jsonb
            WHERE id = $1 AND locked_by = $2`,
          [rowId, workerId, entry.attempt, attemptAtIso, errMsg, JSON.stringify([...existingHistory, entry].slice(-25))]
        )
      );
      summary.suppressed += 1;
      continue;
    }

    // Fail safely when provider is unconfigured — NEVER claim sent!
    if (!providerConfigured) {
      const statusInfo = sender.getStatus();
      const errMsg = `Email provider not configured (${statusInfo.missingEnv.join(', ') || 'missing sender config'})`;
      const nextRetryIso = new Date(now.getTime() + UNCONFIGURED_RECHECK_MS).toISOString();
      const entry: NotificationAttemptEntry = {
        attempt: Number(row.attempt_count || 0),
        at: attemptAtIso,
        outcome: 'skipped_unconfigured',
        provider: sender.providerName,
        failureCategory: 'unconfigured',
        error: errMsg,
        nextRetryAt: nextRetryIso,
      };
      await db.withSystemDb(tx =>
        tx.query(
          `UPDATE public.subscription_notification_outbox
              SET status = 'skipped_unconfigured',
                  last_attempt_at = $3::timestamptz,
                  next_attempt_at = $4::timestamptz,
                  locked_until = NULL,
                  locked_by = NULL,
                  provider = $5,
                  failure_category = 'unconfigured',
                  last_error = $6,
                  is_permanent_failure = FALSE,
                  attempt_history = $7::jsonb
            WHERE id = $1 AND locked_by = $2`,
          [
            rowId,
            workerId,
            attemptAtIso,
            nextRetryIso,
            sender.providerName,
            errMsg,
            JSON.stringify([...existingHistory, entry].slice(-25)),
          ]
        )
      );
      summary.skippedUnconfigured += 1;
      continue;
    }

    const nextAttemptNumber = Number(row.attempt_count || 0) + 1;
    let result: NotificationSendResult;
    try {
      result = await sender.send({
        outboxId: rowId,
        to: emailCheck.email,
        replyTo: row.reply_to,
        subject: stripHeaderCtl(row.subject, 255),
        text: row.body_text,
        html: row.body_html,
        idempotencyKey: row.idempotency_key,
        eventType: row.event_type,
      });
    } catch (err) {
      result = {
        ok: false,
        provider: sender.providerName,
        failureCategory: classifyEmailError(err),
        error: sanitizeNotificationError(err),
      };
    }

    if (result.ok) {
      const msgId = result.providerMessageId ? stripHeaderCtl(result.providerMessageId, 255) : null;
      const entry: NotificationAttemptEntry = {
        attempt: nextAttemptNumber,
        at: attemptAtIso,
        outcome: 'sent',
        provider: result.provider || sender.providerName,
        providerMessageId: msgId,
      };
      await db.withSystemDb(tx =>
        tx.query(
          `UPDATE public.subscription_notification_outbox
              SET status = 'sent',
                  attempt_count = $3,
                  last_attempt_at = $4::timestamptz,
                  sent_at = $4::timestamptz,
                  locked_until = NULL,
                  locked_by = NULL,
                  provider = $5,
                  provider_message_id = $6,
                  failure_category = NULL,
                  last_error = NULL,
                  is_permanent_failure = FALSE,
                  attempt_history = $7::jsonb
            WHERE id = $1 AND locked_by = $2`,
          [
            rowId,
            workerId,
            nextAttemptNumber,
            attemptAtIso,
            result.provider || sender.providerName,
            msgId,
            JSON.stringify([...existingHistory, entry].slice(-25)),
          ]
        )
      );
      summary.sent += 1;
      continue;
    }

    // Handle failure: unconfigured vs permanent vs max_attempts exhausted vs retryable
    const category = result.failureCategory || 'unknown';
    const safeErr = sanitizeNotificationError(result.error || 'Provider rejected email');

    if (category === 'unconfigured') {
      const nextRetryIso = new Date(now.getTime() + UNCONFIGURED_RECHECK_MS).toISOString();
      const entry: NotificationAttemptEntry = {
        attempt: Number(row.attempt_count || 0),
        at: attemptAtIso,
        outcome: 'skipped_unconfigured',
        provider: result.provider || sender.providerName,
        failureCategory: 'unconfigured',
        error: safeErr,
        nextRetryAt: nextRetryIso,
      };
      await db.withSystemDb(tx =>
        tx.query(
          `UPDATE public.subscription_notification_outbox
              SET status = 'skipped_unconfigured',
                  last_attempt_at = $3::timestamptz,
                  next_attempt_at = $4::timestamptz,
                  locked_until = NULL,
                  locked_by = NULL,
                  provider = $5,
                  failure_category = 'unconfigured',
                  last_error = $6,
                  is_permanent_failure = FALSE,
                  attempt_history = $7::jsonb
            WHERE id = $1 AND locked_by = $2`,
          [rowId, workerId, attemptAtIso, nextRetryIso, result.provider || sender.providerName, safeErr, JSON.stringify([...existingHistory, entry].slice(-25))]
        )
      );
      summary.skippedUnconfigured += 1;
      continue;
    }

    const maxAttempts = Math.max(1, Number(row.max_attempts || 5));
    const isPermanent =
      category === 'permanent' || category === 'invalid_recipient' || nextAttemptNumber >= maxAttempts;

    if (isPermanent) {
      const entry: NotificationAttemptEntry = {
        attempt: nextAttemptNumber,
        at: attemptAtIso,
        outcome: 'failed_permanent',
        provider: result.provider || sender.providerName,
        failureCategory: category,
        error: safeErr,
      };
      await db.withSystemDb(tx =>
        tx.query(
          `UPDATE public.subscription_notification_outbox
              SET status = 'failed_permanent',
                  attempt_count = $3,
                  last_attempt_at = $4::timestamptz,
                  locked_until = NULL,
                  locked_by = NULL,
                  provider = $5,
                  failure_category = $6,
                  last_error = $7,
                  is_permanent_failure = TRUE,
                  attempt_history = $8::jsonb
            WHERE id = $1 AND locked_by = $2`,
          [
            rowId,
            workerId,
            nextAttemptNumber,
            attemptAtIso,
            result.provider || sender.providerName,
            category,
            safeErr,
            JSON.stringify([...existingHistory, entry].slice(-25)),
          ]
        )
      );
      summary.failedPermanent += 1;
    } else {
      const delayMs = computeRetryDelayMs(nextAttemptNumber, options.retryBaseMs);
      const nextRetryIso = new Date(now.getTime() + delayMs).toISOString();
      const entry: NotificationAttemptEntry = {
        attempt: nextAttemptNumber,
        at: attemptAtIso,
        outcome: 'failed_retryable',
        provider: result.provider || sender.providerName,
        failureCategory: category,
        error: safeErr,
        nextRetryAt: nextRetryIso,
      };
      await db.withSystemDb(tx =>
        tx.query(
          `UPDATE public.subscription_notification_outbox
              SET status = 'failed_retryable',
                  attempt_count = $3,
                  last_attempt_at = $4::timestamptz,
                  next_attempt_at = $5::timestamptz,
                  locked_until = NULL,
                  locked_by = NULL,
                  provider = $6,
                  failure_category = $7,
                  last_error = $8,
                  is_permanent_failure = FALSE,
                  attempt_history = $9::jsonb
            WHERE id = $1 AND locked_by = $2`,
          [
            rowId,
            workerId,
            nextAttemptNumber,
            attemptAtIso,
            nextRetryIso,
            result.provider || sender.providerName,
            category,
            safeErr,
            JSON.stringify([...existingHistory, entry].slice(-25)),
          ]
        )
      );
      summary.failedRetryable += 1;
    }

    console.error(
      `[sub-notifications] delivery ${isPermanent ? 'failed permanently' : 'scheduled retry'} ` +
        `outbox=#${rowId} event=${row.event_type} category=${category}: ${safeErr}`
    );
  }

  return summary;
}

// ─── Platform-Admin Monitoring & Manual Retry ────────────────────────────────

function mapOutboxRow(row: any, includeBody = false): NotificationOutboxRecord {
  const rec: NotificationOutboxRecord = {
    id: Number(row.id),
    companyId: Number(row.company_id),
    companyName: row.company_name ?? null,
    subscriptionId: row.subscription_id ? Number(row.subscription_id) : null,
    invoiceId: row.invoice_id ? Number(row.invoice_id) : null,
    paymentSubmissionId: row.payment_submission_id ? Number(row.payment_submission_id) : null,
    eventType: String(row.event_type) as SubscriptionNotificationEventType,
    category: String(row.category) as SubscriptionNotificationCategory,
    eventRef: row.event_ref ?? null,
    recipientEmail: String(row.recipient_email),
    recipientUserId: row.recipient_user_id ? Number(row.recipient_user_id) : null,
    recipientRole: row.recipient_role ?? null,
    isEssential: Boolean(row.is_essential),
    idempotencyKey: String(row.idempotency_key),
    subject: String(row.subject),
    replyTo: row.reply_to ?? null,
    payloadJson: row.payload_json && typeof row.payload_json === 'object' ? row.payload_json : {},
    status: String(row.status) as OutboxDeliveryStatus,
    attemptCount: Number(row.attempt_count || 0),
    maxAttempts: Number(row.max_attempts || 5),
    lastAttemptAt: row.last_attempt_at ? new Date(row.last_attempt_at).toISOString() : null,
    nextAttemptAt: row.next_attempt_at ? new Date(row.next_attempt_at).toISOString() : null,
    lockedUntil: row.locked_until ? new Date(row.locked_until).toISOString() : null,
    lockedBy: row.locked_by ?? null,
    sentAt: row.sent_at ? new Date(row.sent_at).toISOString() : null,
    provider: row.provider ?? null,
    providerMessageId: row.provider_message_id ?? null,
    failureCategory: row.failure_category ?? null,
    lastError: row.last_error ?? null,
    isPermanentFailure: Boolean(row.is_permanent_failure),
    attemptHistory: Array.isArray(row.attempt_history) ? row.attempt_history : [],
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  };
  if (includeBody) {
    rec.bodyText = String(row.body_text || '');
  }
  return rec;
}

export async function getPlatformNotificationSummary(tx: Queryable): Promise<NotificationSummaryCounts> {
  const res = await tx.query<{ status: string; cnt: string }>(
    `SELECT status, COUNT(*)::text AS cnt
       FROM public.subscription_notification_outbox
      GROUP BY status`
  );
  const counts: NotificationSummaryCounts = {
    total: 0,
    pending: 0,
    processing: 0,
    sent: 0,
    failedRetryable: 0,
    failedPermanent: 0,
    skippedUnconfigured: 0,
    suppressed: 0,
  };
  for (const r of res.rows) {
    const n = Number(r.cnt || 0);
    counts.total += n;
    switch (r.status) {
      case 'pending': counts.pending += n; break;
      case 'processing': counts.processing += n; break;
      case 'sent': counts.sent += n; break;
      case 'failed_retryable': counts.failedRetryable += n; break;
      case 'failed_permanent': counts.failedPermanent += n; break;
      case 'skipped_unconfigured': counts.skippedUnconfigured += n; break;
      case 'suppressed': counts.suppressed += n; break;
    }
  }
  return counts;
}

export async function listPlatformNotifications(
  tx: Queryable,
  params: {
    page: number;
    limit: number;
    offset: number;
    status?: string | null;
    category?: string | null;
    eventType?: string | null;
    companyId?: number | null;
    permanentOnly?: boolean;
  }
): Promise<{ notifications: NotificationOutboxRecord[]; total: number }> {
  const where: string[] = [];
  const args: unknown[] = [];

  if (params.status) {
    args.push(params.status);
    where.push(`n.status = $${args.length}`);
  }
  if (params.category) {
    args.push(params.category);
    where.push(`n.category = $${args.length}`);
  }
  if (params.eventType) {
    args.push(params.eventType);
    where.push(`n.event_type = $${args.length}`);
  }
  if (params.companyId) {
    args.push(params.companyId);
    where.push(`n.company_id = $${args.length}`);
  }
  if (params.permanentOnly) {
    where.push(`n.is_permanent_failure = TRUE`);
  }

  const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
  const countRes = await tx.query<{ cnt: string }>(
    `SELECT COUNT(*)::text AS cnt FROM public.subscription_notification_outbox n ${whereSql}`,
    args
  );
  const rowsRes = await tx.query<any>(
    `SELECT n.id, n.company_id, c.name AS company_name, n.subscription_id, n.invoice_id,
            n.payment_submission_id, n.event_type, n.category, n.event_ref,
            n.recipient_email, n.recipient_user_id, n.recipient_role, n.is_essential,
            n.idempotency_key, n.subject, n.reply_to, n.payload_json,
            n.status, n.attempt_count, n.max_attempts, n.last_attempt_at,
            n.next_attempt_at, n.locked_until, n.locked_by, n.sent_at,
            n.provider, n.provider_message_id, n.failure_category, n.last_error,
            n.is_permanent_failure, n.attempt_history, n.created_at, n.updated_at
       FROM public.subscription_notification_outbox n
       LEFT JOIN companies c ON c.id = n.company_id
       ${whereSql}
      ORDER BY n.id DESC
      LIMIT $${args.length + 1} OFFSET $${args.length + 2}`,
    [...args, params.limit, params.offset]
  );

  return {
    notifications: rowsRes.rows.map((r: any) => mapOutboxRow(r, false)),
    total: Number(countRes.rows[0]?.cnt ?? 0),
  };
}

export async function getPlatformNotificationDetail(
  tx: Queryable,
  notificationId: number
): Promise<NotificationOutboxRecord> {
  const res = await tx.query<any>(
    `SELECT n.*, c.name AS company_name
       FROM public.subscription_notification_outbox n
       LEFT JOIN companies c ON c.id = n.company_id
      WHERE n.id = $1
      LIMIT 1`,
    [notificationId]
  );
  if (res.rows.length === 0) {
    throw new AccountingError(404, 'Notification record not found', 'NOTIFICATION_NOT_FOUND');
  }
  return mapOutboxRow(res.rows[0], true);
}

/**
 * Manually re-queues a failed or skipped notification while preserving its exact
 * idempotency key and row. Never creates duplicate rows or replays financial ops.
 */
export async function retryPlatformNotification(
  tx: Queryable,
  params: {
    notificationId: number;
    actor: { userId: number; username: string };
    reason?: string | null;
  }
): Promise<NotificationOutboxRecord> {
  const res = await tx.query<any>(
    `SELECT * FROM public.subscription_notification_outbox WHERE id = $1 FOR UPDATE`,
    [params.notificationId]
  );
  if (res.rows.length === 0) {
    throw new AccountingError(404, 'Notification record not found', 'NOTIFICATION_NOT_FOUND');
  }
  const row = res.rows[0];
  const curStatus = String(row.status) as OutboxDeliveryStatus;

  if (curStatus === 'sent') {
    throw new AccountingError(409, 'This notification has already been sent.', 'NOTIFICATION_ALREADY_SENT');
  }
  if (curStatus === 'processing') {
    throw new AccountingError(409, 'This notification is currently being processed.', 'NOTIFICATION_IN_PROGRESS');
  }
  if (curStatus === 'suppressed') {
    throw new AccountingError(409, 'Suppressed notifications (invalid recipient) cannot be retried.', 'NOTIFICATION_SUPPRESSED');
  }
  if (curStatus === 'pending') {
    return getPlatformNotificationDetail(tx, params.notificationId);
  }

  const nextMaxAttempts =
    Number(row.attempt_count || 0) >= Number(row.max_attempts || 5)
      ? Math.min(20, Number(row.attempt_count || 0) + 1)
      : Number(row.max_attempts || 5);

  await tx.query(
    `UPDATE public.subscription_notification_outbox
        SET status = 'pending',
            next_attempt_at = NOW(),
            locked_until = NULL,
            locked_by = NULL,
            is_permanent_failure = FALSE,
            max_attempts = $2
      WHERE id = $1`,
    [params.notificationId, nextMaxAttempts]
  );

  await writeSubscriptionAuditEvent(tx, {
    companyId: Number(row.company_id),
    actorUserId: params.actor.userId,
    actorUsername: params.actor.username,
    actorScope: 'platform_admin',
    eventType: 'SUBSCRIPTION_NOTIFICATION_RETRY_QUEUED',
    entityType: 'subscription_notification_outbox',
    entityId: params.notificationId,
    previousState: {
      status: curStatus,
      attemptCount: Number(row.attempt_count || 0),
      failureCategory: row.failure_category ?? null,
    },
    newState: {
      status: 'pending',
      eventType: row.event_type,
      maxAttempts: nextMaxAttempts,
      idempotencyKey: row.idempotency_key,
    },
    reason: params.reason ? stripHeaderCtl(params.reason, 300) : 'Manual platform-admin retry queued',
  });

  return getPlatformNotificationDetail(tx, params.notificationId);
}
