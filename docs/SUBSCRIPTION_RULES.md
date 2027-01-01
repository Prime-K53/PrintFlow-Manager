# PrintFlow Manager — Subscription Rules

This document records the exact rules enforced by the PrintFlow Manager subscription codebase today (migrations `0163` and `0170`–`0183`, `src/server/services/subscriptionService.ts`, `src/server/services/subscriptionPricingService.ts`, `src/server/services/subscriptionRenewalService.ts`, `src/server/services/subscriptionNotificationService.ts`, `src/server/services/entitlements.ts`, `src/server/services/platformSellerProfileService.ts`, and `src/server/routes/subscriptionRoutes.ts`).

---

## Mandatory Core Rules

1. **Issued invoices and approved payments are never edited or deleted; corrections are new records.**
   - Enforced at the database layer by `trg_subscription_invoice_snapshot_immutable` (`db/migrations/0178_subscription_invoice_snapshot_immutability.up.sql`), which blocks mutations to snapshotted seller/customer/payment-instruction/line-description fields, amounts, currency, billing cycle, and invoice identifiers.
   - `subscription_audit_events` is strictly append-only via `trg_sub_audit_immutable` (`db/migrations/0163_subscription_foundation.up.sql`).
   - Voiding an open invoice transitions `status` to `'void'` with a mandatory reason and audit event; it never deletes the row. Corrections are issued as new records.
2. **Every money or state change is transactional, idempotent and audit logged.**
   - Invoice creation (`createStandardSubscriptionInvoice`, `createUpgradeProrationInvoice`), payment submission (`submitManualPayment`), payment verification (`verifyManualPayment`), voiding (`voidPlatformInvoice`), and platform lifecycle actions execute inside a single PostgreSQL transaction.
   - Requests use idempotency keys (`idempotency_key` + SHA-256 `idempotency_request_hash`) guarded by transaction-scoped advisory locks (`pg_advisory_xact_lock`) and partial unique indexes (`uq_sub_invoice_standard_idempotency`, `uq_sub_invoice_upgrade_idempotency`, `uq_sub_pay_normalized_ref`). Replaying the same payload returns the existing row (`idempotentReplay: true`); reusing a key with a different payload returns `409 IDEMPOTENCY_KEY_REUSED`.
   - Every transition writes an immutable record to `subscription_audit_events`.
3. **Every query is scoped to its tenant, with a test proving another tenant gets refused.**
   - Tenant-owned tables (`company_billing_admins`, `company_subscription_addons`, `subscriptions`, `subscription_invoices`, `subscription_payment_submissions`, `subscription_audit_events`) enforce `FORCE ROW LEVEL SECURITY` scoped by `company_id` (`db/migrations/0163_subscription_foundation.up.sql`, `0174_subscription_rls_and_policy_hardening.up.sql`).
   - Platform/system-only tables (`platform_admin_idempotency`, `platform_seller_profiles`, `subscription_notification_outbox`) enforce `FORCE ROW LEVEL SECURITY` and `REVOKE ALL` from `pms_app_role`, `anon`, and `authenticated` (`db/migrations/0175`, `0177`, `0179`).
   - Cross-tenant refusal is verified by the backend subscription security and RLS test suites (including `tests/subscriptions/phase2b1-payment-integrity.test.ts` and `tests/subscriptions/phase7a-engineering-hardening.test.ts`).
4. **Business decisions that are not written down are asked about, never guessed.**
   - Placeholder prices (`MWK 0.00`), unapproved tax rules, missing seller details, and undefined commercial policies fail closed (e.g., `409 PLAN_PRICE_NOT_CONFIGURED`) until formally approved in `docs/subscriptions/PHASE5A_BUSINESS_DECISIONS.md`.

---

## 1. Money Type & Rounding

- **Database storage:** `NUMERIC(14,2)` across plan prices, invoice subtotals, proration credits, totals, and payment amounts (`db/migrations/0163_subscription_foundation.up.sql`).
- **Default currency:** `SUBSCRIPTION_DEFAULT_CURRENCY = 'MWK'` (`src/server/services/platformSellerProfileService.ts`).
- **Application arithmetic:** Exact integer minor units (`BigInt` cents) via `parseMoneyCents` and `formatMoneyCents` (`src/server/services/subscriptionService.ts`). Floating-point arithmetic is not used for billing, totals, or payment comparisons.
- **Proration rounding:** `HALF_UP` integer rounding in `calculateUpgradeProration` (`src/server/services/subscriptionService.ts`).
- **Negative amounts:** Rejected (`400 INVALID_INVOICE_AMOUNT`).
- **Underpayments & overpayments:** Manual payment submissions must equal `subscription_invoices.total_amount` to the exact minor unit (`400 PAYMENT_AMOUNT_UNDERPAID` / `400 PAYMENT_AMOUNT_OVERPAID`).
- **Invoice number format:** `SUB-YYYYMMDD-XXXXXX` (`SUBSCRIPTION_INVOICE_NUMBER_FORMAT`, 6 uppercase hex characters; `subscription_invoices.invoice_number UNIQUE`). Concurrent allocations retry up to 8 times inside a `SAVEPOINT sub_inv_num_retry` on PostgreSQL `23505` for `subscription_invoices_invoice_number_key` only; idempotency-key `23505` errors are never swallowed.
- **Receipt number format:** `RCP-YYYYMMDD-XXXXXX` (`subscription_payment_receipts.receipt_number UNIQUE`), issued atomically inside the transaction approving a payment, applying tenant credit, or recording an underpayment receipt. See `docs/subscriptions/PAYMENTS_RECEIPTS_REFUNDS_REVERSALS.md` for the full data model and state diagrams.
- **Default due window:** `SUBSCRIPTION_INVOICE_DUE_DAYS = 7` days from issuance (`src/server/services/platformSellerProfileService.ts`).

---

## 2. Timezone & Billing Windows

- All timestamps are stored as `TIMESTAMPTZ` and serialized in **UTC ISO-8601**.
- Grace window length: `GRACE_PERIOD_DAYS = 7` (`src/server/services/subscriptionService.ts`).
- Period extensions use `addCalendarMonths` anchored on UTC calendar dates.
- Effective status is computed identically in TypeScript (`deriveEffectiveSubscriptionStatus`) and PostgreSQL (`SQL` mirror helper using `INTERVAL '7 days'`), preventing drift between overview counts, lifecycle checks, and entitlement gates.
- Billing calendar day boundaries for scheduled renewal lead days and advance reminder buckets use **`Africa/Blantyre` (UTC+2)** via `getZonedDateKey` and `diffCalendarDaysInZone` (`src/server/services/subscriptionNotificationService.ts`).

---

## 3. Invoice & Payment State Transitions

### Subscription Invoices (`subscription_invoices`)
- `open`: Newly issued invoice with immutable seller, customer, payment-instruction, and line-description snapshots (`snapshot_version = 1`).
- `pending_verification`: A manual payment submission with exact amount and verified evidence file is awaiting platform-admin review.
- `partially_paid`: An explicit underpayment receipt or partial tenant-credit application has been recorded while a shortfall remains (`db/migrations/0181_payment_receipts_reversals_refunds_credits.up.sql`).
- `paid`: Payment approved inside the same transaction that settles the invoice and applies subscription activation/renewal/upgrade. Terminal state for editing, deleting, or voiding (`409 INVOICE_ALREADY_PAID`); only an approved reversal record can transition it to `reversed`.
- `rejected`: Payment submission rejected with a recorded reason; invoice returns to payable state according to eligibility rules while rejected payment reference remains blocked by `uq_sub_pay_normalized_ref`.
- `void`: Open invoice voided by a platform admin (`voidPlatformInvoice`) with mandatory reason (`>= 3` characters). Blocked if already `paid`, `void`, `cancelled`, or if a `pending_verification` payment exists (`409 PENDING_PAYMENT_EXISTS`).
- `cancelled`: Cancelled invoice status preserved from migration `0170`.
- `reversed`: An approved payment against the invoice was reversed via a platform-superuser reversal record (`subscription_payment_reversals`).

### Receipts, Reversals, Refunds & Tenant Credits (`0181`, updated in `0189`)
- **Immutable receipts (`subscription_payment_receipts`) & append-only credits (`subscription_tenant_credits`):** Protected by `trg_sub_receipt_immutable` and `trg_sub_tenant_credits_immutable` (`prevent_subscription_ledger_mutation()`). Original approved payments are never mutated or deleted.
- **Single platform superuser approval (`0189`):** PrintFlow Manager has **one platform superuser** (it is not Prime ERP). Payment reversals (`subscription_payment_reversals`), manual refunds (`subscription_refunds`), and custom quotes do **not** require a second platform admin, while strictly verifying active `platform_admins` membership in the database and recording full audit trails. Tenant admins never receive platform-level approval privileges.
- **Partial refunds & net-paid math:** Partial and full refunds are allowed up to `net_paid = approved_amount - approved_reversals - paid_refunds` (with `requested`/`approved` refunds reserved in `available_to_refund`). Unpaid `requested`/`approved` refunds block payment reversals (`409 PENDING_REFUND_EXISTS`).
- **Manual refund payouts:** Require `bank_transfer` or `mobile_money` plus a non-empty reference (`chk_sub_refund_payout_complete`).
- **Reversal access policy:** Reversing the latest payment restores `pre_approval_sub_snapshot` (`exact_revert`). Reversing an earlier payment after a later paid upgrade keeps the newer plan record and immediately moves the subscription to `read_only` grace (`after_later_upgrade_read_only`).
- **Exact-match manual submissions preserved:** Self-service manual submissions still require exact invoice total; overpayments and underpayments go strictly through platform-admin settlement endpoints (`overpayment`, `underpayment`, `apply-credit`).

### Global Lock Order (Deadlock Prevention)
Transactions acquire locks in strict order:
- `#0` Advisory lock (`pg_advisory_xact_lock`) for request idempotency keys and tenant credit balance serialization
- `#1` `subscription_invoices FOR UPDATE`
- `#2` `subscription_payment_submissions FOR UPDATE`
- `#3` `subscription_refunds FOR UPDATE` / `subscription_payment_reversals FOR UPDATE`
- `#4` `subscriptions FOR UPDATE`

All payment verification, voiding, reversal, and refund payout flows acquire locks in this order, preventing deadlock cycles and race conditions.

---

## 4. Subscription State Transitions

Trackable statuses: `trial`, `active`, `grace`, `read_only`, `pending_payment`, `suspended`, `cancelled`.

- **`trial`:** Time-limited trial period; expired unsynced trials drop preview plan entitlements immediately via `deriveEffectiveSubscriptionStatus`.
- **`active`:** Current paid period (`now <= current_period_end`).
- **`grace`:** Past `current_period_end` within `GRACE_PERIOD_DAYS` (7 days).
- **`read_only`:** Past grace window without renewal or after reversal of a payment superseded by a later upgrade; mutations blocked while historical read access remains preserved.
- **`pending_payment`:** Awaiting payment settlement for a new/required plan invoice.
- **`suspended`:** Administratively suspended by a platform admin.
- **`cancelled`:** Cancelled at period end (`cancel_at_period_end = TRUE`) or terminated immediately by platform administration.
  - **Resume before period end (Part A — approved):** **Business Owners only** (plus Platform Admins) may withdraw a scheduled cancellation via `POST /api/subscriptions/resume` (`resumeCancelledSubscription`, `requireBillingAuthority({ ownerOnly: true })`) while `now <= current_period_end` (or `trial_ends_at` during trial). There is **no cooling-off period or cap** on cancel/resume cycles. Resuming clears `cancel_at_period_end = FALSE` and `cancelled_at = NULL` with **no charge (`MWK 0.00`)**, **no period extension**, and **no duplicate invoices** — and immediately re-enables scheduled renewal invoicing for active paid subscriptions. Idempotent replays with the same `Idempotency-Key` and payload return `idempotentReplay: true`; reusing a key with a different payload or against a subsequent cancellation returns `409 IDEMPOTENCY_KEY_REUSED`.
  - **After period end:** Returns `409 PERIOD_ENDED_NEW_PURCHASE_REQUIRED`; tenants must complete a normal new subscription purchase (`invoiceType: 'new'`).
  - **Immediate admin cancellation / suspension:** Platform-admin immediate cancellation before period end remains blocked from self-service resume (`409 ADMIN_CANCELLED_REQUIRES_REVIEW`); suspended subscriptions return `409 SUBSCRIPTION_SUSPENDED`.
- **Prepaid stacked-period upgrades (Part B — Option 3 implemented):**
  - **Pricing rule (`option_3_locked_current_target_rate`):** Walks backward across contiguous, settled, unreversed paid `new`/`renewal` receipts covering the current period and every future prepaid period (`resolvePrepaidUpgradeQuote`). Prices every period at **today's target plan rate** (`resolveEffectivePrice(..., { asOf: now, isRenewal: false })`) — prorating the running period (`remainingDays / totalDays`, `HALF_UP` minor units) and charging each prepaid future period in full — minus what was **actually paid** (`receipt.amount_received`) for that specific period. Scheduled future price increases remain reserved for the next unbilled renewal and are shown as an informational notice on the quote.
  - **Period-by-period preview & approval:** `POST /api/subscriptions/upgrade-quote` returns the full `periods[]` breakdown (dates, days, target charge, actual paid credit, amount due per period, preserved paid-through date, and `scheduledNextPrice` if scheduled). Creating the invoice (`upgradeMode: 'prepaid_stacked'`) does **not** switch entitlements; plan entitlements switch **only after manual payment approval**, preserving exact `current_period_start`, `current_period_end`, and `ends_at`.
  - **Unpaid rollover guard:** If the current period rolls over (`now >= activePeriodEnd`) while a prepaid upgrade invoice is still unpaid, submitting or approving payment fails closed with `409 UPGRADE_PERIOD_ROLLED_OVER` (and changed paid-through dates fail with `409 SUBSCRIPTION_PERIOD_CHANGED`).
  - **Reversal before or after upgrade:** A pending reversal on any underlying prepaid payment blocks submitting/approving the upgrade invoice (`409 PREPAID_UNDERLYING_REVERSAL_PENDING`). An approved reversal **before** upgrade approval fails closed (`409 PREPAID_UNDERLYING_PAYMENT_REVERSED` or `409 SUBSCRIPTION_PERIOD_CHANGED`). An approved reversal **after** upgrade follows the existing settlement policy (`after_later_upgrade_read_only`), preserving the newer plan record and immediately moving access to `read_only` grace pending manual reconciliation.
  - **Manual review fallback:** Uncovered cases (missing/gap/overlap receipts, prior upgrade/adjustment invoices in the chain, mixed plans or billing cycles, cycle switches, custom billing cycles, zero/invalid paid amounts, credits exceeding target charge, or total due `<= 0`) fail closed with `409 PREPAID_RENEWAL_UPGRADE_REQUIRES_REVIEW`.
- **Custom billing cycles (`'custom'`):** Rejected on tenant routes (`400 INVALID_BILLING_CYCLE`); platform-managed only.
- **Quote-only plans (Diamond):** Blocked from self-service pricing and invoice creation (`is_quote_only = TRUE`).
- **Admin overrides:** Bounded by `isAdminOverrideExpired` / `isAdminOverrideEffective` and fully audited.

---

### Versioned Pricing & Grandfathering (`0182`)
- **Immutable price versions (`subscription_price_versions`):** Supports `item_type` in `('plan', 'addon', 'seat')` and `billing_cycle` in `('monthly', 'annual', 'one_time')`. Enforced read-only by `trg_sub_price_ver_immutable` (`prevent_price_version_mutation()`): deletions are rejected, core financial/identity fields cannot change, and `active`/`cancelled` rows are read-only (except stamping `notice_sent_at` once from `NULL`).
- **Migration of existing prices:** All existing `subscription_plans` monthly and annual prices are backfilled into `version_number = 1` with `change_kind = 'migration'` and `status = 'active'` without changing any amount.
- **Notice period for price increases:** Minimum **30 days advance notice** (`PRICE_INCREASE_MIN_NOTICE_DAYS = 30`). Attempting an increase without an `effectiveFrom` at least 30 days ahead returns `400 PRICE_NOTICE_PERIOD_REQUIRED`. Increases are stored as `scheduled` and queued for email notice (`price_change_scheduled`). Cached `subscription_plans` prices remain at the currently active price until `effective_from`.
- **Immediate price decreases:** Price decreases (and initial configuration from `MWK 0.00` to a positive price) apply immediately without waiting for the notice period, with optional email notice (`notifyTenants?: boolean`, event `price_decrease_effective`).
- **Default grandfathering rule:** Existing active subscribers default to `until_next_renewal` — they stay on the old price mid-period until `current_period_end` (`isRenewal = false`), and move to the new price on renewal. Platform admins may also set explicit tenant grandfathering (`subscription_price_grandfathering`) until a fixed date (`admin_fixed_date`) or indefinitely (`admin_indefinite`, `grandfather_until IS NULL`).
- **Decrease pass-through fairness:** If a published list price drops below a grandfathered tenant's locked price, `resolveEffectivePrice` automatically returns the lower published price (`price_source = 'published_decrease'`).
- **Single shared resolver (`resolveEffectivePrice`):** Every price read (public plans, tenant current plans, upgrade quotes, standard invoices, renewal invoices, upgrade proration invoices) calls `resolveEffectivePrice` in `src/server/services/subscriptionPricingService.ts`. Invoices persist nullable `price_version_id` and `price_source` provenance while keeping all issued invoice amounts immutable.
- **Plan entitlements remain live-reference:** API responses preserve `versioningMode: 'live_reference'` for features/entitlements and expose `priceVersioningMode: 'versioned'` for pricing. See `docs/subscriptions/VERSIONED_PRICING.md`.

### Scheduled Renewals, Reminders & In-App Notifications (`0183`)
- **Configurable renewal lead & notice windows:** Controlled via `SUBSCRIPTION_RENEWAL_LEAD_DAYS` (default `7`, clamped `1..60`) and `SUBSCRIPTION_RENEWAL_NOTICE_DAYS` (defaults to lead days, clamped `1..60`).
- **Idempotency & concurrency guarantee:** Renewal invoices record `renewal_period_start` and `renewal_period_end`, protected by partial unique index `uq_sub_invoice_one_renewal_per_period` on `(subscription_id, renewal_period_start, renewal_period_end) WHERE invoice_type = 'renewal' AND renewal_period_start IS NOT NULL AND renewal_period_end IS NOT NULL AND status NOT IN ('void', 'cancelled')`. Concurrent sweeps lock `subscriptions FOR UPDATE` and catch `23505` inside a `SAVEPOINT` to return `skipped_already_invoiced`.
- **Pricing & downtime catch-up:** Renewal invoices price the **new period** through `resolveEffectivePrice(..., { asOf: targetPeriodStart, isRenewal: true })`. When a renewal was missed during downtime (`daysUntilEnd <= 0`), the sweep creates the invoice once with `dueAt = now + SUBSCRIPTION_INVOICE_DUE_DAYS`.
- **Exclusions & admin review flags:** Cancelled (`cancel_at_period_end`), non-renewable statuses, and prepaid future periods are skipped. Pending downgrades (`pending_plan_id`, `pending_billing_cycle`) effective at/before `current_period_end` are honored. Quote-only (Diamond), custom-cycle, zero/unpriced, ineligible downgrade, and incomplete seller-profile cases are recorded in `subscription_renewal_flags` (system-only) for admin review instead of guessing an amount.
- **Advance reminders & failed-email retry:** Renewal notices (`advance`, `3d`, `1d`) share the exact idempotency key `sub:<id>:renewal_notice:<periodEndKey>:<bucket>` between `runScheduledRenewalInvoicingForCompany` and `enqueueDueSubscriptionReminders`, preventing duplicates. Failed email deliveries record `next_attempt_at` with exponential backoff and are retried deterministically using the worker clock (`now`).
- **In-app billing notifications:** Stored in `subscription_in_app_notifications` with per-user read state in `subscription_in_app_notification_reads`. Restricted strictly to billing-authorized users (`requireBillingAuthority()`), with relative links sanitized to `/subscription-billing...`. `SubscriptionEnforcementBanner` remains unchanged. See `docs/subscriptions/SCHEDULED_RENEWALS_AND_NOTIFICATIONS.md`.

---

## 5. Tenant Isolation & Security

- Every tenant table carries `company_id` and enforces `FORCE ROW LEVEL SECURITY` (including `subscription_payment_receipts`, `subscription_payment_reversals`, `subscription_tenant_credits`, `subscription_refunds` from `0181`, `subscription_price_grandfathering` from `0182`, and `subscription_in_app_notifications` / `subscription_in_app_notification_reads` from `0183`).
- `subscription_price_versions` (`0182`) and `subscription_renewal_flags` (`0183`) are system-only tables (`FORCE ROW LEVEL SECURITY` with `current_setting('app.bypass_rls', true) = 'on'`, `REVOKE ALL` from `pms_app_role`, `anon`, and `authenticated`). Tenant-scoped routes querying `subscription_price_grandfathering` under `db.withCompanyDb` omit joins to `subscription_price_versions`.
- Cross-company reads/writes are blocked both in route/service predicates and by PostgreSQL RLS policies.
- Receipt PDF downloads return `Cache-Control: no-store` and `X-Content-Type-Options: nosniff`; cross-tenant receipt requests return `404`.
- Evidence files (`stored_files`) are validated for `company_id` ownership and submitting-user authorization before submission creation (`validateEvidenceFileOwnership`).
- Tampered or missing payment evidence emits `PAYMENT_EVIDENCE_INTEGRITY_FAILED` and fails closed with `409` (`src/server/routes/subscriptionRoutes.ts`).

---

## 6. Audit Logging

- Table: `subscription_audit_events` (append-only, protected by `trg_sub_audit_immutable`).
- Records `company_id`, `actor_user_id`, `actor_username`, `actor_scope` (`owner`, `billing_admin`, `platform_admin`, `system`), `event_type`, `entity_type`, `entity_id`, and `new_state`/`previous_state` snapshots.
- Key events include: `INVOICE_CREATED`, `INVOICE_VOIDED`, `PAYMENT_SUBMITTED`, `PAYMENT_APPROVED`, `PAYMENT_REJECTED`, `PAYMENT_EVIDENCE_INTEGRITY_FAILED`, `PAYMENT_REVERSAL_REQUESTED`, `PAYMENT_REVERSAL_APPROVED`, `PAYMENT_REVERSAL_REJECTED`, `REFUND_REQUESTED`, `REFUND_APPROVED`, `REFUND_REJECTED`, `REFUND_PAID`, `OVERPAYMENT_CREDIT_RECORDED`, `UNDERPAYMENT_RECEIPT_RECORDED`, `TENANT_CREDIT_APPLIED`, `PRICE_VERSION_ACTIVATED`, `PRICE_CHANGE_SCHEDULED`, `PRICE_CHANGE_CANCELLED`, `PRICE_GRANDFATHERING_SET`, `PRICE_GRANDFATHERING_REVOKED`, `RENEWAL_ADMIN_REVIEW_FLAGGED`, `RENEWAL_ADMIN_REVIEW_RESOLVED`, `CANCELLATION_SCHEDULED`, `CANCELLATION_WITHDRAWN`, billing admin grant/revoke/re-grant, plan pricing updates, and seller profile updates.
- Outbox notifications are enqueued atomically in `subscription_notification_outbox` (`db/migrations/0179_subscription_notification_outbox.up.sql`) with deterministic `event_idempotency_key` values (e.g., `inv:<id>:issued`, `inv:<id>:paid:<subId>`, `pay:<subId>:allocated`, `price_ver:<id>:co:<companyId>`, `sub:<id>:renewal_notice:<periodEndKey>:<bucket>`, `sub:<id>:resumed:<keyOrWindow>`).

---

## 7. Permissions & Entitlement Checks

- **Platform admin guard:** `requirePlatformAdmin` (`src/server/services/entitlements.ts`) gates plan pricing, seller profile, commercial readiness, manual payment approval/rejection, invoice voiding, reversals, refunds, credit/overpayment/underpayment adjustments, and lifecycle overrides.
- **Tenant billing authority guard:** `requireBillingAuthority` (`{ ownerOnly?: boolean }`) gates tenant subscription, invoice, payment submission, receipt PDF, credit, reversal, refund history, and in-app billing notification routes.
- **Feature entitlement middleware:** `requireEntitlement`, `requireAnyEntitlement`, and `requireEntitlementOrHistoricalRead`.
- **Historical downgrade access:** `requireEntitlementOrHistoricalRead` preserves scoped read-only access to legitimate historical premium records after downgrade while blocking premium mutations.
- **Universal core features (always enabled across all plans):**
  - `core.gl_integrity`
  - `core.rls_security`
  - `core.audit_trail`
  - `core.advances_reconciliation`
  - `core.consent_suppression`
  - `core.ai_budget_audit`
  - `core.safe_exports`
  - `core.backups_diagnostics`
- **Account classification:** `test_demo` accounts bypass feature gates for evaluation (`isTestDemo`), whereas `production` accounts strictly enforce active plan entitlements.

---

## 8. Open Decisions Blocking Downstream Work (`docs/subscriptions/PHASE5A_BUSINESS_DECISIONS.md`)

| # | Open Decision | Downstream Work Blocked |
| --- | --- | --- |
| 1 | Commercial MWK plan pricing (`MWK 0.00` placeholders; fails closed `409 PLAN_PRICE_NOT_CONFIGURED`) | **Renewals**, **cancellation and upgrades**, **price changes**, **add-ons**, **seats**, self-service launch |
| 2 | Grace-period renewal billing anchor (`now` vs backdate to expired `current_period_end`) | **Renewals** |
| 3 | Reusing rejected payment references (`uq_sub_pay_normalized_ref` permanently blocks reuse) | **Receipts and refunds** (dispute/resubmission policy), **renewals** (retrying after typo/wrong invoice) |
| 4 | ~~Self-service cancellation undo / resume~~ (**Resolved — Part A approved & implemented**) | Approved: **Business Owner only**, **no cooling-off period or cap**, and **platform-admin immediate cancels remain blocked** from self-service resume (`409 ADMIN_CANCELLED_REQUIRES_REVIEW`). |
| 5 | Custom billing cycles (`'custom'`) | **Renewals**, **Diamond quotes** |
| 6 | ~~60-day price change notice & grandfathering~~ (**Resolved in Phase 11 / `0182`**) | Approved: **30-day minimum notice** for increases, **immediate price decreases** with optional email, default **`until_next_renewal`** grandfathering, and optional admin fixed-date or indefinite locks via `resolveEffectivePrice`. |
| 7 | Additional seat & add-on pricing / SKU launch (`extra_seats` & `subscription_addons` unpriced) | **Add-ons** (`printing.exams.basic` Gold paid add-on), **seats** |
| 8 | ~~Diamond quotation workflow~~ (**Implemented — single platform superuser policy**) | Quote requests, versioned quotes, explicit single-superuser approval confirmation (`0189`), revisions, expiry, single-invoice conversion, custom-term renewals, and notifications implemented (`docs/subscriptions/CUSTOM_QUOTES.md`). No monetary auto-approval thresholds. Closed accounting periods remain locked by default and allow exceptional reopening only by the platform superuser with written justification, explicit confirmation, reconciliation, append-only audit (`accounting_period_reopen_audit`), and explicit reclosure. |
| 9 | ~~Prepaid stacked-period upgrade pricing rule~~ (**Resolved — Part B Option 3 approved & implemented**) | Approved: **Option 3** — price every prepaid future period at today's target rate, deduct actual paid amount per period, preserve paid-through window, switch entitlements only after manual payment approval, keep scheduled increases for the next unbilled renewal, guard rollover/reversals, and keep uncovered cases in manual review (`409 PREPAID_RENEWAL_UPGRADE_REQUIRES_REVIEW`). |

Additional open confirmations for Phase 10 / tax compliance:
- **Receipt numbering format:** Currently `RCP-YYYYMMDD-XXXXXX` (mirroring `SUB-YYYYMMDD-XXXXXX`). Confirm with the accountant whether MRA requires strict gapless sequential receipt numbers instead.
- **Platform approval model:** PrintFlow Manager operates with **one platform superuser** (no second platform admin required for quotes, reversals, or refunds); explicit confirmation and immutable audit logs apply to approvals and exceptional closed-period reopening.
- **Reversal-after-upgrade policy:** Reversing an earlier payment after a later paid upgrade preserves the newer plan record and immediately moves access to `read_only` grace pending manual reconciliation.
- **Accountant/MRA tax review:** Pending (`docs/subscriptions/ACCOUNTANT_TAX_QUESTIONS.md`).

Additional open confirmations for Phase 12 (scheduled renewals & notifications):
- **Default lead & notice window:** Currently defaults to `7` days (`SUBSCRIPTION_RENEWAL_LEAD_DAYS` / `SUBSCRIPTION_RENEWAL_NOTICE_DAYS`) with `3d`/`1d` reminders; confirm preferred commercial cadence.
- **Downtime catch-up anchor:** Renewal period starts at the expired `current_period_end` while invoice due date is `+7` days from catch-up (linked to Open Decision #2 above).
- **Permanent email failure alerts:** Failed emails reaching `failed_permanent` appear in the Platform Admin Console; confirm whether platform admins should also receive an alert email.

Additional documented launch prerequisites in `docs/subscriptions/PHASE5A_BUSINESS_DECISIONS.md`: Seller Profile/TPIN/bank details (required for live invoices and **receipts and refunds**) and Malawi tax/MRA compliance review (**receipts and refunds**).
