# Scheduled Renewals, Advance Reminders & In-App Billing Notifications

Migration: `db/migrations/0183_scheduled_renewals_and_billing_notifications.up.sql` (reversible via `.down.sql`).

## Environment Variables

- `SUBSCRIPTION_RENEWAL_LEAD_DAYS` (default `7`, clamped `1..60`): Calendar days in `Africa/Blantyre` before `current_period_end` when renewal invoices are created.
- `SUBSCRIPTION_RENEWAL_NOTICE_DAYS` (defaults to `SUBSCRIPTION_RENEWAL_LEAD_DAYS`, clamped `1..60`): Calendar days in `Africa/Blantyre` before `current_period_end` when advance renewal notices begin.

## Schema Additions (`0183`)

- `subscription_invoices`: nullable `renewal_period_start`, `renewal_period_end` (`TIMESTAMPTZ`) + partial unique index `uq_sub_invoice_one_renewal_per_period` enforcing at most one non-void/non-cancelled renewal invoice per `(subscription_id, renewal_period_start, renewal_period_end)`.
- `subscription_renewal_flags` (system-only, `FORCE ROW LEVEL SECURITY` with `app.bypass_rls = 'on'`, revoked from `pms_app_role`, `anon`, `authenticated`): flags renewals requiring admin review (`quote_only_plan`, `custom_billing_cycle`, `unpriced_plan`, `seller_profile_incomplete`, `downgrade_ineligible`).
- `subscription_in_app_notifications` (tenant-scoped, `FORCE ROW LEVEL SECURITY`): stores billing notifications across categories `invoice`, `renewal`, `payment`, `lifecycle`, `refund`, and `reversal` with sanitized relative `/subscription-billing...` deep links.
- `subscription_in_app_notification_reads` (tenant-scoped, `FORCE ROW LEVEL SECURITY`): tracks per-user read state by `(notification_id, user_id)` so one billing user reading an item does not clear it for others.

## Scheduler & Service Behavior

Executed per company inside `runTenantTick` (`src/server/scheduler.ts`):
1. `syncSubscriptionLifecycleStatus`
2. `runScheduledRenewalInvoicingForCompany` (`src/server/services/subscriptionRenewalService.ts`):
   - Locks `subscriptions FOR UPDATE`, skips cancelled/`cancel_at_period_end`, non-renewable statuses, and prepaid future periods.
   - Uses `Africa/Blantyre` calendar-day math and month-end-safe `addCalendarMonths` (leap/non-leap tested).
   - Honors pending downgrades effective at/before `current_period_end`.
   - Prices the new period via `resolveEffectivePrice(..., { asOf: targetPeriodStart, isRenewal: true })`.
   - Catches up missed renewals after downtime (`dueAt = now + SUBSCRIPTION_INVOICE_DUE_DAYS`).
   - Flags Diamond/quote-only, custom-cycle, unpriced, ineligible downgrade, and incomplete seller-profile cases instead of guessing.
3. `enqueueDueSubscriptionReminders` (`src/server/services/subscriptionNotificationService.ts`):
   - Emits deduplicated advance renewal buckets (`advance`, `3d`, `1d`) keyed by `sub:<id>:renewal_notice:<periodEndKey>:<bucket>` (shared with `runScheduledRenewalInvoicingForCompany`).
   - Includes `partially_paid` invoices in payment reminders.
4. `claimAndProcessNotificationBatch`:
   - Records failed sends, applies exponential retry backoff using the injected worker clock (`now`), and retries automatically until delivered or `max_attempts` is reached.

## API Endpoints

- Tenant (guarded by `requireAuth`, `rejectCrossCompanyParams`, `requireBillingAuthority()`, CSRF on `POST`):
  - `GET /api/subscriptions/notifications`
  - `POST /api/subscriptions/notifications/:notificationId/read`
  - `POST /api/subscriptions/notifications/read-all`
- Platform admin (under `/api/platform`):
  - `GET /api/platform/renewal-flags`
  - `POST /api/platform/renewal-flags/:flagId/resolve`
  - `POST /api/platform/renewals/run`

## UI

- **Tenant billing (`TenantBillingPage.tsx` / `BillingNotificationsPanel.tsx`):** Notifications tab and unread bell chip shown strictly when `canManageBilling` is true, with per-user unread filter, mark read / mark all read, and safe deep-link navigation to the invoice or billing section. `SubscriptionEnforcementBanner.tsx` remains intact.
- **Platform admin (`PlatformOverviewSection.tsx`):** Displays open renewal review flags with Inspect, Mark resolved, Dismiss, and Run renewal sweep actions.
- **Failed emails (`PlatformNotificationsSection.tsx`):** Displays failed sends, attempt history, manual retry, and queue processor controls.
