# PRIME BOOKS — PHASE 5A: GAP RESOLUTION REPORT

**Date:** 2026-12-26  
**Status:** **Completed with Limitations — NOT Production Ready (PG16 concurrency unverified)**  
**Scope:** Backend gap closure and tenant UI/backend lifecycle alignment under existing business rules. No commercial prices configured, no payment gateways added, no add-ons introduced, no historical migrations modified (`0163`–`0175`), and no deployment performed.

---

## 1. Evidence Review & Source Disclosure

The Phase 5A prompt references six Phase 4 report files (including `PHASE4_API_INTEGRATION_REPORT.md`, `PHASE4_PERMISSION_AND_ISOLATION_REVIEW.md`, and `PHASE4_REMAINING_RISKS.md`). **None of those six Phase 4 subscription report files exist in this repository snapshot.** The only Phase 4 documents present are unrelated legacy accounting/transaction migration reports under `docs/reports/`.

Accordingly, all findings below are derived strictly from **direct source-code inspection** of:
- `src/server/services/subscriptionService.ts`
- `src/server/routes/subscriptionRoutes.ts`
- `src/server/services/entitlements.ts`
- `src/services/tenantSubscriptionsApi.ts`
- `src/components/subscription/tenantSubscriptionHelpers.ts`
- `src/components/subscription/TenantSubscriptionOverviewSection.tsx`
- `src/components/subscription/TenantBillingWorkspaceSection.tsx`
- `src/components/subscription/TenantPlansSection.tsx`
- `src/components/subscription/TenantBillingPage.tsx`
- `db/migrations/0176_subscription_invoice_idempotency.{up,down}.sql`
- Historical subscription docs under `docs/subscriptions/`

---

## 2. Pre-Existing Phase 5A Work Verified in Repository

The cloned repository already contained the following Phase 5A changes, all re-verified directly:

| Area | Verification Evidence | Changed / Inspected Files | Result |
| --- | --- | --- | --- |
| Migration `0176` (`uq_sub_invoice_standard_idempotency`) | Applies, rolls back, and re-applies cleanly without modifying `0173` or existing invoice rows | `db/migrations/0176_subscription_invoice_idempotency.{up,down}.sql` | Verified (`phase5a` test #1) |
| Standard invoice idempotency (`new`/`renewal`) | Advisory lock, SHA-256 payload fingerprint, `timingSafeEqual` replay (`200`), mismatch conflict (`409 IDEMPOTENCY_KEY_REUSED`), blank header rejection (`400`), accurate `actorScope` audit logging | `src/server/services/subscriptionService.ts`, `src/server/routes/subscriptionRoutes.ts` | Verified (`phase5a` test #2) |
| `POST /api/subscriptions/upgrade-quote` eligibility | Rejects quote-only Diamond, inactive, zero-price, non-upgrade, and suspended targets using `assertPlanTransitionEligibility` | `src/server/routes/subscriptionRoutes.ts` | Verified (`phase5a` test #3) |
| `GET /api/subscriptions/invoices/:invoiceId` | Tenant-scoped detail with safe projection (`200` own billing authority, `403` non-billing, `404` cross-tenant) | `src/server/routes/subscriptionRoutes.ts` | Verified (`phase5a` test #4) |
| `GET /api/subscriptions/payments` enrichment | Joins `invoice_number`, `invoice_type`, `invoice_total`, `plan_slug`, `plan_display_name` strictly scoped to `auth.companyId` | `src/server/routes/subscriptionRoutes.ts` | Verified (`phase5a` test #5) |
| `GET /api/subscriptions/payments/:submissionId/evidence` | Tenant-scoped download with SHA-256 verification, `nosniff`, `attachment`, `private, no-store` | `src/server/routes/subscriptionRoutes.ts` | Verified & hardened (`phase5a` test #5) |
| `GET /api/subscriptions/billing-admins` | Filters active `company_billing_admins`, active/non-revoked/non-expired `company_memberships`, active `users`; safe columns only | `src/server/routes/subscriptionRoutes.ts` | Verified (`phase5a` test #6) |

---

## 3. Confirmed Defects Closed in This Turn

### Gap 1 — Stale DB `status` Checked Instead of Derived Effective Status
- **Original evidence:** `switchTrialPreviewPlan`, `scheduleDowngrade`, `requestCancellationAtPeriodEnd`, `createStandardSubscriptionInvoice`, `createUpgradeProrationInvoice` (pre-check), and `POST /api/subscriptions/upgrade-quote` checked raw `subscriptions.status` instead of `deriveEffectiveSubscriptionStatus(...)`.
- **Impact:**
  - An expired trial (raw DB `status = 'trial'`, `trial_ends_at < NOW()`) could still switch preview plans.
  - An effectively cancelled subscription (raw DB `status = 'active'`, `cancel_at_period_end = TRUE`, `current_period_end < NOW()`) could still schedule downgrades or repeat cancellation.
  - In grace/read-only windows with stale DB `status = 'active'`, `POST /api/subscriptions/upgrade-quote` calculated proration credit while `createUpgradeProrationInvoice()` returned `unusedCredit: '0.00'`.
- **Correction:** Routed all six checks through `deriveEffectiveSubscriptionStatus(...)`.
- **Changed files:** `src/server/services/subscriptionService.ts`, `src/server/routes/subscriptionRoutes.ts`
- **Tests:** `tests/subscriptions/phase5a-backend-gap-closure.test.ts` test #8.
- **Remaining limitations:** None for single-session PGlite; multi-session PG16 locking remains unverified.

### Gap 2 — `submitManualPayment()` Permitted Submissions on Suspended Subscriptions
- **Original evidence:** `verifyManualPayment()` rejected approvals for suspended subscriptions (`409 SUBSCRIPTION_SUSPENDED`), and the UI hid the submission button when suspended, but `submitManualPayment()` allowed direct API submission against an existing open invoice.
- **Correction:** After acquiring invoice lock #1, `submitManualPayment()` locks `subscriptions` (#3, strictly respecting global lock order `#1 invoice -> #2 submission -> #3 subscription`) and rejects `'new' | 'renewal' | 'upgrade_proration'` submissions when `subscriptions.status === 'suspended'` with `409 SUBSCRIPTION_SUSPENDED`.
- **Changed files:** `src/server/services/subscriptionService.ts`
- **Tests:** `tests/subscriptions/phase5a-backend-gap-closure.test.ts` test #8.
- **Remaining limitations:** Existing open invoices on suspended accounts remain visible until support resolves the suspension or cancels them.

### Gap 3 — Silent Coercion of Invalid `billingCycle` on Tenant Routes
- **Original evidence:** `POST /api/subscriptions/upgrade-quote`, `POST /api/subscriptions/downgrade`, and `POST /api/subscriptions/invoices` coerced any value other than `'annual'` (including `'custom'` or typos) to `'monthly'`.
- **Correction:** Added `parseTenantBillingCycle()` rejecting values outside `'monthly' | 'annual'` (when provided and non-blank) with `400 INVALID_BILLING_CYCLE`. Empty/omitted values preserve existing defaults (`'monthly'` for quotes/invoices, `undefined` for downgrades to inherit current cycle).
- **Changed files:** `src/server/routes/subscriptionRoutes.ts`
- **Tests:** `tests/subscriptions/phase5a-backend-gap-closure.test.ts` test #8.
- **Remaining limitations:** `'custom'` billing cycles remain platform-only until a commercial policy defines self-service custom terms.

### Gap 4 — `GET /api/subscriptions/invoices` Returned Internal Idempotency Columns
- **Original evidence:** `GET /api/subscriptions/invoices` used `SELECT i.*`, exposing `idempotency_key` and `idempotency_request_hash`, unlike `GET /api/subscriptions/invoices/:invoiceId`.
- **Correction:** Aligned `GET /api/subscriptions/invoices` to the same explicit safe column projection as `GET /api/subscriptions/invoices/:invoiceId`. (`POST /api/subscriptions/invoices` response is unchanged so idempotent callers still receive the recorded key.)
- **Changed files:** `src/server/routes/subscriptionRoutes.ts`
- **Tests:** `tests/subscriptions/phase5a-backend-gap-closure.test.ts` test #8; existing `phase2b3-p0-hardening.test.ts` test #4 still passes.
- **Remaining limitations:** None.

### Gap 5 — Evidence Download Audit Timing & Platform Header Hardening
- **Original evidence:**
  - Both `GET /api/subscriptions/payments/:submissionId/evidence` and `GET /api/platform/payments/:submissionId/evidence` recorded `PAYMENT_EVIDENCE_VIEWED` *before* loading bytes and verifying SHA-256, logging a view event even for missing/tampered files.
  - The platform evidence route lacked `X-Content-Type-Options: nosniff` and `Cache-Control: private, no-store`, and used weaker filename sanitization.
- **Correction:** Moved `PAYMENT_EVIDENCE_VIEWED` audit insertion to execute only after SHA-256 verification succeeds on both routes, and aligned platform evidence response headers and filename sanitization with the tenant route.
- **Changed files:** `src/server/routes/subscriptionRoutes.ts`
- **Tests:** `tests/subscriptions/phase5a-backend-gap-closure.test.ts` test #5.
- **Remaining limitations:** Failed/tampered download attempts currently return `409 EVIDENCE_INTEGRITY_FAILURE` without a separate tamper-alert audit event (can be added if desired for security monitoring).

### Gap 6 — Rejected Invoice Status & Resubmission Mismatch (UI vs Backend)
- **Original evidence:** Backend `verifyManualPayment()` sets `subscription_invoices.status = 'rejected'` and `submitManualPayment()` permits resubmission on `open | rejected`. However:
  - `TenantInvoiceRow.status` omitted `'rejected'`.
  - `getInvoiceStatusMeta()` had no `'rejected'` case.
  - `TenantBillingWorkspaceSection.tsx` hid the submit button for `'rejected'` invoices and omitted them from `outstandingCents`.
- **Correction:** Added `'rejected'` to `TenantInvoiceRow.status`, mapped `'rejected'` to `{ label: 'Payment rejected', tone: 'danger' }`, counted rejected invoices in `summary.outstandingCents` and `rejectedCount`, and enabled `"Resubmit payment"` / `"Resubmit manual payment"` when `(inv.status === 'open' || inv.status === 'rejected') && current.status !== 'suspended'`.
- **Changed files:** `src/services/tenantSubscriptionsApi.ts`, `src/components/subscription/tenantSubscriptionHelpers.ts`, `src/components/subscription/TenantBillingWorkspaceSection.tsx`
- **Tests:** `src/components/subscription/TenantBillingPage.test.tsx` (2 new Phase 5A tests).
- **Remaining limitations:** No automatic email/in-app notification is sent upon rejection (see `PHASE5A_REMAINING_RISKS.md`).

### Gap 7 — `classifyPlanOption()` `upgrade_proration` Eligibility Mismatch (UI vs Backend)
- **Original evidence:** Backend `evaluatePlanTransitionEligibility()` rejects `upgrade_proration` whenever `targetCycleCents <= currentCycleCents` (`409 DOWNGRADE_PRORATION_FORBIDDEN`). UI `classifyPlanOption()` allowed `upgrade_proration` if `targetPlan.sortOrder > currentPlan.sortOrder` even when the target cycle price was equal or lower.
- **Correction:** Added an explicit `targetPriceCents <= currentCycleCents` guard in `classifyPlanOption()` so non-higher-priced targets are marked blocked instead of offering a failing upgrade action.
- **Changed files:** `src/components/subscription/tenantSubscriptionHelpers.ts`
- **Tests:** `src/components/subscription/TenantBillingPage.test.tsx`.
- **Remaining limitations:** None.

---

## 4. Lifecycle Consistency Check (UI vs Backend)

| Lifecycle Scenario | Backend Behaviour | Tenant UI Behaviour | Pending Treated as Activated? | Consistent? |
| --- | --- | --- | --- | --- |
| Trial conversion | `createStandardSubscriptionInvoice('new')`; activates only inside `verifyManualPayment` | Offers `"Subscribe & pay"` when priced; shows `"Pending payment verification"` | **No** | Yes |
| Renewal | `createStandardSubscriptionInvoice('renewal')`; extends period only upon approval | Offers `"Renew plan"` on same plan/cycle when priced | **No** | Yes |
| Upgrade & proration | Server-priced `createUpgradeProrationInvoice`; starts period at `now` (no double-stacking); uses derived status | Mirrors `targetPriceCents > currentCycleCents` check; displays prorated invoice requirement | **No** | Yes |
| Scheduled downgrade | `scheduleDowngrade` validates lower tier, non-quote-only, non-cancelled/suspended; applied & revalidated in `syncSubscriptionLifecycleStatus` | Shows `"Scheduled plan change"` banner with effective date | **No** | Yes |
| Cancellation | `requestCancellationAtPeriodEnd` sets flag; access retained until period end; rejects suspended/effectively cancelled | Shows `"Cancellation scheduled"` banner; notes self-service undo unavailable | **No** | Yes |
| Manual payment & verification | Exact BigInt amount match, evidence ownership, idempotency, global reference uniqueness; allows resubmission on `rejected` | Shows `"Resubmit payment"` on rejected invoices; never exposes self-verify control | **No** | Yes |
| Expired & suspended | Grace writable up to `grace_ends_at`, then read-only; suspended blocks invoices, quotes, payments, downgrades, cancellations | Displays grace/read-only/suspended alerts and hides payment actions when suspended | **No** | Yes |

---

## 5. Missing Features & Stopped Items (Not Modified in Phase 5A)

These items are **missing features** or **unresolved commercial decisions**, not defects resolvable under existing rules:
- Commercial pricing configuration (`MWK 0.00` placeholders remain untouched).
- Diamond custom quotation table, API, and workflow.
- Add-on catalogue SKUs, pricing, invoicing, and activation logic (including Gold `printing.exams.basic` add-on).
- Extra-seat purchasing, pricing, and proration rules.
- Self-service cancellation undo/resume endpoint.
- Customer notifications (trial expiry, grace, payment approval/rejection).
- 60-day price change notice & grandfathering workflow.
- Historical read-only access policy after cross-tier downgrade (see `PHASE5A_BUSINESS_DECISIONS.md`).
- Payment gateway integrations (out of scope).
