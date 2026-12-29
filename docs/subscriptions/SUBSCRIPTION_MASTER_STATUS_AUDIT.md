# PrintFlow Manager — Comprehensive Subscription Implementation Status Audit

**Audit Date:** 2026-12-29 *(updated post-Phase 7B.2 durable private payment infrastructure)*  
**Audit Type:** Engineering, security, database, testing, and commercial readiness audit  
**Changes Made to Application Code / Schemas / Migrations / Config:** Initial audit read-only; Phase 7A resolved Findings C, D, E, F, G, I, K (+ H reject-path symmetry); Phase 7B.1 added commercial configuration semantics, fail-closed readiness endpoint & UI, seller profile audit history, and quote-only exit guards; Phase 7B.2 hardened private payment-evidence upload validation, opaque storage keys, timeout/outage classification, constant-time checksum verification, 7-state storage readiness evaluator, dry-run consistency diagnostics, and platform-admin readiness/probe API & UI — zero migrations  
**Migrations Executed Against Any Database:** **NONE**  
**Report Path:** `docs/subscriptions/SUBSCRIPTION_MASTER_STATUS_AUDIT.md`  
**Phase 7A Report:** `docs/subscriptions/PHASE_7A_ENGINEERING_HARDENING_REPORT.md`  
**Phase 7B.1 Report:** `docs/subscriptions/PHASE_7B_1_COMMERCIAL_CONFIGURATION_REPORT.md`  
**Phase 7B.2 Report:** `docs/subscriptions/PHASE_7B_2_PAYMENT_INFRASTRUCTURE_REPORT.md`

---

## 1. Executive Summary

### Overall Status & Current Development Position
PrintFlow Manager has a **substantially built, heavily hardened manual-billing subscription subsystem** spanning database migrations `0163` and `0170`–`0178`, ~9,455 lines of backend subscription/entitlement/PDF/scheduler code, ~13,752 lines of tenant and platform-admin frontend UI/API/tests, and 20 subscription test files (17 PGlite backend suites, 2 real PostgreSQL 16 acceptance suites, and 1 Playwright browser E2E suite).

**Critical Documentation Drift Discovery:** The Markdown documentation in `docs/subscriptions/` stops at **Phase 5C** (2026-12-26). However, direct source-code inspection proves significant additional work was implemented *after* Phase 5C with **zero accompanying Markdown reports**:
- **Phase 6 Launch Readiness & Manual Payment Workflow** (platform invoice listing/filtering/voiding, overview `launchReadiness` counts, bulk payment filters).
- **Audit Findings 1–4 & Stale Invoice Hardening** (`RENEWAL_PLAN_MISMATCH`, `SUBSCRIPTION_ALREADY_ACTIVE`, `UPGRADE_PLAN_NOT_HIGHER`, `UPGRADE_CYCLE_MISMATCH`, shared `evaluatePlanTransitionEligibility`, blocking `read_only` downgrades, allowing `cancelled`/`read_only` annual new subscriptions).
- **Batch 1 Fixes** (`GET /api/subscriptions/current` no longer coerces `'missing'` to `'active'`; `POST /api/platform/invoices/:invoiceId/void` idempotency via `platform_admin_idempotency`).
- **Batch 2 Invoice PDFs** (`src/server/services/subscriptionInvoicePdfService.ts`, tenant & platform `/pdf` endpoints).
- **Batch 2b Platform Seller Profile & Immutable Invoice Snapshots** (migrations `0177` & `0178`, `src/server/services/platformSellerProfileService.ts`, `PlatformSellerProfileSection.tsx`, `SELLER_PROFILE_INCOMPLETE` fail-closed invoice gate, DB immutability trigger `trg_subscription_invoice_snapshot_immutable`).
- **Billing Admin Delegation UI** (`BillingAdminsPanel.tsx` + `billing-admin-delegation.test.ts`).
- **CI Workflow & PG16 Suite Expansion (Findings A & B closed in code)** — `.github/workflows/phase2b1-pg-concurrency.yml` now triggers on `entitlements.ts`, `platformSellerProfileService.ts`, and `db/migrations/**`; `phase2b1-payment-concurrency.pg.test.ts` now has **10 scenarios** targeting `'0176'`; `phase2b2-migration-0172.pg.test.ts` now covers migrations **`0172`–`0178`**.

### Latest Verified Commit & Repository State
- **Current workspace `.git` / HEAD SHA / PR status:** **`UNVERIFIED`** — `.git` is not present in this environment, so current commit SHA, live branch, open PR states, and live GitHub Actions runs cannot be inspected.
- **Last documented GitHub SHAs (historical docs only — NOT proof of current HEAD):**
  - PR #2 (`fix/phase2b2-2-release-recovery`): `86ad44e4e51c2f938b864b75c871c68bd95528d1` (CI `51827539060`, PG16 concurrency `51827539080`, PG16 migration `0172` `51827539044`).
  - PR #4 (`fix/phase2b3-p0-hardening`): `67e1391a5cef22e24deb0d3d29b79de0b56e67ea` (prior PG16 runs `51915097163` / `51915097173` on earlier SHA `04c02a95a51ec1bd1a1dda0866f9c8b5387207ec`).
  - Missing upstream Phase 4 subscription reports remain absent locally (noted in Phase 5A/5B/5C).

### Overall Completion Assessment
- **Technical Subscription Infrastructure (manual bank/mobile-money model):** **~88% complete** in code (strong single-node PGlite & frontend unit coverage; **Phase 7A resolved Findings C, D, E, F, G, I, K + H reject-path symmetry**; **Phase 7B.1 completed commercial configuration foundation & fail-closed readiness**; **Phase 7B.2 hardened private payment-evidence storage, validation, integrity verification & readiness diagnostics**; **20/20 backend PGlite suites PASS**, **4/4 frontend Vitest suites / 52 tests PASS**, `tsc --noEmit` & `vite build` PASS).
- **Commercial Production Readiness:** **NOT READY (~55–60%)** because approved MWK pricing, legal seller identity/bank details, tax treatment confirmation, real PostgreSQL 16 verification on current HEAD, operational workflows, and several approved commercial decisions remain incomplete or blocked.

### Major Completed Achievements
1. Core subscription foundation (`0163`), company isolation/RLS (`0174`), append-only audit trigger (`trg_sub_audit_immutable`), and least-privilege `platform_admin_idempotency` / `platform_seller_profiles` isolation (`0175`, `0177`).
2. Payment integrity & anti-fraud hardening (`0170`, `0171`, `0173`, `0176`): global lock ordering (`#0 advisory -> #1 invoice -> #2 submission -> #3 subscription`), single pending/approved partial unique indexes, normalized reference uniqueness, SHA-256 idempotency payload fingerprinting, and exact integer-cent matching.
3. Entitlement enforcement across **~45 of 56 route files** via `requireEntitlement()`, with the remaining 11 confirmed to be auth, company/user, backup, navigation, Excel master data, core tax, subscription, documents, and public certificate routes.
4. Comprehensive **server-side transition eligibility** (`evaluatePlanTransitionEligibility`) shared across quote, invoice creation, payment submission, payment approval, and tenant UI payload, plus Phase 5C prepaid-period fail-closed guard (`409 PREPAID_RENEWAL_UPGRADE_REQUIRES_REVIEW`) and stale-invoice guards (`RENEWAL_PLAN_MISMATCH`, `SUBSCRIPTION_ALREADY_ACTIVE`, `UPGRADE_PLAN_NOT_HIGHER`, `UPGRADE_CYCLE_MISMATCH`).
5. **Immutable invoice snapshots & PDF rendering** (`0177`, `0178`, `platformSellerProfileService.ts`, `subscriptionInvoicePdfService.ts`) with fail-closed `SELLER_PROFILE_INCOMPLETE` gating and DB immutability trigger.
6. Full **tenant self-service billing UI** (`TenantBillingPage` + 5 subcomponents + `BillingAdminsPanel` + `SubscriptionEnforcementBanner`) and **platform admin console** (`PlatformSubscriptionsDashboard` + 8 subcomponents including Seller Profile, Invoices/Void, Payments queue, Plans, Tenants, Audit log).

### Major Outstanding Blockers
1. **Real PostgreSQL 16 verification on current HEAD is `BLOCKED`** (`psql`, `postgres`, `docker`, and `TEST_POSTGRES_URL` unavailable in this container; historical CI runs predate `0174`–`0178`, Phase 5A–6, and Batch 1–2b).
2. **Commercial MWK pricing is NOT configured** — `silver`, `gold`, and `diamond` remain seeded at `MWK 0.00` placeholders in `0163`, causing self-service invoicing to fail closed (`409 PLAN_PRICE_NOT_CONFIGURED`). Platform seller profile is also unseeded by design (fail-closed `409 SELLER_PROFILE_INCOMPLETE`).
3. **Approved commercial decisions partially unimplemented:** `finance.period_close` (Decision 3) is still gated on `finance.budgets` (no Silver year-end lock entitlement); Malawi tax terminology (`vendor-1099-summary`, Decision 4) not localized; historical read-only access after cross-tier downgrade (Decision 6) not implemented.
4. **Add-ons, extra seats, and Diamond quotation workflows are NOT implemented** (`subscription_addons` / `company_subscription_addons` have zero CRUD routes, zero billing/activation logic, zero UI, and zero seeded rows — including the future optional Gold `printing.exams.basic` add-on).
5. **Automated subscription lifecycle notifications & payment receipts** do not exist (no emails/in-app alerts for trial ending, grace period, read-only transition, payment approved/rejected; no standalone payment receipt PDF separate from paid invoice PDF).
6. **Phase 5B/5C code defects (Findings C, D, E, F, G, I, K) resolved in Phase 7A** *(Findings A, B, H approve-path, and J safe-guard were already resolved prior to Phase 7A; Finding H reject-path symmetry also added in Phase 7A; long-term Finding J Option A/B/C/D owner policy remains open).*

### Production-Readiness Verdict
**`NOT PRODUCTION READY`** *(see Section 9 for full evidence).*

---

## 2. Phase-by-Phase Implementation Matrix

Status classification uses strictly: `COMPLETE`, `PARTIALLY COMPLETE`, `IMPLEMENTED BUT UNVERIFIED`, `NOT IMPLEMENTED`, `BLOCKED`, `DEFECTIVE`, `DEFERRED`.

| Phase | Scope | Status | Evidence | Outstanding work |
| --- | --- | --- | --- | --- |
| **Phase 0** | Feature inventory, dependencies, package matrix, upgrade opportunities | `COMPLETE` | `docs/subscriptions/phase0-*.md` (4 files); reconciled in `phase2b-commercial-decisions-register.md`. | None (documentation baseline). |
| **Phase 1 & 1-Hardening** | Subscription foundation (`0163`), RLS `WITH CHECK` (`0174`), trial claims, billing/platform admin tables, append-only audit | `IMPLEMENTED BUT UNVERIFIED` | `0163`, `0174`; `subscription-phase1.test.ts` (13/13 PASS live), `phase1-critical-hardening.test.ts` (6/6 PASS live). | Real PG16 acceptance verification on current HEAD (`0174` not in pre-5A CI). |
| **Phase 2 & 2-Commercial-Readiness** | Platform admin console, overrides (`0175`), `platform_admin_idempotency`, commercial readiness audit | `IMPLEMENTED BUT UNVERIFIED` | `0175`, `PlatformSubscriptionsDashboard.tsx`, `phase2-platform-admin.test.ts` (6/6 PASS live), `PlatformSubscriptionsDashboard.test.tsx` (23/23 PASS live). | Fix open **Findings D, F, K**; real PG16 verification of `0175`. |
| **Phase 2B (Commercial Decisions)** | Six approved owner decisions (exams add-on, advance refunds, period close, Malawi tax, reseller permits, downgrade historical read-only) | `PARTIALLY COMPLETE` | `phase2b-commercial-decisions-register.md`. Decisions 1 (default-deny) & 2 (Diamond-only refunds) enforced; Decision 5 backend-gated. | Implement Decision 3 (`finance.period_close`), Decision 4 (Malawi tax terminology & MRA review), Decision 5 (reseller permits UI/workflow), Decision 6 (historical read-only access), and Decision 1 add-on SKU/billing when ready. |
| **Phase 2B-1 / 2B-1.2 / 2B-1.4** | Payment integrity (`0170`, `0171`), SHA-256 idempotency fingerprinting, lock order, global reference uniqueness | `IMPLEMENTED BUT UNVERIFIED` | `0170`, `0171`, `phase2b1-payment-integrity.test.ts` (11/11 PASS live). Historical PG16 run `51827539080` passed 6 scenarios prior to `0173`–`0178`. | Re-run 10-scenario `phase2b1-payment-concurrency.pg.test.ts` on real PG16 (currently `BLOCKED`). |
| **Phase 2B-2 / 2B-2.1 / 2B-2.2** | Entitlement reconciliation (`0172`), route-level `requireEntitlement()`, universal GL protections | `IMPLEMENTED BUT UNVERIFIED` | `0172`, `entitlements.ts`, `phase2b2-entitlement-enforcement.test.ts` (11/11 PASS live), `phase2b2-1-reconciliation.test.ts` (6/6 PASS live). | Fix **Finding E** (`usePreview` raw status); add `finance.period_close`; re-run PG16 migration suite through `0178`. |
| **Phase 2B-3 / 2B-3.1** | Upgrade-proration idempotency (`0173`), AI funding provenance, evidence access & audit | `IMPLEMENTED BUT UNVERIFIED` | `0173`, `phase2b3-p0-hardening.test.ts` (6/6 PASS live). Prior PR #4 SHA `04c02a9` passed PG16 runs `51915097163`/`51915097173`. | Verify on real PG16 at current HEAD; add tamper-alert audit event (**Finding I**). |
| **Phase 4 (Subscription API/UI)** | Upstream Phase 4 subscription reports referenced in Phase 5A–5C | `BLOCKED` | None of the 6 upstream Phase 4 subscription reports exist locally; `.git` unavailable. | Retrieve upstream reports or formally adopt this audit as superseding baseline. |
| **Phase 5A** | Standard invoice idempotency (`0176`), safe invoice projections, `billingCycle` validation, suspended payment block, rejected invoice UI | `IMPLEMENTED BUT UNVERIFIED` | `0176`, `phase5a-backend-gap-closure.test.ts` (8/8 PASS live), `TenantBillingPage.test.tsx` (20/20 PASS live). | Real PG16 run of Scenario 8 (`0176` concurrency) & migration `0176` (`BLOCKED`). |
| **Phase 5B** | Read-only independent verification & go/no-go assessment | `COMPLETE` | `PHASE5B_*.md` (5 reports). Correctly identified Findings A–K. | Track open Findings C, D, E, F, G, I, K (see Section 5). |
| **Phase 5C** | Finding J fail-closed remediation (prepaid-period upgrade protection) & regression suite | `IMPLEMENTED BUT UNVERIFIED` | `hasPrepaidFuturePeriod`, `expectedPeriodEnd`, rollback guards; `phase5c-prepaid-period-protection.test.ts` (6/6 PASS live). | Owner policy choice (Option A/B/C/D) for self-service prepaid-period upgrades; real PG16 Scenario 10 (`BLOCKED`). |
| **Phase 6 *(undocumented)*** | Launch readiness counts, platform invoice listing/filtering/voiding, bulk payment queue filters | `IMPLEMENTED BUT UNVERIFIED` | `phase6-launch-readiness.test.ts` (6/6 PASS live); `subscriptionRoutes.ts:1712-2044`; `PlatformPaymentsSection.tsx`. | Write Phase 6 documentation; verify void concurrency & UI flows in browser E2E. |
| **Audit Findings 1–4 & Stale Invoice Hardening *(undocumented)*** | Shared `evaluatePlanTransitionEligibility`, block `read_only` downgrade, block annual→monthly mid-term, `RENEWAL_PLAN_MISMATCH`, `SUBSCRIPTION_ALREADY_ACTIVE`, `UPGRADE_PLAN_NOT_HIGHER`, `UPGRADE_CYCLE_MISMATCH` | `IMPLEMENTED BUT UNVERIFIED` | `audit-findings-1-to-4.test.ts` (PASS live), `repro-stale-silver-renewal-after-gold-upgrade.test.ts` (6/6 PASS live), `stale-invoice-hardening.test.ts` (11/11 PASS live). | Document rules and verify under real PG16 concurrency. |
| **Batch 1 Fixes *(undocumented)*** | Avoid coercing `'missing'`→`'active'` in `/current`; `Idempotency-Key` on platform invoice void | `IMPLEMENTED BUT UNVERIFIED` | `batch1-fixes.test.ts` (4/4 PASS live); `subscriptionRoutes.ts:2005-2044`. | Document; verify PG16 multi-session void idempotency. |
| **Batch 2: Invoice PDFs *(undocumented)*** | Server-generated invoice PDFs (open, paid, void watermark, upgrade proration) for tenant & platform | `IMPLEMENTED BUT UNVERIFIED` | `subscriptionInvoicePdfService.ts` (352 lines), `batch2-invoice-pdfs.test.ts` (9/9 PASS live). | Manual visual PDF QA; document template spec; note no standalone receipt PDF. |
| **Batch 2b: Seller Profile & Immutable Snapshots *(undocumented)*** | Singleton `platform_seller_profiles` (`0177`), immutable invoice snapshots (`0178`), fail-closed `SELLER_PROFILE_INCOMPLETE` gate, admin UI | `IMPLEMENTED BUT UNVERIFIED` | `0177`, `0178`, `platformSellerProfileService.ts` (541 lines), `PlatformSellerProfileSection.tsx` (469 lines), `batch2b-seller-profile-and-snapshots.test.ts` (9/9 PASS live). | Bump PG16 workflow labels from `0172–0177` to `0172–0178`; bump concurrency suite target from `'0176'` to `'0178'`; run real PG16 acceptance (`BLOCKED`). |
| **Billing Admin Delegation *(undocumented)*** | Tenant UI & endpoints to list candidates, grant, and revoke billing admins | `IMPLEMENTED BUT UNVERIFIED` | `BillingAdminsPanel.tsx` (134 lines), `BillingAdminsPanel.test.tsx` (3/3 PASS live), `billing-admin-delegation.test.ts` (PASS live). | Fix minor **Finding G** (`granted_by` on re-grant). |
| **Phase 7A (Engineering Hardening)** | Resolve Findings C, D, E, F, G, I, K (+ H reject-path symmetry) & add regression suite | `IMPLEMENTED BUT UNVERIFIED` *(local PASS; PG16 deferred)* | `PHASE_7A_ENGINEERING_HARDENING_REPORT.md`, `phase7a-engineering-hardening.test.ts` (7/7 PASS live); 18/18 PGlite, 4/4 Vitest (49/49), `tsc --noEmit`, build PASS. | Execute real PG16 verification gates (`DEFERRED — POSTGRESQL 16 VERIFICATION PHASE`). |
| **Phase 7B.1 (Commercial Configuration)** | `pricingStatus`/`isFreePlan: false`/`supportedBillingCycles`, `evaluateCommercialReadiness` & `GET /api/platform/commercial-readiness`, Diamond quote-only exit guard, plan audit `features` diff, authoritative invoice currency, seller profile `invoiceConfig`/`auditEvents`/reason validation, minimal admin UI panels | `IMPLEMENTED BUT UNVERIFIED` *(local PASS; PG16 & real business inputs pending)* | `PHASE_7B_1_COMMERCIAL_CONFIGURATION_REPORT.md`, `phase7b1-commercial-configuration.test.ts` (PASS 0–9 live); 19/19 PGlite, 4/4 Vitest (51/51), `tsc --noEmit`, build PASS. | Supply real approved MWK prices, legal seller identity, bank/mobile-money instructions, and Malawi tax confirmation; PG16 remains `DEFERRED — POSTGRESQL 16 VERIFICATION PHASE`. |
| **Phase 7B.2 (Durable Private Payment Infrastructure)** | Magic-byte & linear base64 upload validation, opaque UUID storage keys, upload quota pre-check & optional `Idempotency-Key` dedup, timeout/outage classification (`503`/`504`), constant-time SHA-256 checks, 7-state `evaluateStorageReadiness` + metadata-only `getBucket` privacy probe, dry-run `inspectEvidenceStorageConsistency`, `GET /api/platform/storage-readiness` & `POST /api/platform/storage-readiness/probe` + minimal admin UI controls | `IMPLEMENTED BUT UNVERIFIED` *(local PASS; real Supabase Storage probe & PG16 pending)* | `PHASE_7B_2_PAYMENT_INFRASTRUCTURE_REPORT.md`, `phase7b2-payment-infrastructure.test.ts` (PASS 0–10 live); 20/20 PGlite, 4/4 Vitest (52/52), `tsc --noEmit`, build PASS. | Configure `SUPABASE_URL`, `SUPABASE_SECRET_KEY`, and private `SUPABASE_STORAGE_BUCKET` in staging/prod, run live bucket privacy probe & restore drill; PG16 remains `DEFERRED — POSTGRESQL 16 VERIFICATION PHASE`. |
| **Browser E2E Suite** | Real Chromium Playwright E2E across launch-readiness flows | `IMPLEMENTED BUT UNVERIFIED` | `tests/subscriptions/subscription-e2e.browser.ts` exists. | Execute once Chromium binary is installed in CI/container (`UNVERIFIED` here). |
| **Commercial Pricing, Add-Ons, Extra Seats, Diamond Quotes, Notifications, Gateways** | Production launch commercial capabilities | `NOT IMPLEMENTED` / `DEFERRED` | `0163` prices = `MWK 0.00`; zero add-on routes/UI/seeds; no quote table; no lifecycle emails; manual payments only. | Requires owner commercial decisions & dedicated implementation phases. |

---

## 3. Functional Implementation Matrix

| Capability | Backend | Frontend | Database | Tests | Status |
| --- | --- | --- | --- | --- | --- |
| Subscription foundation & 1:1 company link | Complete | Complete | `0163`, `0174` (RLS `WITH CHECK`) | 13/13 + 6/6 PGlite PASS; PG16 `BLOCKED` | `IMPLEMENTED BUT UNVERIFIED` |
| Plan catalogue (Silver, Gold, Diamond) | Complete (`GET /plans`, platform CRUD) | Complete (`TenantPlansSection`, `PlatformPlansSection`) | `subscription_plans` (`0163`, `0172`) | PGlite + Vitest PASS | `PARTIALLY COMPLETE` *(prices are `MWK 0.00` placeholders)* |
| Commercial pricing (MWK monthly/annual, 10× rule, override reason) | Complete (enforced fail-closed when `0.00`) | Complete (`PlatformPlansSection` + override dialog) | `monthly_price`, `annual_price` = `0.00` | PGlite + Vitest PASS | `BLOCKED` *(business pricing unset)* |
| Plan price-change notice & grandfathering | None (`PATCH /plans/:id` updates live) | None | No versioning/effective-date table | None | `NOT IMPLEMENTED` *(policy open)* |
| Add-on catalogue & purchase (`printing.exams.basic` etc.) | Read-only in `entitlements.ts:363` | None | Tables exist (`0` seeded rows) | Only default-deny tested | `NOT IMPLEMENTED` |
| Extra-seat purchasing & proration | Platform override only (`extra_seats`) | Platform override field only (`LifecycleActionDialog`) | `extra_seats` col (`0163`) | Override tested only | `NOT IMPLEMENTED` *(self-service missing)* |
| Diamond quotation workflow | Blocked (`is_quote_only = TRUE`) | Notice shown; no quote form | No quotations table | Guard tested | `NOT IMPLEMENTED` |
| Trial lifecycle & preview switching | Complete (`trial_claims` anti-abuse) | Complete | `0163` | PGlite + Vitest + Phase 7A PASS | `IMPLEMENTED BUT UNVERIFIED` *(**Finding E** fixed in Phase 7A)* |
| Grace period & read-only expiration | Complete (`deriveEffectiveSubscriptionStatus`, scheduler sync) | Complete (`SubscriptionEnforcementBanner`, alerts) | `0163`, `0175` indexes | PGlite + Vitest + Phase 7A PASS | `IMPLEMENTED BUT UNVERIFIED` *(**Findings D, E, K** fixed in Phase 7A)* |
| Suspension & reactivation | Complete (platform routes + tenant blocks) | Complete (`LifecycleActionDialog`) | `0175` (`suspended_at`/`reason`) | PGlite + Vitest + Phase 7A PASS | `IMPLEMENTED BUT UNVERIFIED` *(**Finding D** fixed in Phase 7A)* |
| Cancellation at period end | Complete (no self-service undo/resume) | Complete (notes undo unavailable) | `cancel_at_period_end`, `cancelled_at` | PGlite + Vitest + Phase 7A PASS | `IMPLEMENTED BUT UNVERIFIED` *(**Finding D** fixed in Phase 7A; undo policy open)* |
| Entitlement enforcement (`requireEntitlement()`) | ~45/56 route files gated; 11 core/auth/universal ungated | `EntitlementsContext` + banner | `0163`, `0172` | 11/11 + 6/6 PGlite PASS; 3/3 Vitest PASS | `PARTIALLY COMPLETE` *(missing `finance.period_close`)* |
| Decision 1: `printing.exams.basic` excluded from Gold base | `requireAnyEntitlement(['printing.exams.basic','printing.exams'])` | Gated | `0` rows in `subscription_addons`; excluded from Gold in `0172` | `phase2b2-1` PASS | `COMPLETE` *(for exclusion; add-on SKU deferred)* |
| Decision 2: Customer Advance refunds Diamond-only | `enterpriseAdvanceGuard` on `/transfers`, `/refunds` | Gated | `0163` | `phase2b2` PASS | `COMPLETE` *(per approved decision)* |
| Decision 3: Accounting close Silver/Gold/Diamond split | Uses `finance.budgets` & `finance.journal_approvals` only | Existing UI | No `finance.period_close` key | Not implemented | `NOT IMPLEMENTED` |
| Decision 4: Malawi tax terminology (`1099`) & MRA review | `/reports/vendor-1099-summary` still named `1099` | Unlocalized | N/A | N/A | `NOT IMPLEMENTED` |
| Decision 5: Reseller permits (Diamond-only) | Backend gated (`customers.reseller_permits`) | Incomplete per decision register | `0172` | Backend gate tested | `PARTIALLY COMPLETE` |
| Decision 6: Scoped historical read-only post-downgrade | Not implemented | Not implemented | No policy flags | None | `NOT IMPLEMENTED` |
| Subscription invoice generation & idempotency | Complete (`new`, `renewal`, `upgrade_proration`) | Complete | `0163`, `0173`, `0176`, `0177`, `0178` | PGlite PASS; PG16 `DEFERRED` | `IMPLEMENTED BUT UNVERIFIED` |
| Platform seller profile & immutable snapshots | Complete (`SELLER_PROFILE_INCOMPLETE` fail-closed) | Complete (`PlatformSellerProfileSection`) | `0177`, `0178` trigger | 9/9 PGlite PASS; PG16 `DEFERRED` | `IMPLEMENTED BUT UNVERIFIED` |
| Subscription invoice PDF downloads | Complete (open, paid, void, upgrade) | Complete (tenant & platform) | Reads immutable snapshots | 9/9 PGlite + Vitest PASS | `IMPLEMENTED BUT UNVERIFIED` |
| Manual payment submission & verification | Complete (lock order, exact BigInt match, dup-ref block, void, reject-path symmetry) | Complete (`TenantBillingWorkspaceSection`, `PlatformPaymentsSection`) | `0163`, `0170`, `0171` | PGlite + Vitest + Phase 7A PASS; PG16 `DEFERRED` | `IMPLEMENTED BUT UNVERIFIED` |
| Payment evidence upload & integrity check | Complete (PDF/PNG/JPEG/WebP ≤10 MB, SHA-256, `nosniff`, `private, no-store`, `PAYMENT_EVIDENCE_INTEGRITY_FAILED`) | Complete | `stored_files` (`fileVault.ts`) | PGlite + Vitest + Phase 7A PASS | `IMPLEMENTED BUT UNVERIFIED` *(**Finding I** fixed in Phase 7A; Supabase storage unverified on staging)* |
| Automated payment gateway integration | None (manual bank/mobile-money only) | None | None | None | `DEFERRED` *(out of scope to date)* |
| Refunds / reversals / chargebacks on subscription payments | None (only `void` on unpaid/rejected invoices) | None | None | None | `NOT IMPLEMENTED` |
| Standalone payment receipt PDF | None (paid invoice PDF only) | None | None | None | `NOT IMPLEMENTED` |
| Upgrades & proration | Complete for single running period; **prepaid future period fails closed (`409`)** | Complete (`TenantPlansSection`) | `0173` + metadata snapshot | `phase5c` 6/6, `stale-invoice` 11/11 PASS | `PARTIALLY COMPLETE` *(multi-period policy Option A active; B/C/D undecided)* |
| Scheduled downgrades | Complete (`read_only` & elevation blocked) | Complete | `pending_plan_id`, `pending_change_effective_at` | PGlite + Vitest PASS | `IMPLEMENTED BUT UNVERIFIED` |
| Platform administration | Complete (6 tabs: Overview, Tenants, Plans, Payments, Seller profile, Audit log) | Complete (`PlatformSubscriptionsDashboard`) | `0175`, `0177` | 23/23 Vitest + PGlite + Phase 7A PASS | `IMPLEMENTED BUT UNVERIFIED` *(**Findings C, D, F, K** fixed in Phase 7A)* |
| Company billing administration & delegation | Complete (`requireBillingAuthority`, owner/billing admin split, re-grant attribution) | Complete (`TenantBillingPage` + `BillingAdminsPanel`) | `company_billing_admins` (`0163`) | 20/20 + 3/3 Vitest + PGlite + Phase 7A PASS | `IMPLEMENTED BUT UNVERIFIED` *(**Finding G** fixed in Phase 7A)* |
| Lifecycle & payment notifications (email/in-app) | **None** in `subscriptionService`/`subscriptionRoutes`/`scheduler` | None | General `email_log` exists, unused by billing | None | `NOT IMPLEMENTED` |
| Immutable subscription audit trail | Complete (`trg_sub_audit_immutable`, `FORCE RLS`, `PAYMENT_EVIDENCE_INTEGRITY_FAILED`) | Complete (`PlatformAuditSection`) | `0163` | Verified in PGlite + Phase 7A | `IMPLEMENTED BUT UNVERIFIED` *(**Finding I** fixed in Phase 7A)* |

---

## 4. Outstanding Work Register

### P0 — Critical Production or Financial Security Blockers

| ID | Description | Business Impact | Technical Impact | Affected Files / Modules | Dependencies | Recommended Resolution | Acceptance Criteria |
| --- | --- | --- | --- | --- | --- | --- | --- |
| **SUB-P0-01** | **Real PostgreSQL 16 verification unexecuted on current HEAD (`0174`–`0178`)** | Silent race conditions, deadlocks, RLS regressions, or trigger failures could corrupt financial settlement in prod. | Single-connection PGlite cannot test real multi-session locking or Postgres role/RLS behavior. | `.github/workflows/phase2b1-pg-concurrency.yml`, `.github/workflows/phase2b2-pg-migration.yml`, `tests/subscriptions/phase2b1-payment-concurrency.pg.test.ts`, `tests/subscriptions/phase2b2-migration-0172.pg.test.ts` | Ephemeral PG16 CI or disposable Docker PG16 | Run both PG16 workflows on current HEAD with `REQUIRE_TEST_POSTGRES=1`; bump concurrency suite target from `'0176'` to `'0178'` and fix `0172–0177` workflow step labels. | 10/10 concurrency scenarios and `0172`–`0178` UP/idempotent/DOWN/re-UP pass on real PostgreSQL 16. |
| **SUB-P0-02** | **Commercial MWK plan pricing & seller profile not configured for launch** | Customers cannot subscribe or pay; all self-service invoices fail closed (`409 PLAN_PRICE_NOT_CONFIGURED` / `409 SELLER_PROFILE_INCOMPLETE`). | Seeded `0.00` prices and empty `platform_seller_profiles` singleton block checkout by design. | `subscription_plans` rows; `platform_seller_profiles` table; `PlatformPlansSection.tsx`, `PlatformSellerProfileSection.tsx` | Management pricing & legal/bank approval | Configure approved MWK Silver/Gold monthly & annual prices (confirm Diamond quote-only) and populate Platform Seller Profile with verified legal name, address, phone, email, TPIN, and bank/mobile-money instructions on staging/prod. | Staging `launchReadiness.unpricedActivePlansCount === 0`, seller profile `isComplete === true`, and sample invoice PDF renders frozen seller details. |
| **SUB-P0-03** | **Production payment evidence storage & backup verification** | Local ephemeral disk loses uploaded payment proof slips across container restarts/replicas, breaking auditability and disputes. | `fileVault.ts` already supports `storageKind: 'supabase'`, but live bucket policies, backup, and runtime config are unverified. | `src/server/services/fileVault.ts`, deployment config | Staging Supabase private bucket + env vars | Enable private Supabase Storage bucket in staging/prod, verify private RLS/access policy, checksum round-trip, and restore drill. | Evidence upload/download round-trips with `storage_kind = 'supabase'`, SHA-256 verified, zero public URL exposure. |

### P1 — Essential Commercial Functionality

| ID | Description | Business Impact | Technical Impact | Affected Files / Modules | Dependencies | Recommended Resolution | Acceptance Criteria |
| --- | --- | --- | --- | --- | --- | --- | --- |
| **SUB-P1-01** | **Multi-period prepaid upgrade pricing policy (Finding J long-term decision)** | Prepaid renewal customers cannot self-service upgrade (currently fail-closed `409 PREPAID_RENEWAL_UPGRADE_REQUIRES_REVIEW`). | Single-window `subscriptions` table has no prepaid-cycle ledger; Option A safe guard is active. | `subscriptionService.ts`, `subscriptionRoutes.ts`, `TenantPlansSection.tsx` | Owner choice of Option A, B, C, or D (`PHASE5C_FINDING_J_REMEDIATION.md`) | Record explicit decision. If keeping Option A, add tailored tenant guidance CTA; if B/C/D, design prepaid-period ledger migration + proration formula + tests. | Policy documented, backend & UI aligned, zero prepaid-day loss proven on PG16. |
| **SUB-P1-02** | **Automated subscription & payment notifications** | Tenants receive zero alerts for trial ending, grace period, read-only transition, payment approval, or payment rejection (with reason). | `scheduler.ts` has `email_log`/nodemailer infra, but billing emits zero notification events. | `src/server/services/subscriptionService.ts`, `src/server/scheduler.ts`, notification templates | SMTP/email provider config | Enqueue idempotent notifications on trial T-3/T-1, grace entered, read-only entered, invoice issued, payment approved, and payment rejected. | Notifications queued once per event, tested in PGlite, delivery logged without leaking secrets. |
| **SUB-P1-03** | **Decision 3: `finance.period_close` entitlement differentiation** | Silver cannot perform year-end period lock without Gold `finance.budgets`; Gold/Diamond close differentiation does not match approved commercial register. | `accountingRoutes.ts:98-105` gates period close/reopen on `finance.budgets` and checklists on `finance.journal_approvals`. | New migration, `entitlements.ts`, `src/server/routes/accountingRoutes.ts` | None | Introduce `finance.period_close` entitlement per approved Decision 3 while keeping universal GL integrity ungated. | Silver allows year-end lock only; Gold allows monthly close/reopen; Diamond adds approvals/checklists; PGlite tests pass. |
| **SUB-P1-04** | **Decision 4: Malawi tax terminology (`1099`) & MRA compliance review** | US `1099` label damages credibility and risks false compliance claims in Malawi. | `/reports/vendor-1099-summary` still exposed with US terminology. | `src/server/routes/complianceRoutes.ts`, `complianceService`, frontend tax views | MRA compliance review | Rename labels/docs cleanly (with backward-compatible API deprecation if needed) and verify calculations with MRA guidance. | Zero misleading US `1099` labels in UI; compliance disclaimer/verification recorded. |
| **SUB-P1-05** | **Platform lifecycle status derivation consistency (Findings D, E, K)** | Unsynced DB `status` causes `platformCancelSubscription` to re-cancel already-expired rows, `platformReactivateSubscription` to reject unsynced `read_only` rows, expired trials to show preview plan features, and stale admin filters/counts. | Raw `cur.status` / `s.status` checked instead of `deriveEffectiveSubscriptionStatus()`. | `subscriptionService.ts` (lines 3511-3512, 4262-4275, 4335-4355, 4425-4430, 4488, 4616, 4690-4703), `entitlements.ts:311`, `subscriptionRoutes.ts:1189-1201, 2201` | Product confirmation for Finding E (`usePreview` during grace) | Route platform lifecycle actions and filters through `deriveEffectiveSubscriptionStatus` (matching Phase 5A tenant hardening). | Regression tests cover unsynced expired trial, unsynced `read_only`, and unsynced `cancelled` rows across all platform endpoints. |
| **SUB-P1-06** | **Payment refunds / reversals & manual reconciliation SOP** | No system workflow exists for overpayments, wrong-bank refunds, or erroneous approvals on subscription payments. | `subscription_payment_submissions` only transitions `pending_verification -> approved | rejected`. | `subscriptionService.ts`, `subscriptionRoutes.ts`, `PlatformPaymentsSection.tsx` | Finance/ops SOP decision | Document manual reconciliation SOP; add controlled refund/reversal workflow or explicit credit-note model if approved. | Approved payments reconciled daily; erroneous payment reversals leave immutable audit trail. |
| **SUB-P1-07** | **Playwright browser E2E verification (`subscription-e2e.browser.ts`)** | Critical UI flows (login → invoice PDF → evidence upload → platform approve) lack verified real-browser run on current HEAD. | Chromium binary unavailable in this container. | `tests/subscriptions/subscription-e2e.browser.ts`, CI workflow | CI Playwright browser install | Run `npm run build && npx tsx tests/subscriptions/subscription-e2e.browser.ts` in CI on current HEAD. | E2E suite exits 0 against built SPA + isolated backend. |
| **SUB-P1-08** | **Other Phase 5A open policy decisions** | Ambiguity on grace-period renewal anchor, rejected payment ref reuse, self-service cancellation undo, and custom billing cycles. | Current behaviors are safe defaults but undocumented as final policy. | `PHASE5A_BUSINESS_DECISIONS.md` | Management sign-off | Record owner decisions for items 2–5 in `PHASE5A_BUSINESS_DECISIONS.md`. | Signed decision record checked into `docs/subscriptions/`. |

### P2 — Important Operational Improvements

| ID | Description | Business Impact | Technical Impact | Affected Files / Modules | Dependencies | Recommended Resolution | Acceptance Criteria |
| --- | --- | --- | --- | --- | --- | --- | --- |
| **SUB-P2-01** | **Dedicated tamper-alert audit event on evidence SHA-256 failure (Finding I)** | Security incidents on corrupted/tampered payment slips do not emit an audit trail alert. | Both evidence routes return `409 EVIDENCE_INTEGRITY_FAILURE` and skip `PAYMENT_EVIDENCE_VIEWED`, but write no failure event. | `src/server/routes/subscriptionRoutes.ts` (lines 827-832, 2123-2125) | Confirm event name | Emit append-only `PAYMENT_EVIDENCE_INTEGRITY_FAILED` event (tenant & platform routes) and alert on occurrence. | Tampered download writes 1 failure audit row and 0 view rows. |
| **SUB-P2-02** | **Platform KPI & override count accuracy (Findings C & F)** | Platform overview shows rejected invoices differently from tenant UI (`C`) and counts expired overrides in `overrideActiveCount` (`F`). | `subscriptionService.ts:3526` excludes `'rejected'`; line `3572` omits `admin_override_expires_at` check. | `src/server/services/subscriptionService.ts`, `PlatformOverviewSection.tsx` | Product confirmation for Finding C | Filter `overrideActiveCount` to unexpired overrides (optionally add `expiredOverrideCount`); align or split `rejectedInvoiceCount` / `rejectedAmount`. | Overview KPIs match active override resolution and tenant rejected-invoice counts. |
| **SUB-P2-03** | **Add-on SKU catalogue, billing & activation (`printing.exams.basic`)** | Gold tenants cannot purchase optional `printing.exams.basic` add-on online; platform cannot sell add-ons via self-service. | `subscription_addons` has `0` rows and zero CRUD/invoice/activation paths. | New migration + `subscriptionService.ts` + `subscriptionRoutes.ts` + UI | Management SKU & pricing decision | Implement add-on CRUD, invoicing, activation on payment approval, and UI toggle once pricing is approved. | Gold tenant can purchase, pay, and activate `printing.exams.basic` add-on with audit trail. |
| **SUB-P2-04** | **Decision 6: Historical read-only access after cross-tier downgrade** | Downgraded tenants may lose visibility into historical premium records they are legally required to retain. | No scoped read-only bypass for legacy premium records exists. | `entitlements.ts`, premium route modules | Policy detail per module | Implement scoped read-only access to pre-downgrade records while blocking create/edit/approve/delete/analytics. | Downgraded tenant can view/export historical records but gets `403` on mutations. |
| **SUB-P2-05** | **Decision 5: Reseller permits UI & operational completion** | Diamond capability is backend-gated but lacks complete UI/workflow. | Route gated at `salesRoutes.ts:184`. | Reseller permits frontend & docs | None | Complete UI/workflow before marketing reseller permits in Diamond. | End-to-end Diamond reseller permit workflow verified. |
| **SUB-P2-06** | **Documentation reconciliation & missing Phase 4 archival** | Engineers/reviewers cannot trust `docs/subscriptions/` because Phase 6, Batch 1–2b, Audit Findings 1–4, and `0177`–`0178` are undocumented. | Multiple docs describe pre-fix states (e.g., Phase 5C cites Findings A/B as open and `0176` as latest). | `docs/subscriptions/` | None | Adopt this audit as baseline, add brief closeout notes for Batch 1–2b & Phase 6, and archive/supersede missing Phase 4 reports. | Docs accurately match codebase and migration `0178`. |
| **SUB-P2-07** | **Billing admin re-grant metadata (`Finding G`) & workflow label polish** | Re-granting a revoked billing admin retains stale `granted_by`; CI workflow step labels say `0172–0177` instead of `0172–0178`. | `subscriptionService.ts:3313-3316`; `.github/workflows/phase2b1-pg-concurrency.yml:79`, `phase2b2-pg-migration.yml:66`. | Same files | None | Update `granted_by` on conflict when `EXCLUDED.is_active = TRUE`; update workflow labels to `0172–0178` and bump concurrency suite target to `'0178'`. | Clean metadata and accurate CI labels. |
| **SUB-P2-08** | **Monitoring, alerting & React test warning cleanup** | Ops lacks automated alerting on `5xx`, pending payment queue age, and scheduler sync lag. | Pre-existing React `act(...)` stderr warning in `TenantBillingPage.test.tsx`. | Ops telemetry config; `TenantBillingPage.test.tsx` | Hosting platform | Add alerts on `/api/subscriptions/*` & `/api/platform/*` `5xx`, sync job failures, and aged pending payments; wrap test state updates in `act()`. | Alerts verified in staging; clean test stderr. |

### P3 — Enhancements & Optimization

| ID | Description | Business Impact | Technical Impact | Affected Files / Modules | Dependencies | Recommended Resolution | Acceptance Criteria |
| --- | --- | --- | --- | --- | --- | --- | --- |
| **SUB-P3-01** | **Diamond custom quotation module** | Streamlines enterprise sales beyond manual email/platform activation. | No quotation table/API/UI exists. | New migration, service, routes, UI | Commercial quote process spec | Build quote request → approval → convert-to-invoice flow. | Full quote lifecycle audited and tested. |
| **SUB-P3-02** | **Self-service extra-seat purchasing & proration** | Allows growing tenants to add seats without admin override. | Currently `extra_seats` is platform-override only. | `subscriptionService.ts`, `TenantPlansSection.tsx` | Seat pricing & proration rules | Add seat-pack invoice type & activation logic. | Paid seat additions increment allowance cleanly. |
| **SUB-P3-03** | **60-day price-change notice & grandfathering** | Protects existing subscriber trust on future price revisions. | `PATCH /platform/plans/:planId` mutates prices immediately. | New price-schedule table + scheduler | Governance policy | Add effective-date price schedules and subscriber notice workflow. | Existing subscribers retain grandfathered rate until effective date. |
| **SUB-P3-04** | **Standalone payment receipt PDF** | Customers may prefer a separate payment receipt in addition to the `PAID` invoice PDF. | `subscriptionInvoicePdfService.ts` generates invoice PDFs only. | `subscriptionInvoicePdfService.ts`, `subscriptionRoutes.ts` | None | Add receipt PDF rendering linked to approved `subscription_payment_submissions`. | Downloadable receipt PDF with payment ref, method, verified date, and snapshot details. |
| **SUB-P3-05** | **Automated payment gateway integration** | Reduces manual verification overhead at scale. | Manual bank/mobile-money workflow only. | Future gateway service + webhook routes | Business decision + provider account (e.g., PayChangu/Flutterwave/Stripe) | Design webhook-verified settlement feeding into existing idempotent activation path. | Zero bypass of ledger/idempotency rules. |

---

## 5. Security and Financial Integrity Findings

### Verified Strong Controls (Confirmed in Source Code)
- **Authorization & role separation:** All `/api/platform/*` routes sit behind `requireAuth`, `csrfProtection`, and `requirePlatformAdmin`. Tenant billing mutations enforce `requireBillingAuthority` (checking live active `company_billing_admins`, active/unrevoked/unexpired `company_memberships`, and active `users`). Revocation takes effect immediately.
- **Tenant & system-table isolation:** Migration `0174` enforces `USING (app_rls_allowed(company_id)) WITH CHECK (app_rls_allowed(company_id))` on `subscriptions`. Migrations `0175` and `0177` enforce `FORCE ROW LEVEL SECURITY` (`app.bypass_rls = 'on'`) and `REVOKE ALL` from `pms_app_role`, `anon`, and `authenticated` on `platform_admin_idempotency` and `platform_seller_profiles`.
- **Payment & invoice settlement integrity:** Global lock order (`#0 advisory -> #1 invoice -> #2 submission -> #3 subscription`), partial unique indexes (`uq_sub_pay_one_pending_per_invoice`, `uq_sub_pay_one_approved_per_invoice`, `uq_sub_pay_company_idempotency`, `uq_sub_pay_normalized_ref`, `uq_sub_invoice_upgrade_idempotency`, `uq_sub_invoice_standard_idempotency`), SHA-256 idempotency payload fingerprinting, and exact BigInt amount checks.
- **Audit & snapshot immutability:** `trg_sub_audit_immutable` (`0163`) blocks `UPDATE`/`DELETE` on `subscription_audit_events`. `trg_subscription_invoice_snapshot_immutable` (`0178`) blocks mutation of invoice snapshot columns once set while allowing status transitions (`open -> paid | void | rejected`).
- **Evidence security:** Upload validates MIME type (`PDF/PNG/JPEG/WebP`), non-empty, ≤10 MB, SHA-256 hashes bytes, stores before DB commit (cleans up on failure), and streams downloads with `X-Content-Type-Options: nosniff`, `Cache-Control: private, no-store`, sanitized filename, and SHA-256 verification before emitting `PAYMENT_EVIDENCE_VIEWED`.
- **Financial transition safety:** Server-derived pricing only; zero-priced plans fail closed; quote-only plans require explicit `allowQuoteOnly: true` + reason by Platform Admin; unpaid downgrades and `read_only` downgrades blocked; `RENEWAL_PLAN_MISMATCH`, `SUBSCRIPTION_ALREADY_ACTIVE`, `UPGRADE_PLAN_NOT_HIGHER`, `UPGRADE_CYCLE_MISMATCH`, and `PREPAID_RENEWAL_UPGRADE_REQUIRES_REVIEW` roll back atomically inside the `FOR UPDATE` transaction.
- **No secret exposure or unsafe SQL:** Parameterized queries verified across inspected subscription services/routes; no hardcoded credentials found in inspected files.

### Reconciliation of Findings A–K Against Current Source Code

| Finding | Original Severity | Current Status in Source Code | Evidence |
| --- | --- | --- | --- |
| **A** | Medium | **FIXED** *(minor label drift to `0177` vs `0178`)* | `.github/workflows/phase2b1-pg-concurrency.yml` triggers on `entitlements.ts`, `platformSellerProfileService.ts`, and `db/migrations/**`; `phase2b1-payment-concurrency.pg.test.ts:354` targets `'0176'`. |
| **B** | Medium | **FIXED** *(PG16 execution still `BLOCKED`)* | `phase2b1-payment-concurrency.pg.test.ts` now contains Scenarios 8 (`0176`), 9 (suspend vs submit), and 10 (stale upgrade vs early renewal). |
| **C** | Low–Medium | **FIXED (Phase 7A)** | `getPlatformSubscriptionOverview` includes `'rejected'` in `outstandingInvoices` (`rejectedCount`, `rejectedAmount`, aligned `totalCount`); `verifyManualPayment` reject branch guards void/cancelled invoices and asserts `rowCount === 1`. |
| **D** | Low–Medium | **FIXED (Phase 7A)** | All 6 platform lifecycle methods evaluate `deriveEffectiveStatusFromRow(cur, now)` and audit both `status` and `storedStatus`. |
| **E** | Low–Medium | **FIXED (Phase 7A)** | `entitlements.ts` `usePreview` now checks `derived.status === 'trial'` and reuses `isAdminOverrideExpired`. |
| **F** | Low | **FIXED (Phase 7A)** | `getPlatformSubscriptionOverview` counts `overrideActiveCount` only via `isAdminOverrideEffective(...)` and reports `overrideExpiredCount` separately. |
| **G** | Low | **FIXED (Phase 7A)** | `setBillingAdmin` updates `granted_by`/`granted_at` on re-grant and logs full `previousState`/`newState`/`isRegrant`. |
| **H** | Low | **FIXED (+ Phase 7A reject symmetry)** | Both approve and reject paths assert `updInv.rowCount === 1` and throw `409 INVOICE_STATE_CONFLICT` on mismatch. |
| **I** | Low | **FIXED (Phase 7A)** | Both tenant & platform evidence routes emit append-only `PAYMENT_EVIDENCE_INTEGRITY_FAILED` (safe metadata only) before returning `409 EVIDENCE_INTEGRITY_FAILURE`. |
| **J** | HIGH | **SAFE-GUARDED** *(policy open)* | Fail-closed `409 PREPAID_RENEWAL_UPGRADE_REQUIRES_REVIEW` + `expectedPeriodEnd` + `UPGRADE_WOULD_SHORTEN_PAID_PERIOD` protect 100% of prepaid time. Long-term Option A/B/C/D owner decision remains open. |
| **K** | Low | **FIXED (Phase 7A)** | `deriveEffectiveStatusSql`, `deriveEffectiveStatusFromRow`, and `countActiveSubscribersByPlan` drive `/platform/companies` filter/sort/enrichment, `/platform/plans`, and overview `planDistribution`. |

### Additional Migration Safety Observations
- All migrations `0163`, `0170`–`0178` have matching `.up.sql` and `.down.sql` files.
- `0170` partial unique indexes intentionally fail loudly if pre-existing duplicate approved/pending rows exist — run duplicate pre-flight query before production cutover.
- `0177` intentionally seeds **zero** rows in `platform_seller_profiles` and leaves legacy invoice snapshots `NULL`.
- `0178` immutability trigger allows legacy `NULL` invoices to be snapshotted once and blocks any subsequent snapshot mutation while keeping `status`, `paid_at`, and void metadata updatable.
- **`0163` `.down.sql` is destructive** if run in production (drops subscription tables & audit history). Require verified backup/PITR before migration execution.

---

## 6. Testing and CI Status

### A. Tests Executed LIVE During This Audit (Current HEAD)

**Frontend Vitest Suites — 4/4 Files, 52/52 Tests PASS** *(re-verified post-Phase 7B.2)*
- `src/components/subscription/TenantBillingPage.test.tsx` — **PASS** *(note: emits pre-existing React `act(...)` stderr warning in `SubscriptionEnforcementBanner` test)*
- `src/components/admin/platform/PlatformSubscriptionsDashboard.test.tsx` — **PASS** *(includes Phase 7B.1 and Phase 7B.2 storage-readiness/probe UI tests)*
- `src/context/EntitlementsContext.test.tsx` — **PASS**
- `src/components/subscription/BillingAdminsPanel.test.tsx` — **PASS**

**Backend PGlite Suites — 20/20 Files PASS (100% exit code `0`, re-verified post-Phase 7B.2)**

| Suite | Result |
| --- | --- |
| `tests/subscriptions/phase7b2-payment-infrastructure.test.ts` | **PASS (0–10)** |
| `tests/subscriptions/phase7b1-commercial-configuration.test.ts` | **PASS (0–9)** |
| `tests/subscriptions/phase7a-engineering-hardening.test.ts` | **PASS (7/7)** |
| `tests/subscriptions/subscription-phase1.test.ts` | **PASS (13/13)** |
| `tests/subscriptions/phase1-critical-hardening.test.ts` | **PASS (6/6)** |
| `tests/subscriptions/phase2-platform-admin.test.ts` | **PASS (6/6)** |
| `tests/subscriptions/phase2b1-payment-integrity.test.ts` | **PASS (11/11)** |
| `tests/subscriptions/phase2b2-entitlement-enforcement.test.ts` | **PASS (11/11)** |
| `tests/subscriptions/phase2b2-1-reconciliation.test.ts` | **PASS (6/6)** |
| `tests/subscriptions/phase2b3-p0-hardening.test.ts` | **PASS (6/6)** |
| `tests/subscriptions/phase5a-backend-gap-closure.test.ts` | **PASS (8/8)** |
| `tests/subscriptions/phase5c-prepaid-period-protection.test.ts` | **PASS (6/6)** |
| `tests/subscriptions/phase6-launch-readiness.test.ts` | **PASS (6/6)** |
| `tests/subscriptions/audit-findings-1-to-4.test.ts` | **PASS (exit 0)** |
| `tests/subscriptions/batch1-fixes.test.ts` | **PASS (4/4)** |
| `tests/subscriptions/batch2-invoice-pdfs.test.ts` | **PASS (9/9)** |
| `tests/subscriptions/batch2b-seller-profile-and-snapshots.test.ts` | **PASS (9/9)** |
| `tests/subscriptions/billing-admin-delegation.test.ts` | **PASS (exit 0)** |
| `tests/subscriptions/repro-stale-silver-renewal-after-gold-upgrade.test.ts` | **PASS (6/6)** |
| `tests/subscriptions/stale-invoice-hardening.test.ts` | **PASS (11/11)** |

### B. Suites NOT Executed / BLOCKED in This Environment

| Suite | Status | Reason |
| --- | --- | --- |
| `tests/subscriptions/phase2b1-payment-concurrency.pg.test.ts` (10 scenarios, targets `'0176'`) | **`BLOCKED`** | `psql`, `postgres`, `docker`, and `TEST_POSTGRES_URL` are absent in this container. PGlite serializes single-connection queries and is NOT a valid substitute. |
| `tests/subscriptions/phase2b2-migration-0172.pg.test.ts` (migrations `0172`–`0178`) | **`BLOCKED`** | Same — requires real disposable `postgres:16` database. |
| `tests/subscriptions/subscription-e2e.browser.ts` | **NOT EXECUTED** | Playwright Chromium browser binary is not installed in this container. |

### C. Historical CI Status (NOT Proof of Current HEAD)
- `.git` and GitHub API access are unavailable in this environment, so live CI status for current HEAD is **`UNVERIFIED`**.
- Historical CI docs report `19` pre-existing non-subscription baseline failures on earlier `main` commits (`phase2b2-2-release-acceptance.md`, `phase2b3-p0-hardening-report.md`). Those unrelated suites were not re-run in this subscription-scoped audit.
- Historical PG16 CI runs (`51827539080`/`51827539044` on PR #2; `51915097163`/`51915097173` on PR #4 SHA `04c02a9`) **predate** migrations `0174`–`0178` and Scenarios 8–10.

### D. Notable Coverage Gaps
- Real multi-session PostgreSQL 16 concurrency coverage for `0177`–`0178` (seller profile snapshot creation/immutability) and platform invoice `void` idempotency.
- No tests exist for lifecycle/payment notifications, add-on purchase/activation, extra-seat purchase, Diamond quotes, `finance.period_close`, or cross-tier downgrade historical read-only access (features not yet built).
- No live staging test of Supabase Storage private bucket evidence upload/download/restore.

---

## 7. Commercial Readiness Scorecard

| Area | Score (/10) | Reasoning |
| --- | --- | --- |
| **Subscription foundation** | **8.5 / 10** | Solid 1:1 schema, RLS `WITH CHECK`, trial abuse protection, billing authority split, and clean migrations `0163`/`0174`. Deducted 1.5 for unverified PG16 on current HEAD. |
| **Plan and pricing management** | **4.5 / 10** | Platform CRUD, annual 10× override audit, and fail-closed zero-price guard work well — but **MWK prices are all `0.00` placeholders**, no add-on SKUs exist, no price-change notice/grandfathering exists, and no Diamond quote flow exists. |
| **Entitlement enforcement** | **8.0 / 10** | ~45/56 route files gated with `requireEntitlement()`, universal GL protections intact, `printing.exams.basic` and Customer Advance refunds properly default-denied. Deducted for missing `finance.period_close` (Decision 3), Finding E (`usePreview`), and unimplemented Decision 6. |
| **Billing** | **7.5 / 10** | Strong invoicing, server-side pricing, idempotency (`0173`, `0176`), fail-closed seller profile gate (`0177`), immutable snapshots (`0178`), void workflow, and PDF rendering. Deducted for empty production seller profile, no standalone receipt PDF, and no price-change scheduling. |
| **Payments** | **6.5 / 10** | Exceptional manual-payment anti-fraud, locking, and idempotency engineering. Deducted heavily because it is manual-only (no payment gateway), lacks refund/reversal workflows, lacks tamper-alert audit event (Finding I), and evidence object storage is unverified on staging. |
| **Subscription lifecycle** | **7.5 / 10** | Trial, grace, read-only, cancellation, suspension, and scheduler sync work well on tenant side. Deducted for Finding D (raw DB status in platform actions), Finding E, Finding K, lack of self-service cancel-undo policy, and zero automated lifecycle notifications. |
| **Upgrade and downgrade management** | **7.0 / 10** | Shared `evaluatePlanTransitionEligibility`, stale-invoice hardening, `read_only` downgrade block, and Phase 5C prepaid-period fail-closed guard are very strong. Deducted because multi-period prepaid upgrades still block self-service (policy Option A/B/C/D undecided) and Decision 6 historical read-only is missing. |
| **Administration** | **8.0 / 10** | Full 6-tab platform dashboard + tenant billing admin delegation panel with RBAC and audit trail. Deducted for open Findings C, D, F, G, K and missing operational monitoring/alerts. |
| **Frontend experience** | **8.0 / 10** | Comprehensive, well-tested tenant and platform UIs including PDF downloads, seller profile editor, invoice voiding, billing admin delegation, and live enforcement banner. Deducted for missing add-on/quote/notification UX and unexecuted browser E2E on current HEAD. |
| **Security and financial integrity** | **8.5 / 10** | Excellent RLS, least-privilege system tables, append-only audit trigger, immutable invoice snapshots, BigInt money math, CSRF/RBAC, and SHA-256 evidence checks. Deducted for Finding I, Finding D, and unverified PG16 on `0174`–`0178`. |
| **Automated testing** | **7.5 / 10** | 17/17 PGlite suites and 4/4 Vitest suites (49/49) pass live — unusually high test discipline. Deducted because real PG16 suites (`0172`–`0178` & 10-scenario concurrency) are `BLOCKED` and browser E2E was not executed here. |
| **Production readiness** | **4.0 / 10** | Cannot launch commercially today: zero configured MWK pricing, unseeded seller profile, unverified PG16 on current HEAD, unverified durable evidence storage, zero automated customer notifications, missing Malawi tax localization, and open commercial policies. |

---

## 8. Recommended Remaining Implementation Roadmap

*(Ordered strictly by dependency and business risk. Completed and verified work is NOT repeated.)*

### Phase 7A Engineering Hardening — **Local Verification Complete (PG16 Deferred)**
- **Completed in Phase 7A:** Findings **C, D, E, F, G, I, K**, plus **Finding H reject-path symmetry**, targeted regression suite (`phase7a-engineering-hardening.test.ts`, 7/7 PASS), `tsc --noEmit` (PASS), and `vite build` (PASS). See `docs/subscriptions/PHASE_7A_ENGINEERING_HARDENING_REPORT.md`.
- **Remaining in Verification Gate (`DEFERRED — POSTGRESQL 16 VERIFICATION PHASE`):** Bump PG16 workflow labels to `0172–0178` and concurrency test target to `'0178'`, execute both real PG16 workflows + Playwright E2E in CI, and clean the pre-existing React `act(...)` test warning.

### **Phase 7B: Commercial Launch Configuration & Operational Readiness**
- **Phase 7B.1 (Commercial Configuration Foundation) — Local Verification Complete:** Added `pricingStatus`/`isFreePlan: false`/`supportedBillingCycles`, `evaluateCommercialReadiness` + `GET /api/platform/commercial-readiness`, Diamond quote-only exit guard, plan audit `features` diff, authoritative invoice currency, seller profile `invoiceConfig`/`auditEvents`/reason validation, minimal admin UI updates, and regression suite (`phase7b1-commercial-configuration.test.ts`). See `docs/subscriptions/PHASE_7B_1_COMMERCIAL_CONFIGURATION_REPORT.md`.
- **Phase 7B.2 (Durable Private Payment Infrastructure) — Local Verification Complete:** Hardened private payment-evidence upload validation (magic bytes + linear base64 check), opaque UUID storage keys, upload quota pre-check & optional `Idempotency-Key` dedup, timeout/outage classification (`503`/`504`), constant-time SHA-256 verification, 7-state `evaluateStorageReadiness` + metadata-only `getBucket` privacy probe, non-destructive dry-run consistency diagnostics, platform-admin readiness/probe API & minimal UI controls, and regression suite (`phase7b2-payment-infrastructure.test.ts`, PASS 0–10). See `docs/subscriptions/PHASE_7B_2_PAYMENT_INFRASTRUCTURE_REPORT.md`. Live Supabase Storage bucket probe remains **not executed** (no credentials/bucket in container).
- **Phase 7B.3 (Operational Notifications) — Implementation Complete with Limitations (Live SMTP Unverified):** Reused migration `0179_subscription_notification_outbox` (`FORCE ROW LEVEL SECURITY`, unique `idempotency_key`, lease recovery, bounded exponential backoff), `subscriptionNotificationService.ts` (`SAVEPOINT`-isolated enqueue, all 20 lifecycle/payment/invoice templates, header/HTML escaping, payload allowlist, secret redaction, SMTP acceptance verification), scheduler wiring, platform-admin `/api/platform/notifications/*` APIs, and `PlatformNotificationsSection.tsx` (fixed `ModalShell` / `InlineAlert` imports). Wired missing platform lifecycle emitters (`platformActivateSubscription` existing row, `platformRenewSubscription`, `platformSuspendSubscription`, `platformReactivateSubscription`, `platformCancelSubscription`, `platformAssignSubscriptionPlan` upgrade), fixed misplaced duplicate blocks & TS errors, fixed expired-trial `grace` status parity (`COALESCE(current_period_end, trial_ends_at)`), and added `phase7b3-operational-notifications.test.ts` (sections 0–7 PASS) + `PlatformNotificationsSection.test.tsx` (PASS). See `docs/subscriptions/PHASE_7B_3_OPERATIONAL_NOTIFICATIONS_REPORT.md`. Live SMTP delivery remains **unverified** (no credentials in container).
- **Remaining in Phase 7B:** Business owner signs off MWK Silver/Gold pricing, Diamond quote-only status, Malawi tax treatment (`pending_business_confirmation`), `PHASE5A_BUSINESS_DECISIONS.md` items 2–5, and Finding J Option A/B/C/D. Populate `platform_seller_profiles` on staging/prod, configure & run live probe on private Supabase Storage bucket (`SUPABASE_URL`, `SUPABASE_SECRET_KEY`, `SUPABASE_STORAGE_BUCKET`), configure & verify live SMTP delivery (`SMTP_*`), execute PG16 verification (including `0179`), document manual payment reconciliation & reversal SOP, and configure ops alerts (`5xx`, scheduler lag, pending payment age, `PAYMENT_EVIDENCE_INTEGRITY_FAILED`).
- **Dependencies:** Management commercial decisions, SMTP credentials, & staging Supabase environment.
- **Expected Outcome:** First real staging end-to-end paid subscription dry-run succeeds with frozen PDF snapshots, durable evidence storage, and live email notifications.

### **Phase 7C: Commercial Compliance & Tax Localization**
- **Scope:** Decision 3 (`finance.period_close` entitlement), Decision 4 (Malawi tax `1099` relabeling + MRA review), and Decision 6 (scoped historical read-only post-downgrade). *(Automated idempotent billing/lifecycle notifications completed in Phase 7B.3.)*
- **Dependencies:** MRA compliance review; Phase 7B decisions.
- **Expected Outcome:** Commercially compliant, customer-communicating manual-billing launch candidate (`GO` review gate).

### **Phase 8: Commercial Expansion (Post-Launch)**
- **Scope:** Add-on SKU catalogue & billing (Gold `printing.exams.basic`), Decision 5 reseller permits UI completion, standalone payment receipt PDF, self-service extra seats, Diamond quotation workflow, 60-day price-change notice/grandfathering, controlled subscription payment refunds, and optional automated payment gateway integration (e.g., mobile money / card).
- **Dependencies:** Post-launch customer demand, SKU pricing, and gateway vendor selection.
- **Expected Outcome:** Full self-service commercial SaaS billing product.

---

## 9. Final Verdict

# **`NOT PRODUCTION READY`**

### Supporting Evidence
1. **Hard Verification Blocker:** Real PostgreSQL 16 multi-session concurrency (`phase2b1-payment-concurrency.pg.test.ts`, 10 scenarios) and migration acceptance (`phase2b2-migration-0172.pg.test.ts`, migrations `0172`–`0178`) have **not** been executed on current HEAD (`BLOCKED` locally; no `.git` / live CI access).
2. **Commercial Launch Blockers:** Official MWK plan prices remain `MWK 0.00` placeholders (self-service fails closed), `platform_seller_profiles` is intentionally unseeded (invoicing fails closed), and production durable object storage for payment evidence is unverified on staging.
3. **Operational & Compliance Gaps:** Live SMTP email delivery for the Phase 7B.3 operational notification outbox is unverified (no SMTP credentials in container), and Decision 3 (`finance.period_close`), Decision 4 (Malawi tax terminology & MRA review), and Decision 6 (post-downgrade historical read-only access) remain open. *(Phase 5B/5C code defects **Findings C, D, E, F, G, I, K** were resolved in Phase 7A, and the Phase 7B.3 transactional notification outbox + admin monitoring UI are implemented and locally verified.)*
4. **Bright Spot:** The underlying engineering foundation is strong and unusually well-hardened — Phase 7A, 7B.1, 7B.2, and 7B.3 backend PGlite suites plus **4/4 Vitest subscription frontend suites (50/50 tests)** passed live alongside clean `tsc --noEmit` and production build checks. Completing real PostgreSQL 16 verification, live private Supabase Storage verification, live SMTP verification, and the remaining business-input items puts PrintFlow Manager in a strong position for a commercial `GO` review.
