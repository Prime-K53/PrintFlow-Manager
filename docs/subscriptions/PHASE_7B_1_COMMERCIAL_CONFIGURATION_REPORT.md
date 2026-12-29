# PrintFlow Manager — Phase 7B.1: Commercial Configuration Report

**Phase:** 7B.1 — Commercial Configuration  
**Date:** 2026-12-29  
**Execution Mode:** Audit → Reuse → Implement → Test → Document  
**Database Migrations Added / Executed:** **NONE** (reused migrations `0163`, `0170`–`0178`)  
**Repository / Commit Status:** `.git` directory is not present in this workspace container — no commit SHA available; changes are local to the workspace only.  
**Report Path:** `docs/subscriptions/PHASE_7B_1_COMMERCIAL_CONFIGURATION_REPORT.md`  
**Verdict:** **`IMPLEMENTATION COMPLETE — LOCAL VERIFICATION PASSED`**

> **Commercial Launch Disclaimer:** This phase completes the commercial configuration foundation and fail-closed safeguards only. It is **not** `PRODUCTION READY` or `COMMERCIAL LAUNCH READY`. No MWK prices, legal seller details, bank/mobile-money accounts, TPIN values, or Malawi tax rates were invented or seeded.

---

## 1. Initial Audit Findings

A focused audit of the existing subscription commercial infrastructure (`subscriptionService.ts`, `platformSellerProfileService.ts`, `subscriptionRoutes.ts`, `subscriptionInvoicePdfService.ts`, `platformSubscriptionsApi.ts`, and platform admin UI components) identified the following gaps:

1. **Unconfigured `0.00` plans could be misread as free plans:** `SubscriptionPlan` returned `monthlyPrice: "0.00"` / `annualPrice: "0.00"` without an explicit `pricingStatus` (`configured` | `unconfigured` | `quote_only`), `isFreePlan` flag, or `supportedBillingCycles` metadata.
2. **No unified commercial activation readiness evaluator:** `getPlatformSubscriptionOverview` only exposed a narrow `launchReadiness` object (`unpricedActivePlansCount`, `unpricedPlanSlugs`, `ineligibleOpenInvoicesCount`). It did not evaluate Silver/Gold MWK pricing, Diamond quotation-only status, seller profile completeness, currency consistency, invoice configuration, tax compliance confirmation, evidence storage durability, or PG16 acceptance in one fail-closed report.
3. **Diamond quotation-only exit lacked hard server validation:** `updateSubscriptionPlan` did not explicitly reject disabling `isQuoteOnly` (`true -> false`) when monthly or annual prices were `0.00` or when no administrative reason was provided.
4. **Plan audit state omitted features & pricing status:** `PLAN_UPDATED` and `PLAN_CREATED` audit events did not capture `pricingStatus`, `isFreePlan`, or `features` diffs on updates.
5. **Invoice currency resolution relied on default fallback:** `createSubscriptionInvoice` did not derive `currency` from `subscription_plans.currency` when `planId` was supplied.
6. **Invoice configuration & seller profile audit history were not exposed to platform admins:** `PlatformSellerProfileSection.tsx` lacked a read-only summary of currency, invoice numbering format (`SUB-YYYYMMDD-XXXXXX`), snapshot protection, and Malawi tax confirmation status (`pending_business_confirmation`), as well as an optional change `reason` input and recent `SELLER_PROFILE_UPDATED` change history table.
7. **Seller profile completeness evaluator did not surface invalid email/website fields:** `evaluateSellerProfileCompleteness` checked presence only, without surfacing `invalidFields` / `invalidLabels` for malformed email or unsafe website values if present in stored records.

---

## 2. Existing Functionality Reused

- **Plan catalogue & CRUD:** Reused `subscription_plans` (`0163`, `0172`), `listPlans`, `getPlanBySlug`, `createSubscriptionPlan`, `updateSubscriptionPlan`, `setSubscriptionPlanActive`, exact BigInt minor-unit math, the `10×` annual pricing rule, and active-subscriber safeguards (`PLAN_HAS_ACTIVE_SUBSCRIBERS`).
- **Seller profile singleton & RBAC:** Reused `platform_seller_profiles` (`0177`, `FORCE ROW LEVEL SECURITY`), `platformSellerProfileService.ts`, and `router.use('/platform', requireAuth, csrfProtection, requirePlatformAdmin)`.
- **Immutable invoice snapshots & PDF rendering:** Reused migration `0178` (`trg_subscription_invoice_snapshot_immutable`), `SELLER_PROFILE_INCOMPLETE` fail-closed invoice gate, and `subscriptionInvoicePdfService.ts` (snapshot-only rendering; `VOID` suppresses payment instructions).
- **Storage health inspection:** Reused `checkStorageHealth(db.config)` from `src/server/services/fileVault.ts`.
- **Audit trail:** Reused append-only `subscription_audit_events` (`trg_sub_audit_immutable`).
- **Platform admin UI shell & primitives:** Reused `PlatformOverviewSection.tsx`, `PlatformPlansSection.tsx`, `PlatformSellerProfileSection.tsx`, and `PlatformSubscriptionsDashboard.tsx` without redesigning layouts or introducing duplicate settings pages.
- **No Phase 7A logic was reopened or refactored.**

---

## 3. Implementation Completed

1. **Plan commercial configuration semantics (`subscriptionService.ts`):**
   - Added `PlanPricingStatus` (`'configured' | 'unconfigured' | 'quote_only'`), `derivePlanPricingStatus(...)`, and `deriveSupportedBillingCycles(isQuoteOnly)`.
   - Extended `SubscriptionPlan` and `mapPlan` additively with `pricingStatus`, `isFreePlan: false` (explicitly preventing `0.00` placeholders from looking like a free tier), and `supportedBillingCycles` (`['custom']` for quote-only; `['monthly', 'annual']` otherwise).
   - Updated `createSubscriptionPlan` and `updateSubscriptionPlan` to record `pricingStatus` and `isFreePlan: false` in audit events, and to include `features` in `PLAN_UPDATED` `previousState` and `newState`.
   - Hardened `updateSubscriptionPlan` to block exiting quote-only mode (`isQuoteOnly: true -> false`) unless `monthlyCents > 0n && annualCents > 0n` (`409 QUOTE_ONLY_REQUIRES_EXPLICIT_PRICE`) **and** an explicit `reason` (>= 3 characters, `400 REASON_REQUIRED`) is provided.
   - Kept `reason` optional on plain price edits with no entitlement/allowance/currency impact on active subscribers to preserve existing workflows and test contracts.
2. **Authoritative invoice currency & numbering configuration (`platformSellerProfileService.ts`, `subscriptionService.ts`):**
   - Added `SUBSCRIPTION_DEFAULT_CURRENCY = 'MWK'`, `SUBSCRIPTION_INVOICE_NUMBER_FORMAT = 'SUB-YYYYMMDD-XXXXXX'` (matching `generateInvoiceNumber()`'s 6 uppercase hex characters from `crypto.randomBytes(3)`), `SUBSCRIPTION_INVOICE_DUE_DAYS = 7`, and `getInvoiceConfigurationSummary()` with `taxTreatmentStatus: 'pending_business_confirmation'`.
   - Updated `createSubscriptionInvoice` to derive `invoiceCurrency` from `subscription_plans.currency` when `planId` is supplied (falling back to `MWK`), apply `SUBSCRIPTION_INVOICE_DUE_DAYS`, and record `currency` in `INVOICE_CREATED` audit `newState`.
3. **Seller profile validation & audit history (`platformSellerProfileService.ts`, `subscriptionRoutes.ts`):**
   - Extended `SellerProfileCompleteness` with optional `invalidFields` and `invalidLabels`, validating non-empty email format and website URL safety inside `evaluateSellerProfileCompleteness`, and surfacing invalid labels in `assertSellerProfileCompleteForInvoicing`.
   - Added `validateSellerProfileReason` (optional trimmed string, max 500 chars, rejects non-string with `400 INVALID_SELLER_PROFILE`).
   - Updated `PUT /api/platform/seller-profile` to validate and store optional `reason` and `invalidFields` in `SELLER_PROFILE_UPDATED`.
   - Extended `getPlatformSellerProfileSummary` additively with `invoiceConfig` and the latest 25 `SELLER_PROFILE_UPDATED` `auditEvents`.
4. **Fail-closed commercial readiness evaluator & endpoint (`subscriptionService.ts`, `subscriptionRoutes.ts`):**
   - Added `evaluateCommercialReadiness(tx, opts)` checking `silver_pricing`, `gold_pricing`, `diamond_model`, `standard_plan_pricing`, `currency_consistency`, `seller_profile`, `invoice_configuration`, `tax_compliance_confirmation` (`pending_verification`), `ineligible_invoices`, `evidence_storage` (from `checkStorageHealth`), and `pg16_acceptance` (`pending_verification`).
   - Exposes both `commercialActivationReady` (fails closed on any blocking check) and `operationalLaunchReady: false` (always `false` until external PG16, durable storage, tax, and owner launch sign-offs are complete), with `status: 'blocked' | 'configuration_ready_pending_verification'`.
   - Exposed `GET /api/platform/commercial-readiness` behind platform-admin RBAC and included `commercialReadiness` additively in `GET /api/platform/subscriptions/overview`.
5. **Minimal platform admin UI updates (`PlatformOverviewSection.tsx`, `PlatformSubscriptionsDashboard.tsx`, `PlatformPlansSection.tsx`, `PlatformSellerProfileSection.tsx`, `platformSubscriptionsApi.ts`):**
   - Overview tab: added compact **Commercial configuration readiness** panel with `Blocked (N)` / `Config ready · Launch pending` status badge, per-check badges (`Ready`, `Blocked`, `Pending verification`), and deep-link buttons to Plans, Seller profile, and Invoices.
   - Plans tab: displays `Quote only`, `Pricing needed`, or `Configured` badges, `supportedBillingCycles`, `'Quote'` instead of `'0.00'` for quote-only rows, client-side guard & required reason when exiting quote-only mode, optional change reason input on standard edits, and before→after diff column (`Monthly:`, `Annual:`, `Quote-only:`) in Plan Details audit history.
   - Seller profile tab: added read-only **Invoice & tax configuration** panel (`Currency`, `Invoice numbering format`, `Snapshot protection`, `Tax treatment status: Pending confirmation`), optional `Change reason (optional)` field on save, and **Seller profile change history** panel.

---

## 4. Files Changed

### Modified Production Files
- `src/server/services/platformSellerProfileService.ts`
- `src/server/services/subscriptionService.ts`
- `src/server/routes/subscriptionRoutes.ts`
- `src/services/platformSubscriptionsApi.ts`
- `src/components/admin/platform/PlatformOverviewSection.tsx`
- `src/components/admin/platform/PlatformSubscriptionsDashboard.tsx`
- `src/components/admin/platform/PlatformPlansSection.tsx`
- `src/components/admin/platform/PlatformSellerProfileSection.tsx`

### Added / Updated Tests
- `tests/subscriptions/phase7b1-commercial-configuration.test.ts` *(new)*
- `src/components/admin/platform/PlatformSubscriptionsDashboard.test.tsx` *(2 new targeted tests appended)*

### Documentation
- `docs/subscriptions/PHASE_7B_1_COMMERCIAL_CONFIGURATION_REPORT.md` *(new)*
- `docs/subscriptions/SUBSCRIPTION_MASTER_STATUS_AUDIT.md` *(updated additively)*

---

## 5. Database Migrations

- **Migrations created:** **NONE**
- **Migrations modified:** **NONE**
- **Migrations executed:** **NONE** (all backend tests ran against ephemeral in-memory PGlite only)
- All Phase 7B.1 requirements were implemented cleanly at the application layer against existing schema migrations `0163` and `0170`–`0178`.

---

## 6. Executed Verification Results

All tests below were executed live in this container after the Phase 7B.1 edits:

### A. Phase 7B.1 Backend Regression Suite (PGlite + HTTP + Binary PDF)
- `tests/subscriptions/phase7b1-commercial-configuration.test.ts` — **PASS (all 10 sections: `PASS 0` through `PASS 9`, exit `0`)**
  - Verifies pure invoice config, invalid email/website detection, reason validation; unconfigured (`0.00`) vs quote-only vs configured plans (`isFreePlan: false`); initial fail-closed commercial readiness; RBAC (`401` anon / `403` company owner); Silver & Gold MWK test pricing & `PLAN_UPDATED` audit (including `features` and `pricingStatus`); Diamond quote-only enforcement (`409 QUOTE_ONLY_REQUIRES_EXPLICIT_PRICE`, `400 REASON_REQUIRED`, explicit exit + restore); seller profile reason validation, `invoiceConfig`, and `auditEvents`; public catalogue vs issued invoice price/currency/number-format consistency; snapshot & PDF immutability after subsequent plan price AND seller profile mutations; `commercialActivationReady` vs `operationalLaunchReady: false` distinction; and fail-closed reversion when Silver is deactivated.

### B. Existing Non-PG16 Backend Subscription Suites — **18/18 PASS (exit `0`)**
- `phase2-platform-admin.test.ts` — PASS
- `batch2b-seller-profile-and-snapshots.test.ts` — PASS
- `phase6-launch-readiness.test.ts` — PASS
- `phase7a-engineering-hardening.test.ts` — PASS
- `audit-findings-1-to-4.test.ts` — PASS
- `batch1-fixes.test.ts` — PASS
- `batch2-invoice-pdfs.test.ts` — PASS
- `billing-admin-delegation.test.ts` — PASS
- `phase1-critical-hardening.test.ts` — PASS
- `phase2b1-payment-integrity.test.ts` — PASS
- `phase2b2-1-reconciliation.test.ts` — PASS
- `phase2b2-entitlement-enforcement.test.ts` — PASS
- `phase2b3-p0-hardening.test.ts` — PASS
- `phase5a-backend-gap-closure.test.ts` — PASS
- `phase5c-prepaid-period-protection.test.ts` — PASS
- `repro-stale-silver-renewal-after-gold-upgrade.test.ts` — PASS
- `stale-invoice-hardening.test.ts` — PASS
- `subscription-phase1.test.ts` — PASS

*(Total backend PGlite suites passing: **19/19**. Note: an initial parallel batch of 3 loops triggered container OOM exit `137` on 4 suites; all 4 were immediately re-run sequentially and exited `0`.)*

### C. Frontend Vitest Suites — **4/4 Files, 51/51 Tests PASS**
- `TenantBillingPage.test.tsx`, `PlatformSubscriptionsDashboard.test.tsx` (now 25 tests, including 2 new Phase 7B.1 tests), `EntitlementsContext.test.tsx`, `BillingAdminsPanel.test.tsx` — **4 passed (4), 51 passed (51)** *(pre-existing React `act(...)` stderr warning in `SubscriptionEnforcementBanner` test remains untouched).*

### D. Typecheck & Production Build
- `tsc --noEmit` (`lint_applet`) — **PASS**
- `compile_applet` — **PASS** (`Build succeeded - the applet is compiled`)

### E. Suites NOT Executed / Deferred in This Environment
- `tests/subscriptions/phase2b1-payment-concurrency.pg.test.ts` — **`DEFERRED — POSTGRESQL 16 VERIFICATION PHASE`** (no PostgreSQL 16 / Docker / `TEST_POSTGRES_URL` available in this container).
- `tests/subscriptions/phase2b2-migration-0172.pg.test.ts` — **`DEFERRED — POSTGRESQL 16 VERIFICATION PHASE`**.
- `tests/subscriptions/subscription-e2e.browser.ts` — **NOT EXECUTED** (Playwright Chromium browser binary unavailable in this container).

---

## 7. Commercial Configuration Fields Awaiting Real Business Input

No placeholder or invented commercial values were entered. Before real commercial activation, an authorized platform administrator must supply:

- **Silver plan:** approved monthly MWK price and annual MWK price (confirming `10×` rule or supplying approved override reason).
- **Gold plan:** approved monthly MWK price and annual MWK price (confirming `10×` rule or supplying approved override reason).
- **Diamond plan:** confirm quotation-only status (default remains `isQuoteOnly = true`).
- **Seller legal identity (`platform_seller_profiles`):** registered legal name, physical/postal address, billing contact telephone, billing contact email, optional website, optional TPIN.
- **Payment instructions:** verified bank account(s) (bank name, account holder name, account number, optional branch/SWIFT) and/or mobile money account(s) (provider, account name, number).
- **Tax treatment confirmation:** confirm TPIN display, VAT/withholding rules, and Malawi tax wording with finance/tax advisor (`taxTreatmentStatus` remains `pending_business_confirmation`).

---

## 8. Remaining Blockers

1. **Business pricing & seller identity not yet supplied** — live commercial activation remains fail-closed (`BLOCKED`).
2. **Real PostgreSQL 16 verification on current HEAD** — `DEFERRED — POSTGRESQL 16 VERIFICATION PHASE` (concurrency suite + migrations `0172`–`0178`).
3. **Durable private evidence object storage** — staging/production Supabase private bucket configuration, checksum round-trip, and restore verification remain pending.
4. **Malawi tax treatment & terminology confirmation** — flagged `pending_business_confirmation`; Decision 4 (`1099` label localization & MRA review) remains open.
5. **Automated notifications, payment receipt PDF, Decision 3 (`finance.period_close`), Decision 6 (historical read-only post-downgrade), add-ons, and Finding J long-term policy (Option A/B/C/D)** — out of scope for Phase 7B.1 and remain open per the master audit.
6. **Playwright browser E2E execution** — not yet executed in CI/environment with Chromium.
7. **Effective-dated future price schedules / grandfathering** — not implemented; prices take effect immediately on new invoices while preserving historical invoice snapshots.

---

## 9. Security & Permission Checks

- **Platform-admin RBAC enforced server-side:** `GET /api/platform/commercial-readiness`, `PATCH /api/platform/plans/:planId`, and `PUT /api/platform/seller-profile` all sit behind `requireAuth`, `csrfProtection`, and `requirePlatformAdmin`. Verified `401` (anonymous) and `403` (company owner/admin) in `phase7b1-commercial-configuration.test.ts`.
- **Fail-closed defaults preserved:** Unpriced `0.00` plans cannot masquerade as free (`isFreePlan: false`, `pricingStatus: 'unconfigured'`), missing/incomplete seller profiles block invoice issuance (`409 SELLER_PROFILE_INCOMPLETE`), and exiting quote-only mode requires both explicit positive monthly/annual prices (`409 QUOTE_ONLY_REQUIRES_EXPLICIT_PRICE`) and a recorded reason (`400 REASON_REQUIRED`).
- **Input validation & immutable audit trail:** Non-string or >500-char seller profile `reason` values are rejected with `400 INVALID_SELLER_PROFILE`; invalid email formats and unsafe website URL schemes (e.g., `javascript:`) remain blocked on save and flagged by `evaluateSellerProfileCompleteness`. Plan and seller profile mutations write append-only audit records (`PLAN_UPDATED`, `SELLER_PROFILE_UPDATED`) with actor ID, previous/new state, and reason.
- **Historical financial snapshot isolation:** Verified via HTTP PDF binary extraction that updating both plan prices and the live seller profile does not alter previously issued invoices or their rendered PDFs.

---

## 10. Technical vs Commercial Launch Readiness Distinction

| Gate | Status | Meaning |
| --- | --- | --- |
| **Phase 7B.1 Technical Configuration Foundation** | **PASS (local)** | Configuration semantics, fail-closed guards, audit history, readiness API, admin UI, and 19/19 PGlite + 4/4 Vitest (51/51) + `tsc --noEmit` + build all pass locally. |
| **Commercial Configuration Readiness (`commercialActivationReady`)** | **`false` (`blocked`) by default** | Transitions to `true` only once approved MWK Silver/Gold prices, Diamond model, and a complete seller profile exist with zero ineligible open invoices. |
| **Operational / Commercial Launch Readiness (`operationalLaunchReady`)** | **`false` (always)** | Remains separate and blocked until real PostgreSQL 16 verification, durable private evidence storage, Malawi tax confirmation, notifications/SOPs, and owner launch sign-off are complete. |

---

## Final Verdict

# **`IMPLEMENTATION COMPLETE — LOCAL VERIFICATION PASSED`**
