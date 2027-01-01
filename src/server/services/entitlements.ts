/**
 * Prime ERP — Entitlements, Allowances & Read-Only Enforcement (Phase 1B)
 *
 * Single server-side source of truth for:
 *   - Test/demo exemptions vs production enforcement
 *   - Feature gating (with universal G4 services always allowed)
 *   - Global read-only allowlist (view, export, auth, billing, renewal)
 *   - Concurrency-safe resource limits (seats, presses, POS shifts, vehicles,
 *     warehouses, storage bytes, Prime-managed monthly AI token allowance)
 */
import type { NextFunction, Request, Response } from 'express';
import type { Transaction } from '@electric-sql/pglite';
import type { ServerDatabase } from '../db.ts';
import { AccountingError } from './accountingEngine.ts';
import {
  type AccountClassification,
  type BillingCycle,
  type PlanAllowances,
  type SubscriptionStatus,
  deriveEffectiveSubscriptionStatus,
  evaluatePlanTransitionEligibility,
  isAdminOverrideExpired,
  isBillingAdmin,
  isPlatformAdmin,
  isSubscriptionOwner,
} from './subscriptionService.ts';

type Queryable = Pick<Transaction, 'query'>;

export interface HistoricalEntitlementEntry {
  feature: string;
  previousPlanSlug: string;
  downgradedAt: string;
}

export interface HistoricalAccessContext {
  active: boolean;
  feature: string;
  previousPlanSlug: string;
  downgradedAt: string;
}

export interface PeriodCloseCapabilities {
  canYearEndLock: boolean;
  canMonthlyPeriodCreate: boolean;
  canMonthlySoftClose: boolean;
  canMonthlyHardClose: boolean;
  canControlledReopen: boolean;
  canUseAdvancedChecklist: boolean;
  canConfigureChecklistPolicy: boolean;
  canUseReopenApprovalWorkflow: boolean;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      historicalAccess?: HistoricalAccessContext;
    }
  }
}

export interface ResolvedEntitlements {
  companyId: number;
  classification: AccountClassification;
  isTestDemo: boolean;
  status: SubscriptionStatus | 'missing' | 'test_demo';
  isWritable: boolean;
  isReadOnly: boolean;
  planSlug: string | null;
  planDisplayName: string | null;
  trialEndsAt: string | null;
  currentPeriodEnd: string | null;
  graceEndsAt: string | null;
  allowances: PlanAllowances;
  features: Set<string>;
  historicalFeatures: Map<string, HistoricalEntitlementEntry>;
  periodCloseCapabilities: PeriodCloseCapabilities;
  activeAddons: Array<{ slug: string; quantity: number }>;
}

const PRESS_MACHINE_TYPES = new Set(['digital_press', 'offset_press', 'photocopier']);

const UNIVERSAL_FEATURES = new Set([
  'core.gl_integrity',
  'core.rls_security',
  'core.audit_trail',
  'core.advances_reconciliation',
  'core.consent_suppression',
  'core.ai_budget_audit',
  'core.safe_exports',
  'core.backups_diagnostics',
]);

function toNumOrNull(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function mergeAllowances(base: PlanAllowances, custom: PlanAllowances, extraSeats: number): PlanAllowances {
  const out: PlanAllowances = { ...base };
  for (const key of Object.keys(custom) as Array<keyof PlanAllowances>) {
    if (custom[key] !== undefined) out[key] = custom[key];
  }
  const baseUsers = toNumOrNull(out.maxUsers);
  if (baseUsers !== null && extraSeats > 0) {
    out.maxUsers = baseUsers + extraSeats;
  }
  return out;
}

const KNOWN_SUBSCRIPTION_STATUSES = new Set<string>([
  'trial',
  'active',
  'grace',
  'read_only',
  'pending_payment',
  'suspended',
  'cancelled',
]);

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function emptyPeriodCloseCapabilities(): PeriodCloseCapabilities {
  return {
    canYearEndLock: false,
    canMonthlyPeriodCreate: false,
    canMonthlySoftClose: false,
    canMonthlyHardClose: false,
    canControlledReopen: false,
    canUseAdvancedChecklist: false,
    canConfigureChecklistPolicy: false,
    canUseReopenApprovalWorkflow: false,
  };
}

export function resolvePeriodCloseCapabilities(
  isWritable: boolean,
  isTestDemo: boolean,
  features: Set<string>
): PeriodCloseCapabilities {
  const has = (key: string) => isTestDemo || UNIVERSAL_FEATURES.has(key) || features.has(key);
  const canCore = isWritable && has('finance.core');
  const canPeriodClose = isWritable && has('finance.period_close');
  const canApprovals = has('finance.journal_approvals');
  return {
    canYearEndLock: canCore,
    canMonthlyPeriodCreate: canPeriodClose,
    canMonthlySoftClose: canPeriodClose,
    canMonthlyHardClose: canPeriodClose,
    canControlledReopen: canPeriodClose,
    canUseAdvancedChecklist: canApprovals,
    canConfigureChecklistPolicy: isWritable && canApprovals,
    canUseReopenApprovalWorkflow: isWritable && canApprovals,
  };
}

function toSafeIsoTimestamp(value: unknown): string | null {
  if (!value) return null;
  const d = value instanceof Date ? value : new Date(String(value));
  return Number.isFinite(d.getTime()) ? d.toISOString() : null;
}

async function resolveHistoricalDowngradeFeatures(
  tx: Queryable,
  companyId: number,
  activeFeatures: Set<string>,
  livePendingDowngrade?: {
    previousPlanSlug: string;
    previousFeatures: Record<string, unknown>;
    effectiveAtIso: string;
  } | null
): Promise<Map<string, HistoricalEntitlementEntry>> {
  const out = new Map<string, HistoricalEntitlementEntry>();

  const auditRes = await tx.query<{
    created_at: string;
    previous_plan_id: string | null;
    new_plan_id: string | null;
    effective_at: string | null;
    prev_slug: string | null;
    prev_features: unknown;
    new_features: unknown;
  }>(
    `SELECT sae.created_at::text AS created_at,
            sae.previous_state->>'planId' AS previous_plan_id,
            sae.new_state->>'planId' AS new_plan_id,
            sae.new_state->>'effectiveAt' AS effective_at,
            pp.slug AS prev_slug,
            pp.features AS prev_features,
            np.features AS new_features
       FROM subscription_audit_events sae
       LEFT JOIN subscription_plans pp
         ON pp.id::text = sae.previous_state->>'planId'
       LEFT JOIN subscription_plans np
         ON np.id::text = sae.new_state->>'planId'
      WHERE sae.company_id = $1
        AND sae.event_type IN ('SUBSCRIPTION_DOWNGRADE_APPLIED', 'PLATFORM_PLAN_ASSIGNED')
        AND sae.previous_state->>'planId' IS NOT NULL
        AND sae.new_state->>'planId' IS NOT NULL
        AND sae.previous_state->>'planId' <> sae.new_state->>'planId'
      ORDER BY sae.created_at DESC, sae.id DESC`,
    [companyId]
  );

  const registerRemoval = (
    feature: string,
    previousPlanSlug: string,
    downgradedAtIso: string
  ) => {
    if (UNIVERSAL_FEATURES.has(feature) || activeFeatures.has(feature)) return;
    if (!out.has(feature)) {
      out.set(feature, {
        feature,
        previousPlanSlug,
        downgradedAt: downgradedAtIso,
      });
    }
  };

  if (livePendingDowngrade) {
    for (const [k, v] of Object.entries(livePendingDowngrade.previousFeatures)) {
      if (v === true) {
        registerRemoval(k, livePendingDowngrade.previousPlanSlug, livePendingDowngrade.effectiveAtIso);
      }
    }
  }

  for (const row of auditRes.rows) {
    const prevFeatures = isPlainObject(row.prev_features) ? row.prev_features : {};
    const newFeatures = isPlainObject(row.new_features) ? row.new_features : {};
    const prevSlug = String(row.prev_slug || 'previous_plan');
    const createdIso = toSafeIsoTimestamp(row.created_at);
    const effectiveIso = toSafeIsoTimestamp(row.effective_at);
    let downgradedIso = createdIso;
    if (effectiveIso && (!createdIso || new Date(effectiveIso).getTime() < new Date(createdIso).getTime())) {
      downgradedIso = effectiveIso;
    }
    if (!downgradedIso) continue;
    for (const [k, v] of Object.entries(prevFeatures)) {
      if (v === true && newFeatures[k] !== true) {
        registerRemoval(k, prevSlug, downgradedIso);
      }
    }
  }

  return out;
}

export async function resolveCompanyEntitlements(
  tx: Queryable,
  companyId: number,
  now: Date = new Date()
): Promise<ResolvedEntitlements> {
  if (!Number.isInteger(companyId) || companyId <= 0) {
    return {
      companyId,
      classification: 'production',
      isTestDemo: false,
      status: 'missing',
      isWritable: false,
      isReadOnly: true,
      planSlug: null,
      planDisplayName: null,
      trialEndsAt: null,
      currentPeriodEnd: null,
      graceEndsAt: null,
      allowances: {},
      features: new Set<string>(UNIVERSAL_FEATURES),
      historicalFeatures: new Map(),
      periodCloseCapabilities: emptyPeriodCloseCapabilities(),
      activeAddons: [],
    };
  }

  const compRes = await tx.query<{ account_classification: AccountClassification }>(
    `SELECT account_classification FROM companies WHERE id = $1 LIMIT 1`,
    [companyId]
  );
  if (compRes.rows.length === 0) {
    return {
      companyId,
      classification: 'production',
      isTestDemo: false,
      status: 'missing',
      isWritable: false,
      isReadOnly: true,
      planSlug: null,
      planDisplayName: null,
      trialEndsAt: null,
      currentPeriodEnd: null,
      graceEndsAt: null,
      allowances: {},
      features: new Set<string>(UNIVERSAL_FEATURES),
      historicalFeatures: new Map(),
      periodCloseCapabilities: emptyPeriodCloseCapabilities(),
      activeAddons: [],
    };
  }
  const classification: AccountClassification =
    compRes.rows[0]?.account_classification === 'test_demo' ? 'test_demo' : 'production';

  // Existing testing/demo companies keep full ERP access without commercial billing.
  if (classification === 'test_demo') {
    const allEnts = await tx.query<{ key: string }>(`SELECT key FROM subscription_entitlements`);
    const features = new Set<string>(UNIVERSAL_FEATURES);
    for (const r of allEnts.rows) features.add(String(r.key));
    return {
      companyId,
      classification: 'test_demo',
      isTestDemo: true,
      status: 'test_demo',
      isWritable: true,
      isReadOnly: false,
      planSlug: 'test_demo',
      planDisplayName: 'Test / Demo Workspace',
      trialEndsAt: null,
      currentPeriodEnd: null,
      graceEndsAt: null,
      allowances: {
        maxCompanies: null,
        maxUsers: null,
        maxPresses: null,
        maxOpenPosShifts: null,
        maxVehicles: null,
        maxWarehouses: null,
        maxStorageBytes: null,
        monthlyPrimeAiTokens: null,
      },
      features,
      historicalFeatures: new Map(),
      periodCloseCapabilities: resolvePeriodCloseCapabilities(true, true, features),
      activeAddons: [],
    };
  }

  const subRes = await tx.query<any>(
    `SELECT s.*,
            sp.id AS plan_row_id,
            sp.slug AS plan_slug,
            sp.display_name AS plan_display_name,
            sp.name AS plan_name,
            sp.features AS plan_features,
            sp.allowances AS plan_allowances,
            sp.max_users AS plan_max_users,
            sp.sort_order AS plan_sort_order,
            sp.monthly_price AS plan_monthly_price,
            sp.annual_price AS plan_annual_price,
            sp.is_active AS plan_is_active,
            sp.is_quote_only AS plan_is_quote_only,
            tp.slug AS preview_slug,
            tp.display_name AS preview_display_name,
            tp.features AS preview_features,
            tp.allowances AS preview_allowances,
            tp.max_users AS preview_max_users,
            dp.id AS pending_row_id,
            dp.slug AS pending_slug,
            dp.display_name AS pending_display_name,
            dp.name AS pending_name,
            dp.features AS pending_features,
            dp.allowances AS pending_allowances,
            dp.max_users AS pending_max_users,
            dp.sort_order AS pending_sort_order,
            dp.monthly_price AS pending_monthly_price,
            dp.annual_price AS pending_annual_price,
            dp.is_active AS pending_is_active,
            dp.is_quote_only AS pending_is_quote_only
       FROM subscriptions s
       JOIN subscription_plans sp ON sp.id = s.plan_id
       LEFT JOIN subscription_plans tp ON tp.id = s.trial_preview_plan_id
       LEFT JOIN subscription_plans dp ON dp.id = s.pending_plan_id
      WHERE s.company_id = $1
      LIMIT 1`,
    [companyId]
  );

  // Fail closed for production companies without a subscription row.
  if (subRes.rows.length === 0) {
    return {
      companyId,
      classification: 'production',
      isTestDemo: false,
      status: 'missing',
      isWritable: false,
      isReadOnly: true,
      planSlug: null,
      planDisplayName: null,
      trialEndsAt: null,
      currentPeriodEnd: null,
      graceEndsAt: null,
      allowances: {},
      features: new Set<string>(UNIVERSAL_FEATURES),
      historicalFeatures: new Map(),
      periodCloseCapabilities: emptyPeriodCloseCapabilities(),
      activeAddons: [],
    };
  }

  const s = subRes.rows[0];

  // Fail closed if subscription status is missing or malformed.
  if (!s.status || !KNOWN_SUBSCRIPTION_STATUSES.has(String(s.status))) {
    return {
      companyId,
      classification: 'production',
      isTestDemo: false,
      status: 'read_only',
      isWritable: false,
      isReadOnly: true,
      planSlug: null,
      planDisplayName: null,
      trialEndsAt: null,
      currentPeriodEnd: null,
      graceEndsAt: null,
      allowances: {},
      features: new Set<string>(UNIVERSAL_FEATURES),
      historicalFeatures: new Map(),
      periodCloseCapabilities: emptyPeriodCloseCapabilities(),
      activeAddons: [],
    };
  }

  const derived = deriveEffectiveSubscriptionStatus(
    {
      status: s.status,
      trialEndsAt: s.trial_ends_at ? new Date(s.trial_ends_at).toISOString() : null,
      currentPeriodEnd: s.current_period_end ? new Date(s.current_period_end).toISOString() : null,
      graceEndsAt: s.grace_ends_at ? new Date(s.grace_ends_at).toISOString() : null,
      cancelAtPeriodEnd: Boolean(s.cancel_at_period_end),
    },
    now
  );

  // Apply scheduled downgrade immediately once pending_change_effective_at is reached,
  // even before the background scheduler persists the transition — ONLY if it passes
  // centralized eligibility revalidation (blocks unpaid elevations, quote-only & inactive plans).
  const pendingEffectiveMs = s.pending_change_effective_at
    ? new Date(s.pending_change_effective_at).getTime()
    : NaN;
  const pendingDue =
    derived.status !== 'suspended' &&
    derived.status !== 'cancelled' &&
    derived.status !== 'read_only' &&
    derived.status !== 'pending_payment' &&
    Boolean(s.pending_slug) &&
    Number.isFinite(pendingEffectiveMs) &&
    now.getTime() >= pendingEffectiveMs;
  const applyPendingDowngrade =
    pendingDue &&
    evaluatePlanTransitionEligibility({
      action: 'scheduled_downgrade_apply',
      stage: 'apply',
      effectiveStatus: derived.status,
      currentPlan: {
        id: Number(s.plan_row_id ?? s.plan_id),
        slug: String(s.plan_slug),
        sortOrder: Number(s.plan_sort_order ?? 0),
        monthlyPrice: String(s.plan_monthly_price ?? '0.00'),
        annualPrice: String(s.plan_annual_price ?? '0.00'),
        isActive: Boolean(s.plan_is_active ?? true),
        isQuoteOnly: Boolean(s.plan_is_quote_only ?? false),
        features: isPlainObject(s.plan_features) ? s.plan_features : {},
      },
      targetPlan: {
        id: Number(s.pending_row_id ?? s.pending_plan_id),
        slug: String(s.pending_slug),
        sortOrder: Number(s.pending_sort_order ?? 0),
        monthlyPrice: String(s.pending_monthly_price ?? '0.00'),
        annualPrice: String(s.pending_annual_price ?? '0.00'),
        isActive: Boolean(s.pending_is_active ?? false),
        isQuoteOnly: Boolean(s.pending_is_quote_only ?? false),
        features: isPlainObject(s.pending_features) ? s.pending_features : {},
      },
      currentBillingCycle: (s.billing_cycle || 'monthly') as BillingCycle,
      targetBillingCycle: (s.pending_billing_cycle || s.billing_cycle || 'monthly') as BillingCycle,
      isPlatformAdmin: false,
      now,
    }).allowed;

  const usePreview = !applyPendingDowngrade && derived.status === 'trial' && Boolean(s.preview_slug);
  const planSlug = String(
    applyPendingDowngrade ? s.pending_slug : usePreview ? s.preview_slug : s.plan_slug
  );
  const planDisplayName = String(
    applyPendingDowngrade
      ? s.pending_display_name || s.pending_name || s.pending_slug
      : usePreview
        ? s.preview_display_name || s.preview_slug
        : s.plan_display_name || s.plan_name
  );
  const rawFeaturesSource = applyPendingDowngrade
    ? s.pending_features
    : usePreview
      ? s.preview_features
      : s.plan_features;
  const rawFeatures = isPlainObject(rawFeaturesSource) ? rawFeaturesSource : {};
  const rawAllowancesSource = applyPendingDowngrade
    ? s.pending_allowances
    : usePreview
      ? s.preview_allowances
      : s.plan_allowances;
  const rawAllowances: PlanAllowances = {
    maxUsers: toNumOrNull(
      applyPendingDowngrade
        ? s.pending_max_users
        : usePreview
          ? s.preview_max_users
          : s.plan_max_users
    ),
    ...(isPlainObject(rawAllowancesSource) ? rawAllowancesSource : {}),
  };

  const features = new Set<string>(UNIVERSAL_FEATURES);
  for (const [k, v] of Object.entries(rawFeatures)) {
    if (v === true) features.add(k);
  }

  const overrideExpired = isAdminOverrideExpired(s.admin_override_expires_at, now);
  const customAllowances =
    !overrideExpired && isPlainObject(s.custom_allowances)
      ? (s.custom_allowances as PlanAllowances)
      : ({} as PlanAllowances);
  const adminGrantSeats = overrideExpired ? 0 : Number(s.extra_seats ?? 0);
  const purchasedExtraSeats = Number(s.purchased_extra_seats ?? 0);
  const effectiveExtraSeats = adminGrantSeats + purchasedExtraSeats;
  const allowances = mergeAllowances(rawAllowances, customAllowances, effectiveExtraSeats);

  const addonsRes = await tx.query<any>(
    `SELECT csa.quantity, sa.slug, sa.granted_entitlements, sa.allowance_delta
       FROM company_subscription_addons csa
       JOIN subscription_addons sa ON sa.id = csa.addon_id
      WHERE csa.company_id = $1
        AND csa.status = 'active'
        AND (csa.expires_at IS NULL OR csa.expires_at > $2)`,
    [companyId, now.toISOString()]
  );

  const activeAddons: Array<{ slug: string; quantity: number }> = [];
  for (const a of addonsRes.rows) {
    const qty = Number(a.quantity || 1);
    activeAddons.push({ slug: String(a.slug), quantity: qty });
    const granted = Array.isArray(a.granted_entitlements) ? a.granted_entitlements : [];
    for (const key of granted) {
      if (typeof key === 'string' && key.trim().length > 0) features.add(key.trim());
    }
    const delta = isPlainObject(a.allowance_delta) ? a.allowance_delta : {};
    for (const [k, v] of Object.entries(delta)) {
      const addVal = toNumOrNull(v);
      const curVal = toNumOrNull(allowances[k as keyof PlanAllowances]);
      if (addVal !== null && curVal !== null) {
        (allowances as any)[k] = curVal + addVal * qty;
      }
    }
  }

  const livePendingDowngrade =
    applyPendingDowngrade && Number.isFinite(pendingEffectiveMs)
      ? {
          previousPlanSlug: String(s.plan_slug),
          previousFeatures: isPlainObject(s.plan_features) ? s.plan_features : {},
          effectiveAtIso: new Date(pendingEffectiveMs).toISOString(),
        }
      : null;

  const historicalFeatures = await resolveHistoricalDowngradeFeatures(
    tx,
    companyId,
    features,
    livePendingDowngrade
  );

  return {
    companyId,
    classification: 'production',
    isTestDemo: false,
    status: derived.status,
    isWritable: derived.isWritable,
    isReadOnly: derived.isReadOnly,
    planSlug,
    planDisplayName,
    trialEndsAt: s.trial_ends_at ? new Date(s.trial_ends_at).toISOString() : null,
    currentPeriodEnd: s.current_period_end ? new Date(s.current_period_end).toISOString() : null,
    graceEndsAt: derived.graceEndsAt
      ? derived.graceEndsAt.toISOString()
      : s.grace_ends_at
        ? new Date(s.grace_ends_at).toISOString()
        : null,
    allowances,
    features,
    historicalFeatures,
    periodCloseCapabilities: resolvePeriodCloseCapabilities(derived.isWritable, false, features),
    activeAddons,
  };
}

export function hasEntitlement(ent: ResolvedEntitlements, key: string): boolean {
  if (!key || typeof key !== 'string') return false;
  if (UNIVERSAL_FEATURES.has(key)) return true;
  if (ent.isTestDemo) return true;
  return ent.features.has(key);
}

export function isRecordHistorical(value: unknown, downgradedAtIso: string): boolean {
  if (!value) return false;
  const raw = value instanceof Date ? value.toISOString() : String(value).trim();
  if (!raw) return false;
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    return raw <= downgradedAtIso.slice(0, 10);
  }
  const recMs = new Date(raw).getTime();
  const downMs = new Date(downgradedAtIso).getTime();
  if (!Number.isFinite(recMs) || !Number.isFinite(downMs)) return false;
  return recMs <= downMs;
}

export function filterHistoricalRows<T extends Record<string, any>>(
  rows: T[],
  access: HistoricalAccessContext | undefined,
  dateFields: string[] = ['created_at', 'createdAt', 'requested_at', 'requestedAt', 'start_date', 'startDate']
): T[] {
  if (!access || !access.active) return rows;
  return rows.filter(row => {
    for (const field of dateFields) {
      if (row[field] !== undefined && row[field] !== null && row[field] !== '') {
        return isRecordHistorical(row[field], access.downgradedAt);
      }
    }
    return false;
  });
}

// Explicit allowlist of HTTP calls permitted while a production company is in read-only mode.
export function isAllowedInReadOnlyMode(method: string, rawUrl: string): boolean {
  const upper = method.toUpperCase();
  if (upper === 'GET' || upper === 'HEAD' || upper === 'OPTIONS') {
    return true;
  }
  const path = rawUrl.split('?')[0].toLowerCase();
  const allowedPrefixes = [
    '/api/auth/',
    '/api/subscriptions/',
    '/api/platform/',
    '/api/switch-company',
    '/api/export',
    '/api/backups/',
    '/api/privacy/',
  ];
  return allowedPrefixes.some(p => path.startsWith(p));
}

// ─── Transactional Resource Allowance Guards ─────────────────────────────────
// Locks the company's subscriptions row FOR UPDATE (never companies) so
// pms_app_role does not require UPDATE privileges on companies.
async function lockSubscriptionAndResolve(tx: Queryable, companyId: number): Promise<ResolvedEntitlements> {
  const compRes = await tx.query<{ account_classification: AccountClassification }>(
    `SELECT account_classification FROM companies WHERE id = $1 LIMIT 1`,
    [companyId]
  );
  if (compRes.rows[0]?.account_classification !== 'test_demo') {
    await tx.query(`SELECT id FROM subscriptions WHERE company_id = $1 FOR UPDATE`, [companyId]);
  }
  return resolveCompanyEntitlements(tx, companyId);
}

export async function countActiveSeats(tx: Queryable, companyId: number): Promise<number> {
  const res = await tx.query<{ cnt: string }>(
    `SELECT COUNT(*)::text AS cnt
       FROM company_memberships
      WHERE company_id = $1
        AND is_active = TRUE
        AND revoked_at IS NULL
        AND (expires_on IS NULL OR expires_on >= CURRENT_DATE)`,
    [companyId]
  );
  return Number(res.rows[0]?.cnt ?? 0);
}

export async function assertCanAllocateSeat(tx: Queryable, companyId: number): Promise<void> {
  const ent = await lockSubscriptionAndResolve(tx, companyId);
  if (ent.isTestDemo) return;
  const maxSeats = toNumOrNull(ent.allowances.maxUsers);
  if (maxSeats === null) return;
  const activeSeats = await countActiveSeats(tx, companyId);
  if (activeSeats >= maxSeats) {
    throw new AccountingError(
      403,
      `Seat limit reached (${activeSeats}/${maxSeats}). Upgrade your subscription or add extra seats to invite or reactivate more users.`,
      'SEAT_LIMIT_REACHED'
    );
  }
}

export async function assertCanAddPress(
  tx: Queryable,
  companyId: number,
  machineType: string
): Promise<void> {
  // Finishing equipment (guillotine, stitcher, binder, laminator) is explicitly excluded.
  if (!PRESS_MACHINE_TYPES.has(String(machineType || '').toLowerCase())) {
    return;
  }
  const ent = await lockSubscriptionAndResolve(tx, companyId);
  if (ent.isTestDemo) return;
  const maxPresses = toNumOrNull(ent.allowances.maxPresses);
  if (maxPresses === null) return;
  const res = await tx.query<{ cnt: string }>(
    `SELECT COUNT(*)::text AS cnt
       FROM printing_machines
      WHERE company_id = $1
        AND status <> 'retired'
        AND machine_type IN ('digital_press', 'offset_press', 'photocopier')`,
    [companyId]
  );
  const count = Number(res.rows[0]?.cnt ?? 0);
  if (count >= maxPresses) {
    throw new AccountingError(
      403,
      `Printing press limit reached (${count}/${maxPresses}). Upgrade your subscription to add more presses.`,
      'PRESS_LIMIT_REACHED'
    );
  }
}

export async function assertCanOpenPosShift(tx: Queryable, companyId: number): Promise<void> {
  const ent = await lockSubscriptionAndResolve(tx, companyId);
  if (ent.isTestDemo) return;
  const maxShifts = toNumOrNull(ent.allowances.maxOpenPosShifts);
  if (maxShifts === null) return;
  const res = await tx.query<{ cnt: string }>(
    `SELECT COUNT(*)::text AS cnt
       FROM pos_shifts
      WHERE company_id = $1 AND status = 'open'`,
    [companyId]
  );
  const count = Number(res.rows[0]?.cnt ?? 0);
  if (count >= maxShifts) {
    throw new AccountingError(
      403,
      `Active POS till limit reached (${count}/${maxShifts}). Close an open shift or upgrade your subscription.`,
      'POS_SHIFT_LIMIT_REACHED'
    );
  }
}

export async function assertCanAddVehicle(tx: Queryable, companyId: number): Promise<void> {
  const ent = await lockSubscriptionAndResolve(tx, companyId);
  if (ent.isTestDemo) return;
  const maxVehicles = toNumOrNull(ent.allowances.maxVehicles);
  if (maxVehicles === null) return;
  const res = await tx.query<{ cnt: string }>(
    `SELECT COUNT(*)::text AS cnt
       FROM vehicles
      WHERE company_id = $1 AND status <> 'retired'`,
    [companyId]
  );
  const count = Number(res.rows[0]?.cnt ?? 0);
  if (count >= maxVehicles) {
    throw new AccountingError(
      403,
      `Delivery vehicle limit reached (${count}/${maxVehicles}). Upgrade your subscription to add more vehicles.`,
      'VEHICLE_LIMIT_REACHED'
    );
  }
}

export async function assertCanAddWarehouse(tx: Queryable, companyId: number): Promise<void> {
  const ent = await lockSubscriptionAndResolve(tx, companyId);
  if (ent.isTestDemo) return;
  const maxWarehouses = toNumOrNull(ent.allowances.maxWarehouses);
  if (maxWarehouses === null) return;
  const res = await tx.query<{ cnt: string }>(
    `SELECT COUNT(*)::text AS cnt
       FROM warehouses
      WHERE company_id = $1 AND is_active = TRUE`,
    [companyId]
  );
  const count = Number(res.rows[0]?.cnt ?? 0);
  if (count >= maxWarehouses) {
    throw new AccountingError(
      403,
      `Warehouse limit reached (${count}/${maxWarehouses}). Upgrade your subscription to add more warehouses.`,
      'WAREHOUSE_LIMIT_REACHED'
    );
  }
}

export async function getCompanyStorageBytes(tx: Queryable, companyId: number): Promise<number> {
  const [stored, exchanges] = await Promise.all([
    tx.query<{ bytes: string }>(
      `SELECT COALESCE(SUM(size_bytes), 0)::text AS bytes FROM stored_files WHERE company_id = $1`,
      [companyId]
    ),
    tx.query<{ bytes: string }>(
      `SELECT COALESCE(SUM(size_bytes), 0)::text AS bytes
         FROM sales_exchange_attachments
        WHERE company_id = $1 AND stored_file_id IS NULL`,
      [companyId]
    ),
  ]);
  return Number(stored.rows[0]?.bytes ?? 0) + Number(exchanges.rows[0]?.bytes ?? 0);
}

export async function assertStorageQuota(
  tx: Queryable,
  companyId: number,
  additionalBytes: number
): Promise<void> {
  const ent = await lockSubscriptionAndResolve(tx, companyId);
  if (ent.isTestDemo) return;
  const maxBytes = toNumOrNull(ent.allowances.maxStorageBytes);
  if (maxBytes === null) return;
  const currentBytes = await getCompanyStorageBytes(tx, companyId);
  if (currentBytes + Math.max(0, additionalBytes) > maxBytes) {
    throw new AccountingError(
      403,
      `Document storage limit exceeded (${currentBytes + Math.max(0, additionalBytes)} > ${maxBytes} bytes). Upgrade your plan or free up space.`,
      'STORAGE_LIMIT_EXCEEDED'
    );
  }
}

export async function getPrimeAiMonthlyUsage(
  tx: Queryable,
  companyId: number,
  period: string
): Promise<{ usedTokens: number; reservedTokens: number; totalTokens: number }> {
  const res = await tx.query<{ used: string; reserved: string }>(
    `SELECT COALESCE(SUM(CASE WHEN state = 'settled' THEN COALESCE(total_tokens, reservation_tokens) ELSE 0 END), 0)::text AS used,
            COALESCE(SUM(CASE WHEN state IN ('reserved', 'invoking') THEN reservation_tokens ELSE 0 END), 0)::text AS reserved
       FROM ai_usage_attempts
      WHERE company_id = $1
        AND period = $2
        AND funding_source = 'prime_managed'`,
    [companyId, period]
  );
  const usedTokens = Number(res.rows[0]?.used ?? 0);
  const reservedTokens = Number(res.rows[0]?.reserved ?? 0);
  return { usedTokens, reservedTokens, totalTokens: usedTokens + reservedTokens };
}

export async function assertPrimeAiAllowance(
  tx: Queryable,
  companyId: number,
  period: string,
  additionalTokens: number
): Promise<void> {
  const ent = await lockSubscriptionAndResolve(tx, companyId);
  if (ent.isTestDemo) return;
  const limit = toNumOrNull(ent.allowances.monthlyPrimeAiTokens);
  if (limit === null) return;
  const usage = await getPrimeAiMonthlyUsage(tx, companyId, period);
  if (limit <= 0 || usage.totalTokens + Math.max(0, additionalTokens) > limit) {
    throw new AccountingError(
      429,
      `Monthly Prime-managed AI allowance exceeded (${usage.totalTokens + Math.max(0, additionalTokens)} > ${limit} tokens). Upgrade your plan or configure your own AI provider key.`,
      'PRIME_AI_ALLOWANCE_EXCEEDED'
    );
  }
}

// ─── Express Middleware Factories ────────────────────────────────────────────
export function createEntitlementMiddleware(db: ServerDatabase) {
  const requireEntitlement = (featureKey: string) => {
    return async (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = req.auth;
        if (!auth || !Number.isInteger(auth.companyId) || auth.companyId <= 0) {
          return res.status(401).json({ error: 'Authentication required' });
        }
        if (!featureKey || typeof featureKey !== 'string') {
          return res.status(403).json({
            error: 'Required subscription entitlement could not be verified.',
            code: 'ENTITLEMENT_REQUIRED',
          });
        }
        const ent = await db.withSystemDb(tx => resolveCompanyEntitlements(tx, auth.companyId));
        if (!hasEntitlement(ent, featureKey)) {
          return res.status(403).json({
            error: `Your current subscription plan does not include ${featureKey}.`,
            code: 'ENTITLEMENT_REQUIRED',
            feature: featureKey,
            planSlug: ent.planSlug,
          });
        }
        return next();
      } catch (err) {
        console.error('[Entitlement Middleware Error]', err);
        return res.status(500).json({
          error: 'Unable to verify subscription entitlement.',
          code: 'ENTITLEMENT_CHECK_FAILED',
        });
      }
    };
  };

  const requireAnyEntitlement = (featureKeys: string[]) => {
    return async (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = req.auth;
        if (!auth || !Number.isInteger(auth.companyId) || auth.companyId <= 0) {
          return res.status(401).json({ error: 'Authentication required' });
        }
        if (!Array.isArray(featureKeys) || featureKeys.length === 0) {
          return res.status(403).json({
            error: 'Required subscription entitlement could not be verified.',
            code: 'ENTITLEMENT_REQUIRED',
          });
        }
        const ent = await db.withSystemDb(tx => resolveCompanyEntitlements(tx, auth.companyId));
        if (!featureKeys.some(key => hasEntitlement(ent, key))) {
          return res.status(403).json({
            error: `Your current subscription plan does not include the required feature.`,
            code: 'ENTITLEMENT_REQUIRED',
            feature: featureKeys[0],
            planSlug: ent.planSlug,
          });
        }
        return next();
      } catch (err) {
        console.error('[Entitlement Middleware Error]', err);
        return res.status(500).json({
          error: 'Unable to verify subscription entitlement.',
          code: 'ENTITLEMENT_CHECK_FAILED',
        });
      }
    };
  };

  const requirePlatformAdmin = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const auth = req.auth;
      if (!auth) return res.status(401).json({ error: 'Authentication required' });
      const ok = await db.withSystemDb(tx => isPlatformAdmin(tx, auth.userId));
      if (!ok) {
        return res.status(403).json({
          error: 'Platform Super Administrator access required.',
          code: 'PLATFORM_ADMIN_REQUIRED',
        });
      }
      return next();
    } catch (err) {
      console.error('[Platform Admin Middleware Error]', err);
      return res.status(500).json({ error: 'Internal server error' });
    }
  };

  const requireBillingAuthority = (opts: { ownerOnly?: boolean } = {}) => {
    return async (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = req.auth;
        if (!auth) return res.status(401).json({ error: 'Authentication required' });
        const allowed = await db.withSystemDb(async tx => {
          const [platform, owner, billing] = await Promise.all([
            isPlatformAdmin(tx, auth.userId),
            isSubscriptionOwner(tx, auth.companyId, auth.userId),
            opts.ownerOnly ? Promise.resolve(false) : isBillingAdmin(tx, auth.companyId, auth.userId),
          ]);
          return platform || owner || billing;
        });
        if (!allowed) {
          return res.status(403).json({
            error: opts.ownerOnly
              ? 'Only the Business Owner or a Platform Super Administrator may perform this action.'
              : 'Subscription billing authority required.',
            code: opts.ownerOnly ? 'SUBSCRIPTION_OWNER_REQUIRED' : 'BILLING_AUTHORITY_REQUIRED',
          });
        }
        return next();
      } catch (err) {
        console.error('[Billing Authority Middleware Error]', err);
        return res.status(500).json({ error: 'Internal server error' });
      }
    };
  };

  const requireEntitlementOrHistoricalRead = (featureKey: string) => {
    return async (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = req.auth;
        if (!auth || !Number.isInteger(auth.companyId) || auth.companyId <= 0) {
          return res.status(401).json({ error: 'Authentication required' });
        }
        if (!featureKey || typeof featureKey !== 'string') {
          return res.status(403).json({
            error: 'Required subscription entitlement could not be verified.',
            code: 'ENTITLEMENT_REQUIRED',
          });
        }
        const ent = await db.withSystemDb(tx => resolveCompanyEntitlements(tx, auth.companyId));
        if (hasEntitlement(ent, featureKey)) {
          return next();
        }
        const historical = ent.historicalFeatures.get(featureKey);
        if (historical) {
          const method = req.method.toUpperCase();
          if (method === 'GET' || method === 'HEAD') {
            req.historicalAccess = {
              active: true,
              feature: featureKey,
              previousPlanSlug: historical.previousPlanSlug,
              downgradedAt: historical.downgradedAt,
            };
            res.setHeader('X-Subscription-Access-Mode', 'historical_read_only');
            res.setHeader('X-Historical-Downgrade-At', historical.downgradedAt);
            res.setHeader('X-Historical-Feature', featureKey);
            return next();
          }
          return res.status(403).json({
            error: `Your workspace previously had ${featureKey} (${historical.previousPlanSlug}) and is now downgraded. Historical records remain read-only; mutations are prohibited until you upgrade.`,
            code: 'HISTORICAL_READ_ONLY_AFTER_DOWNGRADE',
            feature: featureKey,
            planSlug: ent.planSlug,
            previousPlanSlug: historical.previousPlanSlug,
            downgradedAt: historical.downgradedAt,
          });
        }
        return res.status(403).json({
          error: `Your current subscription plan does not include ${featureKey}.`,
          code: 'ENTITLEMENT_REQUIRED',
          feature: featureKey,
          planSlug: ent.planSlug,
        });
      } catch (err) {
        console.error('[Entitlement Middleware Error]', err);
        return res.status(500).json({
          error: 'Unable to verify subscription entitlement.',
          code: 'ENTITLEMENT_CHECK_FAILED',
        });
      }
    };
  };

  return {
    requireEntitlement,
    requireEntitlementOrHistoricalRead,
    requireAnyEntitlement,
    requirePlatformAdmin,
    requireBillingAuthority,
  };
}
