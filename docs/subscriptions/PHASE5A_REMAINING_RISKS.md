# PRIME BOOKS — PHASE 5A: REMAINING RISKS

**Date:** 2026-12-26  
**Release Verdict:** **NOT Production Ready** — PostgreSQL 16 multi-session concurrency verification and commercial configuration remain open.

---

## 1. Critical / Release-Blocking Risks

1. **PostgreSQL 16 Multi-Session Concurrency Unverified on Current Code:**
   - `tests/subscriptions/phase2b1-payment-concurrency.pg.test.ts` and `tests/subscriptions/phase2b2-migration-0172.pg.test.ts` could **not** be executed in this container (`TEST_POSTGRES_URL`, `DATABASE_URL`, `psql`, `postgres`, and `docker` are absent).
   - Migration `0176_subscription_invoice_idempotency.{up,down}.sql` and the new `subscriptions FOR UPDATE` lock in `submitManualPayment()` have been tested on single-connection PGlite only. They must be run against a real disposable PostgreSQL 16 instance (e.g., via CI) before production release.
2. **Absent Phase 4 Report Snapshot:**
   - The six Phase 4 markdown reports referenced in the brief were not present in this repository. Any Phase 4-specific UI or API findings documented only outside this repo should be cross-checked once those files are supplied.
3. **Zero Commercial Pricing Configured:**
   - All commercial plan prices remain seeded at `MWK 0.00` placeholders (intentionally untouched per Phase 5A scope). Self-service checkout fails closed (`409 PLAN_PRICE_NOT_CONFIGURED`) until approved pricing is configured.

---

## 2. Medium / Functional & Operational Risks

1. **No Automated Customer Notifications:**
   - Payment approval, payment rejection (including rejection reason), trial expiry warnings, and grace-period notices have no email or in-app notification dispatch yet.
2. **No Tamper-Alert Audit Event on Failed Evidence Integrity Check:**
   - `GET /api/subscriptions/payments/:submissionId/evidence` and `GET /api/platform/payments/:submissionId/evidence` correctly return `409 EVIDENCE_INTEGRITY_FAILURE` and no longer log `PAYMENT_EVIDENCE_VIEWED`, but failed integrity checks are not separately recorded in an immutable security event log.
3. **Missing Diamond Quotation Workflow & Add-On/Extra-Seat Activation:**
   - Diamond remains strictly quote-only and blocked from self-service. `addon` and `top_up` invoices are not automatically activated by `verifyManualPayment()`.
4. **No Self-Service Cancellation Undo/Resume Endpoint:**
   - Once `cancel_at_period_end = TRUE` is set, tenants cannot undo cancellation themselves and must contact platform support.
5. **Pre-Existing Broader Non-Subscription Test Baseline:**
   - As documented in `docs/subscriptions/phase2b3-p0-hardening-report.md`, 19 unrelated non-subscription test files previously failed on `main`. They were not modified or re-run during Phase 5A.
6. **Non-Fatal React `act(...)` Warnings in Existing Banner Test:**
   - `src/components/subscription/TenantBillingPage.test.tsx` passes `16/16`, though the pre-existing `SubscriptionEnforcementBanner` test emits React `act(...)` warnings.
