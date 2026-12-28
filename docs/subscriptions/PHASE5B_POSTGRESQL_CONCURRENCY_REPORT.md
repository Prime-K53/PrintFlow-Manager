# Prime Books — Phase 5B: PostgreSQL 16 Concurrency Verification Report

**Date:** 2026-12-26  
**Status:** **`BLOCKED`** *(NOT PASSED — PGlite is NOT a substitute for multi-session PostgreSQL 16 concurrency verification)*

---

## 1. Environment Availability

In this verification container:
- `TEST_POSTGRES_URL`, `DATABASE_URL`, `psql`, `postgres`, and `docker` are all **unavailable**.
- Running either `.pg.test.ts` suite without `TEST_POSTGRES_URL` self-skips (or exits `1` when `REQUIRE_TEST_POSTGRES=1`).
- Therefore, **real multi-connection PostgreSQL 16 verification is strictly `BLOCKED`**, not `PASSED`.

---

## 2. Historical vs. Current Execution Evidence

| Artifact / Suite | Historical Evidence (On Disk) | Current Phase 5B Status | Notes |
| --- | --- | --- | --- |
| `docs/subscriptions/phase2b1-4-final-postgres-acceptance.md` | GitHub Actions run `51797428911` (`postgres:16` / `PostgreSQL 16.16`), commit `84ee0d16402e3d9c1bbddda92530d5ebb931517f` (2026-12-25) | **Historical only** | Verified **6 scenarios** prior to Scenario 7 (`0173`), migrations `0174`–`0176`, and Phase 5A service changes. |
| `tests/subscriptions/phase2b1-payment-concurrency.pg.test.ts` (7 scenarios) | Not re-run after Scenario 7 & Phase 5A | **`BLOCKED`** | Currently calls `runMigrationsOnSingleClient(pool, '0173')` (`line 351`), so it does **not** cover migrations `0174`, `0175`, or `0176`. |
| `tests/subscriptions/phase2b2-migration-0172.pg.test.ts` | Covered up to `0172` in `.github/workflows/phase2b2-pg-migration.yml` | **`BLOCKED`** | No current run output in this workspace. |

---

## 3. All 7 Scenarios Currently Defined in `phase2b1-payment-concurrency.pg.test.ts`

1. `PG Scenario 1`: Two different valid refs on same invoice → 1 accepted, 1 `409 PAYMENT_ALREADY_PENDING` (2 distinct backend PIDs).
2. `PG Scenario 2`: Same `Idempotency-Key` + identical payload → 1 created, 1 `idempotentReplay=true` (2 distinct backend PIDs).
3. `PG Scenario 3`: Same `Idempotency-Key` + different payload → 1 accepted, 1 `409 IDEMPOTENCY_KEY_CONFLICT` (2 distinct backend PIDs).
4. `PG Scenario 4`: Two submissions racing approval → 1 settlement, 30-day extension, 1 audit event (2 distinct backend PIDs).
5. `PG Scenario 5`: Simultaneous duplicate payment references across companies → 1 accepted, 1 `409 DUPLICATE_PAYMENT_REFERENCE` (2 distinct backend PIDs).
6. `PG Scenario 6`: 3-way concurrent approval retry → 1 fresh, 2 `idempotentReplay`, 1 extension, 1 audit event (3 distinct backend PIDs).
7. `PG Scenario 7`: Concurrent upgrade requests → one obligation, replay, and downgrade rejection *(added after run `51797428911`)*.

### Built-In Safety Gates (Verified in `phase2b1-payment-concurrency.pg.test.ts:152-345`)
- Requires `TEST_POSTGRES_DISPOSABLE_CONFIRMED=true`.
- Rejects matching `DATABASE_URL` / `SUPABASE_DB_URL` endpoints and matching Supabase project refs (`SUPABASE_URL`, `PRODUCTION_SUPABASE_PROJECT_REF`).
- Rejects Supabase hosts by default unless `ALLOW_DISPOSABLE_SUPABASE_TEST=true`.
- Rejects DB names matching `prod|production|live|main` and requires matching `TEST_POSTGRES_EXPECTED_DB` (or a disposable naming pattern).
- Refuses to migrate non-empty `public` schema without `schema_migrations`.
- Verifies two independent `pg_backend_pid()` values before starting scenarios.

---

## 4. Workflow & Coverage Gaps Found (Reported Only — NOT Fixed)

1. **Stale Workflow Triggers (`.github/workflows/phase2b1-pg-concurrency.yml:9-13`):** Triggers only on migrations `0163` and `0170`–`0173`. Does **not** trigger on `0174_subscription_rls_and_policy_hardening`, `0175_platform_subscription_admin_hardening`, `0176_subscription_invoice_idempotency`, or `src/server/services/entitlements.ts`.
2. **Stale Labels (`.github/workflows/phase2b1-pg-concurrency.yml:69,109`):** Line `69` says `0172/0173`; line `109` (`external-disposable-postgres` job) still says `6-scenario` instead of `7-scenario`.
3. **Target Migration Cap (`tests/subscriptions/phase2b1-payment-concurrency.pg.test.ts:351`):** Migrates only up to `'0173'`, omitting `0174` (RLS `WITH CHECK`), `0175` (platform override & idempotency tables), and `0176` (`uq_sub_invoice_standard_idempotency`).
4. **Missing Multi-Session Scenarios:** No PG16 concurrency test yet covers:
   - Concurrent `createStandardSubscriptionInvoice` (`0176`) with identical/conflicting `Idempotency-Key`.
   - Concurrent `submitManualPayment` vs `platformSuspendSubscription` race under row locking.

---

## 5. Exact Owner Setup & Execution Instructions (Safe Disposable PG16)

**Never point these commands at a production database or supply production credentials.**

### Option A — GitHub Actions (Recommended, Zero Local Setup)
1. Push the current verified branch to a PR touching `src/server/services/subscriptionService.ts` (or trigger manually via **Actions → Phase 2B-1 PostgreSQL Concurrency → Run workflow** with `use_external_secret = false`).
2. Trigger **Actions → Phase 2B-2 PostgreSQL Migration Acceptance → Run workflow**.
3. Confirm both workflows spin up an ephemeral `postgres:16` service container (`pms_test_disposable`) with `REQUIRE_TEST_POSTGRES=1` and exit `0` across all scenarios.

### Option B — Local Ephemeral Docker PostgreSQL 16
```bash
# 1. Start a disposable local PostgreSQL 16 container (ephemeral tmpfs-friendly, no prod data)
docker run --rm --name pms_pg16_verify \
  -e POSTGRES_USER=pms_ci \
  -e POSTGRES_PASSWORD=pms_ci_ephemeral_only \
  -e POSTGRES_DB=pms_test_disposable \
  -p 127.0.0.1:54329:5432 \
  -d postgres:16

# 2. Wait until ready
docker exec pms_pg16_verify pg_isready -U pms_ci -d pms_test_disposable

# 3. Export strictly disposable env vars (ensure DATABASE_URL is unset!)
unset DATABASE_URL SUPABASE_DB_URL
export TEST_POSTGRES_URL="postgresql://pms_ci:pms_ci_ephemeral_only@127.0.0.1:54329/pms_test_disposable"
export TEST_POSTGRES_DISPOSABLE_CONFIRMED="true"
export TEST_POSTGRES_EXPECTED_DB="pms_test_disposable"
export REQUIRE_TEST_POSTGRES="1"

# 4. Run migration acceptance & multi-session concurrency suites
npx tsx tests/subscriptions/phase2b2-migration-0172.pg.test.ts
npx tsx tests/subscriptions/phase2b1-payment-concurrency.pg.test.ts

# 5. Destroy disposable container immediately after verification
docker stop pms_pg16_verify
```

*(Note: After Finding A & B are approved and applied, re-run the above against target migration `'0176'` to validate the full schema including `0174`–`0176` and Phase 5A idempotency.)*
