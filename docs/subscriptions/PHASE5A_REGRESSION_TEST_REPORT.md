# PRIME BOOKS — PHASE 5A: REGRESSION TEST REPORT

**Date:** 2026-12-26  
**Environment:** Node.js container with embedded in-memory PGlite (single-connection) & Vitest v5.1.2. No `TEST_POSTGRES_URL`, `DATABASE_URL`, `psql`, `postgres`, or `docker` available.

---

## 1. Backend Subscription Suites (PGlite)

All 8 suites passed with exit code `0`:

| Suite | Result | Tests |
| --- | --- | ---: |
| `tests/subscriptions/subscription-phase1.test.ts` | PASS (`EXIT=0`) | 13 / 13 |
| `tests/subscriptions/phase1-critical-hardening.test.ts` | PASS (`EXIT=0`) | 6 / 6 |
| `tests/subscriptions/phase2-platform-admin.test.ts` | PASS (`EXIT=0`) | 6 / 6 |
| `tests/subscriptions/phase2b1-payment-integrity.test.ts` | PASS (`EXIT=0`) | 11 / 11 |
| `tests/subscriptions/phase2b2-entitlement-enforcement.test.ts` | PASS (`EXIT=0`) | 11 / 11 |
| `tests/subscriptions/phase2b2-1-reconciliation.test.ts` | PASS (`EXIT=0`) | 6 / 6 |
| `tests/subscriptions/phase2b3-p0-hardening.test.ts` | PASS (`EXIT=0`) | 6 / 6 |
| `tests/subscriptions/phase5a-backend-gap-closure.test.ts` | PASS (`EXIT=0`) | 8 / 8 |
| **Total** | **ALL PASS** | **67 / 67** |

### New / Expanded Assertions in `phase5a-backend-gap-closure.test.ts` (Test #5 & Test #8)
- Tampered evidence download returns `409 EVIDENCE_INTEGRITY_FAILURE` and does **not** record `PAYMENT_EVIDENCE_VIEWED`.
- Platform admin evidence download (`GET /api/platform/payments/:submissionId/evidence`) returns `X-Content-Type-Options: nosniff`, `Cache-Control: private, no-store`, and sanitized `Content-Disposition: attachment`.
- `GET /api/subscriptions/invoices` omits internal `idempotency_key` and `idempotency_request_hash` columns.
- `POST /api/subscriptions/payments` rejects manual payment submission on suspended subscriptions with `409 SUBSCRIPTION_SUSPENDED`.
- `POST /api/subscriptions/upgrade-quote`, `/downgrade`, and `/invoices` reject invalid `billingCycle` (`'custom'`) with `400 INVALID_BILLING_CYCLE`.
- Expired trial with stale DB `status = 'trial'` rejects `POST /api/subscriptions/trial/switch-plan` with `409 NOT_IN_TRIAL`.
- Effectively cancelled subscription (stale DB `status = 'active'`, `cancel_at_period_end = TRUE`, past `current_period_end`) rejects `/downgrade` and `/cancel` with `409 SUBSCRIPTION_CANCELLED`.
- Grace-window subscription with stale DB `status = 'active'` returns `unusedCredit: '0.00'` and `amountDue === targetCharge` on `/upgrade-quote` (matching `createUpgradeProrationInvoice`).

---

## 2. Frontend Subscription Tests (Vitest)

| Suite | Command | Result | Tests |
| --- | --- | --- | ---: |
| `src/components/subscription/TenantBillingPage.test.tsx` | `npx vitest run src/components/subscription/TenantBillingPage.test.tsx` | PASS (`exit 0`) | 16 / 16 |

Note: Existing non-fatal React `act(...)` stderr warnings remain in the pre-existing `SubscriptionEnforcementBanner` test; all 16 tests pass.

---

## 3. TypeScript & Production Build Checks

| Check | Result | Output |
| --- | --- | --- |
| TypeScript (`tsc --noEmit` via `lint_applet`) | **PASS** | 0 errors |
| Production build (`compile_applet` / `npm run build`) | **PASS** | Build succeeded |

*(During this turn, `tsc --noEmit` caught 2 typing issues introduced during editing — `actorScope` widened to `string` in `subscriptionRoutes.ts` and partial `TenantSubscriptionRecord` fixtures in `TenantBillingPage.test.tsx`. Both were fixed and re-verified clean.)*

---

## 4. PostgreSQL 16 Multi-Session Suites

| Suite | Result | Notes |
| --- | --- | --- |
| `tests/subscriptions/phase2b1-payment-concurrency.pg.test.ts` | **UNVERIFIED** | No isolated `TEST_POSTGRES_URL` PostgreSQL 16 database available in this container |
| `tests/subscriptions/phase2b2-migration-0172.pg.test.ts` | **UNVERIFIED** | No isolated `TEST_POSTGRES_URL` PostgreSQL 16 database available in this container |

**Important:** This repository is **NOT certified production-ready** while real PostgreSQL 16 multi-session concurrency verification remains outstanding on the current code (including Migration `0176` and Phase 5A service updates).
