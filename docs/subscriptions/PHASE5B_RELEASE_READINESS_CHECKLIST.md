# Prime Books — Phase 5B: Release Readiness Checklist

**Date:** 2026-12-26  
**Overall Readiness Status:** **NOT READY (`NO-GO`)**

---

## 1. Database Migrations & Rollback Strategy

| Migration | Purpose | Down File Present | Rollback Risk / Notes |
| --- | --- | --- | --- |
| `0163_subscription_foundation` | Base plans, entitlements, subscriptions, invoices, payments, RLS, `trg_sub_audit_immutable` | Yes | Destructive if rolled back in prod (drops subscription tables & audit history). Backup required before any rollback. |
| `0170_subscription_payment_integrity` | Invoice `'cancelled'` status, payment `idempotency_key`, single pending/approved partial unique indexes | Yes | Fails loudly if legacy duplicate approved/pending rows exist. Inspect duplicates prior to prod apply. |
| `0171_subscription_payment_idempotency_fingerprint` | `idempotency_request_hash` (`CHAR(64)`) | Yes | Additive nullable column; safe rollback if no replays rely on it. |
| `0172_subscription_entitlement_reconciliation` | 10 canonical entitlement keys, additive JSONB merge into Gold & Diamond (Silver untouched; `printing.exams.basic` excluded from Gold base) | Yes | Preserves custom overrides via JSONB merge. |
| `0173_subscription_upgrade_proration_idempotency` | Invoice `idempotency_key`/`hash` & `uq_sub_invoice_upgrade_idempotency` | Yes | Additive columns + partial unique index. |
| `0174_subscription_rls_and_policy_hardening` | `app_rls_allowed(company_id)` `WITH CHECK` on `subscriptions` | Yes | Verify all app queries run under valid `company_id` session context or `app.bypass_rls = 'on'`. |
| `0175_platform_subscription_admin_hardening` | Dedicated override columns, `last_activation_source` CHECK, `platform_admin_idempotency` (`FORCE RLS` + `REVOKE ALL`) | Yes | Confirm `pms_app_role` permissions and no reliance on `admin_override_active` rollback loss. |
| `0176_subscription_invoice_idempotency` | Standard invoice (`new`/`renewal`) idempotency partial unique index | Yes | Additive index; safe rollback. |

**Checklist:**
- [ ] Full PostgreSQL backup & point-in-time recovery snapshot verified on staging/prod target prior to migration.
- [ ] Legacy duplicate check executed on `subscription_payment_submissions` before applying `0170`.
- [ ] Migrations `0163` and `0170`–`0176` applied and verified end-to-end on real **PostgreSQL 16** (currently **BLOCKED**).
- [ ] Rollback runbook tested on staging DB snapshot (remember `trg_sub_audit_immutable` intentionally blocks `DELETE` on `subscription_audit_events`).

---

## 2. Environment Configuration

- [ ] `DATABASE_URL` configured for target production PostgreSQL with TLS and least-privilege `pms_app_role` (non-superuser).
- [ ] Platform Super Admin bootstrap email env var configured once (one-time bootstrap refuses repeat execution).
- [ ] `TEST_POSTGRES_URL` **never** set in production runtime environments.
- [ ] Persistent object/file storage configured for payment evidence slips (local ephemeral disk is unsuitable for multi-instance prod).
- [ ] `APP_URL`, session cookies (`Secure`, `HttpOnly`, `SameSite`), and CSRF secret properly configured behind HTTPS reverse proxy.
- [ ] Automated backup retention & scheduled cron/worker process enabled for `syncSubscriptionLifecycleStatus`.

---

## 3. Commercial Pricing Prerequisites (NOT Configured)

- [ ] Official MWK prices approved & entered for **Silver** and **Gold** (monthly and annual `10x` rule or documented override reason).
- [ ] Confirm **Diamond** remains `is_quote_only = TRUE` unless commercial leadership approves self-service pricing.
- [ ] Confirm whether `printing.exams.basic` stays excluded from Gold base (optional add-on vs included).
- [ ] Resolve **Finding J (HIGH)** commercial policy: behavior when a paid subscriber upgrades via proration after an early renewal.
- [ ] Resolve **Finding C**: whether rejected invoices appear in platform `outstandingInvoices` total or a separate KPI.

---

## 4. Payment Reconciliation

- [ ] Documented manual payment SLA & dual-control verification SOP for Platform Super Admins (evidence slip inspection, amount/currency/reference match, bank statement confirmation).
- [ ] Resubmission guidance for tenants when a payment reference is rejected (rejected normalized references remain globally reserved by `uq_sub_pay_normalized_ref`).
- [ ] Daily reconciliation report matching approved `subscription_payment_submissions` to bank/mobile-money statements.
- [ ] Procedure for handling manual refunds/reversals and suspended-tenant payments.

---

## 5. Monitoring & Audit Logging

- [ ] Alerting on `5xx` errors across `/api/subscriptions/*` and `/api/platform/*`.
- [ ] Alerting on `409 EVIDENCE_INTEGRITY_FAILURE` (add dedicated `PAYMENT_EVIDENCE_INTEGRITY_FAILED` event — **Finding I**).
- [ ] Alerting on pending manual payment queue age and stuck `open`/`pending_verification` invoices.
- [ ] Alerting on expired `admin_override_expires_at` records (fix `totals.overrideActiveCount` — **Finding F**).
- [ ] Log/metrics monitoring for scheduled lifecycle sync job (`syncSubscriptionLifecycleStatus`) runs and failures.
- [ ] Tenant notification hooks (trial ending, grace period entered, read-only transition, payment approved/rejected) implemented & tested *(currently out of scope / pending)*.

---

## 6. Outstanding Risks

- **PostgreSQL 16 concurrency unverified** after `0173`–`0176` and Phase 5A (`BLOCKED`).
- **Finding J (HIGH):** Upgrade proration after early renewal shortens `current_period_end` and erases prepaid renewal month.
- **Findings A & B (Medium):** CI workflow omits `0174`–`0176` triggers/migrations and lacks concurrent `0176` & suspend-race tests.
- **Findings D, E, K (Low–Medium):** Raw DB `status` checks in platform lifecycle actions, expired-trial `usePreview`, and platform status/plan counts.
- **Missing Phase 4 reports:** Historical Phase 4 `54/54` backend assertion breakdown unrecoverable locally.
- **Commercial pricing unconfigured:** Zero-priced seeds properly block self-service invoicing until approved prices are set.

---

## 7. Deployment Prerequisites

- [ ] Explicit resolution & regression tests for **Finding J** (and Findings A–B, plus triage of C–I, K).
- [ ] Green real **PostgreSQL 16** CI runs for both `phase2b1-pg-concurrency.yml` (targeting `0176`) and `phase2b2-pg-migration.yml`.
- [ ] Green `npm run lint` (`tsc --noEmit`), `npm run build`, all 8 backend PGlite suites (`67/67+`), and both frontend Vitest suites (`32/32+`).
- [ ] Staging dry-run covering full tenant lifecycle with real approved test prices & non-ephemeral evidence storage.
- [ ] Stakeholder sign-off on commercial pricing, manual payment SOP, and missing Phase 4 documentation archival.
