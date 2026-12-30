# Versioned Subscription Pricing & Grandfathering (Phase 11)

Migration: `db/migrations/0182_versioned_subscription_pricing.{up,down}.sql`  
Service: `src/server/services/subscriptionPricingService.ts`  
Rules reference: `docs/SUBSCRIPTION_RULES.md`

---

## 1. Approved Policy

| Rule | Value |
| --- | --- |
| Minimum notice for price increases | **30 days** (`PRICE_INCREASE_MIN_NOTICE_DAYS = 30`) |
| Default grandfathering rule | **Stay on old price until next renewal** (`until_next_renewal`) |
| Price decreases | **Immediate** (no notice wait) with optional tenant email (`notifyTenants?: boolean`) |
| Initial setup (`MWK 0.00` → positive) | **Immediate** |
| Past / active price versions | **Read-only** (DB trigger enforced) |
| Issued invoices | **Immutable** (retain original amounts plus `price_version_id` and `price_source`) |
| Plan entitlements | Remain **`versioningMode: 'live_reference'`**; pricing reports **`priceVersioningMode: 'versioned'`** |

---

## 2. Data Model

### `subscription_price_versions` (System-Only, `FORCE ROW LEVEL SECURITY`)
Stores immutable price history for plans, add-ons, and seats (`item_type IN ('plan', 'addon', 'seat')`, `billing_cycle IN ('monthly', 'annual', 'one_time')`).

- `version_number`: monotonic per `(item_type, LOWER(item_key), billing_cycle)` (`uq_sub_price_ver_item_cycle_num`).
- `unit_price`: `NUMERIC(14,2) >= 0`, `currency` defaults to `'MWK'`.
- `effective_from`: `TIMESTAMPTZ` (UTC). Unique among active/scheduled rows per `(item_type, LOWER(item_key), billing_cycle, effective_from)`.
- `change_kind`: `'initial' | 'increase' | 'decrease' | 'unchanged' | 'migration'`.
- `status`: `'active' | 'scheduled' | 'cancelled'`.
- `default_grandfather_rule`: `'until_next_renewal' | 'none' | 'indefinite'`.
- `notice_sent_at`: stamped once from `NULL` when notification emails are queued.
- **Trigger `trg_sub_price_ver_immutable` (`prevent_price_version_mutation()`):**
  - Blocks `DELETE`.
  - Blocks edits to core financial/identity fields (`item_type`, `item_key`, `plan_id`, `billing_cycle`, `version_number`, `unit_price`, `currency`, `effective_from`, `change_kind`, `default_grandfather_rule`, `annual_price_override`, `created_by`, `created_at`).
  - Treats `active` and `cancelled` rows as read-only (only allowing `notice_sent_at` to be set once when `NULL`).
  - Allows `scheduled` rows only to transition to `'active'` or `'cancelled'`.
- **RLS:** System-only (`current_setting('app.bypass_rls', true) = 'on'`); privileges revoked from `pms_app_role`, `anon`, and `authenticated`.
- **Migration backfill:** Existing `subscription_plans` monthly and annual prices are inserted as version `1` (`change_kind = 'migration'`, `status = 'active'`) with zero amount changes.

### `subscription_price_grandfathering` (Tenant-Scoped, `FORCE ROW LEVEL SECURITY`)
Tracks explicit tenant price locks:
- `source`: `'auto_next_renewal' | 'admin_fixed_date' | 'admin_indefinite'`.
- Constraint `chk_sub_grandfather_indefinite_source`: `grandfather_until IS NULL` only for `'admin_indefinite'`; required otherwise.
- Partial unique index `uq_sub_grandfather_active`: at most one active lock per `(company_id, item_type, LOWER(item_key), billing_cycle)`.

### `subscription_invoices` (Additive Columns)
- `price_version_id` (nullable FK → `subscription_price_versions.id`)
- `price_source` (nullable provenance text, e.g., `'published_version'`, `'published_decrease'`, `'grandfather_auto_next_renewal'`, `'grandfather_admin_fixed_date'`, `'grandfather_admin_indefinite'`, `'legacy_fallback'`).

---

## 3. Shared Resolver Precedence (`resolveEffectivePrice`)

All price reads and invoice builders call `resolveEffectivePrice({ itemType, itemKey, billingCycle, asOf, companyId, isRenewal })`:

1. Select the latest published version (`status = 'active'` and `effective_from <= asOf`; ordered by `effective_from DESC, version_number DESC`).
2. Check active explicit tenant grandfathering (`status = 'active'` and `(grandfather_until IS NULL OR grandfather_until > asOf)`).
   - If the published list price dropped **below** the locked price, return the lower published price (`published_decrease`).
   - Otherwise return the locked price (`grandfather_admin_fixed_date` / `grandfather_admin_indefinite` / `grandfather_auto_next_renewal`).
3. If no explicit lock applies and the tenant is an active subscriber on the same plan & billing cycle, `isRenewal` is `false`, and the latest version took effect after `current_period_start` with default rule `'until_next_renewal'`, keep the prior active price until `current_period_end`.
4. Otherwise return the latest published price (or legacy `subscription_plans` fallback if no version row exists).

`syncEffectivePriceVersions` promotes due `'scheduled'` versions (`effective_from <= now`) to `'active'` and refreshes cached `subscription_plans` display columns on read/write paths.

---

## 4. API Endpoints

### Tenant Routes (`requireAuth`, `rejectCrossCompanyParams`, `requireBillingAuthority`)
- `GET /api/subscriptions/plans` — returns `resolveEffectivePrice`-resolved monthly/annual prices, `priceVersioningMode: 'versioned'`, and `scheduledMonthlyChange` / `scheduledAnnualChange`.
- `GET /api/subscriptions/current` — resolves tenant-specific effective prices and grandfathering state per plan.
- `POST /api/subscriptions/upgrade-quote` — quotes proration using `resolveEffectivePrice` for both current and target plans.
- `GET /api/subscriptions/price-grandfathering` — returns the authenticated tenant's grandfathering rows inside `db.withCompanyDb` (`includeVersionMetadata: false`).

### Platform Admin Routes (`requireAuth`, `csrfProtection`, `requirePlatformAdmin`)
- `GET /api/platform/plans` & `GET /api/platform/plans/:planId` — include `versioningMode: 'live_reference'`, `priceVersioningMode: 'versioned'`, `minPriceIncreaseNoticeDays: 30`, `scheduledPriceChanges`, `priceVersions`, and `grandfathering`.
- `PATCH /api/platform/plans/:planId` — accepts `effectiveFrom`, `notifyTenants`, and `defaultGrandfatherRule`; enforces 30-day minimum notice for increases (`400 PRICE_NOTICE_PERIOD_REQUIRED`).
- `GET /api/platform/price-versions` — lists price versions (filterable by item/cycle/status).
- `POST /api/platform/price-versions` — records a new price version for `'plan'`, `'addon'`, or `'seat'`.
- `POST /api/platform/price-versions/:versionId/cancel` — cancels a future `'scheduled'` version with a mandatory reason.
- `GET /api/platform/price-resolve` — inspects `resolveEffectivePrice` output for any item, cycle, date, and optional tenant.
- `GET /api/platform/price-grandfathering` — lists tenant grandfathering locks.
- `POST /api/platform/price-grandfathering` — creates/replaces a fixed-date or indefinite grandfathering lock.
- `POST /api/platform/price-grandfathering/:grandfatheringId/revoke` — revokes an active lock with reason.

---

## 5. Notifications & Operational Notes

- **Outbox events:** `price_change_scheduled` (queued automatically on scheduled increases) and `price_decrease_effective` (queued only when `notifyTenants: true`), deduplicated via `event_idempotency_key = price_ver:<id>:co:<companyId>`.
- **SMTP delivery:** Outbox rows are written atomically inside PostgreSQL; actual email dispatch requires configured `SMTP_*` environment variables and the notification worker.
- **Periodic promotion:** `syncEffectivePriceVersions` currently runs lazily on pricing reads/writes; scheduling it in a periodic worker ensures scheduled versions promote even during zero-traffic windows.
- **Add-ons & seats:** Data model and `resolveEffectivePrice` already accept `'addon'` and `'seat'`, but commercial SKU pricing and activation remain gated on Open Decision #7 in `docs/subscriptions/PHASE5A_BUSINESS_DECISIONS.md`.
- **CLI script:** `scripts/configure-subscription.ts` is intended for initial commercial setup; future price increases via CLI should support `--effective-from`.
