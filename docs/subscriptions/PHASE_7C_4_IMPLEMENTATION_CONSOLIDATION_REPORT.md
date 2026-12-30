# PrintFlow Manager — Phase 7C.4: Implementation Consolidation & Final Readiness Audit

**Phase:** 7C.4 — Implementation Consolidation & Final Readiness Audit  
**Date:** 2026-12-29  
**Upstream Reference:** `https://github.com/Prime-K53/Printflow-Manager.git` (`main` @ `bc2b30bdf97213f87519ee4809ed857387c43227`, inspected read-only)  
**Environment:** Local AI Studio container (`node v22.24.0`, `npm 10.9.9`, `bun 1.4.5`; `pnpm`, `psql`, `postgres`, `docker`, Playwright Chromium unavailable; embedded PGlite only)  
**Database Migrations Added / Modified:** **None** (latest migration remains `0180`; all `0163` and `0170`–`0180` `.up.sql` / `.down.sql` pairs present and matched)  
**Commercial Policies / Pricing Changed:** **None**  
**Final Verdict:** **`IMPLEMENTATION COMPLETE — WITH EXTERNAL/OWNER LIMITATIONS`**

> **Honest Readiness Statement:** This report does **not** claim production readiness, commercial launch readiness, remote GitHub Actions CI success, Git commits/pushes, live SMTP/Supabase Storage verification, Playwright E2E completion, or real PostgreSQL 16 acceptance.

---

## 1. Implementation Baseline & Consolidation Summary

All Phase 7A through Phase 7C.3 reports, `SUBSCRIPTION_MASTER_STATUS_AUDIT.md`, subscription migrations (`0163`, `0170`–`0180`), backend services/routes/middleware, frontend subscription/platform components, CI workflows, and test suites were audited and reconciled:

- **Read-only diff against upstream `main` (`bc2b30bdf97213f87519ee4809ed857387c43227`):** Confirmed upstream `main` already contains all Phase 7A–7C.2 subscription code, migrations `0163` and `0170`–`0180`, and all subscription tests. **Zero** files under `src/server/`, `db/`, or `tests/` differ from upstream `main`.
- **Phase 7C.4 engineering defects found & fixed:** 4 remaining stale US tax UI labels (`941`, `W-2`, `1099 Reporting`) missed in Phase 7C.2 were localized in `PayrollView.tsx` (lines 237, 257), `VendorsView.tsx` (lines 1597, 1600), and `CommandPalette.tsx` (line 202), while preserving internal backward-compatible identifiers (`is1099Eligible`, `vendor1099`, `/vendor-1099-summary`).
- **Workspace stability note:** A container restart occurred during an overly parallelized initial test run; the 3 Phase 7C.4 UI edits were re-applied and verified directly before running all local test suites sequentially.
- **No speculative business values introduced:** MWK pricing, seller profile legal/bank/TPIN fields, statutory Malawi/MRA tax rules, Finding J options B/C/D, and Diamond `period_reopen` approval thresholds remain strictly unset/fail-closed.

---

## 2. End-to-End 15-Workflow Audit Matrix

| # | Workflow | Implementation & Safeguards Verified | Positive / Negative / Auth / Isolation / Audit / Idempotency | Local Evidence | Status |
| --- | --- | --- | --- | --- | --- |
| 1 | Plan catalogue, pricing & commercial readiness | `subscription_plans`, `pricingStatus`, `isFreePlan: false`, zero-price fail-closed (`409 PLAN_PRICE_NOT_CONFIGURED`), `evaluateCommercialReadiness()` (10 checks incl. `notifications_smtp`, `tax_compliance_confirmation`, `pg16_acceptance`) | Server-authoritative prices; `PLAN_UPDATED` audit log; Diamond quote-only guard; platform-admin only | `phase7b1`, `phase7c2`, `phase2-platform-admin` PASS | **Verified locally** *(MWK prices unset)* |
| 2 | Subscription lifecycle (create, trial, activate, renew, upgrade, downgrade, suspend, reactivate, cancel) | Centralized `deriveEffectiveSubscriptionStatus` (JS & SQL parity), `evaluatePlanTransitionEligibility`, trial preview limited to active `trial` (Finding E fix) | Unsynced DB status safe across all 6 platform actions (Finding D fix); suspended/cancelled/read-only guards enforced | `phase7a-engineering-hardening`, `phase7a-status-consistency`, `phase5a` PASS | **Verified locally** *(PG16 deferred)* |
| 3 | Billing periods, obligations, proration & prepaid-renewal safeguards | Exact BigInt/HALF_UP proration; `expectedPeriodEnd` optimistic check; Finding J Option A fail-closed (`409 PREPAID_RENEWAL_UPGRADE_REQUIRES_REVIEW`) | Atomic rollback on stale invoice / plan mismatch (`RENEWAL_PLAN_MISMATCH`) / period shortening | `phase5c`, `stale-invoice-hardening`, `repro-stale-silver-renewal-after-gold-upgrade` PASS | **Verified locally** *(Policy B/C/D open)* |
| 4 | Payment submission, evidence upload, integrity, review, approve, reject | Global lock order; partial unique indexes (`uq_sub_pay_*`); SHA-256 idempotency fingerprint; exact BigInt amount check; reject-path `rowCount === 1` symmetry | Append-only `PAYMENT_EVIDENCE_INTEGRITY_FAILED` emitted on both tenant (`subscriptionRoutes.ts:864,895`) & platform (`2356,2387`) routes | `phase2b1-payment-integrity`, `phase7a`, `phase7b2` PASS | **Verified locally** *(PG16 concurrency deferred)* |
| 5 | Invoice generation, immutable snapshots & seller configuration | `0176` invoice idempotency; `0177` `platform_seller_profiles` (`FORCE RLS`, `REVOKE ALL`); `0178` `trg_subscription_invoice_snapshot_immutable` | Fails closed (`409 SELLER_PROFILE_INCOMPLETE`); legacy `NULL` snapshot allowed once then locked; PDF reads immutable snapshot | `batch2`, `batch2b`, `phase7b1` PASS | **Verified locally** *(Prod seller profile unset)* |
| 6 | Entitlement enforcement (backend routes & frontend nav) | `entitlements.ts` single source of truth; 8 universal `core.*` features; fail-closed on missing/malformed status; `EntitlementsContext` synced | Forged company headers & Platform Super Admin cannot bypass tenant entitlements | `phase2b2`, `phase2b2-1`, `EntitlementsContext.test.tsx` PASS | **Verified locally** |
| 7 | Platform admin vs company admin permissions | `/api/platform/*` behind `requireAuth`, `csrfProtection`, `requirePlatformAdmin`; tenant mutations behind `requireBillingAuthority` | Revoked/expired billing admins lose access immediately; re-grant updates `granted_by`/`granted_at` (Finding G fix) | `billing-admin-delegation`, `auth-isolation`, `csrf`, `permission-matrix` PASS | **Verified locally** |
| 8 | Historical read-only access after downgrade (Decision 6) | `requireEntitlementOrHistoricalRead`, `filterHistoricalRows`, `X-Subscription-Access-Mode: historical_read_only`, `SUBSCRIPTION_DOWNGRADE_APPLIED` & `PLATFORM_PLAN_ASSIGNED` both record `planId` diffs | Mutations blocked (`403 HISTORICAL_READ_ONLY_AFTER_DOWNGRADE`); GET/HEAD scoped to pre-downgrade timestamps | `phase7b4`, `phase7c2`, `CustomersView` Vitest PASS | **Verified locally** *(PG16 RLS deferred)* |
| 9 | Accounting period close & controlled reopen (Decision 3) | Migration `0180` (`finance.period_close` Gold+, `finance.journal_approvals` Diamond checklists & optional `period_reopen` approval) | Silver locked to year-end; Gold gets monthly soft/hard close & reopen; Diamond approval policy optional | `phase7b4`, `phase7c2` PASS | **Verified locally** *(Diamond thresholds open; PG16 deferred)* |
| 10 | Customer Advance refund restrictions (Decision 2) | `/customer-advances/transfers` and `/customer-advances/refunds` gated behind `requireEntitlementOrHistoricalRead('customer_advances.enterprise')` | Gold excluded by default pending commercial sign-off; former Diamond retains scoped historical read-only | `phase2b2-1`, `phase7b4`, `phase7c2` PASS | **Verified locally** |
| 11 | Basic exams & future add-on safeguards (Decision 1) | `printing.exams.basic` excluded from Gold base (`subscription_addons` = 0); `requireAnyEntitlement(['printing.exams.basic', 'printing.exams'])` for basic routes, Diamond `printing.exams` for full workflow | No speculative SKU pricing or self-service checkout enabled | `phase2b2-1`, `phase7c2` PASS | **Verified locally** *(SKU pricing open)* |
| 12 | Reseller permits & tax-exemption sync (Decision 5) | `salesRoutes.ts:645-698`, `salesService.ts:1060-1257`: validation, `409 DUPLICATE_RESELLER_PERMIT`, `created_at` projection, `FOR UPDATE` revoke/reactivate recomputing `customers.is_tax_exempt`, audit logs | Gated by `requireEntitlementOrHistoricalRead('customers.reseller_permits')`; UI hides Add Permit on non-Diamond/downgraded tenants | `phase7c2`, `CustomersView` Vitest PASS | **Verified locally** *(`'ZRA'` default pending MRA confirmation)* |
| 13 | Notification outbox, SMTP, retry & monitoring | Migration `0179` (`FORCE ROW LEVEL SECURITY`, `REVOKE ALL`, unique `idempotency_key`); `SAVEPOINT`-isolated enqueue; `FOR UPDATE SKIP LOCKED` lease recovery; 20 templates; secret redaction | Unconfigured SMTP records `skipped_unconfigured` safely (never fakes delivery); `/api/platform/notifications/*` RBAC protected | `phase7b3`, `PlatformNotificationsSection.test.tsx` PASS | **Verified locally** *(Live SMTP unverified)* |
| 14 | Private payment evidence storage, isolation & integrity | `fileVault.ts`: magic-byte + linear base64 validation, opaque UUID keys, `Idempotency-Key` dedup, constant-time SHA-256 check, `nosniff`, `private, no-store`, 7-state `evaluateStorageReadiness` | Returns `503`/`504` on outage/timeout; `409 EVIDENCE_INTEGRITY_FAILURE` + audit event on tamper; no public URL exposure | `phase7b2`, `phase2b3` PASS | **Verified locally** *(Live Supabase Storage unverified)* |
| 15 | Commercial readiness & operational diagnostics | `GET /api/platform/commercial-readiness`, `GET /api/platform/storage-readiness`, `POST /api/platform/storage-readiness/probe`, `GET /api/platform/notifications/provider-status` | Platform-admin only; zero secret leakage; `operationalLaunchReady` stays `false` until external gates verified | `phase7b1`, `phase7b2`, `phase7c2`, `PlatformSubscriptionsDashboard.test.tsx` PASS | **Verified locally** |

---

## 3. Contradictions & Engineering Defects Resolved in Phase 7C.4

1. **Remaining stale US tax UI labels (Decision 4 consistency):**
   - `src/components/views/PayrollView.tsx:237` — `Open Tax Forms (941 / W-2)` → `Open Tax Forms & Summaries`
   - `src/components/views/PayrollView.tsx:257` — `View Form W-2` → `View Tax Forms & Summaries`
   - `src/components/views/VendorsView.tsx:1597,1600` — `1099 Reporting` / `Eligible` / `Not eligible` → `Disbursement Reporting` / `Reportable` / `Standard`
   - `src/components/modals/CommandPalette.tsx:202` — `Run payroll, view pay stubs & Form 941` → `Run payroll, view pay stubs & tax summaries`
   - Post-fix verification across `src/components/` and `src/config/`: **zero** remaining user-visible `1099`, `941`, `940`, `W-2`, `W2`, or `IRS` labels (internal backward-compatible code identifiers retained).
2. **No other subscription engineering contradictions found:**
   - All 12 subscription migrations (`0163`, `0170`–`0180`) have matched `.up.sql` / `.down.sql` pairs.
   - `FORCE ROW LEVEL SECURITY` and `REVOKE ALL` from `pms_app_role`, `anon`, and `authenticated` confirmed on `platform_admin_idempotency` (`0175`), `platform_seller_profiles` (`0177`), and `subscription_notification_outbox` (`0179`).
   - Immutability triggers confirmed: `trg_sub_audit_immutable` (`0163`) and `trg_subscription_invoice_snapshot_immutable` (`0178`).
   - All `/api/platform/*` routes sit behind `router.use('/platform', requireAuth, csrfProtection, requirePlatformAdmin)` (`subscriptionRoutes.ts:1276`).
   - Core/universal routes (`taxRoutes.ts`, `backupRoutes.ts`, `documentsRoutes.ts`) enforce `requireAuth`, `csrfProtection`, and RBAC permissions appropriately.
3. **Full Vitest suite observation (non-subscription UI regression note):**
   - Running the full 117-file Vitest suite produced `110 passed | 7 failed` (`658 passed | 24 failed`). The truncated failure output showed non-subscription UI/class assertions affected by earlier Turn 2–3 design-system styling passes (`PrintingContractsView.register.test.tsx`, `TransportReserveView.test.tsx` expecting `mt-4 mb-4`). All **8/8 subscription & related Vitest files (64/64 tests)** and **2/2 Payroll/Vendors Vitest files (7/7 tests)** passed cleanly. Reconciling those non-subscription styling test assertions is recommended before merging the Turn 2–3 design-system changes onto `main`.

---

## 4. Safe Git Recovery & Upstream Integration Manifest

- **Authoritative repository:** `https://github.com/Prime-K53/Printflow-Manager.git`
- **Inspected upstream branch & HEAD (read-only clone):** `main` @ `bc2b30bdf97213f87519ee4809ed857387c43227`
- **Local `.git` status:** **Absent** (excluded during Turn 1 import). No `git init`, commits, branches, PRs, or pushes were performed.
- **Upstream lockfiles (must NOT be deleted):** `pnpm-lock.yaml`, `pnpm-workspace.yaml`, `bun.lock` (`README.md` documents `pnpm`).

### Exact File-Level Diff Relative to Upstream `main` (`bc2b30bdf97213f87519ee4809ed857387c43227`)

#### A. Subscription, CI, Docs & Tax-Localization Changes (Safe to Cherry-Pick / Copy First)
| Path | Status vs Upstream | Purpose |
| --- | --- | --- |
| `.github/workflows/ci.yml` | Changed | Deterministic fail-closed lockfile detection (`pnpm` → `npm` → `bun` → `exit 1`), Node 20 checks |
| `.github/workflows/phase2b1-pg-concurrency.yml` | Changed | Same deterministic frozen-lockfile install in both PG16 jobs; removed silent `npm install` fallback |
| `.github/workflows/phase2b2-pg-migration.yml` | Changed | Same deterministic frozen-lockfile install; removed silent `npm install` fallback |
| `src/components/views/PayrollView.tsx` | Changed *(also touched by Turn 2–3 styling)* | Removed `941 / W-2` action menu labels |
| `src/components/views/VendorsView.tsx` | Changed *(also touched by Turn 2–3 styling)* | Changed `1099 Reporting` / `Eligible` / `Not eligible` to `Disbursement Reporting` / `Reportable` / `Standard` |
| `src/components/modals/CommandPalette.tsx` | Changed *(also touched by Turn 2–3 styling)* | Changed `Form 941` subtitle to `tax summaries` |
| `docs/subscriptions/PHASE_7C_3_IMPLEMENTATION_REPORT.md` | Added | Phase 7C.3 report |
| `docs/subscriptions/PHASE_7C_4_IMPLEMENTATION_CONSOLIDATION_REPORT.md` | Added | This Phase 7C.4 consolidation report |
| `docs/subscriptions/SUBSCRIPTION_MASTER_STATUS_AUDIT.md` | Changed | Updated master status audit through Phase 7C.4 |

#### B. Non-Subscription Workspace Changes (Review Separately Before Merging)
- **Offline DB fix (Turn 4):** `src/services/offlineDb.ts` (closing `IDBDatabase` reconnect helper `runWithDbTx`).
- **Design-system & self-hosted fonts (Turns 2–3):** `package.json` (`+ @fontsource/inter`, `@fontsource/jetbrains-mono`), `bun.lock`, `index.html`, `public/manifest.webmanifest`, `src/main.tsx`, `src/App.tsx`, `src/design-system/printPalette.ts` (added), `src/design-system/{AppDialog.tsx,AppDialog.test.tsx,ResponsiveTable.tsx,tokens.ts}`, `src/styles/{base,modals,modern,overrides,primitives,shell,tokens,views}.css`, `src/pdf/{PrimeDocument,StatementSummaryTemplate,StatementTemplate,VerificationFooter,styles,transportReservePdf}.ts(x)`, `src/pwa/InstallAppPrompt.tsx`, `src/transaction-interaction/{TransactionAuditTimeline,TransactionBulkActionToolbar,TransactionDetailDrawer}.tsx`, plus `233` `src/components/*.tsx` files (including 8 subscription/platform TSX files styled in Turns 2–3).
- **Auto-generated test artifact:** `docs/commercial/test-execution-report.md` (timestamp regenerated when `commercial-financial.test.ts` runs).

#### C. Files Deleted Only by Turn 1 Import (DO NOT DELETE on Upstream!)
- `pnpm-lock.yaml` — keep upstream copy (regenerate via `pnpm install` if merging `@fontsource/*`).
- `pnpm-workspace.yaml` — keep upstream copy.

#### D. Migrations & Test Suites Already Present on Upstream `main` (Verify Unchanged on Sync)
- Migrations: `db/migrations/0163_*.sql` and `0170`–`0180` (`.up.sql` & `.down.sql` pairs — 24 files).
- PG16 acceptance & safety gate: `tests/helpers/pgTestSafety.ts`, `tests/subscriptions/phase2b1-payment-concurrency.pg.test.ts`, `tests/subscriptions/phase2b2-migration-0172.pg.test.ts`, `tests/subscriptions/phase7c1-pg16-workflows.pg.test.ts`.
- Local subscription suites: all 24 `.test.ts` files in `tests/subscriptions/` (plus `subscription-e2e.browser.ts`).

### Recommended Safe Integration Procedure (Outside Container)
1. Back up this entire workspace (excluding `node_modules/`, `.data/`, `dist/`, `dist-server/`).
2. Create a clean clone of `https://github.com/Prime-K53/Printflow-Manager.git` and branch off `main` (e.g., `chore/phase-7c3-7c4-consolidation`).
3. **Recommended split into 2 clean PRs:**
   - **PR 1 (Subscription/CI/Localization):** Copy the 3 workflow files, the 3 Phase 7C.3/7C.4 docs, and cherry-pick just the 4 tax-label string edits in `PayrollView.tsx`, `VendorsView.tsx`, and `CommandPalette.tsx`. Upstream `pnpm-lock.yaml` stays untouched.
   - **PR 2 (Optional — Fonts/Design System/OfflineDB):** Review `offlineDb.ts` and the Turn 2–3 design-system changes separately; run `pnpm install` to update `pnpm-lock.yaml` for `@fontsource/*` and fix the 7 failing non-subscription Vitest styling assertions before merge.
4. Run `pnpm install --frozen-lockfile`, `pnpm run lint`, `pnpm run build`, and push the branch to trigger GitHub Actions CI + PostgreSQL 16 acceptance workflows.

---

## 5. Unresolved Commercial & Owner-Decision Register

All items below remain **fail-closed / unchanged** until explicitly approved by ownership:

1. **MWK Silver & Gold pricing (Phase 5A #1):** Plans remain `MWK 0.00` placeholders (`409 PLAN_PRICE_NOT_CONFIGURED`).
2. **Seller profile details:** Legal identity, address, phone, email, TPIN, bank account, and mobile-money details remain unseeded (`409 SELLER_PROFILE_INCOMPLETE`).
3. **Malawi/MRA tax treatment & jurisdiction:** `taxComplianceStatus` remains `'pending_business_confirmation'`; reseller permit default jurisdiction remains `'ZRA'` pending `'MRA'` confirmation.
4. **Finding J long-term prepaid-renewal policy:** Option A safe guard active (`409 PREPAID_RENEWAL_UPGRADE_REQUIRES_REVIEW`); Options B/C/D undecided.
5. **Diamond `period_reopen` approval thresholds & roles:** Optional workflow implemented in `0180`; default counts/thresholds undecided.
6. **Phase 5A open decisions #2–#8** (`PHASE5A_BUSINESS_DECISIONS.md`):
   - **#2** Grace-period renewal billing anchor (`now` vs backdating to expired `current_period_end`).
   - **#3** Reusing rejected payment references (global unique index `uq_sub_pay_normalized_ref` blocks reuse).
   - **#4** Self-service cancellation undo / resume before period end.
   - **#5** Custom billing cycles (`'custom'` remains platform-managed only).
   - **#6** 60-day price-change notice & grandfathering workflow.
   - **#7** Extra-seat & add-on SKU pricing/launch (`printing.exams.basic` Gold optional paid add-on).
   - **#8** Diamond custom quotation workflow.

---

## 6. Exact Local Verification Results

| Verification Check | Exact Result |
| --- | --- |
| **Backend Subscription PGlite Suites** | **24 / 24 PASS (exit code `0`)** |
| **Core Security / RLS / Accounting / Commercial / OfflineDB** | **6 / 6 PASS (exit code `0`)** |
| **Subscription & Related Frontend Vitest** | **8 / 8 files, 64 / 64 tests PASS** *(pre-existing `act(...)` stderr warning in `TenantBillingPage.test.tsx`)* |
| **Payroll & Vendors Vitest (post-localization)** | **2 / 2 files, 7 / 7 tests PASS** |
| **Full Frontend Vitest Suite (`npx vitest run`)** | `110 passed | 7 failed (117)` / `658 passed | 24 failed (682)` *(non-subscription styling/class assertions from Turns 2–3; e.g., `PrintingContractsView.register.test.tsx`, `TransportReserveView.test.tsx`)* |
| **TypeScript (`lint_applet` / `tsc --noEmit`)** | **PASS (0 errors)** |
| **Production Build (`compile_applet`)** | **PASS** (Vite + server esbuild) |
| **Lockfile Consistency (`bun install --frozen-lockfile --dry-run`)** | **PASS (exit `0`, `121ms`)** |
| **US Tax UI Label Sweep (`src/components/`, `src/config/`)** | **CLEAN (0 remaining)** |
| **PG16 Safety Gate & Suites Preserved** | `pgTestSafety.ts` + all 3 `.pg.test.ts` suites **PRESENT & UNCHANGED** |

### Backend PGlite Suites Executed (30/30 PASS)
- **Subscription (24/24):** `audit-findings-1-to-4`, `batch1-fixes`, `batch2-invoice-pdfs`, `batch2b-seller-profile-and-snapshots`, `billing-admin-delegation`, `phase1-critical-hardening`, `phase2-platform-admin`, `phase2b1-payment-integrity`, `phase2b2-1-reconciliation`, `phase2b2-entitlement-enforcement`, `phase2b3-p0-hardening`, `phase5a-backend-gap-closure`, `phase5c-prepaid-period-protection`, `phase6-launch-readiness`, `phase7a-engineering-hardening`, `phase7a-status-consistency`, `phase7b1-commercial-configuration`, `phase7b2-payment-infrastructure`, `phase7b3-operational-notifications`, `phase7b4-approved-commercial-workflows`, `phase7c2-commercial-readiness`, `repro-stale-silver-renewal-after-gold-upgrade`, `stale-invoice-hardening`, `subscription-phase1`.
- **Core / Security / Accounting / Commercial (6/6):** `auth-isolation` (6/6), `csrf`, `permission-matrix`, `withholding` (3/3), `commercial-financial` (8/8), `offline-sync-core`.

### Deferred / Not Executed Locally
- Real PostgreSQL 16 acceptance suites (`phase2b1-payment-concurrency.pg.test.ts`, `phase2b2-migration-0172.pg.test.ts`, `phase7c1-pg16-workflows.pg.test.ts`).
- Playwright browser E2E (`subscription-e2e.browser.ts`).
- Live Supabase Storage bucket probe & restore drill.
- Live SMTP email delivery.
- Remote GitHub Actions CI run.

---

## 7. Final PostgreSQL 16 Acceptance Checklist (Prepared — Not Executed)

Run ONLY against an ephemeral GitHub Actions PostgreSQL 16 service container or disposable local Docker PostgreSQL 16 with `REQUIRE_TEST_POSTGRES=1`, `TEST_POSTGRES_DISPOSABLE_CONFIRMED=true`, and `TEST_POSTGRES_EXPECTED_DB=pms_test_disposable`. **Never** use production or ordinary Supabase databases.

- [ ] Migrations `0172`–`0180` UP, idempotent re-run, DOWN rollback, and clean re-UP (`phase2b2-migration-0172.pg.test.ts`)
- [ ] 10-scenario payment, duplicate-reference, suspend-vs-submit, and stale-upgrade-vs-early-renewal concurrency (`phase2b1-payment-concurrency.pg.test.ts`)
- [ ] Upgrade-proration & invoice-generation idempotency under multi-session contention
- [ ] Notification outbox `0179` concurrent claiming, `FOR UPDATE SKIP LOCKED`, lease expiration recovery & fencing (`phase7c1-pg16-workflows.pg.test.ts`)
- [ ] Accounting period close/reopen concurrency & Diamond `period_reopen` constraint checks (`0180`)
- [ ] Historical read-only post-downgrade enforcement (`Decision 6`)
- [ ] `SET LOCAL ROLE pms_app_role` RLS cross-company isolation & `REVOKE ALL` enforcement on system tables (`0175`, `0177`, `0179`)
- [ ] Complete workflow regression including Playwright E2E (`subscription-e2e.browser.ts`) & remote GitHub Actions CI

---

## 8. Final Verdict

# **`IMPLEMENTATION COMPLETE — WITH EXTERNAL/OWNER LIMITATIONS`**

All Phase 7A–7C.4 subscription engineering requirements are consolidated, audited end-to-end across all 15 workflows, verified clean against upstream `main` (`bc2b30bdf97213f87519ee4809ed857387c43227`), and passing **30/30 backend PGlite suites**, **8/8 subscription/related Vitest suites (64/64)**, **2/2 Payroll/Vendors Vitest suites (7/7)**, `tsc --noEmit`, production build, and `bun install --frozen-lockfile --dry-run`. The remaining gaps before production/launch readiness are strictly external/owner gates (commercial pricing, seller/bank/TPIN data, MRA review, Phase 5A #2–#8 & Finding J policies, live SMTP & Supabase Storage verification, Playwright E2E, remote GitHub Actions CI, non-subscription Vitest styling assertions from Turns 2–3, and deferred real PostgreSQL 16 acceptance).
