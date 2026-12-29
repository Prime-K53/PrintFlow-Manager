# PrintFlow Manager — Phase 7B.3: Operational Notifications Report

**Date:** 2026-12-29  
**Git Status:** `.git` is unavailable in this workspace; all changes remain **uncommitted locally**.  
**Verdict:** `IMPLEMENTATION COMPLETE — WITH LIMITATIONS`

*(Live SMTP email delivery is unverified because no live SMTP provider credentials exist in this container. Real PostgreSQL 16 concurrency/migration verification and live Supabase Storage verification from Phase 7B.2 remain deferred external gates.)*

---

## 1. Initial Audit Findings

Before completing Phase 7B.3, inspection of the cloned workspace confirmed:

1. **Existing Phase 7B.3 foundation present (preserved intact):**
   - Migration `db/migrations/0179_subscription_notification_outbox.up.sql` & `.down.sql` (`public.subscription_notification_outbox` with `FORCE ROW LEVEL SECURITY`, `REVOKE ALL` from `pms_app_role`/`anon`/`authenticated`, `UNIQUE (idempotency_key)`, worker leasing, retry metadata, and attempt history).
   - `src/server/services/subscriptionNotificationService.ts` (SAVEPOINT-isolated enqueue, branded HTML + plain-text templates for all 20 events, SMTP provider abstraction over `nodemailer`, recipient resolution, reminder sweep, `FOR UPDATE SKIP LOCKED` worker, and platform monitoring/retry services).
   - `src/server/scheduler.ts` integration (`enqueueDueSubscriptionReminders` + `claimAndProcessNotificationBatch` inside the tenant tick).
   - `src/server/routes/subscriptionRoutes.ts` endpoints under `/api/platform/notifications/*` gated by `requireAuth`, `csrfProtection`, and `requirePlatformAdmin`.
   - `src/services/platformSubscriptionsApi.ts`, `src/components/admin/platform/PlatformNotificationsSection.tsx`, and tab wiring in `src/components/admin/platform/PlatformSubscriptionsDashboard.tsx`.
2. **Concrete defects & gaps identified and fixed in this pass:**
   - **Build/type errors blocking compilation:**
     - `PlatformNotificationsSection.tsx` imported a non-existent `Modal` export from `../../common/ui` and passed `tone="danger"` to `InlineAlert` (only `"error" | "warning" | "success" | "info"` exist). Migrated to `ModalShell` / `ModalHeader` / `ModalBody` / `ModalFooter` and `tone="error"`.
     - `subscriptionService.ts` did not export `Queryable`, referenced non-existent `planName` on `CompanySubscriptionRecord` (uses `planDisplayName` / `planSlug`), and contained misplaced duplicate `enqueueSubscriptionNotification` blocks inside `createTrialSubscriptionForNewCompany` and `setBillingAdmin` referencing out-of-scope variables.
     - `subscriptionNotificationService.ts` had an implicit `any` parameter in `listPlatformNotifications`.
     - `tests/subscriptions/phase7a-status-consistency.test.ts` referenced `effectiveStatusSql` instead of `deriveEffectiveStatusSql('s', 'NOW()')`.
   - **Missing lifecycle notification emitters in platform-admin actions (`src/server/services/subscriptionService.ts`):**
     - `platformActivateSubscription` (existing-subscription branch) was missing `subscription_activated`.
     - `platformRenewSubscription` was missing `subscription_reactivated` (when restoring `grace`/`read_only`) and `subscription_plan_upgraded` (when renewing onto a higher `sortOrder` tier).
     - `platformSuspendSubscription` was missing `subscription_suspended`.
     - `platformReactivateSubscription` was missing `subscription_reactivated`.
     - `platformCancelSubscription` (when `immediate === true`) was missing `subscription_cancelled`.
     - `platformAssignSubscriptionPlan` was missing `subscription_plan_upgraded` when moving to a strictly higher `sortOrder` tier.
   - **Real expired-trial grace status bug discovered during testing (`src/server/services/subscriptionService.ts`):**
     - `deriveEffectiveSubscriptionStatus` and `deriveEffectiveStatusSql` checked `current_period_end` for `grace` rows even when a trial expired directly into `grace` (leaving `current_period_end` as `NULL`), preventing `grace -> read_only` transition and `subscription_expired` emission. Fixed symmetrically in both TS and SQL using `COALESCE(current_period_end, trial_ends_at)` when `status = 'grace'`.
   - **SMTP acceptance verification & exact due-date reminder boundary (`src/server/services/subscriptionNotificationService.ts`):**
     - Added explicit `info.accepted` / `info.rejected` verification in `defaultSmtpEmailSender.send` so a rejected recipient with zero accepted mailboxes is never marked `sent`.
     - Changed `invoice_approaching_due_date` check from `msLeft > 0` to `msLeft >= 0` so invoices due on the exact boundary day are not skipped.
   - **Missing regression tests & Phase 7B.3 report:** No dedicated Phase 7B.3 backend or frontend test suite or report existed yet.

---

## 2. Existing Notification Infrastructure Reused

- **Email Transport:** Reused existing `nodemailer` dependency and `SMTP_*` environment configuration behind `SubscriptionEmailSender` (`defaultSmtpEmailSender`). No new external messaging vendor or SDK was added.
- **Database & RLS:** Reused migration `0179_subscription_notification_outbox` with system-only RLS (`app.bypass_rls = 'on'`).
- **Scheduler:** Reused `src/server/scheduler.ts` tenant tick (runs even when tenant is read-only or lacks messaging entitlements).
- **Platform Admin RBAC & UI:** Reused `requirePlatformAdmin`, `csrfProtection`, `writeSubscriptionAuditEvent` (append-only `subscription_audit_events`), `PlatformSubscriptionsDashboard.tsx`, `platformSubscriptionsApi.ts`, and design-system primitives (`ModalShell`, `InlineAlert`, `Panel`, `StatusBadge`, `Pagination`).
- **Phase 7A / 7B.1 / 7B.2 Preserved:** All Phase 7A hardening, Phase 7B.1 commercial configuration, and Phase 7B.2 payment-evidence integrity and storage-readiness safeguards remain intact.

---

## 3. Supported Notification Events (20 Event Types)

| Category | Event Type | Authoritative Trigger |
|---|---|---|
| Lifecycle | `trial_started` | `createTrialSubscriptionForNewCompany` |
| Lifecycle | `trial_approaching_expiry` | `enqueueDueSubscriptionReminders` (`<= 3 days`) |
| Lifecycle | `trial_expired` | `syncSubscriptionLifecycleStatus` (`trial -> grace`) |
| Lifecycle | `grace_period_started` | `syncSubscriptionLifecycleStatus` (`trial/active -> grace`) |
| Lifecycle | `grace_period_approaching_expiry` | `enqueueDueSubscriptionReminders` (`<= 2 days`) |
| Lifecycle | `subscription_activated` | `verifyManualPayment` (`approve` on non-active/`new`), `platformActivateSubscription` (new & existing row) |
| Lifecycle | `subscription_plan_upgraded` | `verifyManualPayment` (`upgrade_proration`), `platformRenewSubscription` (higher tier), `platformAssignSubscriptionPlan` (higher tier) |
| Lifecycle | `subscription_suspended` | `platformSuspendSubscription` (internal admin reason excluded) |
| Lifecycle | `subscription_reactivated` | `platformReactivateSubscription`, `platformRenewSubscription` (from `grace`/`read_only`) |
| Lifecycle | `subscription_expired` | `syncSubscriptionLifecycleStatus` (`trial/active/grace -> read_only`) |
| Lifecycle | `subscription_cancelled` | `syncSubscriptionLifecycleStatus` (`-> cancelled`), `platformCancelSubscription` (`immediate === true`) |
| Payment | `payment_evidence_submitted` | `submitManualPayment` (states pending verification; never claims paid/approved) |
| Payment | `payment_approved` | `verifyManualPayment` (`approve`) |
| Payment | `payment_rejected` | `verifyManualPayment` (`reject`, includes actual recorded rejection reason) |
| Payment | `payment_overdue` | `enqueueDueSubscriptionReminders` (open/rejected invoice past due date) |
| Payment | `payment_allocated` | `verifyManualPayment` (`approve` on plan invoice) |
| Invoice | `invoice_issued` | `createSubscriptionInvoice` (via standard/proration creation) |
| Invoice | `invoice_approaching_due_date` | `enqueueDueSubscriptionReminders` (`0 <= msLeft`, `<= 3 days`) |
| Invoice | `invoice_overdue` | `enqueueDueSubscriptionReminders` (open/rejected invoice past due date) |
| Invoice | `invoice_paid` | `verifyManualPayment` (`approve`) |

No marketing notifications were added in Phase 7B.3.

---

## 4. Event Persistence & Processing Architecture

- **Durable Transactional Outbox:** `public.subscription_notification_outbox` stores rendered `subject`, `body_text`, `body_html`, allowlisted `payload_json`, recipient metadata, delivery status, retry timestamps, claim leases, failure category, and bounded `attempt_history` (last 25 attempts).
- **Non-blocking `SAVEPOINT` Enqueue:** `enqueueSubscriptionNotification` wraps every insert in a PostgreSQL `SAVEPOINT`. Any error rolls back only the savepoint and logs a redacted message, ensuring a notification issue **never** reverses or blocks a committed financial or subscription transition.
- **Out-of-Transaction Delivery:** `claimAndProcessNotificationBatch` acquires due rows atomically with `FOR UPDATE SKIP LOCKED`, stamps `status = 'processing'`, `locked_by`, and `locked_until`, releases the DB transaction, invokes `sender.send(...)` outside DB locks, and updates the outcome guarded by `WHERE id = $1 AND locked_by = $2`.
- **Worker Restart Recovery:** Expired leases (`status = 'processing' AND (locked_until IS NULL OR locked_until <= NOW())`) are safely reclaimed by the next worker run.

---

## 5. Idempotency & Duplicate Prevention

- Each row stores a deterministic `idempotency_key` derived from `SHA-256("${eventIdempotencyKey}:${eventType}:${normalizedEmail}")` (`UNIQUE` DB constraint with `ON CONFLICT DO NOTHING`).
- Duplicate calls to `enqueueSubscriptionNotification` and repeated `enqueueDueSubscriptionReminders` sweeps insert `0` duplicate rows.
- Valid recipients are deduplicated case-insensitively per event.
- Manual retries update the existing outbox row in place (preserving `id` and `idempotency_key`) and never replay financial operations. Retrying already-`sent`, `processing`, or `suppressed` rows returns `409`.

---

## 6. Retry & Failure-Handling Policy

- **Classification (`classifyEmailError`):** Distinguishes `unconfigured`, `timeout`, `transient`, `permanent`, and `invalid_recipient`.
- **Bounded Exponential Backoff (`computeRetryDelayMs`):** `min(baseMs * 2^(attempt-1), 24h)` (default base `60000ms` via `SMTP_RETRY_BASE_MS`).
- **Max Attempts:** Default `5` (`SMTP_MAX_ATTEMPTS`, bounded `1..20`). Repeated transient failures transition to `failed_permanent` once `attempt_count >= max_attempts`.
- **Unconfigured Provider Fail-Safe:** When SMTP is unconfigured, rows transition to `skipped_unconfigured` (rechecked every `15m`) and are **never** marked `sent`.
- **Send Timeout:** Bounded via `SMTP_SEND_TIMEOUT_MS` (default `15000ms`, capped `1s..60s`).

---

## 7. Templates & Recipient Rules

- Branded PrintFlow Manager HTML + plain-text templates with clear heading, event summary, authoritative details (organization, plan, invoice reference, amount + currency, dates), and next action.
- All HTML values escaped via `escapeHtml`; subjects, headers, and stored metadata stripped of CR/LF/control chars via `stripHeaderCtl`.
- Strict payload allowlist (`ALLOWED_PAYLOAD_KEYS`) excludes storage keys, payment-evidence filenames, raw evidence bytes, credentials, and internal platform-admin notes.
- `payment_evidence_submitted` explicitly states **"pending verification"** and **"has not yet been approved or applied."**
- `payment_rejected` includes the exact recorded rejection reason.
- **Recipient Resolution (`resolveSubscriptionRecipients`):** Subscription owner → active delegated company billing admins → fallback to active company Administrators and company profile email if no valid primary exists. Malformed addresses are stored with `status = 'suppressed'`, `failure_category = 'invalid_recipient'`, `is_permanent_failure = TRUE`. Essential transactional notices are never suppressed by optional marketing opt-outs.

---

## 8. Security & Company-Isolation Verification

- All `/api/platform/notifications/*` routes sit behind `router.use('/platform', requireAuth, csrfProtection, requirePlatformAdmin)`.
- Anonymous requests return `401`; non-platform company administrators return `403`.
- Table-level `FORCE ROW LEVEL SECURITY` (`app.bypass_rls = 'on'`) plus `REVOKE ALL` from `pms_app_role`, `anon`, and `authenticated`.
- `getSmtpProviderStatus` exposes only boolean/numeric readiness flags and missing env var **names** — never `SMTP_PASS`, `SMTP_USER`, or secrets.
- `sanitizeNotificationError` redacts URL credentials, `password=`, `secret=`, `token=`, and `Bearer` headers before storing or logging.
- `listPlatformNotifications` excludes `body_text` / `body_html`; detail view exposes `bodyText` only (no raw HTML or credentials).

---

## 9. Administrative Monitoring Functionality

Platform admins can access the **Notifications** tab in `PlatformSubscriptionsDashboard.tsx` to:

- View provider configuration status and missing env var names when unconfigured.
- View summary counts (`pending`, `sent`, `failed_retryable`, `failed_permanent`, `skipped_unconfigured`, `suppressed`).
- Filter outbox rows by status, category, event type, and company ID.
- Inspect event type, recipient email, reference, delivery status, attempts (`attemptCount/maxAttempts`), failure category, permanent failure flag, last/next attempt time, message preview, and full attempt history via `ModalShell`.
- Trigger manual retry on failed/unconfigured notifications (audited via `SUBSCRIPTION_NOTIFICATION_RETRY_QUEUED`) and manually run the due queue.

---

## 10. Files Changed & Migrations

- **Migration (pre-existing from cloned repo, unchanged):** `db/migrations/0179_subscription_notification_outbox.up.sql` & `.down.sql` (no new migration required).
- **Modified:**
  - `src/components/admin/platform/PlatformNotificationsSection.tsx` (replaced missing `Modal` import with `ModalShell`/`ModalHeader`/`ModalBody`/`ModalFooter`; `InlineAlert tone="error"`)
  - `src/server/services/subscriptionNotificationService.ts` (typed `mapOutboxRow` callback, added SMTP `accepted`/`rejected` verification, `msLeft >= 0` exact due-date boundary)
  - `src/server/services/subscriptionService.ts` (exported `Queryable`, fixed `planSlug` fallback, removed misplaced duplicate notification blocks, wired missing platform lifecycle emitters, fixed `grace` with `NULL` `current_period_end` in TS & SQL status derivation)
  - `tests/subscriptions/phase7a-status-consistency.test.ts` (updated `effectiveStatusSql` -> `deriveEffectiveStatusSql('s', 'NOW()')`)
- **Added:**
  - `tests/subscriptions/phase7b3-operational-notifications.test.ts`
  - `src/components/admin/platform/PlatformNotificationsSection.test.tsx`
  - `docs/subscriptions/PHASE_7B_3_OPERATIONAL_NOTIFICATIONS_REPORT.md`
- **Updated docs:**
  - `docs/subscriptions/SUBSCRIPTION_MASTER_STATUS_AUDIT.md`

---

## 11. Tests Executed & Exact Results

| Check | Command | Result |
|---|---|---|
| Phase 7B.3 backend suite (sections 0–7) | `npx tsx tests/subscriptions/phase7b3-operational-notifications.test.ts` | **PASS** (all 8 sections) |
| Phase 7A status consistency (168 TS/SQL parity cases) | `npx tsx tests/subscriptions/phase7a-status-consistency.test.ts` | **PASS** (5/5) |
| Phase 7A engineering hardening | `npx tsx tests/subscriptions/phase7a-engineering-hardening.test.ts` | **PASS** (7/7) |
| Phase 7B.1 commercial configuration | `npx tsx tests/subscriptions/phase7b1-commercial-configuration.test.ts` | **PASS** (9/9) |
| Phase 7B.2 payment infrastructure | `npx tsx tests/subscriptions/phase7b2-payment-infrastructure.test.ts` | **PASS** (10/10) |
| Frontend Vitest (notifications, platform dashboard, tenant billing, billing admins) | `npx vitest run src/components/admin/platform/PlatformNotificationsSection.test.tsx src/components/admin/platform/PlatformSubscriptionsDashboard.test.tsx src/components/subscription/TenantBillingPage.test.tsx src/components/subscription/BillingAdminsPanel.test.tsx` | **PASS** (4/4 files, 50/50 tests) |
| TypeScript check & production build | `tsc --noEmit` + `vite build && esbuild server` | Verified after doc edits (reported in final turn summary) |

*Note:* `TenantBillingPage.test.tsx` logs pre-existing React `act(...)` warnings inside `SubscriptionEnforcementBanner` (unchanged from Phase 7A).

---

## 12. Live Provider Verification

- **Real SMTP provider configured?** **No.** No `SMTP_HOST` / `SMTP_USER` / `SMTP_PASS` / `SMTP_FROM` credentials exist in this environment.
- **Live email delivery verified?** **No** — tested exclusively via an injectable test adapter (`SubscriptionEmailSender`) and verified that unconfigured SMTP safely records `skipped_unconfigured`.
- **Durable outbox persistence verified?** **Yes (locally on embedded PGlite).** Not yet verified on live external PostgreSQL 16.

---

## 13. Outstanding Operational & Commercial Blockers

1. **Live SMTP configuration & end-to-end delivery test** (`SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`, `SMTP_REPLY_TO`) on staging/production.
2. **Real PostgreSQL 16 verification** (`phase2b1-payment-concurrency.pg.test.ts` and `phase2b2-migration-0172.pg.test.ts` including migration `0179`).
3. **Live Supabase Storage verification** from Phase 7B.2 (`SUPABASE_URL`, `SUPABASE_SECRET_KEY`, `SUPABASE_STORAGE_BUCKET`).
4. **Commercial inputs:** Official MWK plan pricing, seller profile population on staging/prod, Malawi tax localization & MRA review (Decision 4), Decision 3 (`finance.period_close`), Decision 6 (post-downgrade historical read-only access), and Finding J Option A/B/C/D.
5. **Local-only workspace:** `.git` is unavailable in this workspace; changes are uncommitted locally.
