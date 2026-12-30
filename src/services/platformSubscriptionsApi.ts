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
    customAllowances: PlanAllowances;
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
    return requestJson<{ payment: PlatformPaymentRow; auditEvents: SubscriptionAuditEventRow[] }>(
      `/api/platform/payments/${submissionId}`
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
    return requestJson<{ plans: PlatformPlan[]; versioningMode: string }>(
      `/api/platform/plans${buildQuery(params)}`
    );
  },

  getPlanDetail(planId: number) {
    return requestJson<{
      plan: PlatformPlan;
      activeSubscriberCount: number;
      versioningMode: string;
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
    }
  ) {
    return requestJson<{
      plan: PlatformPlan;
      activeSubscriberCount: number;
      appliedToExistingSubscribers: boolean;
    }>(`/api/platform/plans/${planId}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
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

  probeStorageReadiness() {
    return requestJson<{ readiness: StorageReadinessReport }>(
      '/api/platform/storage-readiness/probe',
      { method: 'POST' }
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
};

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

