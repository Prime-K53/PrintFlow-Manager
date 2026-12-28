# Prime Books — Phase 5B: Test Coverage Reconciliation

**Date:** 2026-12-26  
**Phase:** 5B (Read-Only Independent Verification)  
**Scope:** Exact reconciliation of backend and frontend subscription test counts reported across Phases 2, 3, 4, and 5A.

---

## 1. Executive Summary of Count Reconciliation

| Reported Milestone | Scope | Reported Count | Current Reconciled Count | Status / Explanation |
| --- | --- | --- | --- | --- |
| Phase 2 | Backend PGlite suites | **59/59** | **59** tests across 7 files | **EXACT MATCH** (`13 + 6 + 6 + 11 + 11 + 6 + 6 = 59`). |
| Phase 4 | Backend assertions | **54/54** | **UNRECOVERABLE** | The 6 Phase 4 reports are absent from disk and `.git` is unavailable locally. No file in `src/`, `tests/`, or `docs/` matches a 54-assertion breakdown. Do not assume equivalence with the 59 PGlite tests. |
| Phase 5A | Backend PGlite suites | **67/67** | **67** tests across 8 files | **EXACT MATCH** (`59 + 8 = 67`, adding `tests/subscriptions/phase5a-backend-gap-closure.test.ts`). |
| Phase 3 | Frontend subscription tests | **16** | **16/16 PASS** | **EXACT MATCH** (`src/components/admin/platform/PlatformSubscriptionsDashboard.test.tsx`). |
| Phase 4 | Frontend subscription tests | **30** | **30** pre-Phase-5A | **EXACT MATCH** (`16` Platform Dashboard + `14` Tenant Billing pre-Phase-5A = `30`). |
| Current (Post-5A) | Frontend subscription tests | — | **32** tests across 2 files | `16` (`PlatformSubscriptionsDashboard.test.tsx`) + `16` (`TenantBillingPage.test.tsx`, +2 tests added in Phase 5A). |
| PG16 Multi-Session | Backend real PostgreSQL | **6** (hist.) / **7** (current) | **BLOCKED (0 run in 5B)** | Historical `run 51797428911` ran 6 scenarios against PG16.16 (before `0173`–`0176`). Current 7-scenario suite + `0172` test could not run locally (no PG16/Docker). |

**Were any tests removed, renamed, weakened, or excluded?**
- **Backend PGlite (59 → 67):** Zero removed, zero renamed, zero weakened, zero skipped. All 7 original files remain intact (`59` tests) and 1 new suite (`8` tests) was added in Phase 5A.
- **Frontend Vitest (16 → 30 → 32):** Zero removed, zero renamed, zero weakened, zero skipped. `PlatformSubscriptionsDashboard.test.tsx` (`16/16 PASS` re-verified directly in Phase 5B) and `TenantBillingPage.test.tsx` (`14` pre-5A → `16` post-5A) are both intact.
- **Phase 4 `54/54` discrepancy:** Cannot be confirmed or refuted locally without the missing Phase 4 reports or upstream git history. Likely hypothesis (unproven): an internal Phase 4 custom assertion script or subset excluding migration rollback/re-apply tests — **explicitly marked UNVERIFIED, not assumed.**

---

## 2. Backend PGlite Suites (67 Tests Total — Exact Names)

Execution command (per file): `npx tsx <path>`  
Last verified pass: Phase 5A (`67/67 PASS`, zero source edits in Phase 5B).

### 2.1 `tests/subscriptions/subscription-phase1.test.ts` (13 tests)
1. `Migration 0163 classifies pre-existing companies as test_demo and rolls back cleanly`
2. `Seeded demo companies are test_demo and retain full entitlements`
3. `Super Admin bootstrap requires env email, runs once, refuses repeat, and audits grant`
4. `Self-registration creates production company with atomic 14-day Gold trial and blocks duplicate trial`
5. `Trial package switching does not reset trial clock`
6. `Company Administrator cannot create additional companies or access platform admin routes`
7. `Manual payment flow enforces Super Admin verification, duplicate-ref rejection, and immutable audit`
8. `Silver resource limits enforce presses (excl. finishing), 1 open POS shift, warehouses, and storage sum`
9. `Seat enforcement blocks exceeding Silver 3-seat cap including concurrent races`
10. `Delegated Billing Admin cannot cancel subscription and non-platform admin cannot change classification`
11. `Expired company past 7-day grace becomes read-only server-side (blocks mutations, allows GET & billing)`
12. `Proration uses exact decimal HALF_UP math and AI ledger separates prime_managed vs byok`
13. `RLS prevents cross-company reads on subscriptions and audit events`

### 2.2 `tests/subscriptions/phase1-critical-hardening.test.ts` (6 tests)
1. `1. P0-01: scheduleDowngrade blocks Diamond, higher-tier, same-plan, inactive & entitlement-expanding targets`
2. `2. Scheduled downgrade revalidation blocks tampered Diamond pending_plan_id on read & sync`
3. `3. P0-02: Quote-only Diamond & inactive plans blocked across new, renewal & upgrade_proration`
4. `4. Valid Silver->Gold upgrade, manual payment activation, valid Gold->Silver downgrade & inactive payment activation block`
5. `5. Expired/revoked billing admin loses authority immediately & cross-tenant billing denied`
6. `6. Migration 0174 enforces app_rls_allowed WITH CHECK on subscriptions (and rolls back/re-applies cleanly)`

### 2.3 `tests/subscriptions/phase2-platform-admin.test.ts` (6 tests)
1. `1. Platform authorization denies unauthenticated (401), tenant admins (403) & inactive platform admin users`
2. `2. Real-DB subscription overview & paginated/filtered tenant inspection endpoints work`
3. `3. Lifecycle transitions, idempotency, suspended/expired guards, no fabricated payments & payment history verified`
4. `4. Administrative overrides, distinction from paid subs, timed expiry & clearOverride verified`
5. `5. Plan CRUD, entitlement validation, active-subscriber safeguard, NUMERIC(14,2) overflow safety & deactivate/activate verified`
6. `6. Audit trail completeness, secret hygiene, migration 0175 rollback/re-apply & least-privilege grant verified`

### 2.4 `tests/subscriptions/phase2b1-payment-integrity.test.ts` (11 tests)
1. `Migration 0170 applies cleanly, rolls back, and re-applies`
2. `#2, #3, #4, #11, #12, #18: Amount validation & evidence ownership reject bad submissions with zero partial records`
3. `#1, #8, #10, #13, #14, #15: Exact payment, RBAC denial, authorized approval & idempotent repeat`
4. `#2, #3 (approval defense-in-depth): Approval rejects tampered underpaid/overpaid pending submissions`
5. `#5 & #6: Approval rejected against paid, cancelled, and void invoices`
6. `#7: Two different payment references cannot settle the same invoice (app & DB constraint)`
7. `#9: Concurrent duplicate payment references return 201 + 409 (never 500)`
8. `#16: Failed subscription activation rolls back invoice settlement and payment approval atomically`
9. `#17: Failed invoice settlement rolls back payment approval and does not activate subscription`
10. `Phase 2B-1.2: Migration 0171 applies cleanly, rolls back, and re-applies`
11. `Phase 2B-1.2: Complete idempotency fingerprint, CRLF/method normalization, legacy fallback, concurrent same-key replay & blank header`

### 2.5 `tests/subscriptions/phase2b2-entitlement-enforcement.test.ts` (11 tests)
1. `Silver subscriber (even Company Administrator) is denied Gold-only APIs`
2. `Silver and Gold subscribers are denied Diamond-only APIs`
3. `Gold is allowed on Gold APIs and Diamond is allowed on Gold & Diamond APIs`
4. `Public catalogue, portal login, and public contract signing enforce tenant entitlement`
5. `Universal integrity services remain accessible on Silver`
6. `Premium add-on grants only its defined entitlement`
7. `Forged companyId cannot bypass entitlement and Super Admin authority is separated`
8. `test_demo company retains full entitlements; production never inherits exemption`
9. `Lifecycle rules preserve trial clock, grace, read-only, cancel, and scheduled downgrade`
10. `Missing subscription row, malformed status, and DB failures fail closed`
11. `Background scheduler skips paid jobs for Silver while running universal overdue sync`

### 2.6 `tests/subscriptions/phase2b2-1-reconciliation.test.ts` (6 tests)
1. `Migration 0172 down and re-up cleanly reverse and restore keys non-destructively`
2. `Customer Advances enforces Silver limited scope, Gold core, Diamond SoD/reports, and universal recon`
3. `Printing contracts, enterprise amendments, and exam tiers are strictly separated`
4. `Add-on grants are strictly isolated across every decoupled entitlement pair`
5. `Forged company headers and Platform Super Admin cannot bypass tenant entitlements`
6. `Diamond subscriber retains access to all reconciled Gold + Diamond capabilities`

### 2.7 `tests/subscriptions/phase2b3-p0-hardening.test.ts` (6 tests)
1. `1. Calendar-correct UTC month arithmetic (Jan 31 clamping & leap years)`
2. `2. Billing read auth (403 for non-billing, 200 after delegation) & cross-tenant delegation block`
3. `3. Zero-price, quote-only Diamond, and annual 10x pricing rule enforced`
4. `4. Upgrade proration applied, no period double-stacking & INVOICE_CREATED audited`
5. `5. AI funding-source derived server-side from ai_config credential provenance`
6. `6. Read-only billing evidence upload (general writes blocked) & Platform Admin retrieval`

### 2.8 `tests/subscriptions/phase5a-backend-gap-closure.test.ts` (8 tests — added in Phase 5A)
1. `1. Migration 0176 applies, rolls back, and re-applies cleanly without touching 0173`
2. `2. Standard invoice idempotency (new/renewal), blank/mismatch errors & accurate actorScope`
3. `3. Upgrade-quote rejects quote-only, inactive & non-upgrade targets; allows valid upgrade`
4. `4. Tenant invoice detail returns 200 own, 403 non-billing, 404 cross-tenant`
5. `5. Payment list enriched with invoice metadata & tenant/platform receipt retrieval + SHA-256 check`
6. `6. Billing admins list enforces active membership & user status with safe columns`
7. `7. Suspended subscription consistently blocks invoices, upgrade quotes & self-service cancel`
8. `8. Safe invoice projection, billingCycle validation, suspended payment block & derived lifecycle parity`

---

## 3. Frontend Vitest Suites (32 Tests Total — Exact Names)

Execution command (always scope explicitly — bare `npx vitest run` times out across the 110+ unrelated ERP files):
```bash
npx vitest run \
  src/components/admin/platform/PlatformSubscriptionsDashboard.test.tsx \
  src/components/subscription/TenantBillingPage.test.tsx
```

### 3.1 `src/components/admin/platform/PlatformSubscriptionsDashboard.test.tsx` (16/16 PASS — Phase 3 count)
Re-executed independently in Phase 5B: **16/16 PASS** (`1193ms`, exit `0`).
1. `gates lifecycle actions strictly by subscription status`
2. `compares monetary strings and computes 10x annual price with exact integer cents`
3. `renders live overview metrics, plan distribution, and expiring-soon list for platform admin`
4. `denies access when backend returns 403 for a tenant admin`
5. `shows Session Expired state on 401 and lets user re-check session`
6. `shows error state and retries overview fetch on transient failure`
7. `renders empty states when plan distribution and expiring list are empty`
8. `filters tenants table and sends status/search query parameters to the server`
9. `loads audit log tab and filters by tenant ID`
10. `requires confirmation checkbox and reason, sends Idempotency-Key, prevents duplicate submits, and handles 409`
11. `requires explicit allowQuoteOnly authorization when assigning a quote-only plan`
12. `requires billing cycle notice when reactivating an expired subscription`
13. `starts new plan modal with blank monthlyPrice (no invented commercial price)`
14. `warns and blocks saving feature edits on a plan with active subscribers until acknowledged with reason`
15. `requires confirmation checkbox and reason before deactivating a plan`
16. `flags amount mismatch, blocks approval for suspended tenants, and requires rejection reason`

### 3.2 `src/components/subscription/TenantBillingPage.test.tsx` (16/16 PASS — 14 in Phase 4, +2 in Phase 5A)
1. `contains zero references to /api/platform inside tenant subscription modules`
2. `never presents zero-priced placeholder seeds as free plans`
3. `compares exact integer cents and flags usage warning/critical thresholds`
4. `blocks feature-elevating downgrades, quote-only tiers, inactive plans, and suspended accounts`
5. `validates payment evidence MIME types and 10 MB limit`
6. `renders live overview metrics, limit warnings, features, and never sends client companyId`
7. `restricts non-billing-admin users to read-only plan view and never fetches invoices/payments`
8. `shows clear denial error when server revokes billing authority (403)`
9. `shows trial remaining days and trial preview warning without resetting trial clock`
10. `handles plan comparison rules, hides inactive plans, shows zero-price as unconfigured, and submits prorated upgrade with Idempotency-Key`
11. `schedules a legitimate downgrade and blocks changes when suspended`
12. `distinguishes invoice/payment statuses, resolves linked invoice numbers, has no self-verify button, and submits manual payment with evidence and Idempotency-Key`
13. `shows read-only expired banner, error/retry, and 401 Session Expired states`
14. `renders live 403 SUBSCRIPTION_READ_ONLY, ENTITLEMENT_REQUIRED, and SEAT_LIMIT_REACHED notices and suppresses itself on subscription-billing`
15. `maps rejected invoice status to danger badge and blocks non-higher-priced upgrade_proration` *(added in Phase 5A)*
16. `includes rejected invoices in outstanding summary and offers Resubmit payment action` *(added in Phase 5A)*

---

## 4. Real PostgreSQL 16 Multi-Session Suites (Not Counted in 67/67)

- `tests/subscriptions/phase2b1-payment-concurrency.pg.test.ts` (7 scenarios; **BLOCKED** — see `PHASE5B_POSTGRESQL_CONCURRENCY_REPORT.md`)
- `tests/subscriptions/phase2b2-migration-0172.pg.test.ts` (migration `0172` up/down/re-up acceptance; **BLOCKED**)

---

## 5. Notable Untested Edge Cases Identified in Phase 5B
1. Upgrade proration after an early renewal (reproduced as **Finding J — HIGH**).
2. Concurrent `createStandardSubscriptionInvoice` (`0176`) idempotency under real PostgreSQL 16 multi-connection overlap (**Finding B**).
3. Concurrent `submitManualPayment` vs `platformSuspendSubscription` race under real PostgreSQL 16 (**Finding B**).
4. Expired trial `usePreview` entitlement resolution during `grace`/`read_only` (**Finding E**).
5. `platformReactivateSubscription` against an effectively `read_only` row prior to cron sync (**Finding D**).
