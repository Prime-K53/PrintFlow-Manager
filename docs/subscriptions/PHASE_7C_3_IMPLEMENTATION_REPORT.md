# PRIME BOOKS — PHASE 7C.3 IMPLEMENTATION REPORT

**Phase:** 7C.3 — Remaining Engineering Gaps, CI Integrity & Change Preservation  
**Date:** 2026-12-29  
**Environment:** Local AI Studio container (`node v22.24.0`, `npm 10.9.9`, `bun 1.4.5`; `pnpm`, `psql`, `postgres`, `docker`, Playwright Chromium unavailable; embedded PGlite only)  
**Database Migrations Added / Modified:** **None** (latest migration remains `0180`)  
**Commercial Policies / Pricing Changed:** **None**

---

## 1. Executive Summary

Phase 7C.3 audited the source code, Phase 5A records, Phase 7A–7C.2 reports, CI workflows, lockfiles, and workspace Git state.

Key outcomes:
1. **Phase 5A items #2–#8 recovered accurately:** Direct inspection of `docs/subscriptions/PHASE5A_BUSINESS_DECISIONS.md` and the current backend source confirms that **items #2–#8 are open commercial/product policy decisions intentionally stopped in Phase 5A**, not unimplemented engineering defects. Safe fail-closed defaults are already active in code.
2. **Evidence integrity audit gap confirmed closed:** `PHASE5A_REMAINING_RISKS.md` §2.2 previously noted missing tamper-alert audit logging on failed SHA-256 checks; direct inspection of `src/server/routes/subscriptionRoutes.ts` confirms `PAYMENT_EVIDENCE_INTEGRITY_FAILED` is emitted on both tenant (lines 864, 895) and platform (lines 2356, 2387) evidence download endpoints (closed in Phase 7A).
3. **CI lockfile alignment fixed across all 3 GitHub Actions workflows:** Eliminated hardcoded `pnpm`-only CI assumptions in `ci.yml` and eliminated the non-reproducible `npm install` fallback in both PostgreSQL 16 workflows. All workflows now deterministically detect `pnpm-lock.yaml` → `package-lock.json` → `bun.lock`/`bun.lockb`, install strictly with frozen-lockfile flags, and fail explicitly (`exit 1`) if no supported lockfile exists.
4. **`.git` absence diagnosed (not fabricated):** `.git` is absent because the initial Turn 1 import from `https://github.com/Prime-K53/Printflow-Manager.git` explicitly excluded `.git`. No `git init`, commits, branches, PRs, or SHAs were created or fabricated. Safe backup/sync-back steps are documented below.
5. **Local verification passed:** 8/8 Vitest suites (**64/64 tests**), 17/17 targeted backend PGlite suites (**100% exit code `0`**), `tsc --noEmit` (`lint_applet`), production build (`compile_applet`), and `bun install --frozen-lockfile --dry-run` (9ms) all passed.

---

## 2. Phase 5A Items #2–#8 — Exact Recovered Scope & Code Status

Source of truth: `docs/subscriptions/PHASE5A_BUSINESS_DECISIONS.md` (lines 10–19), verified directly against current backend source code. *(Item #1 — commercial MWK plan pricing — is shown for context only; it remains `MWK 0.00` placeholders failing closed with `409 PLAN_PRICE_NOT_CONFIGURED`.)*

| # | Exact Topic (`PHASE5A_BUSINESS_DECISIONS.md`) | Exact Requirement / Question Stopped in Phase 5A | Current Source Code Status | Engineering Action Taken in Phase 7C.3 |
| --- | --- | --- | --- | --- |
| 1 | **Commercial MWK plan pricing** *(reference)* | Plans remain `MWK 0.00` placeholders; self-service fails closed (`409 PLAN_PRICE_NOT_CONFIGURED`). | Fail-closed safeguard intact. | **No change** (awaiting approved MWK pricing). |
| 2 | **Grace-period renewal billing anchor** | Renewing during `grace` currently restarts from `now` rather than backdating to the expired `current_period_end`. Confirm whether late renewal during the 7-day grace window should start from `now` or backdate. | `src/server/services/subscriptionService.ts:1958-1964` — extends from `current_period_end` only when `!isUpgrade && cur.status === 'active' && current_period_end > now`; otherwise starts from `now`. | **Safe default preserved — policy decision pending.** |
| 3 | **Reusing rejected payment references** | Global unique index `uq_sub_pay_normalized_ref` permanently blocks reusing a payment reference even after a `rejected` submission. Confirm whether rejected references remain permanently blocked (anti-fraud) or become reusable under strict rules. | `src/server/services/subscriptionService.ts:2500, 2853` & `src/server/routes/subscriptionRoutes.ts:119` — global unique constraint enforced with `409` duplicate rejection. | **Safe anti-fraud default preserved — policy decision pending.** |
| 4 | **Self-service cancellation undo / resume** | Currently no endpoint or UI lets a tenant reverse `cancel_at_period_end = TRUE` before period end. Confirm whether Business Owners may self-undo cancellation and any cooling-off rule. | `src/server/services/subscriptionService.ts:2107-2129` — `CANCELLATION_SCHEDULED` sets `cancel_at_period_end = TRUE`; no tenant undo endpoint exists. | **No change — policy decision pending.** |
| 5 | **Custom billing cycles (`'custom'`)** | Tenant routes reject `'custom'` with `400 INVALID_BILLING_CYCLE`. Confirm whether custom billing cycles remain strictly platform-managed or need self-service renewal handling. | `src/server/routes/subscriptionRoutes.ts:185-208` — platform `parseBillingCycleInput` accepts `'monthly' | 'annual' | 'custom'`; tenant `parseTenantBillingCycle` allows `'monthly' | 'annual'` only. | **Safe default preserved — policy decision pending.** |
| 6 | **60-day price change notice & grandfathering** | `PATCH /api/platform/plans/:planId` updates prices immediately with no effective-date scheduling or subscriber notice workflow. Approve notice window, grandfathering duration, and notification channels. | `src/server/routes/subscriptionRoutes.ts:2544-2572` & `src/server/services/subscriptionService.ts:4910-5008` — immediate update with `PLAN_UPDATED` audit log, `applyToExistingSubscribers` flag, `annualPriceOverride`, and mandatory `reason`. No effective-date schedule table exists. | **No change — governance policy & notice spec pending.** |
| 7 | **Additional seat & add-on pricing / SKU launch** | `extra_seats` and `subscription_addons` tables exist without commercial pricing or activation logic. Approve per-seat pricing, proration rules, and SKU details for `printing.exams.basic` (Gold optional paid add-on). | `src/server/services/entitlements.ts:526-532` & `src/server/services/subscriptionService.ts:5808-5945` — `extra_seats` platform-override only; `subscription_addons` read-only with no self-service checkout. | **No change — SKU/pricing decision pending.** |
| 8 | **Diamond quotation workflow** | Diamond is blocked from self-service; no quotation table or approval flow exists. Confirm required quote fields, expiry period, approval roles, and invoice conversion policy. | `src/server/services/entitlements.ts:464, 474` & `src/server/services/subscriptionService.ts:227, 4749, 4935` — `is_quote_only` blocks self-service; platform-admin assignment requires explicit reason. | **Safe default preserved — quote workflow spec pending.** |

**Additional Phase 5A risk verification:**
- `PHASE5A_REMAINING_RISKS.md` §2.2 (missing tamper-alert audit event on evidence SHA-256 failure) is **already resolved in Phase 7A**: `PAYMENT_EVIDENCE_INTEGRITY_FAILED` is written on both tenant (`subscriptionRoutes.ts:864, 895`) and platform (`subscriptionRoutes.ts:2356, 2387`) evidence download endpoints.

---

## 3. Phase 7C.2 Safeguard Verification

- **Malawi vendor-disbursement terminology:** Verified localized API alias `/api/reports/vendor-disbursement-summary` alongside backward-compatible `/vendor-1099-summary` and `taxComplianceStatus: 'pending_business_confirmation'`. Internal TypeScript state names (`vendor1099`, `is1099Eligible`) remain for backward compatibility only. Statutory Malawi/MRA tax review remains pending.
- **Reseller permits (`customers.reseller_permits`):** Confirmed in `src/server/routes/salesRoutes.ts:645-698` and `src/server/services/salesService.ts:1060-1257`:
  - `GET /reseller-permits` (`customers:read`) uses `filterHistoricalRows(..., ['created_at', 'issued_at'])` and returns `historicalReadOnly`, `downgradedAt`, and `previousPlanSlug`.
  - `POST /reseller-permits` (`customers:write`) validates customer/dates/number, catches `23505` duplicates (`409 DUPLICATE_RESELLER_PERMIT`), sets `is_tax_exempt = TRUE`, and writes `RESELLER_PERMIT_ADDED` audit log.
  - `PATCH /reseller-permits/:permitId/status` (`customers:write`) locks row `FOR UPDATE`, toggles `is_active`, recomputes `customers.is_tax_exempt` from remaining active unexpired permits, and writes `RESELLER_PERMIT_REVOKED` / `RESELLER_PERMIT_REACTIVATED` audit log.
  - Default jurisdiction remains `'ZRA'` (`salesService.ts:1115`) pending explicit Malawi (`'MRA'`) business confirmation.
- **Verified unchanged commercial safeguards:** No MWK plan prices, seller legal/bank/mobile-money/TPIN values, tax rates, Finding J options (B/C/D), or Diamond `period_reopen` approval thresholds/roles were invented or altered.

---

## 4. CI & Lockfile Alignment

### Findings
- **Original upstream repo (`Prime-K53/Printflow-Manager`):** Maintained `pnpm-lock.yaml` (+ `pnpm-workspace.yaml`) alongside `bun.lock`; `README.md` documents `pnpm`.
- **Current AI Studio workspace:** Only `bun.lock` (`153,786` bytes) exists on disk (`pnpm-lock.yaml` and `pnpm-workspace.yaml` were excluded during Turn 1 import normalization; AI Studio package installs maintain `bun.lock`).
- **Pre-fix mismatch:**
  - `.github/workflows/ci.yml` hardcoded `pnpm/action-setup@v4`, `cache: pnpm`, and `pnpm install --frozen-lockfile`, which fails hard without `pnpm-lock.yaml`.
  - `.github/workflows/phase2b1-pg-concurrency.yml` (both jobs) and `.github/workflows/phase2b2-pg-migration.yml` fell back silently to non-reproducible `npm install` and did not support `bun.lock`.

### Changes Applied (No Competing Lockfiles Created, No Dependency Versions Changed)
- **`.github/workflows/ci.yml`:** Replaced hardcoded `pnpm`-only setup/cache with deterministic lockfile detection (`pnpm-lock.yaml` → `package-lock.json` → `bun.lock` → `bun.lockb` → explicit `exit 1`), conditional `pnpm/action-setup@v4` or `oven-sh/setup-bun@v2`, frozen-lockfile install, and `lint`/`build`/`test` execution under Node 20.
- **`.github/workflows/phase2b1-pg-concurrency.yml`:** Applied the same deterministic fail-closed lockfile detection and frozen-lockfile install in **both** `ephemeral-postgres` and `external-disposable-postgres` jobs. All PostgreSQL 16 service container configs, safety env vars, and `.pg.test.ts` commands remain intact.
- **`.github/workflows/phase2b2-pg-migration.yml`:** Applied the same deterministic fail-closed lockfile detection and frozen-lockfile install while preserving the PostgreSQL 16 service container, safety env vars, and `phase2b2-migration-0172.pg.test.ts`.

### Local Validation & Limitations
- `bun install --frozen-lockfile --dry-run` → **exit code `0` (`9ms`)** — `bun.lock` matches `package.json`.
- Zero tab characters across all 3 workflow YAML files.
- **Limitation:** `python3` PyYAML is not installed in this container and GitHub Actions could not be triggered remotely (no `.git`/remote push access). **Remote GitHub Actions execution is NOT claimed as passed.**

---

## 5. `.git` Absence & Change Preservation Findings

- **Observed state:** `.git` is absent in `/app/applet` and anywhere visible via `find / -maxdepth 3 -name ".git"`. `git status` fails with `fatal: not a git repository`.
- **Root cause:** Turn 1 cloned `https://github.com/Prime-K53/Printflow-Manager.git` into a temporary directory and explicitly excluded `.git`, `pnpm-lock.yaml`, `pnpm-workspace.yaml`, and `yarn.lock` when importing into the workspace.
- **Actions NOT taken (by policy):** Did **not** run `git init`, reset, clean, delete, overwrite existing work, or fabricate commits/branches/PRs/SHAs.
- **Note on accumulated workspace changes:** Alongside Phase 7A–7C.2 files and Phase 7C.3 workflow/doc edits, this workspace also contains Turn 2–4 changes (`@fontsource/inter`, `@fontsource/jetbrains-mono`, design-system/UI styling refinements, and `src/services/offlineDb.ts` closing-connection recovery).
- **Safe recovery & preservation procedure (for operator outside container):**
  1. Export/download a complete archive of this workspace immediately (excluding `node_modules/`, `.data/`, `dist/`, `dist-server/`).
  2. Clone `https://github.com/Prime-K53/Printflow-Manager.git` locally on a clean branch (e.g., `codex/phase-7c3-sync`).
  3. Diff and copy only intended source/docs/workflow changes onto that branch.
  4. **Important lockfile note:** Do **not** blindly delete upstream `pnpm-lock.yaml` / `pnpm-workspace.yaml`. If keeping `pnpm` as upstream's canonical lockfile, run `pnpm install` locally to update `pnpm-lock.yaml` for `@fontsource/inter` and `@fontsource/jetbrains-mono` (and decide whether to retain or sync `bun.lock`).
  5. Verify with `pnpm install --frozen-lockfile`, `pnpm run lint`, `pnpm run build`, and push the branch to trigger remote CI + PostgreSQL 16 acceptance workflows.

---

## 6. Files Changed in Phase 7C.3

| File | Change |
| --- | --- |
| `.github/workflows/ci.yml` | Deterministic lockfile detection (`pnpm` → `npm` → `bun` → fail closed), conditional tool setup, frozen-lockfile install, Node 20 script execution |
| `.github/workflows/phase2b1-pg-concurrency.yml` | Same deterministic frozen-lockfile detection & install in both jobs; removed silent `npm install` fallback |
| `.github/workflows/phase2b2-pg-migration.yml` | Same deterministic frozen-lockfile detection & install; removed silent `npm install` fallback |
| `docs/subscriptions/PHASE_7C_3_IMPLEMENTATION_REPORT.md` | Added this Phase 7C.3 report |
| `docs/subscriptions/SUBSCRIPTION_MASTER_STATUS_AUDIT.md` | Additive update reflecting Phase 7C.3 findings, CI alignment, Phase 5A #2–#8 classification, and latest verified local test counts |

*No backend service code, frontend code, database migrations, `package.json`, `bun.lock`, `tests/helpers/pgTestSafety.ts`, or `.pg.test.ts` suites were altered in Phase 7C.3.*

---

## 7. Local Verification Results

### Build, Typecheck & Lockfile
| Check | Result |
| --- | --- |
| `compile_applet` (production Vite + server esbuild) | **PASS** |
| `lint_applet` (`tsc --noEmit`) | **PASS** |
| `bun install --frozen-lockfile --dry-run` | **PASS** (exit `0`, `9ms`) |
| Workflow YAML tab check (`.github/workflows/*.yml`) | **PASS** (0 tabs) |
| PG16 safety & suite files preserved (`pgTestSafety.ts`, 3 `.pg.test.ts`) | **PRESENT & UNCHANGED** |

### Frontend Vitest Suites — **8/8 Files, 64/64 Tests PASS**
- `src/components/admin/platform/PlatformSubscriptionsDashboard.test.tsx` — **PASS (26/26)**
- `src/components/subscription/TenantBillingPage.test.tsx` — **PASS (20/20)** *(pre-existing React `act(...)` stderr warning in `SubscriptionEnforcementBanner` test)*
- `src/design-system/AppDialog.test.tsx` — **PASS (5/5)**
- `src/context/EntitlementsContext.test.tsx` — **PASS (4/4)**
- `src/components/subscription/BillingAdminsPanel.test.tsx` — **PASS (3/3)**
- `src/components/views/CustomersView.rename.test.tsx` — **PASS (3/3)**
- `src/components/views/CustomersView.compact.test.tsx` — **PASS (2/2)**
- `src/components/admin/platform/PlatformNotificationsSection.test.tsx` — **PASS (1/1)**

### Backend PGlite Suites — **17/17 Suites PASS (exit code `0`)**
- `tests/subscriptions/phase5a-backend-gap-closure.test.ts` — **PASS (8/8)**
- `tests/subscriptions/phase5c-prepaid-period-protection.test.ts` — **PASS (6/6)**
- `tests/subscriptions/phase7a-engineering-hardening.test.ts` — **PASS (7/7)**
- `tests/subscriptions/phase7b1-commercial-configuration.test.ts` — **PASS (0–9)**
- `tests/subscriptions/phase7b2-payment-infrastructure.test.ts` — **PASS (0–10)**
- `tests/subscriptions/phase7b3-operational-notifications.test.ts` — **PASS (0–7)**
- `tests/subscriptions/phase7b4-approved-commercial-workflows.test.ts` — **PASS (8/8)**
- `tests/subscriptions/phase7c2-commercial-readiness.test.ts` — **PASS (5/5)**
- `tests/subscriptions/subscription-phase1.test.ts` — **PASS (13/13)**
- `tests/subscriptions/phase1-critical-hardening.test.ts` — **PASS (6/6)**
- `tests/subscriptions/phase2-platform-admin.test.ts` — **PASS (6/6)**
- `tests/subscriptions/phase2b1-payment-integrity.test.ts` — **PASS (11/11)**
- `tests/subscriptions/phase2b2-entitlement-enforcement.test.ts` — **PASS (11/11)**
- `tests/subscriptions/phase2b2-1-reconciliation.test.ts` — **PASS (6/6)**
- `tests/subscriptions/phase2b3-p0-hardening.test.ts` — **PASS (6/6)**
- `tests/accounting/withholding.test.ts` — **PASS (3/3)**
- `tests/commercial/commercial-financial.test.ts` — **PASS (8/8)**

### Not Executed / Deferred
- Real PostgreSQL 16 acceptance suites (`phase2b1-payment-concurrency.pg.test.ts`, `phase2b2-migration-0172.pg.test.ts`, `phase7c1-pg16-workflows.pg.test.ts`) — **DEFERRED / BLOCKED locally** (no PG16 or Docker in container; never run against production or ordinary Supabase).
- Playwright browser E2E (`subscription-e2e.browser.ts`) — **NOT EXECUTED** (Chromium unavailable).
- Live Supabase Storage bucket probe & live SMTP delivery — **UNVERIFIED** (no external credentials).
- Remote GitHub Actions CI execution — **NOT EXECUTED** (no `.git` / remote push access).

---

## 8. Remaining Business Decisions & Work Before Final PG16 Acceptance

1. **Workspace change preservation:** Back up this workspace and sync intended changes to a real branch on `Prime-K53/Printflow-Manager` (reconciling upstream `pnpm-lock.yaml`).
2. **Commercial & policy decisions (still open):**
   - MWK plan prices & Diamond quote-only confirmation (Phase 5A #1)
   - Platform Seller Profile legal name, address, phone, email, TPIN, bank/mobile-money instructions
   - Malawi/MRA statutory tax review & `'ZRA'` vs `'MRA'` reseller-permit default
   - Phase 5A items #2–#8 (grace anchor, rejected-ref reuse, cancel undo, `'custom'` cycle confirmation, price-change notice/grandfathering, extra-seat/add-on SKUs, Diamond quotation workflow)
   - Finding J long-term prepaid upgrade policy (Option A active; B/C/D undecided)
   - Diamond `period_reopen` approval thresholds/roles
3. **External infrastructure verification:** Private Supabase Storage bucket probe/restore drill and live SMTP delivery verification.
4. **Final PostgreSQL 16 & browser acceptance:** Run all 3 `.pg.test.ts` workflows in GitHub Actions (or disposable Docker PG16 with `REQUIRE_TEST_POSTGRES=1` and `TEST_POSTGRES_DISPOSABLE_CONFIRMED=true`) plus Playwright E2E and full `pnpm test` CI run.

---

## 9. Final Verdict

# **`IMPLEMENTATION COMPLETE — WITH LIMITATIONS`**

All technically actionable Phase 7C.3 items (exact recovery and code verification of Phase 5A #2–#8, CI lockfile alignment across all 3 workflows, `.git` root-cause investigation and safe recovery guidance, Phase 7C.2 safeguard spot-checks, and comprehensive local verification) are complete and passing. Limitations remain: `.git` metadata cannot be recovered inside this container, GitHub Actions CI and YAML schema validation via PyYAML were not executed remotely, live SMTP/Supabase Storage/Playwright remain unverified, commercial policy decisions #1–#8 remain open, and real PostgreSQL 16 acceptance remains intentionally deferred. **This is NOT launch readiness or production readiness.**
