import { buildQuery, downloadBlob, requestBlob, requestJson } from './http';

export type SubscriptionStatus =
  | 'trial'
  | 'active'
  | 'grace'
  | 'read_only'
  | 'suspended'
  | 'cancelled'
  | 'pending_payment';

export type BillingCycle = 'monthly' | 'annual' | 'custom';

export type PlanPricingStatus = 'configured' | 'unconfigured' | 'quote_only';

export type ActivationSource =
  | 'trial'
  | 'manual_payment'
  | 'platform_admin'
  | 'platform_override';

export interface PlanAllowances {
  maxCompanies?: number | null;
  maxUsers?: number | null;
  maxPresses?: number | null;
  maxOpenPosShifts?: number | null;
  maxVehicles?: number | null;
  maxWarehouses?: number | null;
  maxStorageBytes?: number | null;
  monthlyPrimeAiTokens?: number | null;
}

export interface PaginationMeta {
  page: number;
  limit: number;
  offset: number;
  total: number;
}

export interface PlatformOverviewResponse {
  generatedAt: string;
  expiringWithinDays: number;
  totals: {
    totalCompanies: number;
    demoCompanies: number;
    totalSubscribedTenants: number;
    missingSubscriptions: number;
    activeSubscriptions: number;
    trialSubscriptions: number;
    graceSubscriptions: number;
    readOnlySubscriptions: number;
    expiredSubscriptions: number;
    suspendedSubscriptions: number;
    cancelledSubscriptions: number;
    pendingPaymentSubscriptions: number;
    overrideActiveCount: number;
    overrideExpiredCount?: number;
    expiringWithinWindow: number;
  };
  planDistribution: Array<{
    planId: number;
    planSlug: string;
    displayName: string;
    isActive: boolean;
    isQuoteOnly: boolean;
    tenantCount: number;
    activeCount: number;
    trialCount: number;
  }>;
  outstandingInvoices: {
    currency: string;
    openCount: number;
    pendingVerificationCount: number;
    rejectedCount?: number;
    totalCount: number;
    outstandingAmount: string;
    rejectedAmount?: string;
  };
  payments: {
    pendingVerificationCount: number;
    approvedCount: number;
    rejectedCount: number;
    pendingAmount: string;
  };
  expiringSoon: Array<{
    companyId: number;
    status: SubscriptionStatus;
    planSlug: string | null;
    expiresAt: string;
  }>;
  launchReadiness?: {
    unpricedActivePlansCount: number;
    ineligibleOpenInvoicesCount: number;
  };
  commercialReadiness?: CommercialReadinessReport;
}

export type CommercialReadinessCheckStatus = 'ready' | 'blocked' | 'pending_verification';

export interface CommercialReadinessCheck {
  id: string;
  category: 'pricing' | 'seller' | 'invoicing' | 'payments' | 'notifications' | 'verification';
  label: string;
  status: CommercialReadinessCheckStatus;
  blocking: boolean;
  detail: string;
  actionTab?: 'platform-plans' | 'platform-seller-profile' | 'platform-payments' | 'platform-notifications';
}

export interface CommercialReadinessReport {
  evaluatedAt: string;
  commercialActivationReady: boolean;
  operationalLaunchReady: boolean;
  status: 'blocked' | 'configuration_ready_pending_verification';
  summary: {
    totalChecks: number;
    readyCount: number;
    blockedCount: number;
    pendingVerificationCount: number;
  };
  blockingReasons: string[];
  pendingPrerequisites: string[];
  checks: CommercialReadinessCheck[];
  metrics: {
    currency: string;
    invoiceNumberFormat: string;
    unpricedActivePlansCount: number;
    ineligibleOpenInvoicesCount: number;
    sellerProfileComplete: boolean;
    legacyInvoicesWithoutSnapshotCount: number;
    diamondQuoteOnly: boolean | null;
  };
}

export type StorageReadinessState =
  | 'not_configured'
  | 'credentials_missing'
  | 'credentials_invalid'
  | 'provider_unavailable'
  | 'private_access_invalid'
  | 'configured_unverified'
  | 'verified_operational';

export interface StorageReadinessReport {
  evaluatedAt: string;
  mode: 'supabase' | 'local';
  state: StorageReadinessState;
  durable: boolean;
  privateAccessConfirmed: boolean;
  operationalVerified: boolean;
  productionReady: boolean;
  detail: string;
  missingEnvKeys: string[];
  lastProbeAt: string | null;
  lastProbeState: StorageReadinessState | null;
}

export interface StorageRoundTripReport {
  evaluatedAt: string;
  ok: boolean;
  mode: 'supabase' | 'local';
  bucket: string | null;
  objectPath: string | null;
  steps: {
    configured: boolean;
    bucketPrivate: boolean;
    upload: boolean;
    download: boolean;
    integrity: boolean;
    publicBlocked: boolean;
    deleted: boolean;
  };
  publicHttpStatus: number | null;
  detail: string;
  errorCode: string | null;
}

export interface PlatformTestEmailResult {
  ok: boolean;
  status: 'sent' | 'unconfigured' | 'failed';
  to: string;
  provider: EmailProviderStatus;
  providerMessageId: string | null;
  error: string | null;
}

export interface EvidenceConsistencyReport {
  dryRun: true;
  checkedMetadataCount: number;
  missingObjectCount: number;
  checksumMismatchCount: number;
  providerErrorCount: number;
  unreferencedLocalFileCount: number;
  minOrphanAgeMs: number;
  missingObjectFileIds: number[];
  checksumMismatchFileIds: number[];
}

export interface PlatformCompanyRow {
  id: number;
  slug: string;
  name: string;
  account_classification: 'test_demo' | 'production';
  classification_reason: string | null;
  is_active: boolean;
  created_at: string;
  subscription_id: number | null;
  subscription_status: SubscriptionStatus | null;
  effective_status?: SubscriptionStatus | null;
  billing_cycle: BillingCycle | null;
  trial_ends_at: string | null;
  current_period_end: string | null;
  grace_ends_at: string | null;
  cancel_at_period_end: boolean | null;
  admin_override_active: boolean | null;
  admin_override_expires_at?: string | null;
  admin_override_is_effective?: boolean;
  last_activation_source: ActivationSource | null;
  suspended_at: string | null;
  suspended_reason: string | null;
  plan_slug: string | null;
  plan_display_name: string | null;
}

export interface CompanySubscriptionRecord {
  id: number;
  companyId: number;
  planId: number;
  planSlug: string;
  planDisplayName: string;
  ownerUserId: number | null;
  status: SubscriptionStatus;
  billingCycle: BillingCycle;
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
  pendingBillingCycle: BillingCycle | null;
  pendingChangeEffectiveAt: string | null;
  extraSeats: number;
  purchasedExtraSeats?: number;
  pendingPurchasedExtraSeats?: number | null;
  pendingSeatsEffectiveAt?: string | null;
  customAllowances: PlanAllowances;
  suspendedAt: string | null;
  suspendedReason: string | null;
  adminOverrideActive: boolean;
  adminOverrideReason: string | null;
  adminOverrideExpiresAt: string | null;
  adminOverrideBy: number | null;
  adminOverrideAt: string | null;
  lastActivationSource: ActivationSource | null;
  startedAt: string;
  endsAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PlatformCompanySubscriptionDetail {
  company: {
    id: number;
    slug: string;
    name: string;
    account_classification: 'test_demo' | 'production';
    classification_reason: string | null;
    is_active: boolean;
    created_at: string;
  };
  classification: 'test_demo' | 'production';
  isTestDemo: boolean;
  effectiveStatus: string;
  isWritable: boolean;
  isReadOnly: boolean;
  planSlug: string | null;
  planDisplayName: string | null;
  trialEndsAt: string | null;
  currentPeriodEnd: string | null;
  graceEndsAt: string | null;
  allowances: PlanAllowances;
  features: string[];
  activeAddons: string[];
  subscription: CompanySubscriptionRecord | null;
  adminOverride: {
    active: boolean;
    reason: string | null;
    expiresAt: string | null;
    byUserId: number | null;
    at: string | null;
    lastActivationSource: ActivationSource | null;
    extraSeats: number;
    purchasedExtraSeats?: number;
    pendingPurchasedExtraSeats?: number | null;
    pendingSeatsEffectiveAt?: string | null;
    customAllowances: PlanAllowances;
  } | null;
  seatBreakdown?: {
    planBaseSeats: number | null;
    adminGrantSeats: number;
    purchasedExtraSeats: number;
    pendingPurchasedExtraSeats: number | null;
    pendingSeatsEffectiveAt: string | null;
    effectiveSeatLimit: number | null;
    activeUsers: number;
  } | null;
  usage: {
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
  };
}

export interface SubscriptionAuditEventRow {
  id: number;
  company_id: number | null;
  actor_user_id: number | null;
  actor_username: string | null;
  actor_scope: string;
  event_type: string;
  entity_type: string;
  entity_id: number | null;
  previous_state: Record<string, unknown> | null;
  new_state: Record<string, unknown> | null;
  reason: string | null;
  created_at: string;
}

export interface PlatformInvoiceRow {
  id: number;
  company_id: number;
  subscription_id: number | null;
  invoice_number: string;
  invoice_type: string;
  plan_id: number | null;
  billing_cycle: BillingCycle | null;
  currency: string;
  subtotal: string;
  proration_credit: string;
  total_amount: string;
  status: string;
  period_start: string | null;
  period_end: string | null;
  due_at: string | null;
  paid_at: string | null;
  notes: string | null;
  created_by: number | null;
  created_at: string;
  updated_at: string;
  plan_slug: string | null;
  plan_display_name: string | null;
  company_name?: string;
  subscription_status?: string | null;
  subscription_billing_cycle?: string | null;
  pending_payment_count?: number;
  has_snapshot?: boolean;
  line_description_snapshot?: string | null;
  eligibility?: {
    allowed: boolean;
    code?: string;
    reason?: string;
  };
}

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

export interface SellerProfileCompleteness {
  isComplete: boolean;
  requiredFields: string[];
  missingFields: string[];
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

export interface PlatformSellerProfileResponse {
  profile: PlatformSellerProfile;
  completeness: SellerProfileCompleteness;
  legacyInvoicesWithoutSnapshotCount: number;
  invoiceConfig?: InvoiceConfigurationSummary;
  auditEvents?: SellerProfileAuditEvent[];
}

export interface PlatformPaymentRow {
  id: number;
  company_id: number;
  company_name?: string;
  subscription_id: number;
  invoice_id: number;
  payment_method: string;
  payment_reference?: string | null;
  normalized_reference: string | null;
  amount_paid: string;
  currency: string;
  paid_on?: string | null;
  evidence_stored_file_id?: number | null;
  status: 'pending_verification' | 'approved' | 'rejected' | string;
  submitted_by?: number | null;
  submitted_at: string;
  verified_by?: number | null;
  verified_by_username?: string | null;
  verified_at: string | null;
  rejection_reason: string | null;
  notes?: string | null;
  invoice_number: string;
  invoice_type: string;
  invoice_total: string;
  invoice_status?: string;
  billing_cycle?: BillingCycle | null;
  subtotal?: string;
  proration_credit?: string;
  plan_slug: string | null;
  plan_display_name?: string | null;
  subscription_status?: SubscriptionStatus;
  receipt_id?: number | null;
  receipt_number?: string | null;
  reversed_amount?: string | null;
  refunded_amount?: string | null;
  refund_reserved_amount?: string | null;
  net_paid?: string | null;
  available_to_refund?: string | null;
}

export type ReversalReasonCode =
  | 'entered_in_error'
  | 'bounced'
  | 'fraudulent'
  | 'duplicate'
  | 'other';

export interface PlatformReversalRow {
  id: number;
  company_id: number;
  company_name?: string;
  subscription_id: number;
  invoice_id: number;
  invoice_number?: string;
  payment_submission_id: number;
  payment_reference?: string | null;
  receipt_id: number | null;
  receipt_number?: string | null;
  reversal_reason_code: ReversalReasonCode | string;
  reason: string;
  reversed_amount: string;
  currency: string;
  status: 'pending_approval' | 'approved' | 'rejected' | string;
  reversal_mode?: string | null;
  requested_by: number;
  requested_by_username?: string | null;
  requested_at: string;
  approved_by: number | null;
  approved_by_username?: string | null;
  approved_at: string | null;
  decision_notes: string | null;
}

export interface PlatformRefundRow {
  id: number;
  company_id: number;
  company_name?: string;
  subscription_id: number | null;
  invoice_id: number | null;
  invoice_number?: string | null;
  payment_submission_id: number | null;
  payment_reference?: string | null;
  refund_source: 'payment' | 'tenant_credit' | string;
  amount: string;
  currency: string;
  reason: string;
  status: 'requested' | 'approved' | 'rejected' | 'paid' | string;
  requested_by: number;
  requested_by_username?: string | null;
  requested_at: string;
  approved_by: number | null;
  approved_by_username?: string | null;
  approved_at: string | null;
  decision_notes: string | null;
  payout_method: 'bank_transfer' | 'mobile_money' | string | null;
  payout_reference: string | null;
  payout_notes: string | null;
  paid_by: number | null;
  paid_by_username?: string | null;
  paid_at: string | null;
}

export interface PlatformTenantCreditEntry {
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

export interface PlatformPlan {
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
  allowances: PlanAllowances;
  features: Record<string, boolean>;
  pricingStatus?: PlanPricingStatus;
  isFreePlan?: boolean;
  supportedBillingCycles?: BillingCycle[];
  createdAt: string;
  updatedAt: string;
  activeSubscriberCount?: number;
  scheduledPriceChanges?: PriceVersionRow[];
}

export interface PriceVersionRow {
  id: number;
  itemType: 'plan' | 'addon' | 'seat';
  itemKey: string;
  planId: number | null;
  billingCycle: 'monthly' | 'annual' | 'one_time';
  versionNumber: number;
  unitPrice: string;
  currency: string;
  effectiveFrom: string;
  noticeSentAt: string | null;
  changeKind: 'initial' | 'increase' | 'decrease' | 'unchanged' | 'migration';
  status: 'active' | 'scheduled' | 'cancelled';
  defaultGrandfatherRule: 'until_next_renewal' | 'none' | 'indefinite';
  annualPriceOverride: boolean;
  reason: string | null;
  createdBy: number | null;
  createdAt: string;
  cancelledBy: number | null;
  cancelledAt: string | null;
  cancelReason: string | null;
}

export interface TenantGrandfatheringRow {
  id: number;
  companyId: number;
  companyName?: string | null;
  itemType: 'plan' | 'addon' | 'seat';
  itemKey: string;
  billingCycle: 'monthly' | 'annual' | 'one_time';
  lockedPriceVersionId: number;
  lockedVersionNumber?: number | null;
  lockedUnitPrice: string;
  currency: string;
  grandfatherUntil: string | null;
  source: 'auto_next_renewal' | 'admin_fixed_date' | 'admin_indefinite';
  reason: string;
  status: 'active' | 'revoked' | 'expired';
  createdBy: number | null;
  createdAt: string;
  revokedBy: number | null;
  revokedAt: string | null;
  revokeReason: string | null;
}

export interface PlatformEntitlementItem {
  key: string;
  display_name: string;
  category: string;
  tier_group: string;
  is_universal: boolean;
  dependencies: string[] | null;
  description: string | null;
}

export interface LifecycleMutationResult {
  subscription: CompanySubscriptionRecord;
  idempotentReplay?: boolean;
}

export function generateIdempotencyKey(operation: string, targetId: number | string): string {
  const safeOp = operation.replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 32);
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/-/g, '')
      : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;
  return `plat-${safeOp}-${targetId}-${rand}`.slice(0, 120);
}

function idempotencyInit(method: 'POST' | 'PATCH', body: unknown, idempotencyKey?: string): RequestInit {
  const headers: Record<string, string> = {};
  if (idempotencyKey) {
    headers['Idempotency-Key'] = idempotencyKey;
  }
  return {
    method,
    headers,
    body: JSON.stringify(body),
  };
}

export const platformSubscriptionsApi = {
  getOverview(expiringWithinDays = 14) {
    return requestJson<PlatformOverviewResponse>(
      `/api/platform/subscriptions/overview${buildQuery({ expiringWithinDays })}`
    );
  },

  getCommercialReadiness() {
    return requestJson<CommercialReadinessReport>('/api/platform/commercial-readiness');
  },

  listCompanies(params: {
    page?: number;
    limit?: number;
    status?: string;
    classification?: string;
    planSlug?: string;
    search?: string;
    sortBy?: 'id' | 'name' | 'createdAt' | 'periodEnd' | 'trialEnd' | 'status';
    sortDir?: 'asc' | 'desc';
  }) {
    return requestJson<{ companies: PlatformCompanyRow[]; pagination: PaginationMeta }>(
      `/api/platform/companies${buildQuery(params)}`
    );
  },

  getCompanySubscription(companyId: number) {
    return requestJson<PlatformCompanySubscriptionDetail>(
      `/api/platform/companies/${companyId}/subscription`
    );
  },

  getCompanyHistory(companyId: number, params: { page?: number; limit?: number; eventType?: string } = {}) {
    return requestJson<{ events: SubscriptionAuditEventRow[]; pagination: PaginationMeta }>(
      `/api/platform/companies/${companyId}/subscription/history${buildQuery(params)}`
    );
  },

  getCompanyInvoices(companyId: number, params: { page?: number; limit?: number; status?: string } = {}) {
    return requestJson<{ invoices: PlatformInvoiceRow[]; pagination: PaginationMeta }>(
      `/api/platform/companies/${companyId}/invoices${buildQuery(params)}`
    );
  },

  getCompanyPayments(companyId: number, params: { page?: number; limit?: number; status?: string } = {}) {
    return requestJson<{ payments: PlatformPaymentRow[]; pagination: PaginationMeta }>(
      `/api/platform/companies/${companyId}/payments${buildQuery(params)}`
    );
  },

  activateSubscription(
    companyId: number,
    payload: { planSlug: string; billingCycle: BillingCycle; allowQuoteOnly?: boolean; reason: string },
    idempotencyKey: string
  ) {
    return requestJson<LifecycleMutationResult>(
      `/api/platform/companies/${companyId}/subscription/activate`,
      idempotencyInit('POST', payload, idempotencyKey)
    );
  },

  renewSubscription(
    companyId: number,
    payload: { planSlug?: string; billingCycle?: BillingCycle; allowQuoteOnly?: boolean; reason: string },
    idempotencyKey: string
  ) {
    return requestJson<LifecycleMutationResult>(
      `/api/platform/companies/${companyId}/subscription/renew`,
      idempotencyInit('POST', payload, idempotencyKey)
    );
  },

  suspendSubscription(companyId: number, payload: { reason: string }, idempotencyKey: string) {
    return requestJson<LifecycleMutationResult>(
      `/api/platform/companies/${companyId}/subscription/suspend`,
      idempotencyInit('POST', payload, idempotencyKey)
    );
  },

  reactivateSubscription(
    companyId: number,
    payload: { planSlug?: string; billingCycle?: BillingCycle; allowQuoteOnly?: boolean; reason: string },
    idempotencyKey: string
  ) {
    return requestJson<LifecycleMutationResult>(
      `/api/platform/companies/${companyId}/subscription/reactivate`,
      idempotencyInit('POST', payload, idempotencyKey)
    );
  },

  cancelSubscription(
    companyId: number,
    payload: { immediate?: boolean; reason: string },
    idempotencyKey: string
  ) {
    return requestJson<LifecycleMutationResult>(
      `/api/platform/companies/${companyId}/subscription/cancel`,
      idempotencyInit('POST', payload, idempotencyKey)
    );
  },

  assignPlan(
    companyId: number,
    payload: { planSlug: string; billingCycle?: BillingCycle; allowQuoteOnly?: boolean; reason: string },
    idempotencyKey: string
  ) {
    return requestJson<LifecycleMutationResult>(
      `/api/platform/companies/${companyId}/subscription/assign-plan`,
      idempotencyInit('POST', payload, idempotencyKey)
    );
  },

  applyOverride(
    companyId: number,
    payload: {
      extraSeats?: number;
      customAllowances?: PlanAllowances;
      overrideExpiresAt?: string | null;
      extendTrialDays?: number;
      clearOverride?: boolean;
      reason: string;
    },
    idempotencyKey: string
  ) {
    return requestJson<LifecycleMutationResult>(
      `/api/platform/companies/${companyId}/subscription/override`,
      idempotencyInit('POST', payload, idempotencyKey)
    );
  },

  listPayments(params: {
    page?: number;
    limit?: number;
    status?: string;
    companyId?: number;
    paymentMethod?: string;
    search?: string;
    amountMismatch?: boolean;
    sortDir?: 'asc' | 'desc';
  }) {
    return requestJson<{ payments: PlatformPaymentRow[]; pagination: PaginationMeta }>(
      `/api/platform/payments${buildQuery({
        ...params,
        amountMismatch: params.amountMismatch ? 'true' : undefined,
      })}`
    );
  },

  getPaymentHistory(params: {
    page?: number;
    limit?: number;
    status?: 'approved' | 'rejected' | '';
    companyId?: number;
    paymentMethod?: string;
    search?: string;
  }) {
    return requestJson<{ history: PlatformPaymentRow[]; pagination: PaginationMeta }>(
      `/api/platform/payments/history${buildQuery(params)}`
    );
  },

  listInvoices(params: {
    page?: number;
    limit?: number;
    status?: string;
    invoiceType?: string;
    companyId?: number;
    eligibility?: 'all' | 'eligible' | 'ineligible';
    search?: string;
  }) {
    return requestJson<{
      invoices: PlatformInvoiceRow[];
      pagination: PaginationMeta;
      ineligibleOpenCount: number;
    }>(`/api/platform/invoices${buildQuery(params)}`);
  },

  voidInvoice(invoiceId: number, payload: { reason: string }, idempotencyKey?: string) {
    return requestJson<{ invoice: PlatformInvoiceRow; idempotentReplay?: boolean }>(
      `/api/platform/invoices/${invoiceId}/void`,
      {
        method: 'POST',
        headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined,
        body: JSON.stringify(payload),
      }
    );
  },

  async downloadInvoicePdf(invoiceId: number, invoiceNumber?: string) {
    const safeName = String(invoiceNumber || `invoice-${invoiceId}`).replace(/[^A-Za-z0-9._-]/g, '_');
    const blob = await requestBlob(
      `/api/platform/invoices/${encodeURIComponent(String(invoiceId))}/pdf`
    );
    downloadBlob(blob, `subscription-invoice-${safeName}.pdf`);
  },

  getPaymentDetail(submissionId: number) {
    return requestJson<{
      payment: PlatformPaymentRow;
      auditEvents: SubscriptionAuditEventRow[];
      reversals?: PlatformReversalRow[];
      refunds?: PlatformRefundRow[];
    }>(`/api/platform/payments/${submissionId}`);
  },

  async downloadReceiptPdf(receiptId: number, receiptNumber?: string) {
    const safeName = String(receiptNumber || `receipt-${receiptId}`).replace(/[^A-Za-z0-9._-]/g, '_');
    const blob = await requestBlob(
      `/api/platform/receipts/${encodeURIComponent(String(receiptId))}/pdf`
    );
    downloadBlob(blob, `payment-receipt-${safeName}.pdf`);
  },

  async downloadPaymentReceiptPdf(submissionId: number, receiptNumber?: string) {
    const safeName = String(receiptNumber || `payment-${submissionId}`).replace(/[^A-Za-z0-9._-]/g, '_');
    const blob = await requestBlob(
      `/api/platform/payments/${encodeURIComponent(String(submissionId))}/receipt/pdf`
    );
    downloadBlob(blob, `payment-receipt-${safeName}.pdf`);
  },

  listReversals(params: { companyId?: number; status?: string } = {}) {
    return requestJson<{ reversals: PlatformReversalRow[] }>(
      `/api/platform/reversals${buildQuery(params)}`
    );
  },

  requestPaymentReversal(
    submissionId: number,
    payload: { reasonCode: ReversalReasonCode; reason: string },
    idempotencyKey?: string
  ) {
    return requestJson<{ reversal: PlatformReversalRow; idempotentReplay?: boolean }>(
      `/api/platform/payments/${submissionId}/reversals`,
      idempotencyInit('POST', payload, idempotencyKey)
    );
  },

  decidePaymentReversal(
    reversalId: number,
    payload: { decision: 'approve' | 'reject'; decisionNotes?: string }
  ) {
    return requestJson<{
      reversal: PlatformReversalRow;
      subscription: CompanySubscriptionRecord | null;
      idempotentReplay?: boolean;
    }>(`/api/platform/reversals/${reversalId}/decide`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  listRefunds(params: { companyId?: number; status?: string } = {}) {
    return requestJson<{ refunds: PlatformRefundRow[] }>(
      `/api/platform/refunds${buildQuery(params)}`
    );
  },

  requestRefund(
    payload: {
      refundSource: 'payment' | 'tenant_credit';
      companyId?: number;
      paymentSubmissionId?: number;
      amount: string;
      reason: string;
    },
    idempotencyKey?: string
  ) {
    return requestJson<{ refund: PlatformRefundRow; idempotentReplay?: boolean }>(
      '/api/platform/refunds',
      idempotencyInit('POST', payload, idempotencyKey)
    );
  },

  decideRefund(
    refundId: number,
    payload: { decision: 'approve' | 'reject'; decisionNotes?: string }
  ) {
    return requestJson<{ refund: PlatformRefundRow; idempotentReplay?: boolean }>(
      `/api/platform/refunds/${refundId}/decide`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    );
  },

  recordRefundPayout(
    refundId: number,
    payload: {
      payoutMethod: 'bank_transfer' | 'mobile_money';
      payoutReference: string;
      payoutNotes?: string;
    }
  ) {
    return requestJson<{ refund: PlatformRefundRow; idempotentReplay?: boolean }>(
      `/api/platform/refunds/${refundId}/payout`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    );
  },

  getCompanyCredits(companyId: number) {
    return requestJson<{
      balance: string;
      currency: string;
      entries: PlatformTenantCreditEntry[];
    }>(`/api/platform/companies/${companyId}/credits`);
  },

  recordOverpayment(
    invoiceId: number,
    payload: {
      amountReceived: string;
      paymentMethod: string;
      paymentReference: string;
      notes?: string;
    },
    idempotencyKey?: string
  ) {
    return requestJson<{
      creditEntry: PlatformTenantCreditEntry;
      creditBalance: string;
      receipt?: { id: number; receipt_number: string };
      idempotentReplay?: boolean;
    }>(
      `/api/platform/invoices/${invoiceId}/overpayment`,
      idempotencyInit('POST', payload, idempotencyKey)
    );
  },

  recordUnderpayment(
    invoiceId: number,
    payload: {
      amountReceived: string;
      paymentMethod: string;
      paymentReference: string;
      notes?: string;
    },
    idempotencyKey?: string
  ) {
    return requestJson<{
      creditEntry: PlatformTenantCreditEntry;
      invoiceStatus?: string;
      remainingBalance?: string;
      receipt?: { id: number; receipt_number: string };
      idempotentReplay?: boolean;
    }>(
      `/api/platform/invoices/${invoiceId}/underpayment`,
      idempotencyInit('POST', payload, idempotencyKey)
    );
  },

  applyTenantCredit(
    invoiceId: number,
    payload: { amount: string; notes?: string },
    idempotencyKey?: string
  ) {
    return requestJson<{
      creditEntry: PlatformTenantCreditEntry;
      creditBalance: string;
      settled?: boolean;
      remainingDue?: string;
      receipt?: { id: number; receipt_number: string };
      idempotentReplay?: boolean;
    }>(
      `/api/platform/invoices/${invoiceId}/apply-credit`,
      idempotencyInit('POST', payload, idempotencyKey)
    );
  },

  async downloadPaymentEvidence(submissionId: number, fileName = `payment-evidence-${submissionId}`) {
    const blob = await requestBlob(`/api/platform/payments/${submissionId}/evidence`);
    downloadBlob(blob, fileName);
  },

  verifyPayment(
    submissionId: number,
    payload: { decision: 'approve' | 'reject'; rejectionReason?: string; reason?: string }
  ) {
    return requestJson<{
      payment?: PlatformPaymentRow;
      subscription?: CompanySubscriptionRecord;
      receipt?: { id: number; receipt_number: string };
      idempotentReplay?: boolean;
    }>(`/api/platform/payments/${submissionId}/verify`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  listEntitlements() {
    return requestJson<{ entitlements: PlatformEntitlementItem[] }>('/api/platform/entitlements');
  },

  listPlans(params: { isActive?: 'true' | 'false'; isPublic?: 'true' | 'false' } = {}) {
    return requestJson<{
      plans: PlatformPlan[];
      versioningMode: string;
      priceVersioningMode?: string;
      minPriceIncreaseNoticeDays?: number;
    }>(`/api/platform/plans${buildQuery(params)}`);
  },

  getPlanDetail(planId: number) {
    return requestJson<{
      plan: PlatformPlan;
      activeSubscriberCount: number;
      versioningMode: string;
      priceVersioningMode?: string;
      minPriceIncreaseNoticeDays?: number;
      priceVersions?: PriceVersionRow[];
      grandfathering?: TenantGrandfatheringRow[];
      auditEvents: SubscriptionAuditEventRow[];
    }>(`/api/platform/plans/${planId}`);
  },

  createPlan(payload: {
    slug: string;
    name?: string;
    displayName: string;
    description?: string | null;
    currency: string;
    monthlyPrice: string;
    annualPrice?: string;
    annualPriceOverride?: boolean;
    overrideReason?: string;
    isQuoteOnly: boolean;
    isPublic: boolean;
    isActive: boolean;
    sortOrder: number;
    allowances: PlanAllowances;
    features: Record<string, boolean>;
  }) {
    return requestJson<{ plan: PlatformPlan }>('/api/platform/plans', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  updatePlan(
    planId: number,
    payload: {
      displayName?: string;
      description?: string | null;
      currency?: string;
      monthlyPrice?: string;
      annualPrice?: string;
      annualPriceOverride?: boolean;
      overrideReason?: string;
      isQuoteOnly?: boolean;
      isPublic?: boolean;
      sortOrder?: number;
      allowances?: PlanAllowances;
      features?: Record<string, boolean>;
      applyToExistingSubscribers?: boolean;
      reason?: string;
      effectiveFrom?: string | null;
      notifyTenants?: boolean;
      defaultGrandfatherRule?: 'until_next_renewal' | 'none' | 'indefinite';
    }
  ) {
    return requestJson<{
      plan: PlatformPlan;
      activeSubscriberCount: number;
      appliedToExistingSubscribers: boolean;
      priceVersions?: PriceVersionRow[];
      scheduledChanges?: PriceVersionRow[];
      notificationsQueued?: number;
    }>(`/api/platform/plans/${planId}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  },

  listPriceVersions(params: {
    itemType?: 'plan' | 'addon' | 'seat';
    itemKey?: string;
    billingCycle?: 'monthly' | 'annual' | 'one_time';
  } = {}) {
    return requestJson<{
      versions: PriceVersionRow[];
      minPriceIncreaseNoticeDays: number;
    }>(`/api/platform/price-versions${buildQuery(params)}`);
  },

  createPriceVersion(payload: {
    itemType: 'plan' | 'addon' | 'seat';
    itemKey: string;
    billingCycle: 'monthly' | 'annual' | 'one_time';
    unitPrice: string | number;
    currency?: string;
    effectiveFrom?: string | null;
    notifyTenants?: boolean;
    defaultGrandfatherRule?: 'until_next_renewal' | 'none' | 'indefinite';
    reason?: string | null;
  }) {
    return requestJson<{
      appliedImmediately: boolean;
      changeKind: string;
      version: PriceVersionRow;
      notificationsQueued: number;
    }>('/api/platform/price-versions', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  resolvePrice(params: {
    companyId?: number;
    itemType: 'plan' | 'addon' | 'seat';
    itemKey: string;
    billingCycle: 'monthly' | 'annual' | 'one_time';
    asOf?: string;
    isRenewal?: boolean;
  }) {
    return requestJson<{
      resolved: {
        unitPrice: string;
        currency: string;
        priceVersionId: number | null;
        versionNumber: number | null;
        source: string;
        grandfatherUntil: string | null;
      };
    }>(
      `/api/platform/price-resolve${buildQuery({
        companyId: params.companyId,
        itemType: params.itemType,
        itemKey: params.itemKey,
        billingCycle: params.billingCycle,
        asOf: params.asOf,
        isRenewal: params.isRenewal !== undefined ? String(params.isRenewal) : undefined,
      })}`
    );
  },

  cancelScheduledPriceVersion(versionId: number, reason: string) {
    return requestJson<{ version: PriceVersionRow }>(
      `/api/platform/price-versions/${versionId}/cancel`,
      {
        method: 'POST',
        body: JSON.stringify({ reason }),
      }
    );
  },

  upsertTenantGrandfathering(payload: {
    companyId: number;
    itemType?: 'plan' | 'addon' | 'seat';
    itemKey: string;
    billingCycle: 'monthly' | 'annual' | 'one_time';
    lockedPriceVersionId: number;
    grandfatherUntil: string | null;
    reason: string;
  }) {
    return requestJson<{ grandfathering: TenantGrandfatheringRow }>(
      '/api/platform/price-grandfathering',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    );
  },

  revokeTenantGrandfathering(grandfatheringId: number, reason: string) {
    return requestJson<{ grandfathering: TenantGrandfatheringRow }>(
      `/api/platform/price-grandfathering/${grandfatheringId}/revoke`,
      {
        method: 'POST',
        body: JSON.stringify({ reason }),
      }
    );
  },

  activatePlan(planId: number, reason: string) {
    return requestJson<{ plan: PlatformPlan; activeSubscriberCount: number }>(
      `/api/platform/plans/${planId}/activate`,
      {
        method: 'POST',
        body: JSON.stringify({ reason }),
      }
    );
  },

  deactivatePlan(planId: number, reason: string) {
    return requestJson<{ plan: PlatformPlan; activeSubscriberCount: number }>(
      `/api/platform/plans/${planId}/deactivate`,
      {
        method: 'POST',
        body: JSON.stringify({ reason }),
      }
    );
  },

  listAuditEvents(params: {
    page?: number;
    limit?: number;
    companyId?: number;
    eventType?: string;
    entityType?: string;
  }) {
    return requestJson<{ events: SubscriptionAuditEventRow[]; pagination: PaginationMeta }>(
      `/api/platform/audit${buildQuery(params)}`
    );
  },

  getSellerProfile() {
    return requestJson<PlatformSellerProfileResponse>('/api/platform/seller-profile');
  },

  updateSellerProfile(payload: {
    legalName: string;
    address: string;
    phone: string;
    email: string;
    website?: string;
    tpin?: string;
    paymentInstructions: SellerPaymentInstructions;
    reason?: string;
  }) {
    return requestJson<PlatformSellerProfileResponse>('/api/platform/seller-profile', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  },

  getStorageReadiness(params: { includeConsistency?: boolean; verifyChecksums?: boolean } = {}) {
    return requestJson<{
      readiness: StorageReadinessReport;
      consistency?: EvidenceConsistencyReport;
    }>(
      `/api/platform/storage-readiness${buildQuery({
        includeConsistency: params.includeConsistency ? 1 : undefined,
        verifyChecksums: params.verifyChecksums ? 1 : undefined,
      })}`
    );
  },

  probeStorageReadiness(opts: { roundTrip?: boolean } = {}) {
    return requestJson<{ readiness: StorageReadinessReport; roundTrip?: StorageRoundTripReport }>(
      '/api/platform/storage-readiness/probe',
      {
        method: 'POST',
        body: JSON.stringify({ roundTrip: opts.roundTrip === true }),
      }
    );
  },

  getNotificationProviderStatus() {
    return requestJson<{
      provider: EmailProviderStatus;
      summary: NotificationSummaryCounts;
    }>('/api/platform/notifications/provider-status');
  },

  listNotifications(params: {
    page?: number;
    limit?: number;
    status?: string;
    category?: string;
    eventType?: string;
    companyId?: number;
    permanentOnly?: boolean;
  }) {
    return requestJson<{
      notifications: PlatformNotificationRow[];
      summary: NotificationSummaryCounts;
      provider: EmailProviderStatus;
      pagination: PaginationMeta;
    }>(
      `/api/platform/notifications${buildQuery({
        page: params.page,
        limit: params.limit,
        status: params.status,
        category: params.category,
        eventType: params.eventType,
        companyId: params.companyId,
        permanentOnly: params.permanentOnly ? 1 : undefined,
      })}`
    );
  },

  getNotificationDetail(notificationId: number) {
    return requestJson<{ notification: PlatformNotificationRow }>(
      `/api/platform/notifications/${notificationId}`
    );
  },

  retryNotification(notificationId: number, reason?: string) {
    return requestJson<{ notification: PlatformNotificationRow }>(
      `/api/platform/notifications/${notificationId}/retry`,
      {
        method: 'POST',
        body: JSON.stringify(reason ? { reason } : {}),
      }
    );
  },

  processNotificationsNow() {
    return requestJson<{
      result: {
        claimed: number;
        sent: number;
        failedRetryable: number;
        failedPermanent: number;
        skippedUnconfigured: number;
        suppressed: number;
      };
      summary: NotificationSummaryCounts;
      provider: EmailProviderStatus;
    }>('/api/platform/notifications/process', { method: 'POST' });
  },

  sendTestEmail(to: string) {
    return requestJson<PlatformTestEmailResult>('/api/platform/notifications/test-email', {
      method: 'POST',
      body: JSON.stringify({ to }),
    });
  },

  listRenewalFlags(params: { status?: string; companyId?: number } = {}) {
    return requestJson<{ flags: PlatformRenewalFlagRow[] }>(
      `/api/platform/renewal-flags${buildQuery({
        status: params.status,
        companyId: params.companyId,
      })}`
    );
  },

  resolveRenewalFlag(flagId: number, payload: { status: 'resolved' | 'dismissed'; resolutionNotes: string }) {
    return requestJson<{ flag: PlatformRenewalFlagRow }>(
      `/api/platform/renewal-flags/${encodeURIComponent(String(flagId))}/resolve`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    );
  },

  runScheduledRenewals(payload: { companyId?: number; leadDays?: number } = {}) {
    return requestJson<{
      evaluated: number;
      created: number;
      flagged: number;
      skipped: number;
      errors: Array<{ companyId: number; error: string }>;
    }>('/api/platform/renewals/run', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  getSeatPolicy() {
    return requestJson<{ policy: PlatformSeatPolicy }>('/api/platform/subscriptions/seat-policy');
  },

  updateSeatPolicy(payload: {
    eligiblePlanSlugs?: string[] | null;
    maxPurchasedSeats?: number | null;
    prorationRule?: 'daily_half_up' | 'full_period_no_proration' | 'first_day_next_period' | null;
    reason: string;
  }) {
    return requestJson<{ policy: PlatformSeatPolicy }>('/api/platform/subscriptions/seat-policy', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  },

  listAddons(params: { includeRetired?: boolean } = {}) {
    return requestJson<{ addons: PlatformAddonView[] }>(
      `/api/platform/addons${buildQuery({
        includeRetired: params.includeRetired !== undefined ? String(params.includeRetired) : undefined,
      })}`
    );
  },

  createAddon(payload: {
    slug: string;
    displayName: string;
    description?: string | null;
    addonType?: AddonType;
    billingPeriod?: AddonBillingPeriod;
    currency?: string;
    monthlyPrice?: string | number;
    annualPrice?: string | number;
    oneTimePrice?: string | number;
    compatibleTiers?: string[];
    requiredEntitlements?: string[];
    grantedEntitlements?: string[];
    allowanceDelta?: Record<string, unknown>;
    allowMultiple?: boolean;
    reason?: string | null;
  }) {
    return requestJson<{ addon: PlatformAddonView }>('/api/platform/addons', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  updateAddon(
    addonId: number,
    payload: {
      displayName?: string;
      description?: string | null;
      billingPeriod?: AddonBillingPeriod;
      compatibleTiers?: string[];
      requiredEntitlements?: string[];
      grantedEntitlements?: string[];
      allowanceDelta?: Record<string, unknown>;
      allowMultiple?: boolean;
      monthlyPrice?: string | number;
      annualPrice?: string | number;
      oneTimePrice?: string | number;
      effectiveFrom?: string | null;
      notifyTenants?: boolean;
      reason?: string | null;
    }
  ) {
    return requestJson<{
      addon: PlatformAddonView;
      priceChanges: Array<{
        cycle: AddonBillingCycle;
        appliedImmediately: boolean;
        changeKind: string;
        version: PriceVersionRow;
        notificationsQueued: number;
      }>;
    }>(`/api/platform/addons/${encodeURIComponent(String(addonId))}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  },

  retireAddon(addonId: number, reason: string) {
    return requestJson<{ addon: PlatformAddonView }>(
      `/api/platform/addons/${encodeURIComponent(String(addonId))}/retire`,
      {
        method: 'POST',
        body: JSON.stringify({ reason }),
      }
    );
  },

  reactivateAddon(addonId: number, reason?: string) {
    return requestJson<{ addon: PlatformAddonView }>(
      `/api/platform/addons/${encodeURIComponent(String(addonId))}/reactivate`,
      {
        method: 'POST',
        body: JSON.stringify(reason ? { reason } : {}),
      }
    );
  },

  listQuoteRequests(params: { status?: string; companyId?: number } = {}) {
    return requestJson<{ requests: PlatformQuoteRequestRow[] }>(
      `/api/platform/quote-requests${buildQuery(params)}`
    );
  },

  listQuotes(params: { status?: string; companyId?: number; latestOnly?: boolean } = {}) {
    return requestJson<{ quotes: PlatformQuoteRow[]; approvalPolicy: PlatformQuoteApprovalPolicy }>(
      `/api/platform/quotes${buildQuery(params)}`
    );
  },

  getQuoteDetail(quoteId: number) {
    return requestJson<{ quote: PlatformQuoteRow; revisions: PlatformQuoteRow[] }>(
      `/api/platform/quotes/${encodeURIComponent(String(quoteId))}`
    );
  },

  createQuoteDraft(payload: PlatformQuoteDraftPayload) {
    return requestJson<{ quote: PlatformQuoteRow }>('/api/platform/quotes', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  updateQuoteDraft(quoteId: number, payload: Partial<PlatformQuoteDraftPayload>) {
    return requestJson<{ quote: PlatformQuoteRow }>(
      `/api/platform/quotes/${encodeURIComponent(String(quoteId))}`,
      {
        method: 'PUT',
        body: JSON.stringify(payload),
      }
    );
  },

  reviseQuote(quoteId: number, payload: Partial<PlatformQuoteDraftPayload>) {
    return requestJson<{ quote: PlatformQuoteRow }>(
      `/api/platform/quotes/${encodeURIComponent(String(quoteId))}/revise`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    );
  },

  submitQuoteForApproval(quoteId: number) {
    return requestJson<{ quote: PlatformQuoteRow }>(
      `/api/platform/quotes/${encodeURIComponent(String(quoteId))}/submit`,
      { method: 'POST' }
    );
  },

  approveQuote(
    quoteId: number,
    payload: { confirmApproval: boolean; approvalNotes?: string; autoSend?: boolean }
  ) {
    return requestJson<{ quote: PlatformQuoteRow }>(
      `/api/platform/quotes/${encodeURIComponent(String(quoteId))}/approve`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    );
  },

  rejectQuoteApproval(quoteId: number, rejectionReason: string) {
    return requestJson<{ quote: PlatformQuoteRow }>(
      `/api/platform/quotes/${encodeURIComponent(String(quoteId))}/reject`,
      {
        method: 'POST',
        body: JSON.stringify({ rejectionReason }),
      }
    );
  },

  sendQuote(quoteId: number) {
    return requestJson<{ quote: PlatformQuoteRow }>(
      `/api/platform/quotes/${encodeURIComponent(String(quoteId))}/send`,
      { method: 'POST' }
    );
  },

  cancelQuote(quoteId: number, reason?: string) {
    return requestJson<{ quote: PlatformQuoteRow }>(
      `/api/platform/quotes/${encodeURIComponent(String(quoteId))}/cancel`,
      {
        method: 'POST',
        body: JSON.stringify({ reason }),
      }
    );
  },

  createRenewalQuoteDraft(quoteId: number, payload: { validUntil?: string; internalNotes?: string } = {}) {
    return requestJson<{ quote: PlatformQuoteRow }>(
      `/api/platform/quotes/${encodeURIComponent(String(quoteId))}/renew-draft`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    );
  },

  sweepExpiredQuotes() {
    return requestJson<{ summary: { expiredCount: number; expiringSoonNotified: number } }>(
      '/api/platform/quotes/sweep-expiry',
      { method: 'POST' }
    );
  },

  listAccountingPeriods(params: { companyId?: number; status?: string } = {}) {
    const qs = new URLSearchParams();
    if (params.companyId) qs.set('companyId', String(params.companyId));
    if (params.status) qs.set('status', params.status);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return requestJson<{ periods: PlatformAccountingPeriodRow[] }>(
      `/api/platform/accounting-periods${suffix}`
    );
  },

  listPeriodReopenAudit(params: { companyId?: number; periodId?: number } = {}) {
    const qs = new URLSearchParams();
    if (params.companyId) qs.set('companyId', String(params.companyId));
    if (params.periodId) qs.set('periodId', String(params.periodId));
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return requestJson<{ audit: PlatformPeriodReopenAuditRow[] }>(
      `/api/platform/accounting-periods/audit${suffix}`
    );
  },

  reopenAccountingPeriod(
    periodId: number,
    payload: { companyId?: number; justification: string; confirmReopen: boolean }
  ) {
    return requestJson<{
      period: Record<string, unknown>;
      audit: PlatformPeriodReopenAuditRow;
      reconciliation: PlatformPeriodReopenAuditRow['reconciliationSnapshot'];
    }>(`/api/platform/accounting-periods/${encodeURIComponent(String(periodId))}/reopen`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  recloseAccountingPeriod(
    periodId: number,
    payload: {
      companyId?: number;
      justification: string;
      confirmReclose: boolean;
      generateClosingEntry?: boolean;
    }
  ) {
    return requestJson<{
      period: Record<string, unknown>;
      audit: PlatformPeriodReopenAuditRow;
      reconciliation: PlatformPeriodReopenAuditRow['reconciliationSnapshot'];
    }>(`/api/platform/accounting-periods/${encodeURIComponent(String(periodId))}/reclose`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
};

export type AddonType = 'seats' | 'storage' | 'ai_allowance' | 'ocr_allowance' | 'module';
export type AddonBillingPeriod = 'monthly' | 'annual' | 'one_time' | 'both';
export type AddonBillingCycle = 'monthly' | 'annual' | 'one_time';

export interface PlatformAddonView {
  id: number;
  slug: string;
  displayName: string;
  description: string | null;
  addonType: AddonType;
  billingPeriod: AddonBillingPeriod;
  currency: string;
  monthlyPrice: string;
  annualPrice: string;
  compatibleTiers: string[];
  requiredEntitlements: string[];
  grantedEntitlements: string[];
  allowanceDelta: Record<string, unknown>;
  allowMultiple: boolean;
  isRecurring: boolean;
  isActive: boolean;
  retiredAt: string | null;
  retiredBy: number | null;
  retireReason: string | null;
  createdBy: number | null;
  createdAt: string;
  updatedAt: string;
  activeSubscriberCount: number;
  scheduledPriceChanges: PriceVersionRow[];
  effectiveMonthlyPrice: string;
  effectiveAnnualPrice: string;
  effectiveOneTimePrice: string;
  monthlyPriceVersionId: number | null;
  annualPriceVersionId: number | null;
  oneTimePriceVersionId: number | null;
}

export interface PlatformSeatPolicy {
  eligiblePlanSlugs: string[] | null;
  maxPurchasedSeats: number | null;
  prorationRule: 'daily_half_up' | 'full_period_no_proration' | 'first_day_next_period' | null;
  isConfigured: boolean;
  missingFields: string[];
  updatedBy: number | null;
  updatedAt: string | null;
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

export interface NotificationAttemptEntry {
  attempt: number;
  at: string;
  outcome: 'sent' | 'failed_retryable' | 'failed_permanent' | 'skipped_unconfigured' | 'suppressed';
  provider: string;
  providerMessageId?: string | null;
  failureCategory?: string | null;
  error?: string | null;
  nextRetryAt?: string | null;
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

export interface PlatformNotificationRow {
  id: number;
  companyId: number;
  companyName?: string | null;
  subscriptionId: number | null;
  invoiceId: number | null;
  paymentSubmissionId: number | null;
  eventType: string;
  category: 'lifecycle' | 'payment' | 'invoice';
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
  status:
    | 'pending'
    | 'processing'
    | 'sent'
    | 'failed_retryable'
    | 'failed_permanent'
    | 'skipped_unconfigured'
    | 'suppressed';
  attemptCount: number;
  maxAttempts: number;
  lastAttemptAt: string | null;
  nextAttemptAt: string | null;
  lockedUntil: string | null;
  lockedBy: string | null;
  sentAt: string | null;
  provider: string | null;
  providerMessageId: string | null;
  failureCategory: string | null;
  lastError: string | null;
  isPermanentFailure: boolean;
  attemptHistory: NotificationAttemptEntry[];
  createdAt: string;
  updatedAt: string;
}

export interface PlatformRenewalFlagRow {
  id: number;
  companyId: number;
  companyName?: string | null;
  subscriptionId: number;
  planId: number | null;
  planDisplayName?: string | null;
  billingCycle: string;
  targetPeriodStart: string;
  targetPeriodEnd: string;
  flagReason:
    | 'quote_only_plan'
    | 'custom_billing_cycle'
    | 'unpriced_plan'
    | 'unpriced_seats'
    | 'seller_profile_incomplete'
    | 'downgrade_ineligible';
  details: Record<string, unknown>;
  status: 'open' | 'resolved' | 'dismissed';
  createdAt: string;
  updatedAt: string;
  resolvedBy: number | null;
  resolvedAt: string | null;
  resolutionNotes: string | null;
}

export interface PlatformQuoteApprovalPolicy {
  mode: 'single_platform_superuser';
  requiresSecondAdmin: false;
  explicitConfirmationRequired: true;
  autoApproveThresholdConfigured: false;
  periodReopeningPolicy: 'platform_superuser_exceptional_only';
}

export interface PlatformQuoteLineItemInput {
  itemType: 'plan' | 'seats' | 'addon' | 'custom' | 'discount';
  itemKey?: string | null;
  description: string;
  quantity: number;
  unitPrice: string;
}

export interface PlatformQuoteDraftPayload {
  companyId: number;
  requestId?: number | null;
  renewalOfQuoteId?: number | null;
  planId?: number | null;
  planSlug?: string | null;
  billingCycle: 'monthly' | 'annual' | 'custom';
  periodMonths: number;
  periodStart?: string | null;
  periodEnd?: string | null;
  includedSeats?: number;
  extraSeats?: number;
  addons?: Array<{ addonSlug: string; displayName?: string | null; quantity: number }>;
  discountAmount?: string | null;
  validUntil: string;
  termsAndConditions: string;
  internalNotes?: string | null;
  lineItems: PlatformQuoteLineItemInput[];
}

export interface PlatformQuoteRequestRow {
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
  requestedBillingCycle: 'monthly' | 'annual' | 'custom';
  requestedAddons: Array<{ addonSlug: string; displayName?: string | null; quantity: number }>;
  requirements: string;
  contactName: string | null;
  contactEmail: string | null;
  status: 'open' | 'quoted' | 'closed' | 'cancelled';
  closedReason: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PlatformQuoteRow {
  id: number;
  companyId: number;
  companyName?: string | null;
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
  billingCycle: 'monthly' | 'annual' | 'custom';
  periodMonths: number;
  periodStart: string | null;
  periodEnd: string | null;
  includedSeats: number;
  extraSeats: number;
  addons: Array<{ addonSlug: string; displayName?: string | null; quantity: number }>;
  currency: string;
  subtotal: string;
  discountAmount: string;
  totalAmount: string;
  validUntil: string;
  termsAndConditions: string;
  internalNotes: string | null;
  status: 'draft' | 'pending_approval' | 'approved' | 'sent' | 'accepted' | 'declined' | 'expired' | 'superseded' | 'cancelled';
  effectiveStatus: 'draft' | 'pending_approval' | 'approved' | 'sent' | 'accepted' | 'declined' | 'expired' | 'superseded' | 'cancelled';
  declineReason: string | null;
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
  sentAt: string | null;
  acceptedAt: string | null;
  declinedAt: string | null;
  cancelledAt: string | null;
  cancellationReason: string | null;
  convertedInvoiceId: number | null;
  convertedInvoiceNumber?: string | null;
  convertedInvoiceStatus?: string | null;
  lineItems: Array<{
    id: number;
    sortOrder: number;
    itemType: string;
    itemKey: string | null;
    description: string;
    quantity: number;
    unitPrice: string;
    lineTotal: string;
    metadata: Record<string, unknown>;
  }>;
  approvalPolicy: PlatformQuoteApprovalPolicy;
  createdAt: string;
  updatedAt: string;
}

export interface PlatformAccountingPeriodRow {
  id: number;
  companyId: number;
  companyName: string;
  periodName: string;
  startDate: string;
  endDate: string;
  status: 'open' | 'soft_closed' | 'closed';
  closedBy: number | null;
  closedAt: string | null;
  closingTxnId: number | null;
  reopenedBy: number | null;
  reopenedAt: string | null;
  notes: string | null;
}

export interface PlatformPeriodReopenAuditRow {
  id: number;
  companyId: number;
  companyName?: string | null;
  periodId: number | null;
  financialYearId: number | null;
  entityType: 'fiscal_period' | 'financial_year' | 'closing_date_lock';
  periodLabel: string;
  action: 'reopen' | 'reclose';
  superuserUserId: number;
  superuserUsername: string;
  justification: string;
  confirmed: boolean;
  beforeState: Record<string, unknown>;
  afterState: Record<string, unknown>;
  reconciliationSnapshot: {
    periodStart: string;
    periodEnd: string;
    transactionCount: number;
    postedLineCount: number;
    totalDebits: string;
    totalCredits: string;
    difference: string;
    isBalanced: boolean;
  };
  createdAt: string;
}

