/**
 * Prime ERP — Subscription & Platform Administration Routes (Phase 1B)
 *
 * Tenant routes (/api/subscriptions/*):
 *   Strictly scoped to req.auth.companyId, separating Business Owner and
 *   delegated Billing Administrator authority from ordinary ERP Administrator.
 *
 * Platform routes (/api/platform/*):
 *   Strictly gated by requirePlatformAdmin (platform_admins table).
 *   Ordinary company Administrators ALWAYS receive 403 Forbidden.
 */
import crypto from 'node:crypto';
import { Router, Request, Response } from 'express';
import type { ServerDatabase } from '../db.ts';
import { createAuthMiddleware } from '../middleware/auth.ts';
import { csrfProtection } from '../middleware/csrf.ts';
import { AccountingError } from '../services/accountingEngine.ts';
import { parsePositiveIntParam } from '../lib/params.ts';
import {
  claimAndProcessNotificationBatch,
  getPlatformNotificationDetail,
  getPlatformNotificationSummary,
  getSmtpProviderStatus,
  listPlatformNotifications,
  listTenantInAppNotifications,
  markAllTenantInAppNotificationsRead,
  markTenantInAppNotificationRead,
  retryPlatformNotification,
  sendPlatformTestEmail,
} from '../services/subscriptionNotificationService.ts';
import {
  listRenewalFlags,
  resolveRenewalFlag,
  runScheduledRenewalInvoicingAll,
} from '../services/subscriptionRenewalService.ts';
import {
  type BillingCycle,
  type SubscriptionStatus,
  assertPlanTransitionEligibility,
  buildTenantPlanTransitions,
  calculateUpgradeProration,
  countActiveSubscribersByPlan,
  countActiveSubscribersForPlan,
  createStandardSubscriptionInvoice,
  createSubscriptionInvoice,
  createSubscriptionPlan,
  createUpgradeProrationInvoice,
  deriveEffectiveStatusFromRow,
  deriveEffectiveStatusSql,
  deriveEffectiveSubscriptionStatus,
  evaluateCommercialReadiness,
  evaluatePlanTransitionEligibility,
  evaluatePlatformInvoiceEligibility,
  voidPlatformInvoice,
  formatMoneyCents,
  getCompanySubscription,
  getPlanById,
  getPlanBySlug,
  getPlatformSubscriptionOverview,
  grantPlatformAdmin,
  hasPrepaidFuturePeriod,
  isAdminOverrideEffective,
  isBillingAdmin,
  isPlatformAdmin,
  isSubscriptionOwner,
  resolvePrepaidUpgradeQuote,
  listPlans,
  parseMoneyCents,
  platformActivateSubscription,
  platformApplySubscriptionOverride,
  platformAssignSubscriptionPlan,
  platformCancelSubscription,
  platformReactivateSubscription,
  platformRenewSubscription,
  platformSuspendSubscription,
  requestCancellationAtPeriodEnd,
  resumeCancelledSubscription,
  revokePlatformAdmin,
  scheduleDowngrade,
  setBillingAdmin,
  setCompanyClassification,
  setSubscriptionPlanActive,
  submitManualPayment,
  switchTrialPreviewPlan,
  updateSubscriptionPlan,
  verifyManualPayment,
  withPlatformAdminIdempotency,
  writeSubscriptionAuditEvent,
} from '../services/subscriptionService.ts';
import {
  cancelScheduledSeatReduction,
  createSeatPurchaseInvoice,
  getSeatPolicy,
  getTenantSeatSummary,
  previewSeatPurchaseQuote,
  scheduleSeatReduction,
  updateSeatPolicy,
  type SeatProrationRule,
} from '../services/subscriptionSeatsService.ts';
import {
  cancelTenantAddonAtPeriodEnd,
  createAddonPurchaseInvoice,
  createPlatformAddon,
  listPlatformAddons,
  listTenantAddonCatalogue,
  previewAddonPurchase,
  reactivatePlatformAddon,
  retirePlatformAddon,
  resumeTenantAddon,
  updatePlatformAddon,
} from '../services/subscriptionAddonService.ts';
import type {
  AddonBillingCycle,
  AddonBillingPeriod,
  AddonType,
} from '../services/subscriptionAddonMath.ts';
import {
  acceptTenantQuote,
  approvePlatformQuote,
  cancelPlatformQuote,
  cancelQuoteRequest,
  createCustomTermRenewalQuoteDraft,
  createPlatformQuoteDraft,
  createQuoteRequest,
  declineTenantQuote,
  expireDueQuotesAndNotify,
  getPlatformQuoteDetail,
  getTenantQuoteDetail,
  listPlatformQuoteRequests,
  listPlatformQuotes,
  listTenantQuoteRequests,
  listTenantQuotes,
  rejectPlatformQuoteApproval,
  revisePlatformQuote,
  sendPlatformQuote,
  submitQuoteForApproval,
  updatePlatformQuoteDraft,
} from '../services/subscriptionQuoteService.ts';
import { evaluateQuoteApprovalPolicy } from '../services/subscriptionQuoteMath.ts';
import {
  listPlatformAccountingPeriods,
  listPlatformPeriodReopenAudit,
  reclosePeriodAsPlatformSuperuser,
  reopenPeriodAsPlatformSuperuser,
} from '../services/periodReopenControlService.ts';
import {
  renderSubscriptionInvoicePdfBuffer,
  type SubscriptionInvoicePdfRow,
} from '../services/subscriptionInvoicePdfService.ts';
import { renderSubscriptionReceiptPdfBuffer } from '../services/subscriptionReceiptPdfService.ts';
import {
  applyTenantCreditToInvoice,
  decidePaymentRefund,
  decidePaymentReversal,
  getPaymentNetPaidCents,
  getReceiptPdfRow,
  listReceiptsForCompany,
  listRefunds,
  listReversals,
  listTenantCredits,
  recordManualRefundPayout,
  recordOverpaymentWithCredit,
  recordUnderpaymentReceipt,
  requestPaymentRefund,
  requestPaymentReversal,
} from '../services/subscriptionSettlementService.ts';
import {
  getPlatformSellerProfileSummary,
  upsertPlatformSellerProfile,
  validateSellerProfileReason,
  validateSellerProfileRequestBody,
} from '../services/platformSellerProfileService.ts';
import {
  countActiveSeats,
  assertStorageQuota,
  createEntitlementMiddleware,
  getCompanyStorageBytes,
  getPrimeAiMonthlyUsage,
  resolveCompanyEntitlements,
} from '../services/entitlements.ts';
import {
  buildOpaqueEvidenceStorageKey,
  checkStorageHealth,
  deleteCompanyFile,
  evaluateStorageReadiness,
  inspectEvidenceStorageConsistency,
  loadCompanyFileResult,
  runStorageRoundTripProbe,
  StorageVaultError,
  storeCompanyFile,
  validateEvidenceUploadPayload,
  verifyBufferSha256,
} from '../services/fileVault.ts';
import {
  PRICE_INCREASE_MIN_NOTICE_DAYS,
  cancelScheduledPriceVersion,
  listPriceVersions,
  listTenantGrandfathering,
  recordPriceVersion,
  resolveEffectivePrice,
  revokeTenantGrandfathering,
  syncEffectivePriceVersions,
  upsertTenantGrandfathering,
  type PriceBillingCycle,
  type PriceGrandfatherRule,
  type PriceItemType,
} from '../services/subscriptionPricingService.ts';

function handleErr(res: Response, err: unknown): Response {
  if (err instanceof AccountingError) {
    return res.status(err.statusCode).json({ error: err.message, code: err.code });
  }
  if (err instanceof StorageVaultError) {
    return res.status(err.statusCode).json({ error: err.message, code: err.code });
  }
  const pgErr = err as { code?: string; constraint?: string } | null;
  if (pgErr?.code === '23505') {
    const constraint = String(pgErr.constraint || '').toLowerCase();
    if (constraint === 'uq_sub_pay_normalized_ref') {
      return res.status(409).json({
        error: 'This payment reference has already been submitted.',
        code: 'DUPLICATE_PAYMENT_REFERENCE',
      });
    }
    if (constraint === 'uq_sub_pay_one_pending_per_invoice') {
      return res.status(409).json({
        error: 'A payment submission is already pending verification for this invoice.',
        code: 'PAYMENT_ALREADY_PENDING',
      });
    }
    if (constraint === 'uq_sub_pay_one_approved_per_invoice') {
      return res.status(409).json({
        error: 'This invoice has already been settled by an approved payment.',
        code: 'INVOICE_ALREADY_PAID',
      });
    }
    if (constraint === 'uq_sub_pay_company_idempotency') {
      return res.status(409).json({
        error: 'This idempotency key has already been used for a different payment submission.',
        code: 'IDEMPOTENCY_KEY_CONFLICT',
      });
    }
    if (
      constraint === 'uq_sub_invoice_standard_idempotency' ||
      constraint === 'uq_sub_invoice_upgrade_idempotency' ||
      constraint === 'uq_sub_invoice_addon_idempotency'
    ) {
      return res.status(409).json({
        error: 'Idempotency key was already used with a different invoice request.',
        code: 'IDEMPOTENCY_KEY_REUSED',
      });
    }
    return res.status(409).json({ error: 'Duplicate record conflict.', code: 'DUPLICATE_RECORD' });
  }
  if (pgErr?.code === '23514') {
    const constraint = String(pgErr.constraint || '').toLowerCase();
    if (constraint === 'chk_sub_refund_maker_checker' || constraint === 'chk_sub_reversal_maker_checker') {
      return res.status(403).json({
        error: 'Maker-checker policy requires a different platform administrator to decide this request.',
        code: 'SELF_APPROVAL_FORBIDDEN',
      });
    }
  }
  if (pgErr?.code === '22003') {
    return res.status(400).json({ error: 'Amount exceeds supported numeric limit.', code: 'INVALID_MONEY_AMOUNT' });
  }
  if (pgErr?.code === '22P02' || pgErr?.code === '23503') {
    return res.status(400).json({ error: 'Invalid input or referenced record.', code: 'INVALID_INPUT' });
  }
  console.error('[Subscription Route Error]', err);
  return res.status(500).json({ error: 'Internal server error' });
}

function utcPeriod(): string {
  return new Date().toISOString().slice(0, 7);
}

function parsePagination(query: Request['query'], defaultLimit = 50, maxLimit = 200) {
  const rawLimit = Number(query?.limit ?? defaultLimit);
  const limit = Number.isFinite(rawLimit) ? Math.min(maxLimit, Math.max(1, Math.floor(rawLimit))) : defaultLimit;
  const rawPage = query?.page !== undefined ? Number(query.page) : NaN;
  const rawOffset = query?.offset !== undefined ? Number(query.offset) : NaN;
  let offset = 0;
  let page = 1;
  if (Number.isFinite(rawPage) && rawPage >= 1) {
    page = Math.floor(rawPage);
    offset = (page - 1) * limit;
  } else if (Number.isFinite(rawOffset) && rawOffset >= 0) {
    offset = Math.floor(rawOffset);
    page = Math.floor(offset / limit) + 1;
  }
  return { page, limit, offset };
}

function parseBillingCycleInput(raw: unknown, required: boolean): BillingCycle | undefined {
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    if (required) {
      throw new AccountingError(400, "billingCycle must be 'monthly', 'annual', or 'custom'.", 'INVALID_BILLING_CYCLE');
    }
    return undefined;
  }
  const value = String(raw).trim().toLowerCase();
  if (value !== 'monthly' && value !== 'annual' && value !== 'custom') {
    throw new AccountingError(400, "billingCycle must be 'monthly', 'annual', or 'custom'.", 'INVALID_BILLING_CYCLE');
  }
  return value as BillingCycle;
}

function parseTenantBillingCycle(raw: unknown, fallback: 'monthly' | 'annual' | undefined): 'monthly' | 'annual' | undefined {
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    return fallback;
  }
  const value = String(raw).trim().toLowerCase();
  if (value !== 'monthly' && value !== 'annual') {
    throw new AccountingError(400, "billingCycle must be 'monthly' or 'annual'.", 'INVALID_BILLING_CYCLE');
  }
  return value;
}

function readIdempotencyKey(req: Request): string | null {
  const h = req.headers['idempotency-key'];
  const headerVal = Array.isArray(h) ? h[0] : h;
  if (headerVal && String(headerVal).trim()) return String(headerVal).trim();
  if (req.body?.idempotencyKey && String(req.body.idempotencyKey).trim()) {
    return String(req.body.idempotencyKey).trim();
  }
  return null;
}

async function loadCompanyUsage(tx: any, companyId: number) {
  const [seats, presses, shifts, vehicles, warehouses, storageBytes, aiUsage] = await Promise.all([
    countActiveSeats(tx, companyId),
    tx.query(
      `SELECT COUNT(*)::text AS cnt FROM printing_machines
        WHERE company_id = $1 AND status <> 'retired'
          AND machine_type IN ('digital_press', 'offset_press', 'photocopier')`,
      [companyId]
    ),
    tx.query(`SELECT COUNT(*)::text AS cnt FROM pos_shifts WHERE company_id = $1 AND status = 'open'`, [
      companyId,
    ]),
    tx.query(`SELECT COUNT(*)::text AS cnt FROM vehicles WHERE company_id = $1 AND status <> 'retired'`, [
      companyId,
    ]),
    tx.query(`SELECT COUNT(*)::text AS cnt FROM warehouses WHERE company_id = $1 AND is_active = TRUE`, [
      companyId,
    ]),
    getCompanyStorageBytes(tx, companyId),
    getPrimeAiMonthlyUsage(tx, companyId, utcPeriod()),
  ]);

  return {
    activeSeats: seats,
    presses: Number(presses.rows[0]?.cnt ?? 0),
    openPosShifts: Number(shifts.rows[0]?.cnt ?? 0),
    vehicles: Number(vehicles.rows[0]?.cnt ?? 0),
    warehouses: Number(warehouses.rows[0]?.cnt ?? 0),
    storageBytes,
    primeAiPeriod: utcPeriod(),
    primeAiUsedTokens: aiUsage.usedTokens,
    primeAiReservedTokens: aiUsage.reservedTokens,
    primeAiTotalTokens: aiUsage.totalTokens,
  };
}

export function createSubscriptionRoutes(db: ServerDatabase): Router {
  const router = Router();
  const { requireAuth, rejectCrossCompanyParams } = createAuthMiddleware(db);
  const { requirePlatformAdmin, requireBillingAuthority } = createEntitlementMiddleware(db);

  // ─── Public Plan Catalogue ─────────────────────────────────────────────────
  router.get('/subscriptions/plans', async (_req: Request, res: Response) => {
    try {
      const plans = await db.withSystemDb(async tx => {
        await syncEffectivePriceVersions(tx);
        const rawPlans = await listPlans(tx, { publicOnly: true });
        return Promise.all(
          rawPlans.map(async plan => {
            const [monthly, annual] = await Promise.all([
              resolveEffectivePrice(tx, { itemType: 'plan', itemKey: plan.slug, billingCycle: 'monthly' }),
              resolveEffectivePrice(tx, { itemType: 'plan', itemKey: plan.slug, billingCycle: 'annual' }),
            ]);
            return {
              ...plan,
              monthlyPrice: monthly.unitPrice,
              annualPrice: annual.unitPrice,
              currency: monthly.currency || plan.currency,
              scheduledMonthlyChange: monthly.scheduledNext,
              scheduledAnnualChange: annual.scheduledNext,
            };
          })
        );
      });
      return res.json({ currency: 'MWK', currencySymbol: 'K', priceVersioningMode: 'versioned', plans });
    } catch (err) {
      return handleErr(res, err);
    }
  });

  // ─── Authenticated Tenant Subscription Summary & Live Usage ────────────────
  router.get(
    '/subscriptions/current',
    requireAuth,
    rejectCrossCompanyParams,
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const payload = await db.withSystemDb(async tx => {
          await syncEffectivePriceVersions(tx);
          const [ent, sub, usage, owner, billing, platform, rawPublicPlans] = await Promise.all([
            resolveCompanyEntitlements(tx, auth.companyId),
            getCompanySubscription(tx, auth.companyId),
            loadCompanyUsage(tx, auth.companyId),
            isSubscriptionOwner(tx, auth.companyId, auth.userId),
            isBillingAdmin(tx, auth.companyId, auth.userId),
            isPlatformAdmin(tx, auth.userId),
            listPlans(tx, { publicOnly: true }),
          ]);
          const publicPlans = await Promise.all(
            rawPublicPlans.map(async plan => {
              const [monthly, annual] = await Promise.all([
                resolveEffectivePrice(tx, {
                  companyId: auth.companyId,
                  itemType: 'plan',
                  itemKey: plan.slug,
                  billingCycle: 'monthly',
                }),
                resolveEffectivePrice(tx, {
                  companyId: auth.companyId,
                  itemType: 'plan',
                  itemKey: plan.slug,
                  billingCycle: 'annual',
                }),
              ]);
              return {
                ...plan,
                monthlyPrice: monthly.unitPrice,
                annualPrice: annual.unitPrice,
                currency: monthly.currency || plan.currency,
                monthlyPriceSource: monthly.source,
                annualPriceSource: annual.source,
                monthlyGrandfatherUntil: monthly.grandfatherUntil,
                annualGrandfatherUntil: annual.grandfatherUntil,
                scheduledMonthlyChange: monthly.scheduledNext,
                scheduledAnnualChange: annual.scheduledNext,
              };
            })
          );
          const currentPlan = sub ? await getPlanById(tx, sub.planId) : null;
          const effectiveStatus = (ent.status === 'test_demo' ? 'active' : ent.status) as
            | SubscriptionStatus
            | 'missing';
          const planTransitions = buildTenantPlanTransitions({
            effectiveStatus,
            isTestDemo: ent.isTestDemo,
            hasSubscription: Boolean(sub),
            currentPlan,
            currentBillingCycle: sub?.billingCycle || 'monthly',
            currentPeriodStart: sub?.currentPeriodStart ?? null,
            currentPeriodEnd: sub?.currentPeriodEnd ?? null,
            trialEndsAt: sub?.trialEndsAt ?? null,
            plans: publicPlans,
            isPlatformAdmin: platform,
          });
          // When stacked prepaid renewals are active, check Option 3 receipt-chain eligibility
          // so covered upgrades become selectable while uncovered cases keep manual review.
          const nowForTransitions = new Date();
          if (
            !ent.isTestDemo &&
            sub &&
            currentPlan &&
            effectiveStatus === 'active' &&
            hasPrepaidFuturePeriod(
              { currentPeriodStart: sub.currentPeriodStart, currentPeriodEnd: sub.currentPeriodEnd },
              nowForTransitions
            )
          ) {
            for (let i = 0; i < planTransitions.length; i++) {
              const t = planTransitions[i];
              if (t.allowed || t.code !== 'PREPAID_RENEWAL_UPGRADE_REQUIRES_REVIEW') continue;
              const targetPlan = publicPlans.find(p => p.id === t.planId);
              if (!targetPlan) continue;
              try {
                await resolvePrepaidUpgradeQuote(tx, {
                  companyId: auth.companyId,
                  subscription: {
                    id: sub.id,
                    planId: sub.planId,
                    billingCycle: sub.billingCycle,
                    currentPeriodStart: sub.currentPeriodStart,
                    currentPeriodEnd: sub.currentPeriodEnd,
                  },
                  currentPlan,
                  targetPlan,
                  billingCycle: t.billingCycle,
                  isPlatformAdmin: platform,
                  now: nowForTransitions,
                });
                planTransitions[i] = {
                  planId: targetPlan.id,
                  planSlug: targetPlan.slug,
                  billingCycle: t.billingCycle,
                  action: 'upgrade_proration',
                  label: 'Upgrade (prepaid periods)',
                  allowed: true,
                  requiresPayment: true,
                  effectiveTiming:
                    'Prices each prepaid period at today\'s rate against actual amounts paid; entitlements switch only after payment verification',
                };
              } catch (err: any) {
                if (err?.code === 'PREPAID_RENEWAL_UPGRADE_REQUIRES_REVIEW') {
                  planTransitions[i] = {
                    ...t,
                    reason: err.message || t.reason,
                  };
                }
              }
            }
          }

          return {
            classification: ent.classification,
            isTestDemo: ent.isTestDemo,
            status: ent.status,
            isWritable: ent.isWritable,
            isReadOnly: ent.isReadOnly,
            planSlug: ent.planSlug,
            planDisplayName: ent.planDisplayName,
            trialEndsAt: ent.trialEndsAt,
            currentPeriodEnd: ent.currentPeriodEnd,
            graceEndsAt: ent.graceEndsAt,
            allowances: ent.allowances,
            features: Array.from(ent.features).sort(),
            periodCloseCapabilities: ent.periodCloseCapabilities,
            historicalEntitlements: Array.from(ent.historicalFeatures.values()),
            activeAddons: ent.activeAddons,
            subscription: sub,
            planTransitions,
            authority: {
              isOwner: owner,
              isBillingAdmin: billing,
              isPlatformAdmin: platform,
              canManageBilling: owner || billing || platform,
              canCancelOrDelegate: owner || platform,
            },
            usage,
          };
        });
        return res.json(payload);
      } catch (err) {
        return handleErr(res, err);
      }
    }
  );

  // Switch preview package during an active trial (does NOT reset trial clock)
  router.post(
    '/subscriptions/trial/switch-plan',
    requireAuth,
    csrfProtection,
    rejectCrossCompanyParams,
    requireBillingAuthority(),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const planSlug = String(req.body?.planSlug || '').trim();
        if (!planSlug) return res.status(400).json({ error: 'planSlug is required' });
        const subscription = await db.withSystemDb(async tx => {
          const owner = await isSubscriptionOwner(tx, auth.companyId, auth.userId);
          const platform = await isPlatformAdmin(tx, auth.userId);
          return switchTrialPreviewPlan(
            tx,
            auth.companyId,
            {
              userId: auth.userId,
              username: auth.username,
              scope: platform ? 'platform_admin' : owner ? 'owner' : 'billing_admin',
            },
            planSlug
          );
        });
        return res.json({ subscription });
      } catch (err) {
        return handleErr(res, err);
      }
    }
  );

  // Upgrade proration quote
  router.post(
    '/subscriptions/upgrade-quote',
    requireAuth,
    csrfProtection,
    rejectCrossCompanyParams,
    requireBillingAuthority(),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const targetPlanSlug = String(req.body?.planSlug || '').trim();
        const billingCycle = parseTenantBillingCycle(req.body?.billingCycle, 'monthly')!;
        const quote = await db.withSystemDb(async tx => {
          const sub = await getCompanySubscription(tx, auth.companyId);
          if (!sub) throw new AccountingError(404, 'Subscription not found', 'SUBSCRIPTION_NOT_FOUND');
          const now = new Date();
          const effective = deriveEffectiveSubscriptionStatus(sub, now);
          const [curPlan, targetPlan, platform] = await Promise.all([
            getPlanById(tx, sub.planId),
            getPlanBySlug(tx, targetPlanSlug),
            isPlatformAdmin(tx, auth.userId),
          ]);
          if (!curPlan || !targetPlan) {
            throw new AccountingError(404, 'Plan not found', 'PLAN_NOT_FOUND');
          }
          const isPrepaidStacked =
            effective.status === 'active' &&
            hasPrepaidFuturePeriod(
              { currentPeriodStart: sub.currentPeriodStart, currentPeriodEnd: sub.currentPeriodEnd },
              now
            );
          if (isPrepaidStacked) {
            await syncEffectivePriceVersions(tx, now);
            const curCycle = sub.billingCycle === 'annual' ? 'annual' : 'monthly';
            const tgtCycle = billingCycle === 'annual' ? 'annual' : 'monthly';
            const [resolvedCur, resolvedTarget] = await Promise.all([
              resolveEffectivePrice(tx, {
                companyId: auth.companyId,
                itemType: 'plan',
                itemKey: curPlan.slug,
                billingCycle: curCycle,
                asOf: now,
                isRenewal: false,
              }),
              resolveEffectivePrice(tx, {
                companyId: auth.companyId,
                itemType: 'plan',
                itemKey: targetPlan.slug,
                billingCycle: tgtCycle,
                asOf: now,
                isRenewal: false,
              }),
            ]);
            // Eligibility pricing must use the authoritative versioned prices resolved for
            // this tenant, not cached legacy subscription_plans columns that can lag behind
            // active price versions.
            const eligibilityCurrentPlan =
              curCycle === 'annual'
                ? { ...curPlan, annualPrice: resolvedCur.unitPrice }
                : { ...curPlan, monthlyPrice: resolvedCur.unitPrice };
            const eligibilityTargetPlan =
              tgtCycle === 'annual'
                ? { ...targetPlan, annualPrice: resolvedTarget.unitPrice }
                : { ...targetPlan, monthlyPrice: resolvedTarget.unitPrice };
            assertPlanTransitionEligibility({
              action: 'upgrade_proration',
              stage: 'quote',
              effectiveStatus: effective.status,
              currentPlan: eligibilityCurrentPlan,
              targetPlan: eligibilityTargetPlan,
              currentBillingCycle: sub.billingCycle,
              targetBillingCycle: billingCycle,
              currentPeriodStart: sub.currentPeriodStart,
              currentPeriodEnd: sub.currentPeriodEnd,
              isPlatformAdmin: platform,
              requireNonZeroPrice: true,
              allowPrepaidStackedUpgrade: true,
              now,
            });
            return resolvePrepaidUpgradeQuote(tx, {
              companyId: auth.companyId,
              subscription: {
                id: sub.id,
                planId: sub.planId,
                billingCycle: sub.billingCycle,
                currentPeriodStart: sub.currentPeriodStart,
                currentPeriodEnd: sub.currentPeriodEnd,
              },
              currentPlan: curPlan,
              targetPlan,
              billingCycle,
              isPlatformAdmin: platform,
              now,
            });
          }
          assertPlanTransitionEligibility({
            action: 'upgrade_proration',
            stage: 'quote',
            effectiveStatus: effective.status,
            currentPlan: curPlan,
            targetPlan,
            currentBillingCycle: sub.billingCycle,
            targetBillingCycle: billingCycle,
            currentPeriodStart: sub.currentPeriodStart,
            currentPeriodEnd: sub.currentPeriodEnd,
            isPlatformAdmin: platform,
            requireNonZeroPrice: true,
            now,
          });
          await syncEffectivePriceVersions(tx, now);
          const curCycle = sub.billingCycle === 'annual' ? 'annual' : 'monthly';
          const tgtCycle = billingCycle === 'annual' ? 'annual' : 'monthly';
          const [resolvedCur, resolvedTarget] = await Promise.all([
            resolveEffectivePrice(tx, {
              companyId: auth.companyId,
              itemType: 'plan',
              itemKey: curPlan.slug,
              billingCycle: curCycle,
              asOf: now,
              isRenewal: false,
            }),
            resolveEffectivePrice(tx, {
              companyId: auth.companyId,
              itemType: 'plan',
              itemKey: targetPlan.slug,
              billingCycle: tgtCycle,
              asOf: now,
              isRenewal: false,
            }),
          ]);
          const curAmount = resolvedCur.unitPrice;
          const targetAmount = resolvedTarget.unitPrice;
          if (effective.status !== 'active' || !sub.currentPeriodStart || !sub.currentPeriodEnd) {
            return {
              currency: resolvedTarget.currency || 'MWK',
              targetPlanSlug: targetPlan.slug,
              billingCycle,
              priceVersionId: resolvedTarget.priceVersionId,
              priceSource: resolvedTarget.source,
              totalDays: 0,
              remainingDays: 0,
              unusedCredit: '0.00',
              targetCharge: targetAmount,
              amountDue: targetAmount,
            };
          }
          const proration = calculateUpgradeProration({
            currentPeriodAmount: curAmount,
            targetPeriodAmount: targetAmount,
            currentPeriodStart: new Date(sub.currentPeriodStart),
            currentPeriodEnd: new Date(sub.currentPeriodEnd),
            now,
          });
          return {
            currency: resolvedTarget.currency || 'MWK',
            targetPlanSlug: targetPlan.slug,
            billingCycle,
            priceVersionId: resolvedTarget.priceVersionId,
            priceSource: resolvedTarget.source,
            ...proration,
          };
        });
        return res.json(quote);
      } catch (err) {
        return handleErr(res, err);
      }
    }
  );

  // Schedule downgrade at next renewal
  router.post(
    '/subscriptions/downgrade',
    requireAuth,
    csrfProtection,
    rejectCrossCompanyParams,
    requireBillingAuthority(),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const targetPlanSlug = String(req.body?.planSlug || '').trim();
        const billingCycle = parseTenantBillingCycle(req.body?.billingCycle, undefined);
        const subscription = await db.withSystemDb(async tx => {
          const owner = await isSubscriptionOwner(tx, auth.companyId, auth.userId);
          const platform = await isPlatformAdmin(tx, auth.userId);
          return scheduleDowngrade(tx, {
            companyId: auth.companyId,
            targetPlanSlug,
            billingCycle,
            actor: {
              userId: auth.userId,
              username: auth.username,
              scope: platform ? 'platform_admin' : owner ? 'owner' : 'billing_admin',
            },
          });
        });
        return res.json({ subscription });
      } catch (err) {
        return handleErr(res, err);
      }
    }
  );

  // Cancel at end of paid period (Owner / Platform Admin only)
  router.post(
    '/subscriptions/cancel',
    requireAuth,
    csrfProtection,
    rejectCrossCompanyParams,
    requireBillingAuthority({ ownerOnly: true }),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const subscription = await db.withSystemDb(async tx => {
          const platform = await isPlatformAdmin(tx, auth.userId);
          return requestCancellationAtPeriodEnd(tx, {
            companyId: auth.companyId,
            reason: req.body?.reason ? String(req.body.reason) : null,
            actor: {
              userId: auth.userId,
              username: auth.username,
              scope: platform ? 'platform_admin' : 'owner',
            },
          });
        });
        return res.json({ subscription });
      } catch (err) {
        return handleErr(res, err);
      }
    }
  );

  // Resume a cancelled subscription before its paid/trial period ends (no charge, no period extension)
  router.post(
    '/subscriptions/resume',
    requireAuth,
    csrfProtection,
    rejectCrossCompanyParams,
    requireBillingAuthority({ ownerOnly: true }),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const idempotencyKey = readIdempotencyKey(req);
        const result = await db.withSystemDb(async tx => {
          const platform = await isPlatformAdmin(tx, auth.userId);
          return resumeCancelledSubscription(tx, {
            companyId: auth.companyId,
            reason: req.body?.reason ? String(req.body.reason) : null,
            idempotencyKey,
            actor: {
              userId: auth.userId,
              username: auth.username,
              scope: platform ? 'platform_admin' : 'owner',
            },
          });
        });
        return res.json(result);
      } catch (err) {
        return handleErr(res, err);
      }
    }
  );

  // Invoices (billing authority required)
  router.get(
    '/subscriptions/invoices',
    requireAuth,
    rejectCrossCompanyParams,
    requireBillingAuthority(),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const invoices = await db.withSystemDb(async tx => {
          const [r, sub, platform] = await Promise.all([
            tx.query<any>(
              `SELECT i.id, i.company_id, i.subscription_id, i.invoice_number, i.invoice_type,
                      i.plan_id, i.billing_cycle, i.currency, i.subtotal, i.proration_credit,
                      i.total_amount, i.status, i.period_start, i.period_end, i.due_at,
                      i.paid_at, i.notes, i.metadata, i.created_at, i.updated_at,
                      i.line_description_snapshot, (i.snapshot_version IS NOT NULL) AS has_snapshot,
                      sp.slug AS plan_slug, sp.display_name AS plan_display_name
                 FROM subscription_invoices i
                 LEFT JOIN subscription_plans sp ON sp.id = i.plan_id
                WHERE i.company_id = $1
                ORDER BY i.created_at DESC`,
              [auth.companyId]
            ),
            getCompanySubscription(tx, auth.companyId),
            isPlatformAdmin(tx, auth.userId),
          ]);
          const allPlans = await listPlans(tx, { activeOnly: false });
          const planById = new Map(allPlans.map(p => [p.id, p]));
          const currentPlan = sub ? planById.get(sub.planId) ?? null : null;
          const effectiveSub = sub ? deriveEffectiveSubscriptionStatus(sub) : null;
          return r.rows.map((rawInv: any) => {
            const { metadata, ...inv } = rawInv;
            if (!['new', 'renewal', 'upgrade_proration'].includes(inv.invoice_type)) {
              return { ...inv, paymentEligibility: { allowed: inv.status === 'open' || inv.status === 'rejected' } };
            }
            const targetPlan = inv.plan_id ? planById.get(Number(inv.plan_id)) ?? null : null;
            if (!sub || !effectiveSub) {
              return {
                ...inv,
                paymentEligibility: {
                  allowed: false,
                  code: 'SUBSCRIPTION_NOT_FOUND',
                  reason: 'No subscription found for this invoice.',
                },
              };
            }
            const expectedPeriodEnd =
              inv.invoice_type === 'upgrade_proration' &&
              metadata &&
              typeof metadata === 'object' &&
              typeof metadata.basePeriodEnd === 'string'
                ? metadata.basePeriodEnd
                : null;
            const resElig = evaluatePlanTransitionEligibility({
              action: 'payment_activation',
              stage: 'submit',
              effectiveStatus: effectiveSub.status,
              currentPlan,
              targetPlan,
              currentBillingCycle: sub.billingCycle || 'monthly',
              targetBillingCycle: (inv.billing_cycle || 'monthly') as BillingCycle,
              currentPeriodStart: sub.currentPeriodStart,
              currentPeriodEnd: sub.currentPeriodEnd,
              expectedPeriodEnd,
              invoiceType: inv.invoice_type as 'new' | 'renewal' | 'upgrade_proration',
              isPlatformAdmin: platform,
              isManualPayment: true,
            });
            return {
              ...inv,
              paymentEligibility: {
                allowed: resElig.allowed,
                code: resElig.code,
                reason: resElig.message,
              },
            };
          });
        });
        return res.json({ invoices });
      } catch (err) {
        return handleErr(res, err);
      }
    }
  );

  router.get(
    '/subscriptions/invoices/:invoiceId',
    requireAuth,
    rejectCrossCompanyParams,
    requireBillingAuthority(),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const invoiceId = parsePositiveIntParam(req.params.invoiceId, 'invoiceId');
        const invoice = await db.withCompanyDb(auth.companyId, async tx => {
          const r = await tx.query<any>(
            `SELECT i.id, i.company_id, i.subscription_id, i.invoice_number, i.invoice_type,
                    i.plan_id, i.billing_cycle, i.currency, i.subtotal, i.proration_credit,
                    i.total_amount, i.status, i.period_start, i.period_end, i.due_at,
                    i.paid_at, i.notes, i.created_at, i.updated_at,
                    i.line_description_snapshot, (i.snapshot_version IS NOT NULL) AS has_snapshot,
                    sp.slug AS plan_slug, sp.display_name AS plan_display_name
               FROM subscription_invoices i
               LEFT JOIN subscription_plans sp ON sp.id = i.plan_id
              WHERE i.company_id = $1 AND i.id = $2
              LIMIT 1`,
            [auth.companyId, invoiceId]
          );
          if (r.rows.length === 0) {
            throw new AccountingError(404, 'Subscription invoice not found', 'INVOICE_NOT_FOUND');
          }
          return r.rows[0];
        });
        return res.json({ invoice });
      } catch (err) {
        return handleErr(res, err);
      }
    }
  );

  router.get(
    '/subscriptions/invoices/:invoiceId/pdf',
    requireAuth,
    rejectCrossCompanyParams,
    requireBillingAuthority(),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const invoiceId = parsePositiveIntParam(req.params.invoiceId, 'invoiceId');
        const row = await db.withCompanyDb(auth.companyId, async tx => {
          const r = await tx.query<SubscriptionInvoicePdfRow>(
            `SELECT i.id, i.company_id, i.subscription_id, i.invoice_number, i.invoice_type,
                    i.plan_id, i.billing_cycle, i.currency, i.subtotal, i.proration_credit,
                    i.total_amount, i.status, i.period_start, i.period_end, i.due_at,
                    i.paid_at, i.notes, i.metadata, i.created_at,
                    i.seller_snapshot, i.customer_snapshot, i.payment_instructions_snapshot,
                    i.line_description_snapshot, i.snapshot_version, i.snapshotted_at,
                    sp.slug AS plan_slug, sp.display_name AS plan_display_name,
                    c.name AS company_name, c.legal_name AS company_legal_name,
                    c.address AS company_address, c.postal_address AS company_postal_address,
                    c.city_state_zip AS company_city_state_zip, c.phone AS company_phone,
                    c.email AS company_email, c.tax_id_ein AS company_tax_id
               FROM subscription_invoices i
               JOIN companies c ON c.id = i.company_id
               LEFT JOIN subscription_plans sp ON sp.id = i.plan_id
              WHERE i.company_id = $1 AND i.id = $2
              LIMIT 1`,
            [auth.companyId, invoiceId]
          );
          if (r.rows.length === 0) {
            throw new AccountingError(404, 'Subscription invoice not found', 'INVOICE_NOT_FOUND');
          }
          return r.rows[0];
        });
        const { buffer, fileName } = await renderSubscriptionInvoicePdfBuffer(row);
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Cache-Control', 'no-store');
        return res.send(buffer);
      } catch (err) {
        return handleErr(res, err);
      }
    }
  );

  router.post(
    '/subscriptions/invoices',
    requireAuth,
    csrfProtection,
    rejectCrossCompanyParams,
    requireBillingAuthority(),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const planSlug = String(req.body?.planSlug || '').trim();
        const billingCycle = parseTenantBillingCycle(req.body?.billingCycle, 'monthly')!;
        const rawInvoiceType = req.body?.invoiceType;
        if (
          rawInvoiceType !== 'new' &&
          rawInvoiceType !== 'renewal' &&
          rawInvoiceType !== 'upgrade_proration'
        ) {
          return res.status(400).json({
            error: "A valid invoiceType ('new', 'renewal', or 'upgrade_proration') is required.",
            code: 'INVALID_INVOICE_TYPE',
          });
        }
        const invoiceType: 'new' | 'renewal' | 'upgrade_proration' = rawInvoiceType;
        const hasIdempotencyHeader = req.headers['idempotency-key'] !== undefined;
        const rawIdempotencyHeader = Array.isArray(req.headers['idempotency-key'])
          ? req.headers['idempotency-key'][0]
          : req.headers['idempotency-key'];
        if (hasIdempotencyHeader && (!rawIdempotencyHeader || !String(rawIdempotencyHeader).trim())) {
          return res.status(400).json({
            error: 'Invalid idempotency-key header (must not be blank).',
            code: 'INVALID_IDEMPOTENCY_KEY',
          });
        }
        const idempotencyKey = hasIdempotencyHeader ? String(rawIdempotencyHeader).trim() : '';

        if (invoiceType === 'upgrade_proration') {
          if (!idempotencyKey) {
            return res.status(400).json({
              error: 'idempotency-key header is required for upgrade proration.',
              code: 'IDEMPOTENCY_KEY_REQUIRED',
            });
          }
          const result = await db.withSystemDb(async tx => {
            const [owner, platform] = await Promise.all([
              isSubscriptionOwner(tx, auth.companyId, auth.userId),
              isPlatformAdmin(tx, auth.userId),
            ]);
            const actorScope = platform ? 'platform_admin' : owner ? 'owner' : 'billing_admin';
            return createUpgradeProrationInvoice(tx, {
              companyId: auth.companyId,
              targetPlanSlug: planSlug,
              billingCycle,
              createdBy: auth.userId,
              idempotencyKey,
              isPlatformAdmin: platform,
              actorScope,
            });
          });
          return res
            .status(result.idempotentReplay ? 200 : 201)
            .json({ invoice: result.invoice, idempotentReplay: result.idempotentReplay });
        }

        const result = await db.withSystemDb(async tx => {
          const [owner, platform] = await Promise.all([
            isSubscriptionOwner(tx, auth.companyId, auth.userId),
            isPlatformAdmin(tx, auth.userId),
          ]);
          const actorScope = platform ? 'platform_admin' : owner ? 'owner' : 'billing_admin';
          return createStandardSubscriptionInvoice(tx, {
            companyId: auth.companyId,
            invoiceType,
            planSlug: planSlug || null,
            billingCycle,
            createdBy: auth.userId,
            idempotencyKey: idempotencyKey || null,
            isPlatformAdmin: platform,
            actorScope,
          });
        });
        return res
          .status(result.idempotentReplay ? 200 : 201)
          .json({ invoice: result.invoice, idempotentReplay: result.idempotentReplay });
      } catch (err) {
        return handleErr(res, err);
      }
    }
  );

  // Manual payment submissions (billing authority required)
  router.get(
    '/subscriptions/payments',
    requireAuth,
    rejectCrossCompanyParams,
    requireBillingAuthority(),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const payments = await db.withCompanyDb(auth.companyId, async tx => {
          const r = await tx.query<any>(
            `SELECT p.id, p.company_id, p.subscription_id, p.invoice_id, p.payment_method,
                    p.payment_reference, p.normalized_reference, p.amount_paid, p.currency,
                    p.paid_on, p.evidence_stored_file_id, p.status, p.submitted_by,
                    p.submitted_at, p.verified_at, p.rejection_reason, p.notes,
                    i.invoice_number, i.invoice_type, i.total_amount AS invoice_total,
                    sp.slug AS plan_slug, sp.display_name AS plan_display_name,
                    rcp.id AS receipt_id, rcp.receipt_number,
                    COALESCE((
                      SELECT SUM(rv.reversed_amount)
                        FROM subscription_payment_reversals rv
                       WHERE rv.payment_submission_id = p.id AND rv.status = 'approved'
                    ), 0)::NUMERIC(14,2) AS reversed_amount,
                    COALESCE((
                      SELECT SUM(rf.amount)
                        FROM subscription_refunds rf
                       WHERE rf.payment_submission_id = p.id AND rf.status = 'paid'
                    ), 0)::NUMERIC(14,2) AS refunded_amount
               FROM subscription_payment_submissions p
               JOIN subscription_invoices i
                 ON i.company_id = p.company_id AND i.id = p.invoice_id
               LEFT JOIN subscription_plans sp ON sp.id = i.plan_id
               LEFT JOIN subscription_payment_receipts rcp
                 ON rcp.company_id = p.company_id AND rcp.payment_submission_id = p.id
              WHERE p.company_id = $1
              ORDER BY p.submitted_at DESC, p.id DESC`,
            [auth.companyId]
          );
          return r.rows;
        });
        return res.json({ payments });
      } catch (err) {
        return handleErr(res, err);
      }
    }
  );

  // Tenant-scoped numbered payment receipts, credits, reversals, and refunds (read-only)
  router.get(
    '/subscriptions/receipts',
    requireAuth,
    rejectCrossCompanyParams,
    requireBillingAuthority(),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const receipts = await db.withCompanyDb(auth.companyId, tx =>
          listReceiptsForCompany(tx, auth.companyId)
        );
        return res.json({ receipts });
      } catch (err) {
        return handleErr(res, err);
      }
    }
  );

  router.get(
    '/subscriptions/receipts/:receiptId/pdf',
    requireAuth,
    rejectCrossCompanyParams,
    requireBillingAuthority(),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const receiptId = parsePositiveIntParam(req.params.receiptId, 'receiptId');
        const row = await db.withCompanyDb(auth.companyId, tx =>
          getReceiptPdfRow(tx, { receiptId, companyId: auth.companyId })
        );
        if (!row) {
          throw new AccountingError(404, 'Payment receipt not found.', 'RECEIPT_NOT_FOUND');
        }
        const { buffer, fileName } = await renderSubscriptionReceiptPdfBuffer(row);
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Cache-Control', 'no-store');
        return res.send(buffer);
      } catch (err) {
        return handleErr(res, err);
      }
    }
  );

  router.get(
    '/subscriptions/payments/:submissionId/receipt/pdf',
    requireAuth,
    rejectCrossCompanyParams,
    requireBillingAuthority(),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const submissionId = parsePositiveIntParam(req.params.submissionId, 'submissionId');
        const row = await db.withCompanyDb(auth.companyId, tx =>
          getReceiptPdfRow(tx, { paymentSubmissionId: submissionId, companyId: auth.companyId })
        );
        if (!row) {
          throw new AccountingError(404, 'Payment receipt not found for this submission.', 'RECEIPT_NOT_FOUND');
        }
        const { buffer, fileName } = await renderSubscriptionReceiptPdfBuffer(row);
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Cache-Control', 'no-store');
        return res.send(buffer);
      } catch (err) {
        return handleErr(res, err);
      }
    }
  );

  router.get(
    '/subscriptions/credits',
    requireAuth,
    rejectCrossCompanyParams,
    requireBillingAuthority(),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const data = await db.withCompanyDb(auth.companyId, tx =>
          listTenantCredits(tx, auth.companyId)
        );
        return res.json(data);
      } catch (err) {
        return handleErr(res, err);
      }
    }
  );

  router.get(
    '/subscriptions/reversals',
    requireAuth,
    rejectCrossCompanyParams,
    requireBillingAuthority(),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const reversals = await db.withCompanyDb(auth.companyId, tx =>
          listReversals(tx, { companyId: auth.companyId })
        );
        return res.json({ reversals });
      } catch (err) {
        return handleErr(res, err);
      }
    }
  );

  router.get(
    '/subscriptions/refunds',
    requireAuth,
    rejectCrossCompanyParams,
    requireBillingAuthority(),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const refunds = await db.withCompanyDb(auth.companyId, tx =>
          listRefunds(tx, { companyId: auth.companyId })
        );
        return res.json({ refunds });
      } catch (err) {
        return handleErr(res, err);
      }
    }
  );

  // Tenant-scoped payment evidence retrieval (billing authority required, integrity checked)
  router.get(
    '/subscriptions/payments/:submissionId/evidence',
    requireAuth,
    rejectCrossCompanyParams,
    requireBillingAuthority(),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const submissionId = parsePositiveIntParam(req.params.submissionId, 'submissionId');
        const evidence = await db.withCompanyDb(auth.companyId, async tx => {
          const r = await tx.query<any>(
            `SELECT p.id AS submission_id, p.company_id, p.evidence_stored_file_id,
                    f.original_name, f.content_type, f.size_bytes, f.sha256_hex,
                    f.storage_key, f.storage_kind, f.created_at
               FROM subscription_payment_submissions p
               LEFT JOIN stored_files f
                 ON f.company_id = p.company_id AND f.id = p.evidence_stored_file_id
              WHERE p.company_id = $1 AND p.id = $2
              LIMIT 1`,
            [auth.companyId, submissionId]
          );
          if (r.rows.length === 0) {
            throw new AccountingError(404, 'Payment submission not found', 'SUBMISSION_NOT_FOUND');
          }
          const row = r.rows[0];
          if (!row.evidence_stored_file_id || !row.storage_key) {
            throw new AccountingError(
              404,
              'No payment evidence file attached to this submission',
              'EVIDENCE_NOT_FOUND'
            );
          }
          const [owner, platform] = await Promise.all([
            isSubscriptionOwner(tx, auth.companyId, auth.userId),
            isPlatformAdmin(tx, auth.userId),
          ]);
          const actorScope: 'platform_admin' | 'owner' | 'billing_admin' = platform
            ? 'platform_admin'
            : owner
              ? 'owner'
              : 'billing_admin';
          return {
            submissionId: Number(row.submission_id),
            companyId: Number(row.company_id),
            fileId: Number(row.evidence_stored_file_id),
            originalName: String(row.original_name || 'evidence'),
            contentType: String(row.content_type || 'application/octet-stream'),
            sizeBytes: Number(row.size_bytes),
            sha256Hex: String(row.sha256_hex || ''),
            storageKey: String(row.storage_key),
            storageKind: row.storage_kind,
            createdAt: row.created_at,
            actorScope,
          };
        });
        const readResult = await loadCompanyFileResult({
          config: db.config,
          companyId: evidence.companyId,
          storageKey: evidence.storageKey,
          storageKind: evidence.storageKind,
        });
        if (readResult.status === 'unavailable') {
          await db.withCompanyDb(auth.companyId, tx =>
            writeSubscriptionAuditEvent(tx, {
              companyId: auth.companyId,
              actorUserId: auth.userId,
              actorUsername: auth.username,
              actorScope: evidence.actorScope,
              eventType: 'PAYMENT_EVIDENCE_INTEGRITY_FAILED',
              entityType: 'stored_files',
              entityId: evidence.fileId,
              newState: {
                submissionId,
                failureCategory: readResult.category,
                operation: 'tenant_evidence_download',
              },
            })
          );
          return res.status(readResult.statusCode).json({
            error: readResult.message,
            code: readResult.code,
          });
        }
        const bytes = readResult.status === 'ok' ? readResult.buffer : null;
        const lengthMismatch = Boolean(bytes && evidence.sizeBytes >= 0 && bytes.length !== evidence.sizeBytes);
        const checksumOk = Boolean(bytes && verifyBufferSha256(bytes, evidence.sha256Hex));
        if (!bytes || lengthMismatch || !checksumOk) {
          const actualSha256 = bytes ? crypto.createHash('sha256').update(bytes).digest('hex') : null;
          const failureCategory = !bytes
            ? 'missing_file'
            : lengthMismatch
              ? 'size_mismatch'
              : 'checksum_mismatch';
          await db.withCompanyDb(auth.companyId, tx =>
            writeSubscriptionAuditEvent(tx, {
              companyId: auth.companyId,
              actorUserId: auth.userId,
              actorUsername: auth.username,
              actorScope: evidence.actorScope,
              eventType: 'PAYMENT_EVIDENCE_INTEGRITY_FAILED',
              entityType: 'stored_files',
              entityId: evidence.fileId,
              newState: {
                submissionId,
                failureCategory,
                operation: 'tenant_evidence_download',
                expectedSha256Prefix: evidence.sha256Hex ? evidence.sha256Hex.slice(0, 12) : null,
                actualSha256Prefix: actualSha256 ? actualSha256.slice(0, 12) : null,
              },
            })
          );
          return res.status(409).json({
            error: 'Payment evidence integrity check failed.',
            code: 'EVIDENCE_INTEGRITY_FAILURE',
          });
        }
        await db.withCompanyDb(auth.companyId, tx =>
          writeSubscriptionAuditEvent(tx, {
            companyId: auth.companyId,
            actorUserId: auth.userId,
            actorUsername: auth.username,
            actorScope: evidence.actorScope,
            eventType: 'PAYMENT_EVIDENCE_VIEWED',
            entityType: 'stored_files',
            entityId: evidence.fileId,
            newState: { submissionId, sizeBytes: bytes.length },
          })
        );
        const safeFileName = evidence.originalName.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 180) || 'evidence';
        res.setHeader('Content-Type', evidence.contentType);
        res.setHeader('Content-Length', String(bytes.length));
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Cache-Control', 'private, no-store');
        res.setHeader('Content-Disposition', `attachment; filename="${safeFileName}"`);
        return res.send(bytes);
      } catch (err) {
        return handleErr(res, err);
      }
    }
  );

  // Read-only-safe billing payment evidence registration (does NOT open general /api/uploads).
  router.post(
    '/subscriptions/payments/evidence',
    requireAuth,
    csrfProtection,
    rejectCrossCompanyParams,
    requireBillingAuthority(),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const validated = validateEvidenceUploadPayload({
          originalName: req.body?.originalName,
          contentType: req.body?.contentType,
          contentBase64: req.body?.contentBase64,
        });

        // Pre-check quota and optional retry deduplication before writing any object bytes.
        const existingOrScope = await db.withCompanyDb(auth.companyId, async tx => {
          const [owner, platform] = await Promise.all([
            isSubscriptionOwner(tx, auth.companyId, auth.userId),
            isPlatformAdmin(tx, auth.userId),
          ]);
          const actorScope: 'platform_admin' | 'owner' | 'billing_admin' = platform
            ? 'platform_admin'
            : owner
              ? 'owner'
              : 'billing_admin';

          const rawIdemKey = String(req.header('idempotency-key') || '').trim();
          if (rawIdemKey.length >= 4 && rawIdemKey.length <= 128) {
            const dup = await tx.query<any>(
              `SELECT id, company_id, original_name, content_type, size_bytes, sha256_hex, created_at
                 FROM stored_files
                WHERE company_id = $1
                  AND created_by = $2
                  AND sha256_hex = $3
                  AND content_type = $4
                  AND size_bytes = $5
                ORDER BY id DESC
                LIMIT 1`,
              [auth.companyId, auth.userId, validated.sha256Hex, validated.contentType, validated.sizeBytes]
            );
            if (dup.rows.length > 0) {
              return { actorScope, reused: dup.rows[0] };
            }
          }

          await assertStorageQuota(tx, auth.companyId, validated.sizeBytes);
          return { actorScope, reused: null };
        });

        if (existingOrScope.reused) {
          return res.status(200).json({ evidence: existingOrScope.reused, idempotentReplay: true });
        }

        // Opaque storage key prevents leaking original filenames or path traversal into object storage.
        const storageKey = buildOpaqueEvidenceStorageKey(validated.contentType);
        let vault: { storageKind: 'local' | 'supabase' } | null = null;
        try {
          vault = await storeCompanyFile({
            config: db.config,
            companyId: auth.companyId,
            storageKey,
            buffer: validated.buffer,
            contentType: validated.contentType,
          });
          const stored = await db.withCompanyDb(auth.companyId, async tx => {
            await assertStorageQuota(tx, auth.companyId, validated.sizeBytes);
            const r = await tx.query<any>(
              `INSERT INTO stored_files (
                 company_id, storage_kind, original_name, content_type, size_bytes, sha256_hex, storage_key, created_by
               ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
               RETURNING id, company_id, original_name, content_type, size_bytes, sha256_hex, created_at`,
              [
                auth.companyId,
                vault!.storageKind,
                validated.displayName,
                validated.contentType,
                validated.sizeBytes,
                validated.sha256Hex,
                storageKey,
                auth.userId,
              ]
            );
            await writeSubscriptionAuditEvent(tx, {
              companyId: auth.companyId,
              actorUserId: auth.userId,
              actorUsername: auth.username,
              actorScope: existingOrScope.actorScope,
              eventType: 'PAYMENT_EVIDENCE_UPLOADED',
              entityType: 'stored_files',
              entityId: Number(r.rows[0].id),
              newState: {
                contentType: validated.contentType,
                sizeBytes: validated.sizeBytes,
                sha256Hex: validated.sha256Hex,
                storageKind: vault!.storageKind,
              },
            });
            return r.rows[0];
          });
          return res.status(201).json({ evidence: stored });
        } catch (err) {
          if (vault) {
            await deleteCompanyFile({
              config: db.config,
              attachmentsDir: db.config.attachmentsDir,
              companyId: auth.companyId,
              storageKey,
              storageKind: vault.storageKind,
            }).catch(() => undefined);
          }
          throw err;
        }
      } catch (err) {
        return handleErr(res, err);
      }
    }
  );

  router.post(
    '/subscriptions/payments',
    requireAuth,
    csrfProtection,
    rejectCrossCompanyParams,
    requireBillingAuthority(),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const invoiceId = Number(req.body?.invoiceId);
        if (!Number.isInteger(invoiceId) || invoiceId <= 0) {
          return res.status(400).json({ error: 'Valid invoiceId is required' });
        }
        const rawEvidenceId = req.body?.evidenceStoredFileId;
        const hasEvidence =
          rawEvidenceId !== undefined && rawEvidenceId !== null && String(rawEvidenceId).trim() !== '';
        const evidenceStoredFileId = hasEvidence ? Number(rawEvidenceId) : null;
        if (hasEvidence && (!Number.isInteger(evidenceStoredFileId) || (evidenceStoredFileId as number) <= 0)) {
          return res.status(400).json({ error: 'Invalid evidence file identifier.', code: 'INVALID_EVIDENCE_FILE' });
        }
        const hasIdempotencyHeader = req.headers['idempotency-key'] !== undefined;
        const rawIdempotencyHeader = Array.isArray(req.headers['idempotency-key'])
          ? req.headers['idempotency-key'][0]
          : req.headers['idempotency-key'];
        if (hasIdempotencyHeader && (!rawIdempotencyHeader || !String(rawIdempotencyHeader).trim())) {
          return res.status(400).json({
            error: 'Invalid idempotency-key header (must not be blank).',
            code: 'INVALID_IDEMPOTENCY_KEY',
          });
        }
        const idempotencyKey = hasIdempotencyHeader
          ? String(rawIdempotencyHeader).trim()
          : req.body?.idempotencyKey !== undefined && req.body?.idempotencyKey !== null
            ? String(req.body.idempotencyKey)
            : null;

        const payment = await db.withSystemDb(async tx => {
          const owner = await isSubscriptionOwner(tx, auth.companyId, auth.userId);
          const platform = await isPlatformAdmin(tx, auth.userId);
          return submitManualPayment(tx, {
            companyId: auth.companyId,
            invoiceId,
            paymentMethod: String(req.body?.paymentMethod || 'bank_transfer'),
            paymentReference: String(req.body?.paymentReference || ''),
            amountPaid: req.body?.amountPaid,
            paidOn: req.body?.paidOn !== undefined && req.body?.paidOn !== null ? String(req.body.paidOn) : null,
            evidenceStoredFileId,
            notes: req.body?.notes !== undefined && req.body?.notes !== null ? String(req.body.notes) : null,
            idempotencyKey,
            actor: {
              userId: auth.userId,
              username: auth.username,
              scope: platform ? 'platform_admin' : owner ? 'owner' : 'billing_admin',
            },
          });
        });
        const statusCode = payment?.idempotentReplay ? 200 : 201;
        return res.status(statusCode).json({ payment });
      } catch (err) {
        return handleErr(res, err);
      }
    }
  );

  // Delegated Billing Administrators (Owner / Platform Admin only for write/delete; billing authority for read)
  router.get(
    '/subscriptions/billing-admins',
    requireAuth,
    rejectCrossCompanyParams,
    requireBillingAuthority(),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const billingAdmins = await db.withCompanyDb(auth.companyId, async tx => {
          const r = await tx.query<any>(
            `SELECT cba.id, cba.company_id, cba.user_id, cba.permissions,
                    cba.granted_by, cba.is_active, cba.granted_at,
                    u.username, u.display_name, u.email
               FROM company_billing_admins cba
               JOIN company_memberships cm
                 ON cm.company_id = cba.company_id
                AND cm.user_id = cba.user_id
               JOIN users u
                 ON u.id = cba.user_id
              WHERE cba.company_id = $1
                AND cba.is_active = TRUE
                AND cba.revoked_at IS NULL
                AND cm.is_active = TRUE
                AND cm.revoked_at IS NULL
                AND (cm.expires_on IS NULL OR cm.expires_on >= CURRENT_DATE)
                AND u.is_active = TRUE
              ORDER BY cba.granted_at ASC, cba.id ASC`,
            [auth.companyId]
          );
          return r.rows;
        });
        return res.json({ billingAdmins });
      } catch (err) {
        return handleErr(res, err);
      }
    }
  );

  // Members the owner can still delegate to (active, not owner, not already a billing admin)
  router.get(
    '/subscriptions/billing-admins/candidates',
    requireAuth,
    rejectCrossCompanyParams,
    requireBillingAuthority({ ownerOnly: true }),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const candidates = await db.withCompanyDb(auth.companyId, async tx => {
          const r = await tx.query<any>(
            `SELECT u.id AS user_id, u.username, u.display_name, u.email
               FROM company_memberships cm
               JOIN users u ON u.id = cm.user_id
              WHERE cm.company_id = $1
                AND cm.is_active = TRUE
                AND cm.revoked_at IS NULL
                AND (cm.expires_on IS NULL OR cm.expires_on >= CURRENT_DATE)
                AND u.is_active = TRUE
                AND u.id <> $2
                AND NOT EXISTS (
                  SELECT 1 FROM company_billing_admins cba
                   WHERE cba.company_id = cm.company_id AND cba.user_id = cm.user_id
                     AND cba.is_active = TRUE AND cba.revoked_at IS NULL
                )
              ORDER BY u.username ASC`,
            [auth.companyId, auth.userId]
          );
          return r.rows;
        });
        return res.json({ candidates });
      } catch (err) {
        return handleErr(res, err);
      }
    }
  );

  router.post(
    '/subscriptions/billing-admins',
    requireAuth,
    csrfProtection,
    rejectCrossCompanyParams,
    requireBillingAuthority({ ownerOnly: true }),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const targetUserId = Number(req.body?.userId);
        if (!Number.isInteger(targetUserId) || targetUserId <= 0) {
          return res.status(400).json({ error: 'Valid userId is required' });
        }
        const record = await db.withSystemDb(async tx => {
          const platform = await isPlatformAdmin(tx, auth.userId);
          return setBillingAdmin(tx, {
            companyId: auth.companyId,
            targetUserId,
            active: true,
            actor: { userId: auth.userId, username: auth.username, scope: platform ? 'platform_admin' : 'owner' },
          });
        });
        return res.status(201).json({ billingAdmin: record });
      } catch (err) {
        return handleErr(res, err);
      }
    }
  );

  router.delete(
    '/subscriptions/billing-admins/:userId',
    requireAuth,
    csrfProtection,
    rejectCrossCompanyParams,
    requireBillingAuthority({ ownerOnly: true }),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const targetUserId = parsePositiveIntParam(req.params.userId, 'userId');
        const record = await db.withSystemDb(async tx => {
          const platform = await isPlatformAdmin(tx, auth.userId);
          return setBillingAdmin(tx, {
            companyId: auth.companyId,
            targetUserId,
            active: false,
            actor: { userId: auth.userId, username: auth.username, scope: platform ? 'platform_admin' : 'owner' },
          });
        });
        return res.json({ billingAdmin: record });
      } catch (err) {
        return handleErr(res, err);
      }
    }
  );

  router.get(
    '/subscriptions/audit',
    requireAuth,
    rejectCrossCompanyParams,
    requireBillingAuthority(),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const limit = Math.min(200, Math.max(1, Number(req.query?.limit || 50)));
        const events = await db.withCompanyDb(auth.companyId, async tx => {
          const r = await tx.query<any>(
            `SELECT * FROM subscription_audit_events WHERE company_id = $1 ORDER BY id DESC LIMIT $2`,
            [auth.companyId, limit]
          );
          return r.rows;
        });
        return res.json({ events });
      } catch (err) {
        return handleErr(res, err);
      }
    }
  );

  // ─── Tenant In-App Billing Notifications (restricted to billing users) ─────
  router.get(
    '/subscriptions/notifications',
    requireAuth,
    rejectCrossCompanyParams,
    requireBillingAuthority(),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const { limit, offset } = parsePagination(req.query, 30, 100);
        const unreadOnly =
          String(req.query?.unreadOnly || '').trim() === '1' ||
          String(req.query?.unreadOnly || '').trim().toLowerCase() === 'true';
        const data = await db.withCompanyDb(auth.companyId, tx =>
          listTenantInAppNotifications(tx, {
            companyId: auth.companyId,
            userId: auth.userId,
            unreadOnly,
            limit,
            offset,
          })
        );
        return res.json(data);
      } catch (err) {
        return handleErr(res, err);
      }
    }
  );

  router.post(
    '/subscriptions/notifications/:notificationId/read',
    requireAuth,
    csrfProtection,
    rejectCrossCompanyParams,
    requireBillingAuthority(),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const notificationId = parsePositiveIntParam(req.params.notificationId, 'notificationId');
        const data = await db.withCompanyDb(auth.companyId, tx =>
          markTenantInAppNotificationRead(tx, {
            companyId: auth.companyId,
            userId: auth.userId,
            notificationId,
          })
        );
        return res.json(data);
      } catch (err) {
        return handleErr(res, err);
      }
    }
  );

  router.post(
    '/subscriptions/notifications/read-all',
    requireAuth,
    csrfProtection,
    rejectCrossCompanyParams,
    requireBillingAuthority(),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const data = await db.withCompanyDb(auth.companyId, tx =>
          markAllTenantInAppNotificationsRead(tx, {
            companyId: auth.companyId,
            userId: auth.userId,
          })
        );
        return res.json(data);
      } catch (err) {
        return handleErr(res, err);
      }
    }
  );

  // ─── Tenant Extra Seats Management (/api/subscriptions/seats*) ──────────────
  router.get(
    '/subscriptions/seats',
    requireAuth,
    csrfProtection,
    rejectCrossCompanyParams,
    requireBillingAuthority(),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const summary = await db.withSystemDb(tx =>
          getTenantSeatSummary(tx, auth.companyId)
        );
        return res.json(summary);
      } catch (err) {
        return handleErr(res, err);
      }
    }
  );

  router.post(
    '/subscriptions/seats/quote',
    requireAuth,
    csrfProtection,
    rejectCrossCompanyParams,
    requireBillingAuthority(),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const quantity = Number(req.body?.quantity);
        const quote = await db.withSystemDb(tx =>
          previewSeatPurchaseQuote(tx, {
            companyId: auth.companyId,
            quantity,
          })
        );
        return res.json(quote);
      } catch (err) {
        return handleErr(res, err);
      }
    }
  );

  router.post(
    '/subscriptions/seats/invoices',
    requireAuth,
    csrfProtection,
    rejectCrossCompanyParams,
    requireBillingAuthority(),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const quantity = Number(req.body?.quantity);
        const idempotencyKey =
          req.header('idempotency-key') ||
          req.header('x-idempotency-key') ||
          (typeof req.body?.idempotencyKey === 'string' ? req.body.idempotencyKey : null);
        const result = await db.withSystemDb(tx =>
          createSeatPurchaseInvoice(tx, {
            companyId: auth.companyId,
            quantity,
            createdBy: auth.userId,
            idempotencyKey,
          })
        );
        return res.status(result.idempotentReplay ? 200 : 201).json(result);
      } catch (err) {
        return handleErr(res, err);
      }
    }
  );

  router.post(
    '/subscriptions/seats/reduce',
    requireAuth,
    csrfProtection,
    rejectCrossCompanyParams,
    requireBillingAuthority(),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const targetPurchasedSeats = Number(req.body?.targetPurchasedSeats);
        const result = await db.withSystemDb(tx =>
          scheduleSeatReduction(tx, {
            companyId: auth.companyId,
            targetPurchasedSeats,
            actor: { userId: auth.userId, username: auth.username },
          })
        );
        return res.json(result);
      } catch (err) {
        return handleErr(res, err);
      }
    }
  );

  router.delete(
    '/subscriptions/seats/reduce',
    requireAuth,
    csrfProtection,
    rejectCrossCompanyParams,
    requireBillingAuthority(),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const summary = await db.withSystemDb(tx =>
          cancelScheduledSeatReduction(tx, {
            companyId: auth.companyId,
            actor: { userId: auth.userId, username: auth.username },
          })
        );
        return res.json({ summary });
      } catch (err) {
        return handleErr(res, err);
      }
    }
  );

  // ─── Tenant Add-ons Management (/api/subscriptions/addons*) ──────────────────
  router.get(
    '/subscriptions/addons',
    requireAuth,
    rejectCrossCompanyParams,
    requireBillingAuthority(),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const catalogue = await db.withSystemDb(tx =>
          listTenantAddonCatalogue(tx, { companyId: auth.companyId })
        );
        return res.json(catalogue);
      } catch (err) {
        return handleErr(res, err);
      }
    }
  );

  router.post(
    '/subscriptions/addons/preview',
    requireAuth,
    csrfProtection,
    rejectCrossCompanyParams,
    requireBillingAuthority(),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const addonSlug = String(req.body?.addonSlug || '').trim().toLowerCase();
        if (!addonSlug) {
          throw new AccountingError(400, 'addonSlug is required.', 'ADDON_SLUG_REQUIRED');
        }
        const rawCycle = req.body?.billingCycle ? String(req.body.billingCycle) : undefined;
        if (rawCycle && !['monthly', 'annual', 'one_time'].includes(rawCycle)) {
          throw new AccountingError(400, 'Invalid add-on billing cycle.', 'INVALID_BILLING_CYCLE');
        }
        const quantity =
          req.body?.quantity !== undefined ? Number(req.body.quantity) : undefined;
        const preview = await db.withSystemDb(tx =>
          previewAddonPurchase(tx, {
            companyId: auth.companyId,
            addonSlug,
            billingCycle: rawCycle as AddonBillingCycle | undefined,
            quantity,
          })
        );
        return res.json(preview);
      } catch (err) {
        return handleErr(res, err);
      }
    }
  );

  router.post(
    '/subscriptions/addons/purchase',
    requireAuth,
    csrfProtection,
    rejectCrossCompanyParams,
    requireBillingAuthority(),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const addonSlug = String(req.body?.addonSlug || '').trim().toLowerCase();
        if (!addonSlug) {
          throw new AccountingError(400, 'addonSlug is required.', 'ADDON_SLUG_REQUIRED');
        }
        const rawCycle = req.body?.billingCycle ? String(req.body.billingCycle) : undefined;
        if (rawCycle && !['monthly', 'annual', 'one_time'].includes(rawCycle)) {
          throw new AccountingError(400, 'Invalid add-on billing cycle.', 'INVALID_BILLING_CYCLE');
        }
        const quantity =
          req.body?.quantity !== undefined ? Number(req.body.quantity) : undefined;
        const idempotencyKey =
          (typeof req.headers['idempotency-key'] === 'string' && req.headers['idempotency-key']) ||
          (typeof req.headers['x-idempotency-key'] === 'string' && req.headers['x-idempotency-key']) ||
          (typeof req.body?.idempotencyKey === 'string' && req.body.idempotencyKey) ||
          null;
        const result = await db.withSystemDb(async tx => {
          const [platform, owner] = await Promise.all([
            isPlatformAdmin(tx, auth.userId),
            isSubscriptionOwner(tx, auth.companyId, auth.userId),
          ]);
          const actorScope = platform ? 'platform_admin' : owner ? 'owner' : 'billing_admin';
          return createAddonPurchaseInvoice(tx, {
            companyId: auth.companyId,
            addonSlug,
            billingCycle: rawCycle as AddonBillingCycle | undefined,
            quantity,
            idempotencyKey,
            actor: { userId: auth.userId, username: auth.username, scope: actorScope },
          });
        });
        return res.status(result.idempotentReplay ? 200 : 201).json(result);
      } catch (err) {
        return handleErr(res, err);
      }
    }
  );

  router.post(
    '/subscriptions/addons/:companyAddonId/cancel',
    requireAuth,
    csrfProtection,
    rejectCrossCompanyParams,
    requireBillingAuthority(),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const companyAddonId = parsePositiveIntParam(req.params.companyAddonId, 'companyAddonId');
        const reason = typeof req.body?.reason === 'string' ? req.body.reason : null;
        const addon = await db.withSystemDb(async tx => {
          const [platform, owner] = await Promise.all([
            isPlatformAdmin(tx, auth.userId),
            isSubscriptionOwner(tx, auth.companyId, auth.userId),
          ]);
          const actorScope = platform ? 'platform_admin' : owner ? 'owner' : 'billing_admin';
          return cancelTenantAddonAtPeriodEnd(tx, {
            companyId: auth.companyId,
            companyAddonId,
            reason,
            actor: { userId: auth.userId, username: auth.username, scope: actorScope },
          });
        });
        return res.json({ addon });
      } catch (err) {
        return handleErr(res, err);
      }
    }
  );

  router.post(
    '/subscriptions/addons/:companyAddonId/resume',
    requireAuth,
    csrfProtection,
    rejectCrossCompanyParams,
    requireBillingAuthority(),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const companyAddonId = parsePositiveIntParam(req.params.companyAddonId, 'companyAddonId');
        const reason = typeof req.body?.reason === 'string' ? req.body.reason : null;
        const addon = await db.withSystemDb(async tx => {
          const [platform, owner] = await Promise.all([
            isPlatformAdmin(tx, auth.userId),
            isSubscriptionOwner(tx, auth.companyId, auth.userId),
          ]);
          const actorScope = platform ? 'platform_admin' : owner ? 'owner' : 'billing_admin';
          return resumeTenantAddon(tx, {
            companyId: auth.companyId,
            companyAddonId,
            reason,
            actor: { userId: auth.userId, username: auth.username, scope: actorScope },
          });
        });
        return res.json({ addon });
      } catch (err) {
        return handleErr(res, err);
      }
    }
  );

  // ─── Tenant Custom Quote Requests & Quotes (/api/subscriptions/quote*) ──────
  router.get(
    '/subscriptions/quote-requests',
    requireAuth,
    rejectCrossCompanyParams,
    requireBillingAuthority(),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const requests = await db.withSystemDb(tx => listTenantQuoteRequests(tx, auth.companyId));
        return res.json({ requests });
      } catch (err) {
        return handleErr(res, err);
      }
    }
  );

  router.post(
    '/subscriptions/quote-requests',
    requireAuth,
    csrfProtection,
    rejectCrossCompanyParams,
    requireBillingAuthority(),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const actorScope = (await db.withSystemDb(tx => isSubscriptionOwner(tx, auth.companyId, auth.userId)))
          ? 'owner'
          : 'billing_admin';
        const request = await db.withSystemDb(tx =>
          createQuoteRequest(tx, {
            companyId: auth.companyId,
            planId: req.body?.planId ? Number(req.body.planId) : null,
            planSlug: req.body?.planSlug ?? null,
            requestedSeats: req.body?.requestedSeats ?? null,
            requestedPeriodMonths: req.body?.requestedPeriodMonths ?? null,
            requestedBillingCycle: req.body?.requestedBillingCycle ?? 'custom',
            requestedAddons: Array.isArray(req.body?.requestedAddons) ? req.body.requestedAddons : [],
            requirements: req.body?.requirements ?? '',
            contactName: req.body?.contactName ?? null,
            contactEmail: req.body?.contactEmail ?? null,
            idempotencyKey: readIdempotencyKey(req),
            actor: { userId: auth.userId, username: auth.username, scope: actorScope },
          })
        );
        return res.status(201).json({ request });
      } catch (err) {
        return handleErr(res, err);
      }
    }
  );

  router.post(
    '/subscriptions/quote-requests/:requestId/cancel',
    requireAuth,
    csrfProtection,
    rejectCrossCompanyParams,
    requireBillingAuthority(),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const requestId = parsePositiveIntParam(req.params.requestId, 'requestId');
        const request = await db.withSystemDb(tx =>
          cancelQuoteRequest(tx, {
            companyId: auth.companyId,
            requestId,
            reason: req.body?.reason ?? null,
            actor: { userId: auth.userId, username: auth.username, scope: 'billing_admin' },
          })
        );
        return res.json({ request });
      } catch (err) {
        return handleErr(res, err);
      }
    }
  );

  router.get(
    '/subscriptions/quotes',
    requireAuth,
    rejectCrossCompanyParams,
    requireBillingAuthority(),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const quotes = await db.withSystemDb(tx => listTenantQuotes(tx, auth.companyId));
        return res.json({ quotes });
      } catch (err) {
        return handleErr(res, err);
      }
    }
  );

  router.get(
    '/subscriptions/quotes/:quoteId',
    requireAuth,
    rejectCrossCompanyParams,
    requireBillingAuthority(),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const quoteId = parsePositiveIntParam(req.params.quoteId, 'quoteId');
        const detail = await db.withSystemDb(tx => getTenantQuoteDetail(tx, auth.companyId, quoteId));
        return res.json(detail);
      } catch (err) {
        return handleErr(res, err);
      }
    }
  );

  router.post(
    '/subscriptions/quotes/:quoteId/accept',
    requireAuth,
    csrfProtection,
    rejectCrossCompanyParams,
    requireBillingAuthority(),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const quoteId = parsePositiveIntParam(req.params.quoteId, 'quoteId');
        const actorScope = (await db.withSystemDb(tx => isSubscriptionOwner(tx, auth.companyId, auth.userId)))
          ? 'owner'
          : 'billing_admin';
        const result = await db.withSystemDb(tx =>
          acceptTenantQuote(tx, {
            companyId: auth.companyId,
            quoteId,
            idempotencyKey: readIdempotencyKey(req),
            actor: { userId: auth.userId, username: auth.username, scope: actorScope },
          })
        );
        return res.status(result.replayed ? 200 : 201).json(result);
      } catch (err) {
        return handleErr(res, err);
      }
    }
  );

  router.post(
    '/subscriptions/quotes/:quoteId/decline',
    requireAuth,
    csrfProtection,
    rejectCrossCompanyParams,
    requireBillingAuthority(),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const quoteId = parsePositiveIntParam(req.params.quoteId, 'quoteId');
        const quote = await db.withSystemDb(tx =>
          declineTenantQuote(tx, {
            companyId: auth.companyId,
            quoteId,
            reason: req.body?.reason ?? null,
            actor: { userId: auth.userId, username: auth.username, scope: 'billing_admin' },
          })
        );
        return res.json({ quote });
      } catch (err) {
        return handleErr(res, err);
      }
    }
  );

  // ─── Platform Super Administrator Routes (/api/platform/*) ─────────────────
  router.use('/platform', requireAuth, csrfProtection, requirePlatformAdmin);

  // A. Subscription Overview
  router.get('/platform/subscriptions/overview', async (req: Request, res: Response) => {
    try {
      const expiringWithinDays = req.query?.expiringWithinDays
        ? Number(req.query.expiringWithinDays)
        : undefined;
      const overview = await db.withSystemDb(tx =>
        getPlatformSubscriptionOverview(tx, {
          expiringWithinDays: Number.isFinite(expiringWithinDays) ? expiringWithinDays : undefined,
          storageHealth: checkStorageHealth(db.config),
        })
      );
      return res.json(overview);
    } catch (err) {
      return handleErr(res, err);
    }
  });

  // Extra Seat Policy Configuration (system-only, fail-closed until set)
  router.get('/platform/subscriptions/seat-policy', async (_req: Request, res: Response) => {
    try {
      const policy = await db.withSystemDb(tx => getSeatPolicy(tx));
      return res.json({ policy });
    } catch (err) {
      return handleErr(res, err);
    }
  });

  router.put('/platform/subscriptions/seat-policy', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const policy = await db.withSystemDb(tx =>
        updateSeatPolicy(tx, {
          eligiblePlanSlugs:
            req.body?.eligiblePlanSlugs !== undefined ? req.body.eligiblePlanSlugs : undefined,
          maxPurchasedSeats:
            req.body?.maxPurchasedSeats !== undefined
              ? req.body.maxPurchasedSeats === null
                ? null
                : Number(req.body.maxPurchasedSeats)
              : undefined,
          prorationRule:
            req.body?.prorationRule !== undefined
              ? (req.body.prorationRule as SeatProrationRule | null)
              : undefined,
          reason: String(req.body?.reason || ''),
          actor: { userId: auth.userId, username: auth.username },
        })
      );
      return res.json({ policy });
    } catch (err) {
      return handleErr(res, err);
    }
  });

  router.get('/platform/commercial-readiness', async (_req: Request, res: Response) => {
    try {
      const report = await db.withSystemDb(tx =>
        evaluateCommercialReadiness(tx, { storageHealth: checkStorageHealth(db.config) })
      );
      return res.json(report);
    } catch (err) {
      return handleErr(res, err);
    }
  });

  router.get('/platform/storage-readiness', async (req: Request, res: Response) => {
    try {
      const readiness = await evaluateStorageReadiness(db.config, { probeLive: false });
      const includeConsistency = String(req.query?.includeConsistency || '') === '1';
      if (!includeConsistency) {
        return res.json({ readiness });
      }
      const verifyChecksums = String(req.query?.verifyChecksums || '') === '1';
      const consistency = await db.withSystemDb(tx =>
        inspectEvidenceStorageConsistency({
          tx,
          config: db.config,
          verifyChecksums,
        })
      );
      return res.json({ readiness, consistency });
    } catch (err) {
      return handleErr(res, err);
    }
  });

  router.post('/platform/storage-readiness/probe', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const doRoundTrip = req.body?.roundTrip === true;
      const roundTrip = doRoundTrip
        ? await runStorageRoundTripProbe(db.config)
        : undefined;
      const readiness = await evaluateStorageReadiness(db.config, {
        probeLive: !doRoundTrip,
      });
      await db.withSystemDb(tx =>
        writeSubscriptionAuditEvent(tx, {
          companyId: null,
          actorUserId: auth.userId,
          actorUsername: auth.username,
          actorScope: 'platform_admin',
          eventType: 'STORAGE_READINESS_PROBED',
          entityType: 'storage_vault',
          entityId: null,
          newState: {
            mode: readiness.mode,
            state: readiness.state,
            durable: readiness.durable,
            privateAccessConfirmed: readiness.privateAccessConfirmed,
            operationalVerified: readiness.operationalVerified,
            ...(roundTrip
              ? {
                  roundTripOk: roundTrip.ok,
                  roundTripErrorCode: roundTrip.errorCode,
                  roundTripSteps: roundTrip.steps,
                }
              : {}),
          },
        })
      );
      return res.json(roundTrip ? { readiness, roundTrip } : { readiness });
    } catch (err) {
      return handleErr(res, err);
    }
  });

  // B. Companies & Tenant Subscription Administration
  router.get('/platform/companies', async (req: Request, res: Response) => {
    try {
      const { page, limit, offset } = parsePagination(req.query, 100, 200);
      const statusFilter = req.query?.status ? String(req.query.status).trim() : null;
      const classificationFilter = req.query?.classification
        ? String(req.query.classification).trim()
        : null;
      const planSlugFilter = req.query?.planSlug ? String(req.query.planSlug).trim().toLowerCase() : null;
      const search = req.query?.search ? String(req.query.search).trim() : null;
      const now = new Date();
      const sortBy = String(req.query?.sortBy || 'id');
      const sortDir = String(req.query?.sortDir || 'asc').toLowerCase() === 'desc' ? 'DESC' : 'ASC';

      const params: unknown[] = [];
      const conds: string[] = [];
      let whereNowParam: string | null = null;
      if (statusFilter) {
        if (statusFilter === 'missing') {
          conds.push('s.id IS NULL');
        } else {
          params.push(now.toISOString());
          whereNowParam = `$${params.length}`;
          const whereEffectiveExpr = deriveEffectiveStatusSql('s', whereNowParam);
          params.push(statusFilter);
          conds.push(`${whereEffectiveExpr} = $${params.length}`);
        }
      }
      if (classificationFilter) {
        if (classificationFilter !== 'test_demo' && classificationFilter !== 'production') {
          return res.status(400).json({ error: 'Invalid classification filter.', code: 'INVALID_CLASSIFICATION' });
        }
        params.push(classificationFilter);
        conds.push(`c.account_classification = $${params.length}`);
      }
      if (planSlugFilter) {
        params.push(planSlugFilter);
        conds.push(`LOWER(sp.slug) = $${params.length}`);
      }
      if (search) {
        params.push(`%${search}%`);
        conds.push(`(c.name ILIKE $${params.length} OR c.slug ILIKE $${params.length})`);
      }
      const whereSql = conds.length > 0 ? `WHERE ${conds.join(' AND ')}` : '';
      const dataParams: unknown[] = [...params];
      let sortEffectiveExpr: string | null = null;
      if (sortBy === 'status') {
        if (whereNowParam) {
          sortEffectiveExpr = deriveEffectiveStatusSql('s', whereNowParam);
        } else {
          dataParams.push(now.toISOString());
          sortEffectiveExpr = deriveEffectiveStatusSql('s', `$${dataParams.length}`);
        }
      }
      const sortByMap: Record<string, string> = {
        id: 'c.id',
        name: 'c.name',
        createdAt: 'c.created_at',
        periodEnd: 's.current_period_end',
        trialEnd: 's.trial_ends_at',
        status: sortEffectiveExpr || 's.status',
      };
      const sortCol = sortByMap[sortBy] || 'c.id';
      dataParams.push(limit, offset);

      const result = await db.withSystemDb(async tx => {
        const countRes = await tx.query<{ cnt: string }>(
          `SELECT COUNT(*)::text AS cnt
             FROM companies c
             LEFT JOIN subscriptions s ON s.company_id = c.id
             LEFT JOIN subscription_plans sp ON sp.id = s.plan_id
            ${whereSql}`,
          params
        );
        const total = Number(countRes.rows[0]?.cnt ?? 0);
        const r = await tx.query<any>(
          `SELECT c.id, c.slug, c.name, c.account_classification, c.classification_reason,
                  c.is_active, c.created_at,
                  s.id AS subscription_id, s.status AS subscription_status,
                  s.billing_cycle, s.trial_ends_at, s.current_period_end, s.grace_ends_at,
                  s.cancel_at_period_end, s.admin_override_active, s.admin_override_expires_at,
                  s.last_activation_source, s.suspended_at, s.suspended_reason,
                  sp.slug AS plan_slug, sp.display_name AS plan_display_name
             FROM companies c
             LEFT JOIN subscriptions s ON s.company_id = c.id
             LEFT JOIN subscription_plans sp ON sp.id = s.plan_id
            ${whereSql}
            ORDER BY ${sortCol} ${sortDir}, c.id ASC
            LIMIT $${dataParams.length - 1} OFFSET $${dataParams.length}`,
          dataParams
        );
        const companies = r.rows.map(row => {
          const hasSub = row.subscription_id !== null && row.subscription_id !== undefined && Boolean(row.subscription_status);
          const effectiveStatus = hasSub
            ? deriveEffectiveStatusFromRow(
                {
                  status: row.subscription_status,
                  trial_ends_at: row.trial_ends_at,
                  current_period_end: row.current_period_end,
                  grace_ends_at: row.grace_ends_at,
                  cancel_at_period_end: row.cancel_at_period_end,
                },
                now
              ).status
            : null;
          return {
            ...row,
            effective_status: effectiveStatus,
            admin_override_is_effective: hasSub
              ? isAdminOverrideEffective(row.admin_override_active, row.admin_override_expires_at, now)
              : false,
          };
        });
        return { companies, pagination: { page, limit, offset, total } };
      });
      return res.json(result);
    } catch (err) {
      return handleErr(res, err);
    }
  });

  router.patch('/platform/companies/:companyId/classification', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const companyId = parsePositiveIntParam(req.params.companyId, 'companyId');
      const classification = String(req.body?.classification || '').trim() as 'test_demo' | 'production';
      const reason = String(req.body?.reason || '').trim();
      const result = await db.withSystemDb(tx =>
        setCompanyClassification(tx, { userId: auth.userId, username: auth.username }, companyId, classification, reason)
      );
      return res.json(result);
    } catch (err) {
      return handleErr(res, err);
    }
  });

  router.get('/platform/companies/:companyId/subscription', async (req: Request, res: Response) => {
    try {
      const companyId = parsePositiveIntParam(req.params.companyId, 'companyId');
      const payload = await db.withSystemDb(async tx => {
        const compRes = await tx.query<any>(
          `SELECT id, slug, name, account_classification, classification_reason, is_active, created_at
             FROM companies WHERE id = $1 LIMIT 1`,
          [companyId]
        );
        if (compRes.rows.length === 0) {
          throw new AccountingError(404, 'Company not found', 'COMPANY_NOT_FOUND');
        }
        const [ent, sub, usage] = await Promise.all([
          resolveCompanyEntitlements(tx, companyId),
          getCompanySubscription(tx, companyId),
          loadCompanyUsage(tx, companyId),
        ]);
        return {
          company: compRes.rows[0],
          classification: ent.classification,
          isTestDemo: ent.isTestDemo,
          effectiveStatus: ent.status,
          isWritable: ent.isWritable,
          isReadOnly: ent.isReadOnly,
          planSlug: ent.planSlug,
          planDisplayName: ent.planDisplayName,
          trialEndsAt: ent.trialEndsAt,
          currentPeriodEnd: ent.currentPeriodEnd,
          graceEndsAt: ent.graceEndsAt,
          allowances: ent.allowances,
          features: Array.from(ent.features).sort(),
          activeAddons: ent.activeAddons,
          subscription: sub,
          adminOverride: sub
            ? {
                active: sub.adminOverrideActive,
                reason: sub.adminOverrideReason,
                expiresAt: sub.adminOverrideExpiresAt,
                byUserId: sub.adminOverrideBy,
                at: sub.adminOverrideAt,
                lastActivationSource: sub.lastActivationSource,
                extraSeats: sub.extraSeats,
                purchasedExtraSeats: sub.purchasedExtraSeats,
                pendingPurchasedExtraSeats: sub.pendingPurchasedExtraSeats,
                pendingSeatsEffectiveAt: sub.pendingSeatsEffectiveAt,
                customAllowances: sub.customAllowances,
              }
            : null,
          seatBreakdown: sub
            ? {
                planBaseSeats: ent.allowances.maxUsers !== undefined && ent.allowances.maxUsers !== null
                  ? Number(ent.allowances.maxUsers) - Number(sub.extraSeats ?? 0) - Number(sub.purchasedExtraSeats ?? 0)
                  : null,
                adminGrantSeats: Number(sub.extraSeats ?? 0),
                purchasedExtraSeats: Number(sub.purchasedExtraSeats ?? 0),
                pendingPurchasedExtraSeats: sub.pendingPurchasedExtraSeats,
                pendingSeatsEffectiveAt: sub.pendingSeatsEffectiveAt,
                effectiveSeatLimit: ent.allowances.maxUsers ?? null,
                activeUsers: usage.activeSeats,
              }
            : null,
          usage,
        };
      });
      return res.json(payload);
    } catch (err) {
      return handleErr(res, err);
    }
  });

  router.get('/platform/companies/:companyId/subscription/history', async (req: Request, res: Response) => {
    try {
      const companyId = parsePositiveIntParam(req.params.companyId, 'companyId');
      const { page, limit, offset } = parsePagination(req.query, 50, 200);
      const eventType = req.query?.eventType ? String(req.query.eventType).trim() : null;
      const params: unknown[] = [companyId];
      const conds = ['company_id = $1'];
      if (eventType) {
        params.push(eventType);
        conds.push(`event_type = $${params.length}`);
      }
      const whereSql = `WHERE ${conds.join(' AND ')}`;
      const data = await db.withSystemDb(async tx => {
        const exists = await tx.query(`SELECT 1 FROM companies WHERE id = $1 LIMIT 1`, [companyId]);
        if (exists.rows.length === 0) throw new AccountingError(404, 'Company not found', 'COMPANY_NOT_FOUND');
        const countRes = await tx.query<{ cnt: string }>(
          `SELECT COUNT(*)::text AS cnt FROM subscription_audit_events ${whereSql}`,
          params
        );
        const rows = await tx.query<any>(
          `SELECT * FROM subscription_audit_events ${whereSql}
            ORDER BY id DESC
            LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
          [...params, limit, offset]
        );
        return { events: rows.rows, pagination: { page, limit, offset, total: Number(countRes.rows[0]?.cnt ?? 0) } };
      });
      return res.json(data);
    } catch (err) {
      return handleErr(res, err);
    }
  });

  router.get('/platform/companies/:companyId/invoices', async (req: Request, res: Response) => {
    try {
      const companyId = parsePositiveIntParam(req.params.companyId, 'companyId');
      const { page, limit, offset } = parsePagination(req.query, 50, 200);
      const statusFilter = req.query?.status ? String(req.query.status).trim() : null;
      const params: unknown[] = [companyId];
      const conds = ['i.company_id = $1'];
      if (statusFilter) {
        params.push(statusFilter);
        conds.push(`i.status = $${params.length}`);
      }
      const whereSql = `WHERE ${conds.join(' AND ')}`;
      const data = await db.withSystemDb(async tx => {
        const exists = await tx.query(`SELECT 1 FROM companies WHERE id = $1 LIMIT 1`, [companyId]);
        if (exists.rows.length === 0) throw new AccountingError(404, 'Company not found', 'COMPANY_NOT_FOUND');
        const countRes = await tx.query<{ cnt: string }>(
          `SELECT COUNT(*)::text AS cnt FROM subscription_invoices i ${whereSql}`,
          params
        );
        const r = await tx.query<any>(
          `SELECT i.id, i.company_id, i.subscription_id, i.invoice_number, i.invoice_type,
                  i.plan_id, i.billing_cycle, i.currency, i.subtotal, i.proration_credit,
                  i.total_amount, i.status, i.period_start, i.period_end, i.due_at, i.paid_at,
                  i.notes, i.created_by, i.created_at, i.updated_at,
                  sp.slug AS plan_slug, sp.display_name AS plan_display_name
             FROM subscription_invoices i
             LEFT JOIN subscription_plans sp ON sp.id = i.plan_id
            ${whereSql}
            ORDER BY i.created_at DESC, i.id DESC
            LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
          [...params, limit, offset]
        );
        return { invoices: r.rows, pagination: { page, limit, offset, total: Number(countRes.rows[0]?.cnt ?? 0) } };
      });
      return res.json(data);
    } catch (err) {
      return handleErr(res, err);
    }
  });

  router.get('/platform/companies/:companyId/payments', async (req: Request, res: Response) => {
    try {
      const companyId = parsePositiveIntParam(req.params.companyId, 'companyId');
      const { page, limit, offset } = parsePagination(req.query, 50, 200);
      const statusFilter = req.query?.status ? String(req.query.status).trim() : null;
      const params: unknown[] = [companyId];
      const conds = ['p.company_id = $1'];
      if (statusFilter) {
        params.push(statusFilter);
        conds.push(`p.status = $${params.length}`);
      }
      const whereSql = `WHERE ${conds.join(' AND ')}`;
      const data = await db.withSystemDb(async tx => {
        const exists = await tx.query(`SELECT 1 FROM companies WHERE id = $1 LIMIT 1`, [companyId]);
        if (exists.rows.length === 0) throw new AccountingError(404, 'Company not found', 'COMPANY_NOT_FOUND');
        const countRes = await tx.query<{ cnt: string }>(
          `SELECT COUNT(*)::text AS cnt FROM subscription_payment_submissions p ${whereSql}`,
          params
        );
        const r = await tx.query<any>(
          `SELECT p.id, p.company_id, p.subscription_id, p.invoice_id, p.payment_method,
                  p.payment_reference, p.normalized_reference, p.amount_paid, p.currency, p.paid_on,
                  p.evidence_stored_file_id, p.status, p.submitted_by, p.submitted_at,
                  p.verified_by, p.verified_at, p.rejection_reason, p.notes,
                  i.invoice_number, i.invoice_type, i.total_amount AS invoice_total,
                  sp.slug AS plan_slug
             FROM subscription_payment_submissions p
             JOIN subscription_invoices i ON i.company_id = p.company_id AND i.id = p.invoice_id
             LEFT JOIN subscription_plans sp ON sp.id = i.plan_id
            ${whereSql}
            ORDER BY p.submitted_at DESC, p.id DESC
            LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
          [...params, limit, offset]
        );
        return { payments: r.rows, pagination: { page, limit, offset, total: Number(countRes.rows[0]?.cnt ?? 0) } };
      });
      return res.json(data);
    } catch (err) {
      return handleErr(res, err);
    }
  });

  router.post('/platform/companies/:companyId/subscription/activate', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const companyId = parsePositiveIntParam(req.params.companyId, 'companyId');
      const planSlug = String(req.body?.planSlug || '').trim();
      if (!planSlug) return res.status(400).json({ error: 'planSlug is required', code: 'PLAN_REQUIRED' });
      const billingCycle = parseBillingCycleInput(req.body?.billingCycle, true)!;
      const allowQuoteOnly = req.body?.allowQuoteOnly === true;
      const reason = String(req.body?.reason || '');
      const idempotencyKey = readIdempotencyKey(req);

      const result = await db.withSystemDb(tx =>
        withPlatformAdminIdempotency(
          tx,
          {
            operation: 'subscription_activate',
            companyId,
            idempotencyKey,
            requestPayload: { companyId, planSlug, billingCycle, allowQuoteOnly, reason: reason.trim() },
            actorUserId: auth.userId,
          },
          async () => ({
            subscription: await platformActivateSubscription(tx, {
              companyId,
              planSlug,
              billingCycle,
              allowQuoteOnly,
              reason,
              actor: { userId: auth.userId, username: auth.username },
            }),
          })
        )
      );
      return res.json(result);
    } catch (err) {
      return handleErr(res, err);
    }
  });

  router.post('/platform/companies/:companyId/subscription/renew', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const companyId = parsePositiveIntParam(req.params.companyId, 'companyId');
      const planSlug = req.body?.planSlug ? String(req.body.planSlug).trim() : undefined;
      const billingCycle = parseBillingCycleInput(req.body?.billingCycle, false);
      const allowQuoteOnly = req.body?.allowQuoteOnly === true;
      const reason = String(req.body?.reason || '');
      const idempotencyKey = readIdempotencyKey(req);

      const result = await db.withSystemDb(tx =>
        withPlatformAdminIdempotency(
          tx,
          {
            operation: 'subscription_renew',
            companyId,
            idempotencyKey,
            requestPayload: { companyId, planSlug: planSlug ?? null, billingCycle: billingCycle ?? null, allowQuoteOnly, reason: reason.trim() },
            actorUserId: auth.userId,
          },
          async () => ({
            subscription: await platformRenewSubscription(tx, {
              companyId,
              planSlug,
              billingCycle,
              allowQuoteOnly,
              reason,
              actor: { userId: auth.userId, username: auth.username },
            }),
          })
        )
      );
      return res.json(result);
    } catch (err) {
      return handleErr(res, err);
    }
  });

  router.post('/platform/companies/:companyId/subscription/suspend', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const companyId = parsePositiveIntParam(req.params.companyId, 'companyId');
      const reason = String(req.body?.reason || '');
      const idempotencyKey = readIdempotencyKey(req);

      const result = await db.withSystemDb(tx =>
        withPlatformAdminIdempotency(
          tx,
          {
            operation: 'subscription_suspend',
            companyId,
            idempotencyKey,
            requestPayload: { companyId, reason: reason.trim() },
            actorUserId: auth.userId,
          },
          async () => ({
            subscription: await platformSuspendSubscription(tx, {
              companyId,
              reason,
              actor: { userId: auth.userId, username: auth.username },
            }),
          })
        )
      );
      return res.json(result);
    } catch (err) {
      return handleErr(res, err);
    }
  });

  router.post('/platform/companies/:companyId/subscription/reactivate', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const companyId = parsePositiveIntParam(req.params.companyId, 'companyId');
      const planSlug = req.body?.planSlug ? String(req.body.planSlug).trim() : undefined;
      const billingCycle = parseBillingCycleInput(req.body?.billingCycle, false);
      const allowQuoteOnly = req.body?.allowQuoteOnly === true;
      const reason = String(req.body?.reason || '');
      const idempotencyKey = readIdempotencyKey(req);

      const result = await db.withSystemDb(tx =>
        withPlatformAdminIdempotency(
          tx,
          {
            operation: 'subscription_reactivate',
            companyId,
            idempotencyKey,
            requestPayload: { companyId, planSlug: planSlug ?? null, billingCycle: billingCycle ?? null, allowQuoteOnly, reason: reason.trim() },
            actorUserId: auth.userId,
          },
          async () => ({
            subscription: await platformReactivateSubscription(tx, {
              companyId,
              planSlug,
              billingCycle,
              allowQuoteOnly,
              reason,
              actor: { userId: auth.userId, username: auth.username },
            }),
          })
        )
      );
      return res.json(result);
    } catch (err) {
      return handleErr(res, err);
    }
  });

  router.post('/platform/companies/:companyId/subscription/cancel', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const companyId = parsePositiveIntParam(req.params.companyId, 'companyId');
      const immediate = req.body?.immediate === true;
      const reason = String(req.body?.reason || '');
      const idempotencyKey = readIdempotencyKey(req);

      const result = await db.withSystemDb(tx =>
        withPlatformAdminIdempotency(
          tx,
          {
            operation: 'subscription_cancel',
            companyId,
            idempotencyKey,
            requestPayload: { companyId, immediate, reason: reason.trim() },
            actorUserId: auth.userId,
          },
          async () => ({
            subscription: await platformCancelSubscription(tx, {
              companyId,
              immediate,
              reason,
              actor: { userId: auth.userId, username: auth.username },
            }),
          })
        )
      );
      return res.json(result);
    } catch (err) {
      return handleErr(res, err);
    }
  });

  router.post('/platform/companies/:companyId/subscription/assign-plan', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const companyId = parsePositiveIntParam(req.params.companyId, 'companyId');
      const planSlug = String(req.body?.planSlug || '').trim();
      if (!planSlug) return res.status(400).json({ error: 'planSlug is required', code: 'PLAN_REQUIRED' });
      const billingCycle = parseBillingCycleInput(req.body?.billingCycle, false);
      const allowQuoteOnly = req.body?.allowQuoteOnly === true;
      const reason = String(req.body?.reason || '');
      const idempotencyKey = readIdempotencyKey(req);

      const result = await db.withSystemDb(tx =>
        withPlatformAdminIdempotency(
          tx,
          {
            operation: 'subscription_assign_plan',
            companyId,
            idempotencyKey,
            requestPayload: { companyId, planSlug, billingCycle: billingCycle ?? null, allowQuoteOnly, reason: reason.trim() },
            actorUserId: auth.userId,
          },
          async () => ({
            subscription: await platformAssignSubscriptionPlan(tx, {
              companyId,
              planSlug,
              billingCycle,
              allowQuoteOnly,
              reason,
              actor: { userId: auth.userId, username: auth.username },
            }),
          })
        )
      );
      return res.json(result);
    } catch (err) {
      return handleErr(res, err);
    }
  });

  router.post('/platform/companies/:companyId/subscription/override', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const companyId = parsePositiveIntParam(req.params.companyId, 'companyId');
      const clearOverride = req.body?.clearOverride === true;
      const extraSeats = req.body?.extraSeats !== undefined ? Number(req.body.extraSeats) : undefined;
      const customAllowances = req.body?.customAllowances;
      const overrideExpiresAt = req.body?.overrideExpiresAt;
      const extendTrialDays =
        req.body?.extendTrialDays !== undefined ? Number(req.body.extendTrialDays) : undefined;
      const reason = String(req.body?.reason || '');
      const idempotencyKey = readIdempotencyKey(req);

      const result = await db.withSystemDb(tx =>
        withPlatformAdminIdempotency(
          tx,
          {
            operation: 'subscription_override',
            companyId,
            idempotencyKey,
            requestPayload: {
              companyId,
              clearOverride,
              extraSeats: extraSeats ?? null,
              customAllowances: customAllowances ?? null,
              overrideExpiresAt: overrideExpiresAt ?? null,
              extendTrialDays: extendTrialDays ?? null,
              reason: reason.trim(),
            },
            actorUserId: auth.userId,
          },
          async () => ({
            subscription: await platformApplySubscriptionOverride(tx, {
              companyId,
              clearOverride,
              extraSeats,
              customAllowances,
              overrideExpiresAt,
              extendTrialDays,
              reason,
              actor: { userId: auth.userId, username: auth.username },
            }),
          })
        )
      );
      return res.json(result);
    } catch (err) {
      return handleErr(res, err);
    }
  });

  // C. Manual Payment Verification (order: /history BEFORE /:submissionId)
  router.get('/platform/payments', async (req: Request, res: Response) => {
    try {
      const { page, limit, offset } = parsePagination(req.query, 50, 200);
      const statusFilter = req.query?.status ? String(req.query.status).trim() : null;
      const companyIdFilter = req.query?.companyId ? parsePositiveIntParam(String(req.query.companyId), 'companyId') : null;
      const methodFilter = req.query?.paymentMethod ? String(req.query.paymentMethod).trim().toLowerCase() : null;
      const searchFilter = req.query?.search ? String(req.query.search).trim() : null;
      const amountMismatchOnly = String(req.query?.amountMismatch || '').toLowerCase() === 'true';
      const sortDir = String(req.query?.sortDir || 'desc').toLowerCase() === 'asc' ? 'ASC' : 'DESC';

      const params: unknown[] = [];
      const conds: string[] = [];
      if (statusFilter) {
        params.push(statusFilter);
        conds.push(`p.status = $${params.length}`);
      }
      if (companyIdFilter) {
        params.push(companyIdFilter);
        conds.push(`p.company_id = $${params.length}`);
      }
      if (methodFilter) {
        params.push(methodFilter);
        conds.push(`LOWER(p.payment_method) = $${params.length}`);
      }
      if (amountMismatchOnly) {
        conds.push(`p.amount_paid <> i.total_amount`);
      }
      if (searchFilter) {
        params.push(`%${searchFilter}%`);
        conds.push(
          `(c.name ILIKE $${params.length} OR i.invoice_number ILIKE $${params.length} OR COALESCE(p.normalized_reference, p.payment_reference, '') ILIKE $${params.length})`
        );
      }
      const whereSql = conds.length > 0 ? `WHERE ${conds.join(' AND ')}` : '';

      const result = await db.withSystemDb(async tx => {
        const countRes = await tx.query<{ cnt: string }>(
          `SELECT COUNT(*)::text AS cnt
             FROM subscription_payment_submissions p
             JOIN companies c ON c.id = p.company_id
             JOIN subscription_invoices i ON i.company_id = p.company_id AND i.id = p.invoice_id
            ${whereSql}`,
          params
        );
        const r = await tx.query<any>(
          `SELECT p.id, p.company_id, p.subscription_id, p.invoice_id, p.payment_method,
                  p.payment_reference, p.normalized_reference, p.amount_paid, p.currency, p.paid_on,
                  p.evidence_stored_file_id, p.status, p.submitted_by, p.submitted_at,
                  p.verified_by, p.verified_at, p.rejection_reason, p.notes,
                  c.name AS company_name, i.invoice_number, i.invoice_type,
                  i.total_amount AS invoice_total, sp.slug AS plan_slug,
                  rcp.id AS receipt_id, rcp.receipt_number,
                  COALESCE((
                    SELECT SUM(rv.reversed_amount)
                      FROM subscription_payment_reversals rv
                     WHERE rv.payment_submission_id = p.id AND rv.status = 'approved'
                  ), 0)::NUMERIC(14,2) AS reversed_amount,
                  COALESCE((
                    SELECT SUM(rf.amount)
                      FROM subscription_refunds rf
                     WHERE rf.payment_submission_id = p.id AND rf.status = 'paid'
                  ), 0)::NUMERIC(14,2) AS refunded_amount
             FROM subscription_payment_submissions p
             JOIN companies c ON c.id = p.company_id
             JOIN subscription_invoices i ON i.company_id = p.company_id AND i.id = p.invoice_id
             LEFT JOIN subscription_plans sp ON sp.id = i.plan_id
             LEFT JOIN subscription_payment_receipts rcp
               ON rcp.company_id = p.company_id AND rcp.payment_submission_id = p.id
            ${whereSql}
            ORDER BY p.submitted_at ${sortDir}, p.id ${sortDir}
            LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
          [...params, limit, offset]
        );
        return { payments: r.rows, pagination: { page, limit, offset, total: Number(countRes.rows[0]?.cnt ?? 0) } };
      });
      return res.json(result);
    } catch (err) {
      return handleErr(res, err);
    }
  });

  router.get('/platform/payments/history', async (req: Request, res: Response) => {
    try {
      const { page, limit, offset } = parsePagination(req.query, 50, 200);
      const decisionFilter = req.query?.status ? String(req.query.status).trim() : null;
      const companyIdFilter = req.query?.companyId ? parsePositiveIntParam(String(req.query.companyId), 'companyId') : null;
      const methodFilter = req.query?.paymentMethod ? String(req.query.paymentMethod).trim().toLowerCase() : null;
      const searchFilter = req.query?.search ? String(req.query.search).trim() : null;
      const params: unknown[] = [];
      const conds = [`p.status IN ('approved', 'rejected')`];
      if (decisionFilter) {
        if (decisionFilter !== 'approved' && decisionFilter !== 'rejected') {
          return res.status(400).json({ error: "status must be 'approved' or 'rejected'." });
        }
        params.push(decisionFilter);
        conds.push(`p.status = $${params.length}`);
      }
      if (companyIdFilter) {
        params.push(companyIdFilter);
        conds.push(`p.company_id = $${params.length}`);
      }
      if (methodFilter) {
        params.push(methodFilter);
        conds.push(`LOWER(p.payment_method) = $${params.length}`);
      }
      if (searchFilter) {
        params.push(`%${searchFilter}%`);
        conds.push(
          `(c.name ILIKE $${params.length} OR i.invoice_number ILIKE $${params.length} OR COALESCE(p.normalized_reference, p.payment_reference, '') ILIKE $${params.length} OR COALESCE(p.rejection_reason, '') ILIKE $${params.length})`
        );
      }
      const whereSql = `WHERE ${conds.join(' AND ')}`;

      const data = await db.withSystemDb(async tx => {
        const countRes = await tx.query<{ cnt: string }>(
          `SELECT COUNT(*)::text AS cnt
             FROM subscription_payment_submissions p
             JOIN companies c ON c.id = p.company_id
             JOIN subscription_invoices i ON i.company_id = p.company_id AND i.id = p.invoice_id
            ${whereSql}`,
          params
        );
        const r = await tx.query<any>(
          `SELECT p.id, p.company_id, c.name AS company_name, p.invoice_id, i.invoice_number,
                  i.invoice_type, i.total_amount AS invoice_total, sp.slug AS plan_slug,
                  p.payment_method, p.normalized_reference, p.amount_paid, p.currency,
                  p.status, p.submitted_at, p.verified_by, u.username AS verified_by_username,
                  p.verified_at, p.rejection_reason,
                  rcp.id AS receipt_id, rcp.receipt_number,
                  COALESCE((
                    SELECT SUM(rv.reversed_amount)
                      FROM subscription_payment_reversals rv
                     WHERE rv.payment_submission_id = p.id AND rv.status = 'approved'
                  ), 0)::NUMERIC(14,2) AS reversed_amount,
                  COALESCE((
                    SELECT SUM(rf.amount)
                      FROM subscription_refunds rf
                     WHERE rf.payment_submission_id = p.id AND rf.status = 'paid'
                  ), 0)::NUMERIC(14,2) AS refunded_amount
             FROM subscription_payment_submissions p
             JOIN companies c ON c.id = p.company_id
             JOIN subscription_invoices i ON i.company_id = p.company_id AND i.id = p.invoice_id
             LEFT JOIN subscription_plans sp ON sp.id = i.plan_id
             LEFT JOIN users u ON u.id = p.verified_by
             LEFT JOIN subscription_payment_receipts rcp
               ON rcp.company_id = p.company_id AND rcp.payment_submission_id = p.id
            ${whereSql}
            ORDER BY p.verified_at DESC NULLS LAST, p.id DESC
            LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
          [...params, limit, offset]
        );
        return { history: r.rows, pagination: { page, limit, offset, total: Number(countRes.rows[0]?.cnt ?? 0) } };
      });
      return res.json(data);
    } catch (err) {
      return handleErr(res, err);
    }
  });

  router.get('/platform/invoices', async (req: Request, res: Response) => {
    try {
      const { page, limit, offset } = parsePagination(req.query, 50, 200);
      const statusFilter = req.query?.status ? String(req.query.status).trim().toLowerCase() : null;
      const invoiceTypeFilter = req.query?.invoiceType ? String(req.query.invoiceType).trim().toLowerCase() : null;
      const companyIdFilter = req.query?.companyId ? parsePositiveIntParam(String(req.query.companyId), 'companyId') : null;
      const eligibilityFilter = req.query?.eligibility ? String(req.query.eligibility).trim().toLowerCase() : 'all';
      const searchFilter = req.query?.search ? String(req.query.search).trim() : null;

      const params: unknown[] = [];
      const conds: string[] = [];
      if (statusFilter === 'actionable') {
        conds.push(`i.status IN ('open', 'pending_verification', 'rejected')`);
      } else if (statusFilter) {
        params.push(statusFilter);
        conds.push(`i.status = $${params.length}`);
      }
      if (invoiceTypeFilter) {
        params.push(invoiceTypeFilter);
        conds.push(`i.invoice_type = $${params.length}`);
      }
      if (companyIdFilter) {
        params.push(companyIdFilter);
        conds.push(`i.company_id = $${params.length}`);
      }
      if (searchFilter) {
        params.push(`%${searchFilter}%`);
        conds.push(`(c.name ILIKE $${params.length} OR i.invoice_number ILIKE $${params.length})`);
      }
      const whereSql = conds.length > 0 ? `WHERE ${conds.join(' AND ')}` : '';

      const data = await db.withSystemDb(async tx => {
        const [allPlans, r] = await Promise.all([
          listPlans(tx, { activeOnly: false }),
          tx.query<any>(
            `SELECT i.id, i.company_id, c.name AS company_name, i.subscription_id,
                    i.invoice_number, i.invoice_type, i.plan_id, i.billing_cycle,
                    i.currency, i.subtotal, i.proration_credit, i.total_amount,
                    i.status, i.period_start, i.period_end, i.due_at, i.paid_at,
                    i.notes, i.metadata, i.created_by, i.created_at, i.updated_at,
                    i.line_description_snapshot, (i.snapshot_version IS NOT NULL) AS has_snapshot,
                    sp.slug AS plan_slug, sp.display_name AS plan_display_name,
                    s.status AS sub_status, s.plan_id AS sub_plan_id, s.billing_cycle AS sub_billing_cycle,
                    s.trial_ends_at AS sub_trial_ends_at, s.current_period_start AS sub_period_start,
                    s.current_period_end AS sub_period_end, s.grace_ends_at AS sub_grace_ends_at,
                    s.cancel_at_period_end AS sub_cancel_at_period_end,
                    (SELECT COUNT(*)::int FROM subscription_payment_submissions ps
                      WHERE ps.invoice_id = i.id AND ps.status = 'pending_verification') AS pending_payment_count
               FROM subscription_invoices i
               JOIN companies c ON c.id = i.company_id
               LEFT JOIN subscription_plans sp ON sp.id = i.plan_id
               LEFT JOIN subscriptions s ON s.company_id = i.company_id
              ${whereSql}
              ORDER BY i.created_at DESC, i.id DESC`,
            params
          ),
        ]);
        const planById = new Map(allPlans.map(p => [p.id, p]));
        const now = new Date();
        let ineligibleOpenCount = 0;
        const enriched = r.rows.map((raw: any) => {
          const {
            metadata,
            sub_status,
            sub_plan_id,
            sub_billing_cycle,
            sub_trial_ends_at,
            sub_period_start,
            sub_period_end,
            sub_grace_ends_at,
            sub_cancel_at_period_end,
            ...inv
          } = raw;
          const isActionable = ['open', 'pending_verification', 'rejected'].includes(inv.status);
          const eligibility = evaluatePlatformInvoiceEligibility({
            invoice: { ...inv, metadata },
            sub: sub_status
              ? {
                  status: sub_status as SubscriptionStatus,
                  plan_id: Number(sub_plan_id),
                  billing_cycle: (sub_billing_cycle || 'monthly') as BillingCycle,
                  trial_ends_at: sub_trial_ends_at,
                  current_period_start: sub_period_start,
                  current_period_end: sub_period_end,
                  grace_ends_at: sub_grace_ends_at,
                  cancel_at_period_end: Boolean(sub_cancel_at_period_end),
                }
              : null,
            planById,
            now,
          });
          if (isActionable && !eligibility.allowed) ineligibleOpenCount += 1;
          return {
            ...inv,
            subscription_status: sub_status || null,
            subscription_billing_cycle: sub_billing_cycle || null,
            pending_payment_count: Number(inv.pending_payment_count ?? 0),
            eligibility,
          };
        });
        const filtered = enriched.filter((row: any) => {
          if (eligibilityFilter === 'ineligible') {
            return ['open', 'pending_verification', 'rejected'].includes(row.status) && !row.eligibility.allowed;
          }
          if (eligibilityFilter === 'eligible') {
            return ['open', 'pending_verification', 'rejected'].includes(row.status) && row.eligibility.allowed;
          }
          return true;
        });
        return {
          invoices: filtered.slice(offset, offset + limit),
          pagination: { page, limit, offset, total: filtered.length },
          ineligibleOpenCount,
        };
      });
      return res.json(data);
    } catch (err) {
      return handleErr(res, err);
    }
  });

  router.get('/platform/invoices/:invoiceId/pdf', async (req: Request, res: Response) => {
    try {
      const invoiceId = parsePositiveIntParam(req.params.invoiceId, 'invoiceId');
      const row = await db.withSystemDb(async tx => {
        const r = await tx.query<SubscriptionInvoicePdfRow>(
          `SELECT i.id, i.company_id, i.subscription_id, i.invoice_number, i.invoice_type,
                  i.plan_id, i.billing_cycle, i.currency, i.subtotal, i.proration_credit,
                  i.total_amount, i.status, i.period_start, i.period_end, i.due_at,
                  i.paid_at, i.notes, i.metadata, i.created_at,
                  i.seller_snapshot, i.customer_snapshot, i.payment_instructions_snapshot,
                  i.line_description_snapshot, i.snapshot_version, i.snapshotted_at,
                  sp.slug AS plan_slug, sp.display_name AS plan_display_name,
                  c.name AS company_name, c.legal_name AS company_legal_name,
                  c.address AS company_address, c.postal_address AS company_postal_address,
                  c.city_state_zip AS company_city_state_zip, c.phone AS company_phone,
                  c.email AS company_email, c.tax_id_ein AS company_tax_id
             FROM subscription_invoices i
             JOIN companies c ON c.id = i.company_id
             LEFT JOIN subscription_plans sp ON sp.id = i.plan_id
            WHERE i.id = $1
            LIMIT 1`,
          [invoiceId]
        );
        if (r.rows.length === 0) {
          throw new AccountingError(404, 'Subscription invoice not found', 'INVOICE_NOT_FOUND');
        }
        return r.rows[0];
      });
      const { buffer, fileName } = await renderSubscriptionInvoicePdfBuffer(row);
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'no-store');
      return res.send(buffer);
    } catch (err) {
      return handleErr(res, err);
    }
  });

  router.post('/platform/invoices/:invoiceId/void', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const invoiceId = parsePositiveIntParam(req.params.invoiceId, 'invoiceId');
      const reason = String(req.body?.reason || '').trim();
      const idempotencyKey = readIdempotencyKey(req);
      const result = await db.withSystemDb(async tx => {
        const invMeta = await tx.query<{ company_id: number }>(
          `SELECT company_id FROM subscription_invoices WHERE id = $1 LIMIT 1`,
          [invoiceId]
        );
        const companyId = invMeta.rows.length > 0 ? Number(invMeta.rows[0].company_id) : null;
        return withPlatformAdminIdempotency(
          tx,
          {
            operation: 'invoice_void',
            companyId,
            idempotencyKey,
            requestPayload: { invoiceId, reason },
            actorUserId: auth.userId,
          },
          async () => {
            const voided = await voidPlatformInvoice(tx, {
              invoiceId,
              reason,
              actor: { userId: auth.userId, username: auth.username },
            });
            return { invoice: voided.invoice, alreadyVoid: voided.idempotentReplay };
          }
        );
      });
      return res.json({
        invoice: result.invoice,
        idempotentReplay: Boolean(result.idempotentReplay || result.alreadyVoid),
      });
    } catch (err) {
      return handleErr(res, err);
    }
  });

  router.get('/platform/payments/:submissionId', async (req: Request, res: Response) => {
    try {
      const submissionId = parsePositiveIntParam(req.params.submissionId, 'submissionId');
      const data = await db.withSystemDb(async tx => {
        const r = await tx.query<any>(
          `SELECT p.id, p.company_id, c.name AS company_name, p.subscription_id, p.invoice_id,
                  p.payment_method, p.payment_reference, p.normalized_reference,
                  p.amount_paid, p.currency, p.paid_on, p.evidence_stored_file_id,
                  p.status, p.submitted_by, p.submitted_at, p.verified_by,
                  u.username AS verified_by_username, p.verified_at, p.rejection_reason, p.notes,
                  i.invoice_number, i.invoice_type, i.billing_cycle, i.subtotal, i.proration_credit,
                  i.total_amount AS invoice_total, i.status AS invoice_status,
                  sp.slug AS plan_slug, sp.display_name AS plan_display_name,
                  s.status AS subscription_status,
                  rcp.id AS receipt_id, rcp.receipt_number
             FROM subscription_payment_submissions p
             JOIN companies c ON c.id = p.company_id
             JOIN subscription_invoices i ON i.company_id = p.company_id AND i.id = p.invoice_id
             JOIN subscriptions s ON s.company_id = p.company_id AND s.id = p.subscription_id
             LEFT JOIN subscription_plans sp ON sp.id = i.plan_id
             LEFT JOIN users u ON u.id = p.verified_by
             LEFT JOIN subscription_payment_receipts rcp
               ON rcp.company_id = p.company_id AND rcp.payment_submission_id = p.id
            WHERE p.id = $1
            LIMIT 1`,
          [submissionId]
        );
        if (r.rows.length === 0) {
          throw new AccountingError(404, 'Payment submission not found', 'PAYMENT_SUBMISSION_NOT_FOUND');
        }
        const [auditRes, netPaid, reversalsRes, refundsRes] = await Promise.all([
          tx.query<any>(
            `SELECT id, actor_user_id, actor_username, actor_scope, event_type,
                    previous_state, new_state, reason, created_at
               FROM subscription_audit_events
              WHERE entity_type = 'subscription_payment_submissions' AND entity_id = $1
              ORDER BY id DESC`,
            [submissionId]
          ),
          getPaymentNetPaidCents(tx, submissionId),
          tx.query<any>(
            `SELECT rv.*, req_u.username AS requested_by_username, app_u.username AS approved_by_username
               FROM subscription_payment_reversals rv
               LEFT JOIN users req_u ON req_u.id = rv.requested_by
               LEFT JOIN users app_u ON app_u.id = rv.approved_by
              WHERE rv.payment_submission_id = $1
              ORDER BY rv.requested_at DESC, rv.id DESC`,
            [submissionId]
          ),
          tx.query<any>(
            `SELECT rf.*, req_u.username AS requested_by_username, app_u.username AS approved_by_username, paid_u.username AS paid_by_username
               FROM subscription_refunds rf
               LEFT JOIN users req_u ON req_u.id = rf.requested_by
               LEFT JOIN users app_u ON app_u.id = rf.approved_by
               LEFT JOIN users paid_u ON paid_u.id = rf.paid_by
              WHERE rf.payment_submission_id = $1
              ORDER BY rf.requested_at DESC, rf.id DESC`,
            [submissionId]
          ),
        ]);
        return {
          payment: {
            ...r.rows[0],
            reversed_amount: formatMoneyCents(netPaid.reversedCents),
            refunded_amount: formatMoneyCents(netPaid.refundedPaidCents),
            refund_reserved_amount: formatMoneyCents(netPaid.refundReservedCents),
            net_paid: formatMoneyCents(netPaid.netPaidCents),
            available_to_refund: formatMoneyCents(netPaid.availableToRefundCents),
          },
          auditEvents: auditRes.rows,
          reversals: reversalsRes.rows,
          refunds: refundsRes.rows,
        };
      });
      return res.json(data);
    } catch (err) {
      return handleErr(res, err);
    }
  });

  router.get('/platform/payments/:submissionId/evidence', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const submissionId = parsePositiveIntParam(req.params.submissionId, 'submissionId');
      const evidence = await db.withSystemDb(async tx => {
        const r = await tx.query<any>(
          `SELECT p.id AS submission_id, p.company_id, p.evidence_stored_file_id,
                  f.original_name, f.content_type, f.size_bytes, f.sha256_hex, f.storage_key, f.storage_kind, f.created_at
             FROM subscription_payment_submissions p
             LEFT JOIN stored_files f ON f.company_id = p.company_id AND f.id = p.evidence_stored_file_id
            WHERE p.id = $1
            LIMIT 1`,
          [submissionId]
        );
        if (r.rows.length === 0) {
          throw new AccountingError(404, 'Payment submission not found', 'SUBMISSION_NOT_FOUND');
        }
        const row = r.rows[0];
        if (!row.evidence_stored_file_id || !row.storage_key) {
          throw new AccountingError(404, 'No payment evidence file attached to this submission', 'EVIDENCE_NOT_FOUND');
        }
        return {
          submissionId: Number(row.submission_id),
          companyId: Number(row.company_id),
          fileId: Number(row.evidence_stored_file_id),
          originalName: String(row.original_name || 'evidence'),
          contentType: String(row.content_type || 'application/octet-stream'),
          sizeBytes: Number(row.size_bytes),
          sha256Hex: String(row.sha256_hex || ''),
          storageKey: String(row.storage_key),
          storageKind: row.storage_kind,
          createdAt: row.created_at,
        };
      });
      const readResult = await loadCompanyFileResult({
        config: db.config,
        companyId: evidence.companyId,
        storageKey: evidence.storageKey,
        storageKind: evidence.storageKind,
      });
      if (readResult.status === 'unavailable') {
        await db.withSystemDb(tx =>
          writeSubscriptionAuditEvent(tx, {
            companyId: evidence.companyId,
            actorUserId: auth.userId,
            actorUsername: auth.username,
            actorScope: 'platform_admin',
            eventType: 'PAYMENT_EVIDENCE_INTEGRITY_FAILED',
            entityType: 'stored_files',
            entityId: evidence.fileId,
            newState: {
              submissionId,
              failureCategory: readResult.category,
              operation: 'platform_evidence_download',
            },
          })
        );
        return res.status(readResult.statusCode).json({
          error: readResult.message,
          code: readResult.code,
        });
      }
      const bytes = readResult.status === 'ok' ? readResult.buffer : null;
      const lengthMismatch = Boolean(bytes && evidence.sizeBytes >= 0 && bytes.length !== evidence.sizeBytes);
      const checksumOk = Boolean(bytes && verifyBufferSha256(bytes, evidence.sha256Hex));
      if (!bytes || lengthMismatch || !checksumOk) {
        const actualSha256 = bytes ? crypto.createHash('sha256').update(bytes).digest('hex') : null;
        const failureCategory = !bytes
          ? 'missing_file'
          : lengthMismatch
            ? 'size_mismatch'
            : 'checksum_mismatch';
        await db.withSystemDb(tx =>
          writeSubscriptionAuditEvent(tx, {
            companyId: evidence.companyId,
            actorUserId: auth.userId,
            actorUsername: auth.username,
            actorScope: 'platform_admin',
            eventType: 'PAYMENT_EVIDENCE_INTEGRITY_FAILED',
            entityType: 'stored_files',
            entityId: evidence.fileId,
            newState: {
              submissionId,
              failureCategory,
              operation: 'platform_evidence_download',
              expectedSha256Prefix: evidence.sha256Hex ? evidence.sha256Hex.slice(0, 12) : null,
              actualSha256Prefix: actualSha256 ? actualSha256.slice(0, 12) : null,
            },
          })
        );
        return res.status(409).json({ error: 'Payment evidence integrity check failed.', code: 'EVIDENCE_INTEGRITY_FAILURE' });
      }
      await db.withSystemDb(tx =>
        writeSubscriptionAuditEvent(tx, {
          companyId: evidence.companyId,
          actorUserId: auth.userId,
          actorUsername: auth.username,
          actorScope: 'platform_admin',
          eventType: 'PAYMENT_EVIDENCE_VIEWED',
          entityType: 'stored_files',
          entityId: evidence.fileId,
          newState: { submissionId, sizeBytes: bytes.length },
        })
      );
      const safeFileName = evidence.originalName.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 180) || 'evidence';
      res.setHeader('Content-Type', evidence.contentType);
      res.setHeader('Content-Length', String(bytes.length));
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'private, no-store');
      res.setHeader('Content-Disposition', `attachment; filename="${safeFileName}"`);
      return res.send(bytes);
    } catch (err) {
      return handleErr(res, err);
    }
  });

  router.post('/platform/payments/:submissionId/verify', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const submissionId = parsePositiveIntParam(req.params.submissionId, 'submissionId');
      const decision = String(req.body?.decision || '').trim();
      if (decision !== 'approve' && decision !== 'reject') {
        return res.status(400).json({ error: "decision must be 'approve' or 'reject'" });
      }
      const rejectionReason = req.body?.rejectionReason ?? req.body?.reason ?? null;
      const result = await db.withSystemDb(tx =>
        verifyManualPayment(tx, {
          submissionId,
          decision,
          rejectionReason: rejectionReason ? String(rejectionReason) : null,
          actor: { userId: auth.userId, username: auth.username },
        })
      );
      return res.json(result);
    } catch (err) {
      return handleErr(res, err);
    }
  });

  // D. Plan Administration & Canonical Entitlement Catalogue
  router.get('/platform/entitlements', async (_req: Request, res: Response) => {
    try {
      const entitlements = await db.withSystemDb(async tx => {
        const r = await tx.query<any>(
          `SELECT key, display_name, category, tier_group, is_universal, dependencies, description
             FROM subscription_entitlements
            ORDER BY tier_group ASC, category ASC, key ASC`
        );
        return r.rows;
      });
      return res.json({ entitlements });
    } catch (err) {
      return handleErr(res, err);
    }
  });

  router.get('/platform/plans', async (req: Request, res: Response) => {
    try {
      const activeFilter =
        req.query?.isActive === 'true' ? true : req.query?.isActive === 'false' ? false : null;
      const publicFilter =
        req.query?.isPublic === 'true' ? true : req.query?.isPublic === 'false' ? false : null;
      const plans = await db.withSystemDb(async tx => {
        await syncEffectivePriceVersions(tx);
        const [all, countMap, allVersions] = await Promise.all([
          listPlans(tx, { activeOnly: false }),
          countActiveSubscribersByPlan(tx),
          listPriceVersions(tx, { itemType: 'plan', limit: 200 }),
        ]);
        const scheduledByKey = new Map<string, typeof allVersions>();
        for (const v of allVersions) {
          if (v.status === 'scheduled') {
            const k = v.itemKey.toLowerCase();
            if (!scheduledByKey.has(k)) scheduledByKey.set(k, []);
            scheduledByKey.get(k)!.push(v);
          }
        }
        return all
          .filter(p => (activeFilter === null ? true : p.isActive === activeFilter))
          .filter(p => (publicFilter === null ? true : p.isPublic === publicFilter))
          .map(p => ({
            ...p,
            activeSubscriberCount: countMap.get(p.id) ?? 0,
            scheduledPriceChanges: scheduledByKey.get(p.slug.toLowerCase()) ?? [],
          }));
      });
      return res.json({
        plans,
        versioningMode: 'live_reference',
        priceVersioningMode: 'versioned',
        minPriceIncreaseNoticeDays: PRICE_INCREASE_MIN_NOTICE_DAYS,
      });
    } catch (err) {
      return handleErr(res, err);
    }
  });

  router.get('/platform/plans/:planId', async (req: Request, res: Response) => {
    try {
      const planId = parsePositiveIntParam(req.params.planId, 'planId');
      const data = await db.withSystemDb(async tx => {
        await syncEffectivePriceVersions(tx);
        const plan = await getPlanById(tx, planId);
        if (!plan) throw new AccountingError(404, 'Plan not found', 'PLAN_NOT_FOUND');
        const [activeSubscriberCount, auditRes, priceVersions, grandfathering] = await Promise.all([
          countActiveSubscribersForPlan(tx, planId),
          tx.query<any>(
            `SELECT id, actor_user_id, actor_username, event_type, previous_state, new_state, reason, created_at
               FROM subscription_audit_events
              WHERE entity_type = 'subscription_plans' AND entity_id = $1
              ORDER BY id DESC
              LIMIT 50`,
            [planId]
          ),
          listPriceVersions(tx, { itemType: 'plan', itemKey: plan.slug, limit: 100 }),
          listTenantGrandfathering(tx, { itemKey: plan.slug, activeOnly: false }),
        ]);
        return {
          plan,
          activeSubscriberCount,
          versioningMode: 'live_reference',
          priceVersioningMode: 'versioned',
          minPriceIncreaseNoticeDays: PRICE_INCREASE_MIN_NOTICE_DAYS,
          priceVersions,
          grandfathering,
          auditEvents: auditRes.rows,
        };
      });
      return res.json(data);
    } catch (err) {
      return handleErr(res, err);
    }
  });

  router.post('/platform/plans', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const created = await db.withSystemDb(tx =>
        createSubscriptionPlan(tx, {
          slug: req.body?.slug,
          name: req.body?.name,
          displayName: req.body?.displayName,
          description: req.body?.description ?? null,
          currency: req.body?.currency,
          monthlyPrice: req.body?.monthlyPrice,
          annualPrice: req.body?.annualPrice,
          annualPriceOverride: req.body?.annualPriceOverride === true,
          overrideReason: req.body?.overrideReason,
          isQuoteOnly: req.body?.isQuoteOnly === true,
          isPublic: req.body?.isPublic,
          isActive: req.body?.isActive,
          sortOrder: req.body?.sortOrder !== undefined ? Number(req.body.sortOrder) : 0,
          allowances: req.body?.allowances,
          features: req.body?.features,
          actor: { userId: auth.userId, username: auth.username },
        })
      );
      return res.status(201).json({ plan: created });
    } catch (err) {
      return handleErr(res, err);
    }
  });

  router.patch('/platform/plans/:planId', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const planId = parsePositiveIntParam(req.params.planId, 'planId');
      const result = await db.withSystemDb(tx =>
        updateSubscriptionPlan(tx, {
          planId,
          displayName: req.body?.displayName,
          description: req.body?.description,
          currency: req.body?.currency,
          monthlyPrice: req.body?.monthlyPrice,
          annualPrice: req.body?.annualPrice,
          annualPriceOverride: req.body?.annualPriceOverride === true,
          overrideReason: req.body?.overrideReason,
          isQuoteOnly: req.body?.isQuoteOnly,
          isPublic: req.body?.isPublic,
          sortOrder: req.body?.sortOrder !== undefined ? Number(req.body.sortOrder) : undefined,
          allowances: req.body?.allowances,
          features: req.body?.features,
          applyToExistingSubscribers: req.body?.applyToExistingSubscribers === true,
          reason: req.body?.reason,
          effectiveFrom: req.body?.effectiveFrom ?? null,
          notifyTenants: req.body?.notifyTenants === true,
          defaultGrandfatherRule: req.body?.defaultGrandfatherRule as PriceGrandfatherRule | undefined,
          actor: { userId: auth.userId, username: auth.username },
        })
      );
      return res.json(result);
    } catch (err) {
      return handleErr(res, err);
    }
  });

  // ─── Versioned Pricing & Grandfathering Routes ─────────────────────────────
  router.get(
    '/subscriptions/price-grandfathering',
    requireAuth,
    rejectCrossCompanyParams,
    requireBillingAuthority(),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const records = await db.withCompanyDb(auth.companyId, tx =>
          listTenantGrandfathering(tx, {
            companyId: auth.companyId,
            activeOnly: true,
            includeVersionMetadata: false,
          })
        );
        return res.json({ grandfathering: records });
      } catch (err) {
        return handleErr(res, err);
      }
    }
  );

  router.get('/platform/price-versions', async (req: Request, res: Response) => {
    try {
      const itemType = req.query?.itemType ? (String(req.query.itemType) as PriceItemType) : undefined;
      const itemKey = req.query?.itemKey ? String(req.query.itemKey) : undefined;
      const billingCycle = req.query?.billingCycle
        ? (String(req.query.billingCycle) as PriceBillingCycle)
        : undefined;
      const versions = await db.withSystemDb(async tx => {
        await syncEffectivePriceVersions(tx);
        return listPriceVersions(tx, { itemType, itemKey, billingCycle, limit: 200 });
      });
      return res.json({
        versions,
        minPriceIncreaseNoticeDays: PRICE_INCREASE_MIN_NOTICE_DAYS,
      });
    } catch (err) {
      return handleErr(res, err);
    }
  });

  router.post('/platform/price-versions', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const itemType = String(req.body?.itemType || 'plan') as PriceItemType;
      if (!['plan', 'addon', 'seat'].includes(itemType)) {
        throw new AccountingError(400, 'itemType must be plan, addon, or seat.', 'INVALID_ITEM_TYPE');
      }
      const billingCycle = String(req.body?.billingCycle || 'monthly') as PriceBillingCycle;
      if (!['monthly', 'annual', 'one_time'].includes(billingCycle)) {
        throw new AccountingError(400, 'billingCycle must be monthly, annual, or one_time.', 'INVALID_BILLING_CYCLE');
      }
      const result = await db.withSystemDb(async tx => {
        await syncEffectivePriceVersions(tx);
        let planId: number | null = null;
        let planDisplayName: string | undefined;
        const itemKey = String(req.body?.itemKey || '').trim().toLowerCase();
        if (itemType === 'plan') {
          const plan = await getPlanBySlug(tx, itemKey);
          if (!plan) throw new AccountingError(404, 'Plan not found.', 'PLAN_NOT_FOUND');
          planId = plan.id;
          planDisplayName = plan.displayName;
        }
        const rec = await recordPriceVersion(tx, {
          itemType,
          itemKey,
          planId,
          planDisplayName,
          billingCycle,
          unitPrice: req.body?.unitPrice,
          currency: String(req.body?.currency || 'MWK'),
          effectiveFrom: req.body?.effectiveFrom ?? null,
          notifyTenants: req.body?.notifyTenants === true,
          defaultGrandfatherRule: req.body?.defaultGrandfatherRule as PriceGrandfatherRule | undefined,
          reason: req.body?.reason ?? null,
          actor: { userId: auth.userId, username: auth.username },
        });
        if (rec.appliedImmediately) {
          await syncEffectivePriceVersions(tx);
        }
        return rec;
      });
      return res.status(201).json(result);
    } catch (err) {
      return handleErr(res, err);
    }
  });

  router.post('/platform/price-versions/:versionId/cancel', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const versionId = parsePositiveIntParam(req.params.versionId, 'versionId');
      const version = await db.withSystemDb(tx =>
        cancelScheduledPriceVersion(tx, {
          versionId,
          reason: String(req.body?.reason || ''),
          actor: { userId: auth.userId, username: auth.username },
        })
      );
      return res.json({ version });
    } catch (err) {
      return handleErr(res, err);
    }
  });

  router.get('/platform/price-resolve', async (req: Request, res: Response) => {
    try {
      const companyId = req.query?.companyId ? Number(req.query.companyId) : null;
      const itemType = String(req.query?.itemType || 'plan') as PriceItemType;
      const itemKey = String(req.query?.itemKey || '');
      const billingCycle = String(req.query?.billingCycle || 'monthly') as PriceBillingCycle;
      const asOf = req.query?.asOf ? new Date(String(req.query.asOf)) : new Date();
      if (Number.isNaN(asOf.getTime())) {
        throw new AccountingError(400, 'Invalid asOf date.', 'INVALID_AS_OF_DATE');
      }
      const isRenewal = req.query?.isRenewal === 'true';
      const resolved = await db.withSystemDb(async tx => {
        await syncEffectivePriceVersions(tx, asOf);
        return resolveEffectivePrice(tx, { companyId, itemType, itemKey, billingCycle, asOf, isRenewal });
      });
      return res.json({ resolved });
    } catch (err) {
      return handleErr(res, err);
    }
  });

  router.get('/platform/price-grandfathering', async (req: Request, res: Response) => {
    try {
      const companyId = req.query?.companyId ? Number(req.query.companyId) : undefined;
      const itemKey = req.query?.itemKey ? String(req.query.itemKey) : undefined;
      const activeOnly = req.query?.activeOnly !== 'false';
      const records = await db.withSystemDb(tx =>
        listTenantGrandfathering(tx, { companyId, itemKey, activeOnly })
      );
      return res.json({ grandfathering: records });
    } catch (err) {
      return handleErr(res, err);
    }
  });

  router.post('/platform/price-grandfathering', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const companyId = parsePositiveIntParam(String(req.body?.companyId || ''), 'companyId');
      const lockedPriceVersionId = parsePositiveIntParam(
        String(req.body?.lockedPriceVersionId || ''),
        'lockedPriceVersionId'
      );
      const record = await db.withSystemDb(tx =>
        upsertTenantGrandfathering(tx, {
          companyId,
          itemType: (String(req.body?.itemType || 'plan') as PriceItemType),
          itemKey: String(req.body?.itemKey || ''),
          billingCycle: (String(req.body?.billingCycle || 'monthly') as PriceBillingCycle),
          lockedPriceVersionId,
          grandfatherUntil:
            req.body?.grandfatherUntil === '' || req.body?.grandfatherUntil === undefined
              ? null
              : req.body.grandfatherUntil,
          reason: String(req.body?.reason || ''),
          actor: { userId: auth.userId, username: auth.username },
        })
      );
      return res.status(201).json({ grandfathering: record });
    } catch (err) {
      return handleErr(res, err);
    }
  });

  router.post('/platform/price-grandfathering/:grandfatheringId/revoke', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const grandfatheringId = parsePositiveIntParam(req.params.grandfatheringId, 'grandfatheringId');
      const record = await db.withSystemDb(tx =>
        revokeTenantGrandfathering(tx, {
          grandfatheringId,
          reason: String(req.body?.reason || ''),
          actor: { userId: auth.userId, username: auth.username },
        })
      );
      return res.json({ grandfathering: record });
    } catch (err) {
      return handleErr(res, err);
    }
  });

  router.post('/platform/plans/:planId/activate', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const planId = parsePositiveIntParam(req.params.planId, 'planId');
      const reason = String(req.body?.reason || '');
      const result = await db.withSystemDb(tx =>
        setSubscriptionPlanActive(tx, {
          planId,
          isActive: true,
          reason,
          actor: { userId: auth.userId, username: auth.username },
        })
      );
      return res.json(result);
    } catch (err) {
      return handleErr(res, err);
    }
  });

  router.post('/platform/plans/:planId/deactivate', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const planId = parsePositiveIntParam(req.params.planId, 'planId');
      const reason = String(req.body?.reason || '');
      const result = await db.withSystemDb(tx =>
        setSubscriptionPlanActive(tx, {
          planId,
          isActive: false,
          reason,
          actor: { userId: auth.userId, username: auth.username },
        })
      );
      return res.json(result);
    } catch (err) {
      return handleErr(res, err);
    }
  });

  // E. Platform Seller Profile (invoicing identity & payment instructions)
  router.get('/platform/seller-profile', async (_req: Request, res: Response) => {
    try {
      const summary = await db.withSystemDb(tx => getPlatformSellerProfileSummary(tx));
      return res.json(summary);
    } catch (err) {
      return handleErr(res, err);
    }
  });

  router.put('/platform/seller-profile', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const body = validateSellerProfileRequestBody(req.body);
      const reason = validateSellerProfileReason((req.body as Record<string, unknown>)?.reason);
      const result = await db.withSystemDb(async tx => {
        const updated = await upsertPlatformSellerProfile(
          tx,
          {
            legalName: body.legalName,
            address: body.address,
            phone: body.phone,
            email: body.email,
            website: body.website,
            tpin: body.tpin,
            paymentInstructions: body.paymentInstructions,
          },
          { userId: auth.userId, username: auth.username }
        );
        await writeSubscriptionAuditEvent(tx, {
          companyId: null,
          actorUserId: auth.userId,
          actorUsername: auth.username,
          actorScope: 'platform_admin',
          eventType: 'SELLER_PROFILE_UPDATED',
          entityType: 'platform_seller_profiles',
          entityId: 1,
          previousState: updated.previous,
          newState: {
            ...updated.profile,
            isComplete: updated.completeness.isComplete,
            missingFields: updated.completeness.missingFields,
            invalidFields: updated.completeness.invalidFields ?? [],
          },
          reason,
        });
        const summary = await getPlatformSellerProfileSummary(tx);
        return summary;
      });
      return res.json(result);
    } catch (err) {
      return handleErr(res, err);
    }
  });

  // F. Platform Super Administrators & Audit Log
  router.get('/platform/admins', async (_req: Request, res: Response) => {
    try {
      const admins = await db.withSystemDb(async tx => {
        const r = await tx.query<any>(
          `SELECT pa.*, u.username, u.display_name, u.is_active AS user_is_active
             FROM platform_admins pa
             JOIN users u ON u.id = pa.user_id
            ORDER BY pa.granted_at ASC`
        );
        return r.rows;
      });
      return res.json({ admins });
    } catch (err) {
      return handleErr(res, err);
    }
  });

  router.post('/platform/admins', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const targetUserId = Number(req.body?.userId);
      if (!Number.isInteger(targetUserId) || targetUserId <= 0) {
        return res.status(400).json({ error: 'Valid userId is required' });
      }
      const admin = await db.withSystemDb(tx =>
        grantPlatformAdmin(tx, { userId: auth.userId, username: auth.username }, targetUserId, req.body?.notes)
      );
      return res.status(201).json({ admin });
    } catch (err) {
      return handleErr(res, err);
    }
  });

  router.delete('/platform/admins/:userId', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const targetUserId = parsePositiveIntParam(req.params.userId, 'userId');
      const reason = String(req.body?.reason || req.query?.reason || '').trim();
      const admin = await db.withSystemDb(tx =>
        revokePlatformAdmin(tx, { userId: auth.userId, username: auth.username }, targetUserId, reason)
      );
      return res.json({ admin });
    } catch (err) {
      return handleErr(res, err);
    }
  });

  router.get('/platform/audit', async (req: Request, res: Response) => {
    try {
      const { page, limit, offset } = parsePagination(req.query, 100, 200);
      const companyIdFilter = req.query?.companyId ? parsePositiveIntParam(String(req.query.companyId), 'companyId') : null;
      const eventType = req.query?.eventType ? String(req.query.eventType).trim() : null;
      const entityType = req.query?.entityType ? String(req.query.entityType).trim() : null;
      const actorUserId = req.query?.actorUserId ? parsePositiveIntParam(String(req.query.actorUserId), 'actorUserId') : null;

      const params: unknown[] = [];
      const conds: string[] = [];
      if (companyIdFilter) {
        params.push(companyIdFilter);
        conds.push(`company_id = $${params.length}`);
      }
      if (eventType) {
        params.push(eventType);
        conds.push(`event_type = $${params.length}`);
      }
      if (entityType) {
        params.push(entityType);
        conds.push(`entity_type = $${params.length}`);
      }
      if (actorUserId) {
        params.push(actorUserId);
        conds.push(`actor_user_id = $${params.length}`);
      }
      const whereSql = conds.length > 0 ? `WHERE ${conds.join(' AND ')}` : '';

      const data = await db.withSystemDb(async tx => {
        const countRes = await tx.query<{ cnt: string }>(
          `SELECT COUNT(*)::text AS cnt FROM subscription_audit_events ${whereSql}`,
          params
        );
        const r = await tx.query<any>(
          `SELECT * FROM subscription_audit_events ${whereSql}
            ORDER BY id DESC
            LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
          [...params, limit, offset]
        );
        return { events: r.rows, pagination: { page, limit, offset, total: Number(countRes.rows[0]?.cnt ?? 0) } };
      });
      return res.json(data);
    } catch (err) {
      return handleErr(res, err);
    }
  });

  // ─── Platform Operational Notifications (Phase 7B.3) ───────────────────────
  router.get('/platform/notifications/provider-status', async (_req: Request, res: Response) => {
    try {
      const provider = getSmtpProviderStatus();
      const summary = await db.withSystemDb(tx => getPlatformNotificationSummary(tx));
      return res.json({ provider, summary });
    } catch (err) {
      return handleErr(res, err);
    }
  });

  router.get('/platform/notifications', async (req: Request, res: Response) => {
    try {
      const { page, limit, offset } = parsePagination(req.query, 25, 100);
      const allowedStatuses = new Set([
        'pending',
        'processing',
        'sent',
        'failed_retryable',
        'failed_permanent',
        'skipped_unconfigured',
        'suppressed',
      ]);
      const allowedCategories = new Set(['lifecycle', 'payment', 'invoice']);
      const rawStatus = req.query?.status ? String(req.query.status).trim() : '';
      const rawCategory = req.query?.category ? String(req.query.category).trim() : '';
      const status = rawStatus && allowedStatuses.has(rawStatus) ? rawStatus : null;
      const category = rawCategory && allowedCategories.has(rawCategory) ? rawCategory : null;
      const eventType = req.query?.eventType ? String(req.query.eventType).trim().slice(0, 64) : null;
      const companyIdFilter = req.query?.companyId
        ? parsePositiveIntParam(String(req.query.companyId), 'companyId')
        : null;
      const permanentOnly =
        String(req.query?.permanentOnly || '').trim() === '1' ||
        String(req.query?.permanentOnly || '').trim().toLowerCase() === 'true';

      const data = await db.withSystemDb(async tx => {
        const [{ notifications, total }, summary] = await Promise.all([
          listPlatformNotifications(tx, {
            page,
            limit,
            offset,
            status,
            category,
            eventType,
            companyId: companyIdFilter,
            permanentOnly,
          }),
          getPlatformNotificationSummary(tx),
        ]);
        return {
          notifications,
          summary,
          provider: getSmtpProviderStatus(),
          pagination: { page, limit, offset, total },
        };
      });
      return res.json(data);
    } catch (err) {
      return handleErr(res, err);
    }
  });

  router.get('/platform/notifications/:notificationId', async (req: Request, res: Response) => {
    try {
      const notificationId = parsePositiveIntParam(req.params.notificationId, 'notificationId');
      const notification = await db.withSystemDb(tx =>
        getPlatformNotificationDetail(tx, notificationId)
      );
      return res.json({ notification });
    } catch (err) {
      return handleErr(res, err);
    }
  });

  router.post('/platform/notifications/:notificationId/retry', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const notificationId = parsePositiveIntParam(req.params.notificationId, 'notificationId');
      const reason = typeof req.body?.reason === 'string' ? req.body.reason : null;
      const notification = await db.withSystemDb(tx =>
        retryPlatformNotification(tx, {
          notificationId,
          actor: { userId: auth.userId, username: auth.username },
          reason,
        })
      );
      return res.json({ notification });
    } catch (err) {
      return handleErr(res, err);
    }
  });

  router.post('/platform/notifications/process', async (_req: Request, res: Response) => {
    try {
      const result = await claimAndProcessNotificationBatch(db, {
        workerId: `platform-manual-${Date.now()}`,
        batchSize: 25,
      });
      const summary = await db.withSystemDb(tx => getPlatformNotificationSummary(tx));
      return res.json({ result, summary, provider: getSmtpProviderStatus() });
    } catch (err) {
      return handleErr(res, err);
    }
  });

  router.post('/platform/notifications/test-email', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const result = await sendPlatformTestEmail({
        to: req.body?.to,
        requestedBy: auth.username || `user:${auth.userId}`,
      });
      await db.withSystemDb(tx =>
        writeSubscriptionAuditEvent(tx, {
          companyId: null,
          actorUserId: auth.userId,
          actorUsername: auth.username,
          actorScope: 'platform_admin',
          eventType: result.ok ? 'SMTP_TEST_EMAIL_SENT' : 'SMTP_TEST_EMAIL_FAILED',
          entityType: 'smtp_readiness',
          entityId: null,
          newState: {
            status: result.status,
            to: result.to,
            providerConfigured: result.provider.configured,
            error: result.error,
          },
        })
      );
      return res.json(result);
    } catch (err) {
      return handleErr(res, err);
    }
  });

  // ─── Platform Scheduled Renewals & Review Flags (Diamond / Custom / Unpriced) ─
  router.get('/platform/renewal-flags', async (req: Request, res: Response) => {
    try {
      const rawStatus = req.query?.status ? String(req.query.status).trim() : '';
      const companyId = req.query?.companyId
        ? parsePositiveIntParam(String(req.query.companyId), 'companyId')
        : null;
      const flags = await db.withSystemDb(tx =>
        listRenewalFlags(tx, {
          status: rawStatus || null,
          companyId,
        })
      );
      return res.json({ flags });
    } catch (err) {
      return handleErr(res, err);
    }
  });

  router.post('/platform/renewal-flags/:flagId/resolve', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const flagId = parsePositiveIntParam(req.params.flagId, 'flagId');
      const rawStatus = String(req.body?.status || 'resolved').trim().toLowerCase();
      if (rawStatus !== 'resolved' && rawStatus !== 'dismissed') {
        throw new AccountingError(400, "status must be 'resolved' or 'dismissed'.", 'INVALID_STATUS');
      }
      const resolutionNotes = String(req.body?.resolutionNotes || '');
      const flag = await db.withSystemDb(tx =>
        resolveRenewalFlag(tx, {
          flagId,
          status: rawStatus,
          resolutionNotes,
          actor: { userId: auth.userId, username: auth.username },
        })
      );
      return res.json({ flag });
    } catch (err) {
      return handleErr(res, err);
    }
  });

  router.post('/platform/renewals/run', async (req: Request, res: Response) => {
    try {
      const companyId = req.body?.companyId
        ? parsePositiveIntParam(String(req.body.companyId), 'companyId')
        : null;
      const rawLead = req.body?.leadDays;
      const leadDays =
        rawLead !== undefined && rawLead !== null && rawLead !== ''
          ? Math.max(1, Math.min(60, Math.floor(Number(rawLead))))
          : undefined;
      const result = await runScheduledRenewalInvoicingAll(db, {
        companyId,
        ...(Number.isFinite(leadDays) ? { leadDays } : {}),
      });
      return res.json(result);
    } catch (err) {
      return handleErr(res, err);
    }
  });

  // ── Platform Admin: Numbered Receipts, Reversals, Refunds, Over/Underpayments & Credits ──
  router.get('/platform/receipts/:receiptId/pdf', async (req: Request, res: Response) => {
    try {
      const receiptId = parsePositiveIntParam(req.params.receiptId, 'receiptId');
      const row = await db.withSystemDb(tx => getReceiptPdfRow(tx, { receiptId }));
      if (!row) {
        throw new AccountingError(404, 'Payment receipt not found.', 'RECEIPT_NOT_FOUND');
      }
      const { buffer, fileName } = await renderSubscriptionReceiptPdfBuffer(row);
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'no-store');
      return res.send(buffer);
    } catch (err) {
      return handleErr(res, err);
    }
  });

  router.get('/platform/payments/:submissionId/receipt/pdf', async (req: Request, res: Response) => {
    try {
      const submissionId = parsePositiveIntParam(req.params.submissionId, 'submissionId');
      const row = await db.withSystemDb(tx =>
        getReceiptPdfRow(tx, { paymentSubmissionId: submissionId })
      );
      if (!row) {
        throw new AccountingError(404, 'Payment receipt not found for this submission.', 'RECEIPT_NOT_FOUND');
      }
      const { buffer, fileName } = await renderSubscriptionReceiptPdfBuffer(row);
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'no-store');
      return res.send(buffer);
    } catch (err) {
      return handleErr(res, err);
    }
  });

  router.get('/platform/reversals', async (req: Request, res: Response) => {
    try {
      const companyId = req.query?.companyId ? parsePositiveIntParam(String(req.query.companyId), 'companyId') : null;
      const status = req.query?.status ? String(req.query.status).trim() : null;
      const reversals = await db.withSystemDb(tx => listReversals(tx, { companyId, status }));
      return res.json({ reversals });
    } catch (err) {
      return handleErr(res, err);
    }
  });

  router.post('/platform/payments/:submissionId/reversals', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const paymentSubmissionId = parsePositiveIntParam(req.params.submissionId, 'submissionId');
      const result = await db.withSystemDb(tx =>
        requestPaymentReversal(tx, {
          paymentSubmissionId,
          reasonCode: req.body?.reasonCode,
          reason: String(req.body?.reason || ''),
          idempotencyKey: readIdempotencyKey(req),
          actor: { userId: auth.userId, username: auth.username },
        })
      );
      return res.status(result.idempotentReplay ? 200 : 201).json(result);
    } catch (err) {
      return handleErr(res, err);
    }
  });

  router.post('/platform/reversals/:reversalId/decide', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const reversalId = parsePositiveIntParam(req.params.reversalId, 'reversalId');
      const decision = String(req.body?.decision || '').trim().toLowerCase();
      if (decision !== 'approve' && decision !== 'reject') {
        return res.status(400).json({ error: "decision must be 'approve' or 'reject'." });
      }
      const result = await db.withSystemDb(tx =>
        decidePaymentReversal(tx, {
          reversalId,
          decision,
          decisionNotes: req.body?.decisionNotes ?? req.body?.reason ?? null,
          actor: { userId: auth.userId, username: auth.username },
        })
      );
      return res.json(result);
    } catch (err) {
      return handleErr(res, err);
    }
  });

  router.get('/platform/refunds', async (req: Request, res: Response) => {
    try {
      const companyId = req.query?.companyId ? parsePositiveIntParam(String(req.query.companyId), 'companyId') : null;
      const status = req.query?.status ? String(req.query.status).trim() : null;
      const refunds = await db.withSystemDb(tx => listRefunds(tx, { companyId, status }));
      return res.json({ refunds });
    } catch (err) {
      return handleErr(res, err);
    }
  });

  router.post('/platform/refunds', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const refundSource = String(req.body?.refundSource || 'payment').trim() as 'payment' | 'tenant_credit';
      const result = await db.withSystemDb(tx =>
        requestPaymentRefund(tx, {
          refundSource,
          companyId: req.body?.companyId ? Number(req.body.companyId) : undefined,
          paymentSubmissionId: req.body?.paymentSubmissionId ? Number(req.body.paymentSubmissionId) : null,
          amount: req.body?.amount,
          reason: String(req.body?.reason || ''),
          idempotencyKey: readIdempotencyKey(req),
          actor: { userId: auth.userId, username: auth.username },
        })
      );
      return res.status(result.idempotentReplay ? 200 : 201).json(result);
    } catch (err) {
      return handleErr(res, err);
    }
  });

  router.post('/platform/refunds/:refundId/decide', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const refundId = parsePositiveIntParam(req.params.refundId, 'refundId');
      const decision = String(req.body?.decision || '').trim().toLowerCase();
      if (decision !== 'approve' && decision !== 'reject') {
        return res.status(400).json({ error: "decision must be 'approve' or 'reject'." });
      }
      const result = await db.withSystemDb(tx =>
        decidePaymentRefund(tx, {
          refundId,
          decision,
          decisionNotes: req.body?.decisionNotes ?? req.body?.reason ?? null,
          actor: { userId: auth.userId, username: auth.username },
        })
      );
      return res.json(result);
    } catch (err) {
      return handleErr(res, err);
    }
  });

  router.post('/platform/refunds/:refundId/payout', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const refundId = parsePositiveIntParam(req.params.refundId, 'refundId');
      const result = await db.withSystemDb(tx =>
        recordManualRefundPayout(tx, {
          refundId,
          payoutMethod: req.body?.payoutMethod,
          payoutReference: String(req.body?.payoutReference || ''),
          payoutNotes: req.body?.payoutNotes ?? null,
          actor: { userId: auth.userId, username: auth.username },
        })
      );
      return res.json(result);
    } catch (err) {
      return handleErr(res, err);
    }
  });

  router.get('/platform/companies/:companyId/credits', async (req: Request, res: Response) => {
    try {
      const companyId = parsePositiveIntParam(req.params.companyId, 'companyId');
      const data = await db.withSystemDb(tx => listTenantCredits(tx, companyId));
      return res.json(data);
    } catch (err) {
      return handleErr(res, err);
    }
  });

  router.post('/platform/invoices/:invoiceId/overpayment', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const invoiceId = parsePositiveIntParam(req.params.invoiceId, 'invoiceId');
      const result = await db.withSystemDb(async tx => {
        const inv = await tx.query<{ company_id: number }>(
          `SELECT company_id FROM subscription_invoices WHERE id = $1 LIMIT 1`,
          [invoiceId]
        );
        if (inv.rows.length === 0) {
          throw new AccountingError(404, 'Subscription invoice not found.', 'INVOICE_NOT_FOUND');
        }
        return recordOverpaymentWithCredit(tx, {
          companyId: Number(inv.rows[0].company_id),
          invoiceId,
          amountReceived: req.body?.amountReceived,
          paymentMethod: String(req.body?.paymentMethod || 'bank_transfer'),
          paymentReference: String(req.body?.paymentReference || ''),
          notes: req.body?.notes ?? null,
          idempotencyKey: readIdempotencyKey(req),
          actor: { userId: auth.userId, username: auth.username },
        });
      });
      return res.status(result.idempotentReplay ? 200 : 201).json(result);
    } catch (err) {
      return handleErr(res, err);
    }
  });

  router.post('/platform/invoices/:invoiceId/underpayment', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const invoiceId = parsePositiveIntParam(req.params.invoiceId, 'invoiceId');
      const result = await db.withSystemDb(async tx => {
        const inv = await tx.query<{ company_id: number }>(
          `SELECT company_id FROM subscription_invoices WHERE id = $1 LIMIT 1`,
          [invoiceId]
        );
        if (inv.rows.length === 0) {
          throw new AccountingError(404, 'Subscription invoice not found.', 'INVOICE_NOT_FOUND');
        }
        return recordUnderpaymentReceipt(tx, {
          companyId: Number(inv.rows[0].company_id),
          invoiceId,
          amountReceived: req.body?.amountReceived,
          paymentMethod: String(req.body?.paymentMethod || 'bank_transfer'),
          paymentReference: String(req.body?.paymentReference || ''),
          notes: req.body?.notes ?? null,
          idempotencyKey: readIdempotencyKey(req),
          actor: { userId: auth.userId, username: auth.username },
        });
      });
      return res.status(result.idempotentReplay ? 200 : 201).json(result);
    } catch (err) {
      return handleErr(res, err);
    }
  });

  router.post('/platform/invoices/:invoiceId/apply-credit', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const invoiceId = parsePositiveIntParam(req.params.invoiceId, 'invoiceId');
      const result = await db.withSystemDb(async tx => {
        const inv = await tx.query<{ company_id: number }>(
          `SELECT company_id FROM subscription_invoices WHERE id = $1 LIMIT 1`,
          [invoiceId]
        );
        if (inv.rows.length === 0) {
          throw new AccountingError(404, 'Subscription invoice not found.', 'INVOICE_NOT_FOUND');
        }
        return applyTenantCreditToInvoice(tx, {
          companyId: Number(inv.rows[0].company_id),
          invoiceId,
          amount: req.body?.amount,
          notes: req.body?.notes ?? null,
          idempotencyKey: readIdempotencyKey(req),
          actor: { userId: auth.userId, username: auth.username },
        });
      });
      return res.status(result.idempotentReplay ? 200 : 201).json(result);
    } catch (err) {
      return handleErr(res, err);
    }
  });

  // ─── Platform Custom Quotes Workflow (/api/platform/quote*) ────────────────
  router.get('/platform/quote-requests', async (req: Request, res: Response) => {
    try {
      const status = typeof req.query?.status === 'string' && req.query.status.trim() ? req.query.status.trim() : null;
      const companyId = req.query?.companyId ? Number(req.query.companyId) : null;
      const requests = await db.withSystemDb(tx =>
        listPlatformQuoteRequests(tx, {
          status,
          companyId: companyId && Number.isInteger(companyId) && companyId > 0 ? companyId : null,
        })
      );
      return res.json({ requests });
    } catch (err) {
      return handleErr(res, err);
    }
  });

  router.get('/platform/quotes', async (req: Request, res: Response) => {
    try {
      const status = typeof req.query?.status === 'string' && req.query.status.trim() ? req.query.status.trim() : null;
      const companyId = req.query?.companyId ? Number(req.query.companyId) : null;
      const latestOnly = req.query?.latestOnly === 'true' || req.query?.latestOnly === '1';
      const quotes = await db.withSystemDb(tx =>
        listPlatformQuotes(tx, {
          status,
          companyId: companyId && Number.isInteger(companyId) && companyId > 0 ? companyId : null,
          latestOnly,
        })
      );
      return res.json({ quotes, approvalPolicy: evaluateQuoteApprovalPolicy() });
    } catch (err) {
      return handleErr(res, err);
    }
  });

  router.post('/platform/quotes/sweep-expiry', async (_req: Request, res: Response) => {
    try {
      const summary = await db.withSystemDb(tx => expireDueQuotesAndNotify(tx));
      return res.json({ summary });
    } catch (err) {
      return handleErr(res, err);
    }
  });

  router.get('/platform/quotes/:quoteId', async (req: Request, res: Response) => {
    try {
      const quoteId = parsePositiveIntParam(req.params.quoteId, 'quoteId');
      const detail = await db.withSystemDb(tx => getPlatformQuoteDetail(tx, quoteId));
      return res.json(detail);
    } catch (err) {
      return handleErr(res, err);
    }
  });

  router.post('/platform/quotes', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const companyId = Number(req.body?.companyId);
      if (!Number.isInteger(companyId) || companyId <= 0) {
        throw new AccountingError(400, 'A valid companyId is required.', 'INVALID_COMPANY_ID');
      }
      const quote = await db.withSystemDb(tx =>
        createPlatformQuoteDraft(tx, {
          companyId,
          requestId: req.body?.requestId ? Number(req.body.requestId) : null,
          renewalOfQuoteId: req.body?.renewalOfQuoteId ? Number(req.body.renewalOfQuoteId) : null,
          planId: req.body?.planId ? Number(req.body.planId) : null,
          planSlug: req.body?.planSlug ?? null,
          billingCycle: req.body?.billingCycle ?? 'custom',
          periodMonths: Number(req.body?.periodMonths ?? 12),
          periodStart: req.body?.periodStart ?? null,
          periodEnd: req.body?.periodEnd ?? null,
          includedSeats: req.body?.includedSeats,
          extraSeats: req.body?.extraSeats,
          addons: Array.isArray(req.body?.addons) ? req.body.addons : [],
          discountAmount: req.body?.discountAmount ?? null,
          validUntil: String(req.body?.validUntil ?? ''),
          termsAndConditions: String(req.body?.termsAndConditions ?? ''),
          internalNotes: req.body?.internalNotes ?? null,
          lineItems: Array.isArray(req.body?.lineItems) ? req.body.lineItems : [],
          actor: { userId: auth.userId, username: auth.username, scope: 'platform_admin' },
        })
      );
      return res.status(201).json({ quote });
    } catch (err) {
      return handleErr(res, err);
    }
  });

  router.put('/platform/quotes/:quoteId', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const quoteId = parsePositiveIntParam(req.params.quoteId, 'quoteId');
      const quote = await db.withSystemDb(tx =>
        updatePlatformQuoteDraft(tx, {
          quoteId,
          planId: req.body?.planId !== undefined ? (req.body.planId ? Number(req.body.planId) : null) : undefined,
          planSlug: req.body?.planSlug,
          billingCycle: req.body?.billingCycle,
          periodMonths: req.body?.periodMonths !== undefined ? Number(req.body.periodMonths) : undefined,
          periodStart: req.body?.periodStart,
          periodEnd: req.body?.periodEnd,
          includedSeats: req.body?.includedSeats,
          extraSeats: req.body?.extraSeats,
          addons: req.body?.addons,
          discountAmount: req.body?.discountAmount,
          validUntil: req.body?.validUntil,
          termsAndConditions: req.body?.termsAndConditions,
          internalNotes: req.body?.internalNotes,
          lineItems: Array.isArray(req.body?.lineItems) ? req.body.lineItems : undefined,
          actor: { userId: auth.userId, username: auth.username, scope: 'platform_admin' },
        })
      );
      return res.json({ quote });
    } catch (err) {
      return handleErr(res, err);
    }
  });

  router.post('/platform/quotes/:quoteId/revise', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const quoteId = parsePositiveIntParam(req.params.quoteId, 'quoteId');
      const quote = await db.withSystemDb(tx =>
        revisePlatformQuote(tx, {
          quoteId,
          planId: req.body?.planId ? Number(req.body.planId) : undefined,
          planSlug: req.body?.planSlug,
          billingCycle: req.body?.billingCycle,
          periodMonths: req.body?.periodMonths !== undefined ? Number(req.body.periodMonths) : undefined,
          periodStart: req.body?.periodStart,
          periodEnd: req.body?.periodEnd,
          includedSeats: req.body?.includedSeats,
          extraSeats: req.body?.extraSeats,
          addons: req.body?.addons,
          discountAmount: req.body?.discountAmount,
          validUntil: req.body?.validUntil,
          termsAndConditions: req.body?.termsAndConditions,
          internalNotes: req.body?.internalNotes,
          lineItems: Array.isArray(req.body?.lineItems) ? req.body.lineItems : undefined,
          actor: { userId: auth.userId, username: auth.username, scope: 'platform_admin' },
        })
      );
      return res.status(201).json({ quote });
    } catch (err) {
      return handleErr(res, err);
    }
  });

  router.post('/platform/quotes/:quoteId/submit', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const quoteId = parsePositiveIntParam(req.params.quoteId, 'quoteId');
      const quote = await db.withSystemDb(tx =>
        submitQuoteForApproval(tx, {
          quoteId,
          actor: { userId: auth.userId, username: auth.username, scope: 'platform_admin' },
        })
      );
      return res.json({ quote });
    } catch (err) {
      return handleErr(res, err);
    }
  });

  router.post('/platform/quotes/:quoteId/approve', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const quoteId = parsePositiveIntParam(req.params.quoteId, 'quoteId');
      const quote = await db.withSystemDb(tx =>
        approvePlatformQuote(tx, {
          quoteId,
          confirmApproval: req.body?.confirmApproval === true,
          approvalNotes: req.body?.approvalNotes ?? null,
          autoSend: Boolean(req.body?.autoSend),
          actor: { userId: auth.userId, username: auth.username, scope: 'platform_admin' },
        })
      );
      return res.json({ quote });
    } catch (err) {
      return handleErr(res, err);
    }
  });

  router.post('/platform/quotes/:quoteId/reject', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const quoteId = parsePositiveIntParam(req.params.quoteId, 'quoteId');
      const quote = await db.withSystemDb(tx =>
        rejectPlatformQuoteApproval(tx, {
          quoteId,
          rejectionReason: String(req.body?.rejectionReason ?? ''),
          actor: { userId: auth.userId, username: auth.username, scope: 'platform_admin' },
        })
      );
      return res.json({ quote });
    } catch (err) {
      return handleErr(res, err);
    }
  });

  router.post('/platform/quotes/:quoteId/send', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const quoteId = parsePositiveIntParam(req.params.quoteId, 'quoteId');
      const quote = await db.withSystemDb(tx =>
        sendPlatformQuote(tx, {
          quoteId,
          actor: { userId: auth.userId, username: auth.username, scope: 'platform_admin' },
        })
      );
      return res.json({ quote });
    } catch (err) {
      return handleErr(res, err);
    }
  });

  router.post('/platform/quotes/:quoteId/cancel', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const quoteId = parsePositiveIntParam(req.params.quoteId, 'quoteId');
      const quote = await db.withSystemDb(tx =>
        cancelPlatformQuote(tx, {
          quoteId,
          reason: req.body?.reason ?? null,
          actor: { userId: auth.userId, username: auth.username, scope: 'platform_admin' },
        })
      );
      return res.json({ quote });
    } catch (err) {
      return handleErr(res, err);
    }
  });

  router.post('/platform/quotes/:quoteId/renew-draft', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const quoteId = parsePositiveIntParam(req.params.quoteId, 'quoteId');
      const quote = await db.withSystemDb(tx =>
        createCustomTermRenewalQuoteDraft(tx, {
          sourceQuoteId: quoteId,
          validUntil: req.body?.validUntil,
          internalNotes: req.body?.internalNotes ?? null,
          actor: { userId: auth.userId, username: auth.username, scope: 'platform_admin' },
        })
      );
      return res.status(201).json({ quote });
    } catch (err) {
      return handleErr(res, err);
    }
  });

  // ─── Exceptional Closed Accounting Period Controls (Platform Superuser Only) ─
  router.get('/platform/accounting-periods', async (req: Request, res: Response) => {
    try {
      const companyId = req.query?.companyId
        ? parsePositiveIntParam(String(req.query.companyId), 'companyId')
        : null;
      const status = req.query?.status ? String(req.query.status).trim() : null;
      const periods = await db.withSystemDb(tx =>
        listPlatformAccountingPeriods(tx, { companyId, status })
      );
      return res.json({ periods });
    } catch (err) {
      return handleErr(res, err);
    }
  });

  router.get('/platform/accounting-periods/audit', async (req: Request, res: Response) => {
    try {
      const companyId = req.query?.companyId
        ? parsePositiveIntParam(String(req.query.companyId), 'companyId')
        : null;
      const periodId = req.query?.periodId
        ? parsePositiveIntParam(String(req.query.periodId), 'periodId')
        : null;
      const audit = await db.withSystemDb(tx =>
        listPlatformPeriodReopenAudit(tx, { companyId, periodId })
      );
      return res.json({ audit });
    } catch (err) {
      return handleErr(res, err);
    }
  });

  router.post('/platform/accounting-periods/:periodId/reopen', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const periodId = parsePositiveIntParam(req.params.periodId, 'periodId');
      const companyId = req.body?.companyId ? Number(req.body.companyId) : null;
      const result = await db.withSystemDb(tx =>
        reopenPeriodAsPlatformSuperuser(tx, {
          companyId,
          periodId,
          justification: req.body?.justification ?? req.body?.reason,
          confirmReopen: req.body?.confirmReopen === true,
          actor: { userId: auth.userId, username: auth.username, role: auth.role },
        })
      );
      return res.json(result);
    } catch (err) {
      return handleErr(res, err);
    }
  });

  router.post('/platform/accounting-periods/:periodId/reclose', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const periodId = parsePositiveIntParam(req.params.periodId, 'periodId');
      const companyId = req.body?.companyId ? Number(req.body.companyId) : null;
      const result = await db.withSystemDb(tx =>
        reclosePeriodAsPlatformSuperuser(tx, {
          companyId,
          periodId,
          justification: req.body?.justification ?? req.body?.reason,
          confirmReclose: req.body?.confirmReclose === true,
          generateClosingEntry: Boolean(req.body?.generateClosingEntry),
          retainedEarningsAccountId: req.body?.retainedEarningsAccountId
            ? Number(req.body.retainedEarningsAccountId)
            : undefined,
          actor: { userId: auth.userId, username: auth.username, role: auth.role },
        })
      );
      return res.json(result);
    } catch (err) {
      return handleErr(res, err);
    }
  });

  // ─── Platform Add-ons Catalogue Management (/api/platform/addons*) ───────────
  router.get('/platform/addons', async (req: Request, res: Response) => {
    try {
      const includeRetired =
        req.query?.includeRetired === undefined
          ? true
          : String(req.query.includeRetired) !== 'false';
      const addons = await db.withSystemDb(tx =>
        listPlatformAddons(tx, { includeRetired })
      );
      return res.json({ addons });
    } catch (err) {
      return handleErr(res, err);
    }
  });

  router.post('/platform/addons', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const body = req.body ?? {};
      const addon = await db.withSystemDb(tx =>
        createPlatformAddon(
          tx,
          {
            slug: String(body.slug || ''),
            displayName: String(body.displayName || ''),
            description: body.description ?? null,
            addonType: body.addonType as AddonType | undefined,
            billingPeriod: body.billingPeriod as AddonBillingPeriod | undefined,
            currency: typeof body.currency === 'string' ? body.currency : undefined,
            monthlyPrice: body.monthlyPrice,
            annualPrice: body.annualPrice,
            oneTimePrice: body.oneTimePrice,
            compatibleTiers: Array.isArray(body.compatibleTiers) ? body.compatibleTiers : undefined,
            requiredEntitlements: Array.isArray(body.requiredEntitlements)
              ? body.requiredEntitlements
              : undefined,
            grantedEntitlements: Array.isArray(body.grantedEntitlements)
              ? body.grantedEntitlements
              : undefined,
            allowanceDelta:
              body.allowanceDelta && typeof body.allowanceDelta === 'object'
                ? body.allowanceDelta
                : undefined,
            allowMultiple: body.allowMultiple !== undefined ? Boolean(body.allowMultiple) : undefined,
            reason: typeof body.reason === 'string' ? body.reason : null,
          },
          { userId: auth.userId, username: auth.username }
        )
      );
      return res.status(201).json({ addon });
    } catch (err) {
      return handleErr(res, err);
    }
  });

  router.patch('/platform/addons/:addonId', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const addonId = parsePositiveIntParam(req.params.addonId, 'addonId');
      const body = req.body ?? {};
      const result = await db.withSystemDb(tx =>
        updatePlatformAddon(
          tx,
          addonId,
          {
            displayName: body.displayName,
            description: body.description,
            billingPeriod: body.billingPeriod as AddonBillingPeriod | undefined,
            compatibleTiers: Array.isArray(body.compatibleTiers) ? body.compatibleTiers : undefined,
            requiredEntitlements: Array.isArray(body.requiredEntitlements)
              ? body.requiredEntitlements
              : undefined,
            grantedEntitlements: Array.isArray(body.grantedEntitlements)
              ? body.grantedEntitlements
              : undefined,
            allowanceDelta:
              body.allowanceDelta && typeof body.allowanceDelta === 'object'
                ? body.allowanceDelta
                : undefined,
            allowMultiple: body.allowMultiple !== undefined ? Boolean(body.allowMultiple) : undefined,
            monthlyPrice: body.monthlyPrice,
            annualPrice: body.annualPrice,
            oneTimePrice: body.oneTimePrice,
            effectiveFrom: body.effectiveFrom ?? null,
            notifyTenants: body.notifyTenants === true,
            reason: typeof body.reason === 'string' ? body.reason : null,
          },
          { userId: auth.userId, username: auth.username }
        )
      );
      return res.json(result);
    } catch (err) {
      return handleErr(res, err);
    }
  });

  router.post('/platform/addons/:addonId/retire', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const addonId = parsePositiveIntParam(req.params.addonId, 'addonId');
      const addon = await db.withSystemDb(tx =>
        retirePlatformAddon(tx, addonId, {
          reason: String(req.body?.reason || ''),
          actor: { userId: auth.userId, username: auth.username },
        })
      );
      return res.json({ addon });
    } catch (err) {
      return handleErr(res, err);
    }
  });

  router.post('/platform/addons/:addonId/reactivate', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const addonId = parsePositiveIntParam(req.params.addonId, 'addonId');
      const addon = await db.withSystemDb(tx =>
        reactivatePlatformAddon(tx, addonId, {
          reason: typeof req.body?.reason === 'string' ? req.body.reason : null,
          actor: { userId: auth.userId, username: auth.username },
        })
      );
      return res.json({ addon });
    } catch (err) {
      return handleErr(res, err);
    }
  });

  return router;
}
