# PrintFlow Manager — Phase 7C.1: PostgreSQL 16 Production-Grade Acceptance Report

**Date:** 2026-12-29  
**Phase:** 7C.1 — PostgreSQL 16 Production-Grade Acceptance (Test Infrastructure & Safety-Gate Hardening)  
**Verdict:** **`BLOCKED — SAFE POSTGRESQL 16 ENVIRONMENT UNAVAILABLE`**  
**PostgreSQL 16 Executed:** **NONE (`0` live PostgreSQL 16 tests executed; `0` external database writes)**  
**Production Code Modified:** **NONE** *(test infrastructure, shared safety gate, and PG16 CI workflows only)*  
**Git / Commit Status:** **Uncommitted locally** *(no `.git` directory in this environment)*  
**CI Execution Status:** **NOT RUN** *(no `.git`, GitHub remote, or Actions run ID available)*

---

## 1. Initial Audit Findings

Before editing any file, the repository, migrations, CI workflows, and test suites were audited:

1. **No real PostgreSQL 16 runtime exists in this workspace:**
   - `psql`, `postgres`, `pg_ctl`, `initdb`, `docker`, `podman`, and `pg_isready` are all absent.
   - No `TEST_POSTGRES_URL`, `DATABASE_URL`, `SUPABASE_DB_URL`, or `SUPABASE_URL` environment variables are configured.
   - Per safety rules, no database writes or migrations were attempted, and PGlite was **not** substituted as proof of PostgreSQL 16 acceptance.
2. **Duplicated and weaker pre-connect safety checks across PG test files:**
   - `phase2b2-migration-0172.pg.test.ts` and `phase2b1-payment-concurrency.pg.test.ts` carried separate safety gates with inconsistent PostgreSQL major-version checking.
   - During Phase 7C.1 verification, a real gap was also caught in the new shared gate (`pgTestSafety.ts`): pre-connect and post-connect production-name checks initially matched only exact names (`prod|production|live|main`) rather than token boundaries such as `printflow_prod`, and bare `postgres` was only rejected post-connect. Both were tightened immediately.
3. **Migration and workflow drift (`0176`/`0177`/`0178` vs `0172`–`0180`):**
   - Migrations `0170` through `0180` (both `.up.sql` and `.down.sql`) are present locally.
   - `phase2b1-payment-concurrency.pg.test.ts` still migrated only up to `'0176'`.
   - `phase2b2-migration-0172.pg.test.ts` covered only `0172`–`0178` and did **not** verify `0179` (notification outbox RLS/indexes/triggers) or `0180` (`finance.period_close` & `'period_reopen'` CHECK constraints).
   - `.github/workflows/phase2b1-pg-concurrency.yml` and `.github/workflows/phase2b2-pg-migration.yml` still referenced `0172–0177` and omitted `0179`/`0180` and Phase 7B.3/7B.4 paths.
4. **Missing multi-connection PostgreSQL 16 coverage for Phase 7B.3 & 7B.4 workflows:**
   - No real multi-session PostgreSQL 16 suite existed for notification outbox claiming/fencing/lease recovery (`0179`), accounting period close/reopen concurrency (`0180`), historical read-only downgrade checks (Decision 6), or `SET LOCAL ROLE pms_app_role` RLS cross-company isolation.
5. **Lockfile mismatch in CI workflows:**
   - Neither `pnpm-lock.yaml` nor `package-lock.json` is present in the repo root.
   - Both PG16 workflows previously assumed `pnpm-lock.yaml` existed. They were updated to detect `pnpm-lock.yaml` → `package-lock.json` → `npm install`.
   - **Noted outside Phase 7C.1 scope:** `.github/workflows/ci.yml` line 25 still runs `pnpm install --frozen-lockfile` and was intentionally left untouched.

---

## 2. PostgreSQL 16 Environment & Exact Version

- **Local PG16 runtime:** **NOT AVAILABLE**
- **Exact PostgreSQL server version tested:** **NONE**
- **Container / service tools checked:** `psql`, `postgres`, `pg_ctl`, `initdb`, `docker`, `podman`, `pg_isready` — all **NOT FOUND**.
- **Environment variables checked:** `TEST_POSTGRES_URL` (unset), `DATABASE_URL` (unset), `SUPABASE_DB_URL` (unset).
- **Database writes executed:** **0**.

---

## 3. Disposable-Database Safety Verification

Created shared fail-closed gate: **`tests/helpers/pgTestSafety.ts`**.

Enforced controls:
- Returns `null` (clean `SKIPPED` exit `0`) when `TEST_POSTGRES_URL` is unset; **throws (exit `1`)** when `REQUIRE_TEST_POSTGRES=1|true|yes`.
- Requires `TEST_POSTGRES_DISPOSABLE_CONFIRMED=true`.
- Rejects matching endpoint/database or Supabase project ref against `DATABASE_URL` / `SUPABASE_DB_URL`.
- Rejects Supabase project refs matching `SUPABASE_URL` / `PRODUCTION_SUPABASE_PROJECT_REF`.
- Rejects `*.supabase.co` / `*.pooler.supabase.com` unless `ALLOW_DISPOSABLE_SUPABASE_TEST=true`, and **unconditionally rejects** a database named `postgres` on Supabase-hosted targets.
- Rejects production-like database name tokens (`/(^|[_-])(prod|production|live|main)([_-]|$)/i`, e.g. `printflow_prod`) both pre-connect and post-connect.
- Rejects bare `postgres` both pre-connect and post-connect unless `TEST_POSTGRES_EXPECTED_DB` is explicitly set (on a non-Supabase host).
- Post-connect verifies `server_version_num >= 160000` (PostgreSQL >= 16).
- Post-connect rejects unknown non-empty schemas (`tableCount > 0 && !hasSchemaMigrations`).
- Redacts connection URLs/credentials via `redactPgSecrets`.
- Enforces `ssl: false` only for localhost/loopback; otherwise uses `{ rejectUnauthorized: process.env.DATABASE_SSL_REJECT_UNAUTHORIZED === 'true' }`.

**Verified live (unit checks without connecting to any DB):**
- **10/10 safety-gate assertions PASSED** (`SAFETY_GATE_CHECKS=10/10_PASS`), including unset skip, `REQUIRE_TEST_POSTGRES=1` fail-closed throw, missing confirmation, `DATABASE_URL` match, Supabase `postgres` block, `printflow_prod` pre-connect block, bare `postgres` pre-connect block, valid disposable URL + secret redaction + `safeSslForPgUrl`, mocked PG 15 rejection, and mocked unknown non-empty schema rejection.
- **Skip / fail-closed CLI checks PASSED:**
  - `phase7c1-pg16-workflows.pg.test.ts` unset → `SKIPPED`, exit `0`.
  - `phase7c1-pg16-workflows.pg.test.ts` with `REQUIRE_TEST_POSTGRES=1` → `REQUIRED CHECK FAILED`, exit `1`.
  - `phase2b2-migration-0172.pg.test.ts` unset → `SKIPPED`, exit `0`.
  - `phase2b1-payment-concurrency.pg.test.ts` unset → `SKIPPED`, exit `0`.

---

## 4. Migration Acceptance (`0172`–`0180`)

- **Updated:** `tests/subscriptions/phase2b2-migration-0172.pg.test.ts`
  - Switched to shared `pgTestSafety.ts` (`minMajorVersion: 16`).
  - Extended UP / idempotent re-run / DOWN / re-UP acceptance beyond `0178` to cover:
    - **`0179_subscription_notification_outbox`:** table creation, `FORCE ROW LEVEL SECURITY`, `p_sub_notif_outbox_system_only`, `trg_sub_notif_outbox_updated_at`, all 4 indexes, and `pms_app_role` `SELECT`/`INSERT` denial.
    - **`0180_finance_period_close_entitlement`:** `finance.period_close` catalog row and Gold/Diamond-only flags, plus `approval_requests` and `approval_policies` CHECK constraints containing `'period_reopen'` while preserving existing allowed action types.
- **Execution status on real PostgreSQL 16:** **NOT EXECUTED (`BLOCKED`)**.

---

## 5. Payment Concurrency

- **Updated:** `tests/subscriptions/phase2b1-payment-concurrency.pg.test.ts`
  - Switched pre-connect and post-connect safety gates to shared `pgTestSafety.ts` (`minMajorVersion: 16`).
  - Advanced migration target from `'0176'` to **`'0180'`** so all 10 existing scenarios execute against the complete schema.
- **Execution status on real PostgreSQL 16:** **NOT EXECUTED (`BLOCKED`)**.

---

## 6. Upgrade-Proration Concurrency

- Covered by `phase2b1-payment-concurrency.pg.test.ts` (now targeting `'0180'`).
- **Execution status on real PostgreSQL 16:** **NOT EXECUTED (`BLOCKED`)**.

---

## 7. Finding J Option A Protection

- Existing fail-closed Option A safeguard (`409 PREPAID_RENEWAL_UPGRADE_REQUIRES_REVIEW`, `expectedPeriodEnd`, rollback guard) remains unchanged.
- **Execution status on real PostgreSQL 16:** **NOT EXECUTED (`BLOCKED`)**. *(Prior PGlite verification remains recorded in Phase 5C / 7B.4 reports and is NOT PostgreSQL 16 proof.)*

---

## 8. Notification Outbox Concurrency (`0179`)

- **Added:** `tests/subscriptions/phase7c1-pg16-workflows.pg.test.ts` (Section A), requiring real multi-connection PostgreSQL 16 (no PGlite fallback, distinct backend PIDs, overlap barriers):
  - Concurrent same-key enqueue across 2 backend PIDs (`1` durable row).
  - `SAVEPOINT` isolation on FK error without aborting the outer transaction.
  - Concurrent `FOR UPDATE SKIP LOCKED` worker claiming (`0` duplicate claims).
  - Stale-lease recovery, `max_attempts` → `failed_permanent`, and late-worker fencing via `locked_by`.
  - Crash-after-provider-acceptance scenario explicitly documenting **at-least-once delivery semantics** (DB locks are released before invoking `sender.send(...)`, so a crash after provider acceptance and before committing `status = 'sent'` permits lease expiry and re-send — not exactly-once email delivery).
- **Execution status on real PostgreSQL 16:** **NOT EXECUTED (`BLOCKED`)**.

---

## 9. Accounting Close / Reopening Concurrency (`0180`)

- **Added:** `tests/subscriptions/phase7c1-pg16-workflows.pg.test.ts` (Section B):
  - Concurrent period-close race (1 succeeds, 1 conflicts).
  - Posting into a closed period blocked (`PERIOD_CLOSED`).
  - Concurrent reopen race (1 succeeds, 1 audit event written, original close note preserved).
  - `financial_years` closed lock enforced even without a `fiscal_periods` row.
  - Concurrent post-vs-close race serialization.
  - `closing_date` lock enforcement (`CLOSING_DATE_LOCK_ACTIVE`).
- **Execution status on real PostgreSQL 16:** **NOT EXECUTED (`BLOCKED`)**.

---

## 10. Historical Read-Only Downgrade & `pms_app_role` RLS

- **Added:** `tests/subscriptions/phase7c1-pg16-workflows.pg.test.ts` (Section C):
  - Expired admin override fails closed.
  - Pre-downgrade, post-downgrade, and null timestamp historical access checks.
  - Real PostgreSQL `SET LOCAL ROLE pms_app_role` RLS cross-company isolation on `subscriptions`.
- **Execution status on real PostgreSQL 16:** **NOT EXECUTED (`BLOCKED`)**.

---

## 11. CI Workflow Changes

Updated both PostgreSQL 16 workflows (**NOT RUN** — `.git` unavailable, no GitHub Actions run ID):
- **`.github/workflows/phase2b1-pg-concurrency.yml`:**
  - Renamed to `Phase 7C.1 PostgreSQL 16 Concurrency & Acceptance`.
  - Expanded watched `paths:` to include `tests/helpers/pgTestSafety.ts`, `tests/subscriptions/phase7c1-pg16-workflows.pg.test.ts`, notification services/routes, and accounting services/routes.
  - Added lockfile-safe install (`pnpm-lock.yaml` → `package-lock.json` → `npm install`).
  - Asserts `server_version_num >= 160000`.
  - Updated labels to `0172–0180` and added `phase7c1-pg16-workflows.pg.test.ts` execution to both `ephemeral-postgres` and `external-disposable-postgres` jobs.
- **`.github/workflows/phase2b2-pg-migration.yml`:**
  - Renamed to `Phase 2B-2 PostgreSQL 16 Migration Acceptance` (job `ephemeral-postgres-migration-0172-0180`).
  - Expanded watched `paths:`, added lockfile-safe install, and updated step labels to `0172–0180`.
- **Not modified:** `.github/workflows/ci.yml` still runs `pnpm install --frozen-lockfile` despite no `pnpm-lock.yaml` being present locally.

---

## 12. Defects Discovered & Remediations (Test Infrastructure Only)

No production code defects were reproduced or modified in Phase 7C.1. Test-infrastructure defects fixed:
1. Duplicated/weak PG safety gates → replaced with shared `tests/helpers/pgTestSafety.ts`.
2. Pre-connect/post-connect regex in `pgTestSafety.ts` missed token-bounded prod names (e.g. `printflow_prod`) and bare `postgres` pre-connect → fixed and verified 10/10.
3. `phase2b1-payment-concurrency.pg.test.ts` targeted `'0176'` instead of `'0180'` → bumped to `'0180'`.
4. `phase2b2-migration-0172.pg.test.ts` omitted `0179` and `0180` → extended to cover both.
5. `phase7c1-pg16-workflows.pg.test.ts` initial TypeScript mismatches (`ActorContext`, adapter parameter types, `tx.query<{ ok: number }>`, mock `getStatus()`, `NotificationSendResult.ok`, `PostJournalInput.description`) → fixed and verified clean under `tsc --noEmit`.
6. Both PG workflows assumed `pnpm-lock.yaml` and referenced `0172–0177` → updated to lockfile-safe install and `0172–0180`.
7. Minor note: `phase2b1-payment-concurrency.pg.test.ts` retains unused local helper definitions from before the shared gate migration (harmless under current `tsconfig.json`; left untouched to avoid unnecessary churn).

---

## 13. Exact Tests Executed & Environments

| Check | Environment | Result |
| --- | --- | --- |
| `phase2b2-migration-0172.pg.test.ts` (`0172`–`0180`) | **Real PostgreSQL 16** | **NOT EXECUTED (`BLOCKED`)** |
| `phase2b1-payment-concurrency.pg.test.ts` (10 scenarios, `'0180'`) | **Real PostgreSQL 16** | **NOT EXECUTED (`BLOCKED`)** |
| `phase7c1-pg16-workflows.pg.test.ts` (outbox, accounting, downgrade/RLS) | **Real PostgreSQL 16** | **NOT EXECUTED (`BLOCKED`)** |
| GitHub Actions PG16 workflows | **GitHub Actions CI** | **NOT RUN** (no `.git`/remote) |
| `pgTestSafety.ts` unit & mocked post-connect assertions | Node / `tsx` (no DB) | **10/10 PASS** |
| Unset `TEST_POSTGRES_URL` skip check (all 3 `.pg.test.ts` files) | Node / `tsx` (no DB) | **3/3 `SKIPPED` (exit `0`)** |
| `REQUIRE_TEST_POSTGRES=1` fail-closed check (`phase7c1-pg16-workflows.pg.test.ts`) | Node / `tsx` (no DB) | **PASS (exited `1`)** |
| `lint_applet` (`tsc --noEmit`) | Local TypeScript compiler | **PASS (0 errors)** |
| `compile_applet` (Vite + esbuild) | Local build | **PASS** |

*Historical baseline reference only (NOT PostgreSQL 16 acceptance and NOT re-run in Phase 7C.1):* Phase 7B.4 reported passing in-memory PGlite suites (`phase7b4-approved-commercial-workflows.test.ts` 8/8, accounting/finance/phase2b2/phase5c/phase7a–7b3 suites) and 4/4 frontend Vitest suites (35/35).

---

## 14. Remaining Deferred Tests & Blockers

1. **Real PostgreSQL 16 execution (`SUB-P0-01`):** Run `phase2b2-migration-0172.pg.test.ts`, `phase2b1-payment-concurrency.pg.test.ts`, and `phase7c1-pg16-workflows.pg.test.ts` with `REQUIRE_TEST_POSTGRES=1` and `TEST_POSTGRES_DISPOSABLE_CONFIRMED=true` against a disposable PostgreSQL 16 container or GitHub Actions CI.
2. **Browser E2E (`SUB-P1-07`):** `tests/subscriptions/subscription-e2e.browser.ts` requires Chromium in CI/staging.
3. **CI root lockfile (`ci.yml`):** Either commit a `pnpm-lock.yaml` or add lockfile detection to `.github/workflows/ci.yml`.
4. **Commercial/operational blockers unchanged from Phase 7B.4:** Finding J Option A/B/C/D owner policy decision, Diamond `period_reopen` default approval thresholds, approved MWK pricing, Platform Seller Profile population, live private Supabase Storage bucket probe, live SMTP delivery verification, Decision 4 (Malawi tax terminology & MRA review), and Decision 5 (reseller permits UI/workflow).

---

## 15. Git & Commit Status

- **`.git` directory:** **Absent** in this workspace.
- **Commits / pushes:** **NONE.** All Phase 7A–7C.1 changes remain uncommitted locally.
