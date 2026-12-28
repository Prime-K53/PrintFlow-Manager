# Prime Books — Phase 5C: Regression Test Report

**Date:** 2026-12-26  
**Scope:** Full safe subscription verification after Phase 5C Finding J remediation.  
**PostgreSQL 16 Multi-Session Status:** **`BLOCKED`** *(NOT PASSED — unavailable in this environment)*

---

## 1. Execution Summary

| Check | Command | Result |
| --- | --- | --- |
| New Phase 5C suite (`6` groups) | `npx tsx tests/subscriptions/phase5c-prepaid-period-protection.test.ts` | **PASS (6/6)** |
| Existing backend PGlite suites (`8` files, `67` tests) | `npx tsx <file>` | **PASS (67/67)** |
| Total backend PGlite suites (`9` files) | Combined above | **PASS (73/73)** |
| Frontend Vitest suites (`2` files) | `npx vitest run src/components/admin/platform/PlatformSubscriptionsDashboard.test.tsx src/components/subscription/TenantBillingPage.test.tsx` | **PASS (32/32)** |
| TypeScript check | `tsc --noEmit` (`npm run lint`) | **PASS (0 errors)** |
| Production build | `npm run build` | **PASS** |
| Real PG16 concurrency (`7` scenarios) | `tests/subscriptions/phase2b1-payment-concurrency.pg.test.ts` | **`BLOCKED`** (no PG16/Docker) |
| Real PG16 migration `0172` | `tests/subscriptions/phase2b2-migration-0172.pg.test.ts` | **`BLOCKED`** (no PG16/Docker) |

---

## 2. Phase 5C Suite Coverage (`phase5c-prepaid-period-protection.test.ts`)

1. `1. Early renewal + upgrade fails closed (409) across quote, invoice & activation; paid-through preserved`
   - Verifies `409 PREPAID_RENEWAL_UPGRADE_REQUIRES_REVIEW` at `/upgrade-quote`, `/invoices`, and direct `activateOrRenewSubscription`.
   - Asserts `currentPeriodEnd` remains extended, plan remains `silver`, and `inventory.advanced` remains `false`.
2. `2. Multiple prepaid renewals (3 months) protected from upgrade period loss`
   - Stacks 2 early renewals (3 total paid months), asserts upgrade invoice returns `409 PREPAID_RENEWAL_UPGRADE_REQUIRES_REVIEW`, and confirms full 3-month paid-through date is preserved.
3. `3. Normal upgrade, reject/resubmit & duplicate approval idempotency verified`
   - Verifies normal active upgrade quote returns positive credit, invoice stores `metadata.basePeriodEnd`, pending upgrade never grants Gold, rejection leaves Silver active, resubmission with a fresh reference & approval activates Gold, and duplicate approval returns `idempotentReplay: true` with unchanged `currentPeriodEnd`.
4. `4. Upgrade during grace period succeeds cleanly with 0.00 credit & full Gold cycle`
   - Verifies `unusedCredit: '0.00'`, `total_amount: '100000.00'`, and activation to `active` / `gold` after payment approval.
5. `5. Stale upgrade invoice, expectedPeriodEnd drift & period shortening all roll back atomically`
   - Issues upgrade invoice *before* an intervening early renewal settles; asserts payment approval throws `409 PREPAID_RENEWAL_UPGRADE_REQUIRES_REVIEW` and atomically leaves payment & invoice in `pending_verification`, plan on `silver`, and extended paid-through date intact.
   - Directly verifies `409 SUBSCRIPTION_PERIOD_CHANGED` on `expectedPeriodEnd` drift and `409 UPGRADE_WOULD_SHORTEN_PAID_PERIOD` when `current_period_end` exceeds the computed 1-month target end (e.g., annual term).
6. `6. Scheduled downgrade & cancellation alongside prepaid renewal preserve full paid-through date`
   - Verifies `pendingChangeEffectiveAt === currentPeriodEnd`, Gold remains writable until end of prepaid term, cancellation retains writable access through `currentPeriodEnd`, and post-period status transitions to `cancelled` (`isReadOnly: true`).

---

## 3. Existing Backend PGlite Suites (All 67/67 Passed)

| Suite | Count | Result |
| --- | --- | --- |
| `tests/subscriptions/subscription-phase1.test.ts` | 13/13 | **PASS** |
| `tests/subscriptions/phase1-critical-hardening.test.ts` | 6/6 | **PASS** |
| `tests/subscriptions/phase2-platform-admin.test.ts` | 6/6 | **PASS** |
| `tests/subscriptions/phase2b1-payment-integrity.test.ts` | 11/11 | **PASS** |
| `tests/subscriptions/phase2b2-entitlement-enforcement.test.ts` | 11/11 | **PASS** |
| `tests/subscriptions/phase2b2-1-reconciliation.test.ts` | 6/6 | **PASS** |
| `tests/subscriptions/phase2b3-p0-hardening.test.ts` | 6/6 | **PASS** |
| `tests/subscriptions/phase5a-backend-gap-closure.test.ts` | 8/8 | **PASS** |

---

## 4. Frontend Vitest Suites (32/32 Passed)

- `src/components/subscription/TenantBillingPage.test.tsx` — **16/16 PASS** (`4060ms`; pre-existing React `act(...)` stderr warning in `SubscriptionEnforcementBanner` test unchanged).
- `src/components/admin/platform/PlatformSubscriptionsDashboard.test.tsx` — **16/16 PASS** (`3791ms`).

---

## 5. Known Limitation

In-memory PGlite serializes queries on a single connection. Real concurrent overlap across multiple PostgreSQL 16 sessions (`phase2b1-payment-concurrency.pg.test.ts` and `phase2b2-migration-0172.pg.test.ts`) remains **`BLOCKED`** until run in GitHub Actions or a disposable Docker PostgreSQL 16 instance.
