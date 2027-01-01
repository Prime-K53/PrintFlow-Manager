import { buildQuery, downloadBlob, requestBlob, requestJson } from './http';

export type TenantSubscriptionStatus =
  | 'trial'
  | 'active'
  | 'grace'
  | 'read_only'
  | 'suspended'
  | 'cancelled'
  | 'pending_payment'
  | 'missing'
  | 'test_demo';

export type TenantBillingCycle = 'monthly' | 'annual' | 'custom';

export interface TenantPlanAllowances {
  maxCompanies?: number | null;
  maxUsers?: number | null;
  maxPresses?: number | null;
  maxOpenPosShifts?: number | null;
  maxVehicles?: number | null;
  maxWarehouses?: number | null;
  maxStorageBytes?: number | null;
  monthlyPrimeAiTokens?: number | null;
}

export interface TenantPublicPlan {
  id: number;
  name: string;
  slug: string;
  displayName: string;
  description: string | null;
  currency: string;
  monthlyPrice: string;
  annualPrice: string;
  maxUsers: number;
  isQuoteOnly: boolean;
  isPublic: boolean;
  isActive: boolean;
  sortOrder: number;
  allowances: TenantPlanAllowances;
  features: Record<string, boolean>;
  createdAt: string;
  updatedAt: string;
}

export interface TenantSubscriptionRecord {
  id: number;
  companyId: number;
  planId: number;
  planSlug: string;
  planDisplayName: string;
  ownerUserId: number | null;
  status: string;
  billingCycle: TenantBillingCycle;
  trialStartedAt: string | null;
  trialEndsAt: string | null;
  trialPreviewPlanId: number | null;
  trialPreviewPlanSlug: string | null;
  currentPeriodStart: string | null;
  currentPeriodEnd: string | null;
  graceEndsAt: string | null;
  cancelAtPeriodEnd: boolean;
  cancelledAt: string | null;
  pendingPlanId: number | null;
  pendingBillingCycle: TenantBillingCycle | null;
  pendingChangeEffectiveAt: string | null;
  extraSeats: number;
  purchasedExtraSeats?: number;
  pendingPurchasedExtraSeats?: number | null;
  pendingSeatsEffectiveAt?: string | null;
  customAllowances: TenantPlanAllowances;
  suspendedAt: string | null;
  suspendedReason: string | null;
  adminOverrideActive: boolean;
  adminOverrideReason: string | null;
  adminOverrideExpiresAt: string | null;
  lastActivationSource: string | null;
  startedAt: string;
  endsAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface TenantSubscriptionAuthority {
  isOwner: boolean;
  isBillingAdmin: boolean;
  isPlatformAdmin: boolean;
  canManageBilling: boolean;
  canCancelOrDelegate: boolean;
}

export interface TenantSubscriptionUsage {
  activeSeats: number;
  presses: number;
  openPosShifts: number;
  vehicles: number;
  warehouses: number;
  storageBytes: number;
  primeAiPeriod: string;
  primeAiUsedTokens: number;
  primeAiReservedTokens: number;
  primeAiTotalTokens: number;
}

export interface TenantPlanTransitionOption {
  planId: number;
  planSlug: string;
  billingCycle: 'monthly' | 'annual';
  action: 'new' | 'renewal' | 'upgrade_proration' | 'downgrade' | 'none';
  label: string;
  allowed: boolean;
  requiresPayment: boolean;
  effectiveTiming: string;
  code?: string;
  reason?: string;
}

export interface TenantInvoicePaymentEligibility {
  allowed: boolean;
  code?: string;
  reason?: string;
}

export interface TenantPeriodCloseCapabilities {
  canYearEndLock: boolean;
  canMonthlyPeriodCreate: boolean;
  canMonthlySoftClose: boolean;
  canMonthlyHardClose: boolean;
  canControlledReopen: boolean;
  canUseAdvancedChecklist: boolean;
  canConfigureChecklistPolicy: boolean;
  canUseReopenApprovalWorkflow: boolean;
}

export interface TenantHistoricalEntitlement {
  feature: string;
  previousPlanSlug: string;
  downgradedAt: string;
}

export interface TenantCurrentSubscriptionResponse {
  classification: 'test_demo' | 'production';
  isTestDemo: boolean;
  status: string;
  isWritable: boolean;
  isReadOnly: boolean;
  planSlug: string | null;
  planDisplayName: string | null;
  trialEndsAt: string | null;
  currentPeriodEnd: string | null;
  graceEndsAt: string | null;
  allowances: TenantPlanAllowances;
  features: string[];
  periodCloseCapabilities?: TenantPeriodCloseCapabilities;
  historicalEntitlements?: TenantHistoricalEntitlement[];
  activeAddons: string[];
  subscription: TenantSubscriptionRecord | null;
  planTransitions?: TenantPlanTransitionOption[];
  authority: TenantSubscriptionAuthority;
  usage: TenantSubscriptionUsage;
}

export interface TenantPrepaidUpgradePeriodBreakdown {
  index: number;
  kind: 'current' | 'prepaid_future';
  invoiceId: number;
  invoiceNumber: string;
  paymentSubmissionId: number;
  periodStart: string;
  periodEnd: string;
  totalDays: number;
  remainingDays: number;
  actualPaidAmount: string;
  paidCreditAmount: string;
  targetRate: string;
  targetChargeAmount: string;
  amountDue: string;
}

export interface TenantUpgradeQuoteResponse {
  currency: string;
  targetPlanSlug: string;
  billingCycle: 'monthly' | 'annual';
  totalDays: number;
  remainingDays: number;
  unusedCredit: string;
  targetCharge: string;
  amountDue: string;
  upgradeMode?: 'prepaid_stacked';
  pricingRule?: 'option_3_locked_current_target_rate';
  targetUnitPrice?: string;
  basePeriodStart?: string;
  basePeriodEnd?: string;
  activePeriodStart?: string;
  activePeriodEnd?: string;
  scheduledNextPrice?: {
    unitPrice: string;
    effectiveFrom: string;
    note: string;
  } | null;
  periods?: TenantPrepaidUpgradePeriodBreakdown[];
}

export interface TenantInvoiceRow {
  id: number;
  company_id: number;
  subscription_id: number | null;
  invoice_number: string;
  invoice_type: 'new' | 'renewal' | 'upgrade_proration' | 'addon' | 'top_up' | string;
  plan_id: number | null;
  billing_cycle: TenantBillingCycle | null;
  currency: string;
  subtotal: string;
  proration_credit: string;
  total_amount: string;
  status: 'open' | 'partially_paid' | 'pending_verification' | 'paid' | 'reversed' | 'rejected' | 'void' | 'cancelled' | string;
  period_start: string | null;
  period_end: string | null;
  due_at: string | null;
  paid_at: string | null;
  notes: string | null;
  created_at: string;
  updated_at: string;
  plan_slug: string | null;
  plan_display_name: string | null;
  paymentEligibility?: TenantInvoicePaymentEligibility;
}

export interface TenantPaymentRow {
  id: number;
  company_id: number;
  subscription_id: number;
  invoice_id: number;
  payment_method: string;
  payment_reference: string | null;
  normalized_reference: string | null;
  amount_paid: string;
  currency: string;
  paid_on: string | null;
  evidence_stored_file_id: number | null;
  status: 'pending_verification' | 'approved' | 'rejected' | string;
  submitted_by: number | null;
  submitted_at: string;
  verified_at: string | null;
  rejection_reason: string | null;
  notes: string | null;
  invoice_number?: string | null;
  invoice_type?: string | null;
  invoice_total?: string | null;
  plan_slug?: string | null;
  plan_display_name?: string | null;
  receipt_id?: number | null;
  receipt_number?: string | null;
  reversed_amount?: string | null;
  refunded_amount?: string | null;
  idempotentReplay?: boolean;
}

export interface TenantReceiptRow {
  id: number;
  company_id: number;
  subscription_id: number | null;
  invoice_id: number;
  payment_submission_id: number | null;
  receipt_number: string;
  receipt_type: 'payment' | 'partial_payment' | 'credit_application' | string;
  amount_received: string;
  currency: string;
  payment_method: string | null;
  payment_reference: string | null;
  invoice_number: string | null;
  description: string | null;
  issued_at: string;
  reversed_amount?: string;
  refunded_amount?: string;
  is_reversed?: boolean;
}

export interface TenantCreditEntryRow {
  id: number;
  company_id: number;
  entry_type: 'overpayment_credit' | 'underpayment_receipt' | 'credit_applied' | 'credit_refunded' | 'credit_reversed' | string;
  amount_delta: string;
  currency: string;
  source_invoice_id: number | null;
  source_invoice_number?: string | null;
  applied_invoice_id: number | null;
  applied_invoice_number?: string | null;
  refund_id: number | null;
  payment_method: string | null;
  payment_reference: string | null;
  notes: string | null;
  created_by_username?: string | null;
  created_at: string;
}

export interface TenantReversalRow {
  id: number;
  company_id: number;
  invoice_id: number;
  invoice_number?: string | null;
  payment_submission_id: number;
  payment_reference?: string | null;
  receipt_number?: string | null;
  reversal_reason_code: string;
  reason: string;
  reversed_amount: string;
  currency: string;
  status: 'pending_approval' | 'approved' | 'rejected' | string;
  reversal_mode?: string | null;
  requested_at: string;
  approved_at: string | null;
  decision_notes: string | null;
}

export interface TenantRefundRow {
  id: number;
  company_id: number;
  invoice_id: number | null;
  invoice_number?: string | null;
  payment_submission_id: number | null;
  payment_reference?: string | null;
  refund_source: 'payment' | 'tenant_credit' | string;
  amount: string;
  currency: string;
  reason: string;
  status: 'requested' | 'approved' | 'rejected' | 'paid' | string;
  payout_method: 'bank_transfer' | 'mobile_money' | string | null;
  payout_reference: string | null;
  payout_notes: string | null;
  requested_at: string;
  approved_at: string | null;
  paid_at: string | null;
  decision_notes: string | null;
}

export interface TenantBillingAdminRow {
  id: number;
  company_id: number;
  user_id: number;
  username: string;
  display_name: string | null;
  email: string | null;
  is_active: boolean;
  granted_at: string;
}

export interface TenantBillingAdminCandidate {
  user_id: number;
  username: string;
  display_name: string | null;
  email: string | null;
}

export interface TenantAuditEventRow {
  id: number;
  company_id: number | null;
  actor_username: string | null;
  actor_scope: string;
  event_type: string;
  entity_type: string;
  entity_id: number | null;
  reason: string | null;
  created_at: string;
}

export interface UploadedEvidenceFile {
  id: number;
  company_id: number;
  original_name: string;
  content_type: string;
  size_bytes: number;
  sha256_hex: string;
  created_at: string;
}

export function generateTenantIdempotencyKey(operation: string, targetId: string | number): string {
  const safeOp = operation.replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 28);
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/-/g, '')
      : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;
  return `ten-${safeOp}-${targetId}-${rand}`.slice(0, 120);
}

/**
 * Tenant-facing subscription and billing API client.
 *
 * Strictly scoped to `/api/subscriptions/*` endpoints. Never imports or calls
 * `/api/platform/*`. Tenant identity is resolved server-side from the session.
 */
export const tenantSubscriptionsApi = {
  getPublicPlans() {
    return requestJson<{ currency: string; currencySymbol: string; plans: TenantPublicPlan[] }>(
      '/api/subscriptions/plans'
    );
  },

  getCurrentSubscription() {
    return requestJson<TenantCurrentSubscriptionResponse>('/api/subscriptions/current');
  },

  switchTrialPreviewPlan(planSlug: string) {
    return requestJson<{ subscription: TenantSubscriptionRecord }>(
      '/api/subscriptions/trial/switch-plan',
      {
        method: 'POST',
        body: JSON.stringify({ planSlug }),
      }
    );
  },

  getUpgradeQuote(planSlug: string, billingCycle: 'monthly' | 'annual') {
    return requestJson<TenantUpgradeQuoteResponse>('/api/subscriptions/upgrade-quote', {
      method: 'POST',
      body: JSON.stringify({ planSlug, billingCycle }),
    });
  },

  scheduleDowngrade(planSlug: string, billingCycle: 'monthly' | 'annual') {
    return requestJson<{ subscription: TenantSubscriptionRecord }>('/api/subscriptions/downgrade', {
      method: 'POST',
      body: JSON.stringify({ planSlug, billingCycle }),
    });
  },

  requestCancellation(reason?: string) {
    return requestJson<{ subscription: TenantSubscriptionRecord }>('/api/subscriptions/cancel', {
      method: 'POST',
      body: JSON.stringify({ reason: reason?.trim() || null }),
    });
  },

  resumeSubscription(reason?: string, idempotencyKey?: string) {
    const headers: Record<string, string> = {};
    if (idempotencyKey?.trim()) {
      headers['Idempotency-Key'] = idempotencyKey.trim();
    }
    return requestJson<{
      subscription: TenantSubscriptionRecord;
      idempotentReplay: boolean;
      renewalInvoicingEnabled: boolean;
      chargedAmount: string;
    }>('/api/subscriptions/resume', {
      method: 'POST',
      headers,
      body: JSON.stringify({ reason: reason?.trim() || null }),
    });
  },

  listInvoices() {
    return requestJson<{ invoices: TenantInvoiceRow[] }>('/api/subscriptions/invoices');
  },

  getInvoice(invoiceId: number) {
    return requestJson<{ invoice: TenantInvoiceRow }>(
      `/api/subscriptions/invoices/${encodeURIComponent(String(invoiceId))}`
    );
  },

  getInvoicePdfUrl(invoiceId: number) {
    return `/api/subscriptions/invoices/${encodeURIComponent(String(invoiceId))}/pdf`;
  },

  async downloadInvoicePdf(invoiceId: number, invoiceNumber?: string) {
    const safeName = String(invoiceNumber || `invoice-${invoiceId}`).replace(/[^A-Za-z0-9._-]/g, '_');
    const blob = await requestBlob(this.getInvoicePdfUrl(invoiceId));
    downloadBlob(blob, `subscription-invoice-${safeName}.pdf`);
  },

  createInvoice(
    payload: {
      planSlug: string;
      billingCycle: 'monthly' | 'annual';
      invoiceType: 'new' | 'renewal' | 'upgrade_proration';
    },
    idempotencyKey?: string
  ) {
    const headers: Record<string, string> = {};
    if (idempotencyKey) {
      headers['Idempotency-Key'] = idempotencyKey;
    }
    return requestJson<{ invoice: TenantInvoiceRow; idempotentReplay?: boolean }>(
      '/api/subscriptions/invoices',
      {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
      }
    );
  },

  listPayments() {
    return requestJson<{ payments: TenantPaymentRow[] }>('/api/subscriptions/payments');
  },

  listReceipts() {
    return requestJson<{ receipts: TenantReceiptRow[] }>('/api/subscriptions/receipts');
  },

  async downloadReceiptPdf(receiptId: number, receiptNumber?: string) {
    const safeName = String(receiptNumber || `receipt-${receiptId}`).replace(/[^A-Za-z0-9._-]/g, '_');
    const blob = await requestBlob(
      `/api/subscriptions/receipts/${encodeURIComponent(String(receiptId))}/pdf`
    );
    downloadBlob(blob, `payment-receipt-${safeName}.pdf`);
  },

  async downloadPaymentReceiptPdf(submissionId: number, receiptNumber?: string) {
    const safeName = String(receiptNumber || `payment-${submissionId}`).replace(/[^A-Za-z0-9._-]/g, '_');
    const blob = await requestBlob(
      `/api/subscriptions/payments/${encodeURIComponent(String(submissionId))}/receipt/pdf`
    );
    downloadBlob(blob, `payment-receipt-${safeName}.pdf`);
  },

  listCredits() {
    return requestJson<{ balance: string; currency: string; entries: TenantCreditEntryRow[] }>(
      '/api/subscriptions/credits'
    );
  },

  listReversals() {
    return requestJson<{ reversals: TenantReversalRow[] }>('/api/subscriptions/reversals');
  },

  listRefunds() {
    return requestJson<{ refunds: TenantRefundRow[] }>('/api/subscriptions/refunds');
  },

  getPaymentEvidenceUrl(submissionId: number) {
    return `/api/subscriptions/payments/${encodeURIComponent(String(submissionId))}/evidence`;
  },

  uploadPaymentEvidence(payload: {
    originalName: string;
    contentType: string;
    contentBase64: string;
  }) {
    return requestJson<{ evidence: UploadedEvidenceFile }>('/api/subscriptions/payments/evidence', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  submitManualPayment(
    payload: {
      invoiceId: number;
      paymentMethod: string;
      paymentReference: string;
      amountPaid: string;
      paidOn?: string | null;
      evidenceStoredFileId?: number | null;
      notes?: string | null;
    },
    idempotencyKey: string
  ) {
    return requestJson<{ payment: TenantPaymentRow }>('/api/subscriptions/payments', {
      method: 'POST',
      headers: {
        'Idempotency-Key': idempotencyKey,
      },
      body: JSON.stringify(payload),
    });
  },

  listBillingAdmins() {
    return requestJson<{ billingAdmins: TenantBillingAdminRow[] }>(
      '/api/subscriptions/billing-admins'
    );
  },

  listBillingAdminCandidates() {
    return requestJson<{ candidates: TenantBillingAdminCandidate[] }>(
      '/api/subscriptions/billing-admins/candidates'
    );
  },

  grantBillingAdmin(userId: number) {
    return requestJson<{ billingAdmin: unknown }>('/api/subscriptions/billing-admins', {
      method: 'POST',
      body: JSON.stringify({ userId }),
    });
  },

  revokeBillingAdmin(userId: number) {
    return requestJson<{ billingAdmin: unknown }>(
      `/api/subscriptions/billing-admins/${encodeURIComponent(String(userId))}`,
      { method: 'DELETE' }
    );
  },

  listAuditEvents(limit = 50) {
    return requestJson<{ events: TenantAuditEventRow[] }>(
      `/api/subscriptions/audit${buildQuery({ limit })}`
    );
  },

  listBillingNotifications(params: { unreadOnly?: boolean; limit?: number; offset?: number } = {}) {
    return requestJson<{
      notifications: BillingNotificationItem[];
      unreadCount: number;
      total: number;
    }>(
      `/api/subscriptions/notifications${buildQuery({
        unreadOnly: params.unreadOnly ? 1 : undefined,
        limit: params.limit,
        offset: params.offset,
      })}`
    );
  },

  markBillingNotificationRead(notificationId: number) {
    return requestJson<{ marked: boolean; unreadCount: number }>(
      `/api/subscriptions/notifications/${encodeURIComponent(String(notificationId))}/read`,
      { method: 'POST' }
    );
  },

  markAllBillingNotificationsRead() {
    return requestJson<{ markedCount: number }>('/api/subscriptions/notifications/read-all', {
      method: 'POST',
    });
  },

  getSeats() {
    return requestJson<TenantSeatSummaryResponse>('/api/subscriptions/seats');
  },

  quoteExtraSeats(quantity: number) {
    return requestJson<TenantSeatPurchaseQuoteResponse>('/api/subscriptions/seats/quote', {
      method: 'POST',
      body: JSON.stringify({ quantity }),
    });
  },

  createExtraSeatInvoice(quantity: number, idempotencyKey: string) {
    return requestJson<{
      invoice: TenantInvoiceRow;
      quote: TenantSeatPurchaseQuoteResponse;
      idempotentReplay: boolean;
    }>('/api/subscriptions/seats/invoices', {
      method: 'POST',
      headers: { 'Idempotency-Key': idempotencyKey },
      body: JSON.stringify({ quantity }),
    });
  },

  scheduleSeatReduction(targetPurchasedSeats: number) {
    return requestJson<{ summary: TenantSeatSummaryResponse; warning: string | null }>(
      '/api/subscriptions/seats/reduce',
      {
        method: 'POST',
        body: JSON.stringify({ targetPurchasedSeats }),
      }
    );
  },

  cancelScheduledSeatReduction() {
    return requestJson<{ summary: TenantSeatSummaryResponse }>(
      '/api/subscriptions/seats/reduce',
      { method: 'DELETE' }
    );
  },
};

export interface TenantSeatSummaryResponse {
  companyId: number;
  planSlug: string | null;
  planDisplayName: string | null;
  billingCycle: string | null;
  effectiveStatus: string;
  planBaseSeats: number | null;
  adminGrantSeats: number;
  adminGrantExpired: boolean;
  purchasedExtraSeats: number;
  pendingPurchasedExtraSeats: number | null;
  pendingSeatsEffectiveAt: string | null;
  effectiveSeatLimit: number | null;
  activeUsers: number;
  availableSeats: number | null;
  isOverLimit: boolean;
  overLimitBy: number;
  projectedLimitAfterReduction: number | null;
  wouldBeOverLimitAfterReduction: boolean;
  overLimitByAfterReduction: number;
  policyConfigured: boolean;
  policyMissingFields: string[];
  pricingConfigured: boolean;
  currentUnitPrice: string | null;
  currency: string;
  eligiblePlanSlugs: string[] | null;
  isCurrentPlanEligible: boolean;
  maxPurchasedSeats: number | null;
  prorationRule: 'daily_half_up' | 'full_period_no_proration' | 'first_day_next_period' | null;
  canPurchaseSeats: boolean;
  purchaseBlockedReason: string | null;
  purchaseBlockedCode: string | null;
}

export interface TenantSeatPurchaseQuoteResponse {
  quantity: number;
  currentPurchasedSeats: number;
  targetPurchasedSeats: number;
  adminGrantSeatsUnbilled: number;
  planBaseSeats: number | null;
  projectedTotalSeats: number | null;
  planSlug: string;
  planDisplayName: string;
  billingCycle: 'monthly' | 'annual';
  currency: string;
  unitPrice: string;
  fullPeriodCharge: string;
  proratedCharge: string;
  totalDue: string;
  prorationRule: 'daily_half_up' | 'full_period_no_proration' | 'first_day_next_period';
  totalPeriodDays: number | null;
  remainingDays: number | null;
  currentPeriodStart: string | null;
  currentPeriodEnd: string | null;
  maxPurchasedSeats: number;
  activatesOn: 'payment_approval' | 'next_period';
}

export interface BillingNotificationItem {
  id: number;
  companyId: number;
  subscriptionId: number | null;
  invoiceId: number | null;
  paymentSubmissionId: number | null;
  eventType: string;
  category: 'invoice' | 'renewal' | 'payment' | 'lifecycle' | 'refund' | 'reversal';
  severity: 'info' | 'success' | 'warning' | 'danger';
  title: string;
  body: string;
  entityType: string | null;
  entityId: number | null;
  linkPath: string;
  isRead: boolean;
  readAt: string | null;
  createdAt: string;
}
