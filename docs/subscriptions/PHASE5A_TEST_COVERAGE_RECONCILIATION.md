# PRIME BOOKS — PHASE 5A: TEST COVERAGE RECONCILIATION

**Date:** 2026-12-26  
**Scope:** Reconciling the reported `59/59` backend tests (Phases 2–3), the reported `54/54` assertions (Phase 4 prompt reference), and the current repository test suite counts.

---

## 1. Disclosure on Absent Phase 4 Reports

The six Phase 4 subscription reports referenced in the Phase 5A brief (including `PHASE4_API_INTEGRATION_REPORT.md`, `PHASE4_PERMISSION_AND_ISOLATION_REVIEW.md`, and `PHASE4_REMAINING_RISKS.md`) are **not present in this repository snapshot**. No repo-wide match exists for `"54/54"` or `"54 assertions"` across `docs/`, `src/`, or `tests/`.

Because the original Phase 4 report artifact is missing, individual Phase 4 assertion labels cannot be quoted verbatim. Below is the **exact executed breakdown** of every subscription test file present in this repository.

---

## 2. Exact Backend Subscription Test Suite Inventory (PGlite)

All 8 non-PostgreSQL-server backend suites executed individually with `npx tsx <file>`:

| # | Test File | Phase / Origin | Tests Passed | Exit Code | Key Coverage |
| --- | --- | --- | ---: | ---: | --- |
| 1 | `tests/subscriptions/subscription-phase1.test.ts` | Phase 1 | **13** | `0` | Migration `0163`, `test_demo`, Super Admin bootstrap, 14-day trial, trial switch, tenant isolation, manual payments, resource/seat limits, billing admin limits, read-only post-grace, proration & AI ledger, RLS |
| 2 | `tests/subscriptions/phase1-critical-hardening.test.ts` | Phase 1 Hardening | **6** | `0` | P0-01 downgrade blocks, tampered `pending_plan_id` revalidation, P0-02 quote-only/inactive blocks, valid upgrade/downgrade flow, revoked billing admin & cross-tenant denial, Migration `0174` `WITH CHECK` |
| 3 | `tests/subscriptions/phase2-platform-admin.test.ts` | Phase 2 | **6** | `0` | Platform RBAC (`401`/`403`/inactive), overview & tenant pagination, lifecycle transitions/idempotency/guards, admin overrides, plan CRUD/safeguards/`NUMERIC(14,2)`, audit trail & Migration `0175` |
| 4 | `tests/subscriptions/phase2b1-payment-integrity.test.ts` | Phase 2B-1 | **11** | `0` | Migration `0170` & `0171`, amount & evidence ownership checks, exact payment/RBAC/idempotent repeat, tampered pending rejection, paid/cancelled/void blocks, dual-ref block, concurrent dup-ref (`201`+`409`), atomic rollback (#16/#17), full idempotency fingerprint |
| 5 | `tests/subscriptions/phase2b2-entitlement-enforcement.test.ts` | Phase 2B-2 | **11** | `0` | Silver/Gold/Diamond API gating, public catalogue/portal/signing gating, universal services, add-on isolation, forged `companyId`, `test_demo` exemption, lifecycle preservation, fail-closed DB errors, scheduler gating |
| 6 | `tests/subscriptions/phase2b2-1-reconciliation.test.ts` | Phase 2B-2.1 | **6** | `0` | Migration `0172` down/re-up, Customer Advances tiers, contracts/exam separation, decoupled add-on pairs, forged headers & Super Admin separation, Diamond full access |
| 7 | `tests/subscriptions/phase2b3-p0-hardening.test.ts` | Phase 2B-3 | **6** | `0` | Calendar-correct UTC month arithmetic, billing read auth & cross-tenant delegation block, zero-price/quote-only/10x rule, upgrade proration & `INVOICE_CREATED` audit, AI credential provenance, read-only evidence upload & platform retrieval |
| **Subtotal (Phase 1–3 backend)** | **7 files** | — | **59 / 59** | `0` | **Exact match to the reported `59/59` backend tests** |
| 8 | `tests/subscriptions/phase5a-backend-gap-closure.test.ts` | Phase 5A | **8** | `0` | Migration `0176` up/down/re-up, standard invoice idempotency & `actorScope`, upgrade-quote eligibility, invoice detail (`200`/`403`/`404`), payment metadata enrichment + tenant/platform evidence download & SHA-256/audit timing, active billing admins list, suspended guards, safe invoice projection + `billingCycle` validation + suspended payment block + derived lifecycle parity *(expanded from 7 to 8 tests in this turn)* |
| **Total Backend PGlite** | **8 files** | — | **67 / 67** | `0` | **Zero skipped, removed, renamed, or weakened tests** |

---

## 3. Exact Frontend Subscription Test Suite Inventory (Vitest)

| Test File | Tests Passed (Before This Turn) | Tests Passed (After This Turn) | Exit Code |
| --- | ---: | ---: | ---: |
| `src/components/subscription/TenantBillingPage.test.tsx` | **14** | **16** | `0` |

Added 2 regression tests for Phase 5A:
1. `maps rejected invoice status to danger badge and blocks non-higher-priced upgrade_proration`
2. `includes rejected invoices in outstanding summary and offers Resubmit payment action`

---

## 4. Explaining `59/59` vs `54/54`

- **`59/59` (Phase 2 & Phase 3 backend tests):** Exact sum of the 7 pre-Phase-5A backend PGlite suites: `13 + 6 + 6 + 11 + 11 + 6 + 6 = 59`.
- **`54/54` (Phase 4 report reference):** Because the Phase 4 reports are absent from this repository, the exact subset or custom assertion script that produced `54/54` cannot be independently verified from disk. In particular, **`59 - 54 = 5` does not match any single test file count** (the smallest files have `6` tests each). This indicates `54/54` was most likely a standalone Phase 4 UI/API integration checklist or assertion script count rather than a removal of tests from the 7 backend suites — because all 7 backend suites remain intact and passing at **59/59**.
- **Skipped, removed, renamed, or weakened tests:** **None** detected in the 8 backend suites or `TenantBillingPage.test.tsx`.

---

## 5. PostgreSQL 16 Multi-Session Suites (UNVERIFIED)

| Test File | Status | Reason |
| --- | --- | --- |
| `tests/subscriptions/phase2b1-payment-concurrency.pg.test.ts` | **UNVERIFIED (NOT RUN)** | `TEST_POSTGRES_URL` and `DATABASE_URL` unset; `psql`, `postgres`, and `docker` unavailable in this container |
| `tests/subscriptions/phase2b2-migration-0172.pg.test.ts` | **UNVERIFIED (NOT RUN)** | Same as above |

PGlite runs single-connection WASM PostgreSQL serialized in-process and is **not** a substitute for multi-session PostgreSQL 16 concurrency verification.
