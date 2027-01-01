# Subscription Add-ons Lifecycle

This document describes the complete add-ons lifecycle added in migration `0184_subscription_addons_lifecycle`, following all core invariants in `docs/SUBSCRIPTION_RULES.md`.

## 1. Schema & Backward Compatibility (`0184`)
- Strictly additive changes to `subscription_addons` and `company_subscription_addons`; existing legacy rows keep granting entitlements unchanged in `src/server/services/entitlements.ts`.
- `subscription_addons` gains:
  - `billing_period` (`'monthly' | 'annual' | 'one_time' | 'both'`)
  - `allow_multiple` (`BOOLEAN`, default `FALSE`)
  - `retired_at`, `retired_by`, `retire_reason`, `created_by`
- `company_subscription_addons` gains:
  - `billing_cycle`, `unit_price`, `currency`, `price_version_id`
  - `source_invoice_id`, `source_payment_submission_id` (unique per `(company_id, source_invoice_id, addon_id)`)
  - `cancel_at_period_end`, `cancel_reason`, `reversed_at`, `refunded_at`
  - `plan_change_status` (`'included_review_required' | 'ineligible_review_required'`), `plan_change_note`
  - `status` CHECK expanded to `('active', 'cancelled', 'expired', 'reversed', 'refunded')`
- `subscription_invoices_billing_cycle_check` expanded to include `'one_time'`.
- `subscription_renewal_flags_flag_reason_check` expanded to include `'addon_unpriced'`, `'addon_ineligible_on_plan'`, and `'addon_included_in_plan'`.
- Existing `subscription_addons` prices are backfilled into `subscription_price_versions` (`item_type = 'addon'`, `version_number = 1`, `change_kind = 'migration'`, `status = 'active'`).

## 2. First Catalogue Item: `printing.exams.basic`
- Seeded with:
  - `display_name`: `Basic Examination Orders`
  - `addon_type`: `module`
  - `billing_period`: `both` (monthly or annual)
  - `currency`: `MWK`
  - `monthly_price`: `0.00`, `annual_price`: `0.00` (**fail-closed** with `409 ADDON_PRICE_NOT_CONFIGURED` until `[PRICE]` is approved)
  - `compatible_tiers`: `["gold"]`
  - `required_entitlements`: `["printing.core"]`
  - `granted_entitlements`: `["printing.exams.basic"]`
  - `allow_multiple`: `FALSE`
- **Verified server-side access boundary (`src/server/routes/printingRoutes.ts`):**
  - Unlocked by `printing.exams.basic` (or Diamond `printing.exams`):
    - `GET/POST /api/printing/exam-batches`
    - `GET /api/printing/exam-papers`
    - `GET /api/printing/exam-papers/:id/events`
    - `PATCH /api/printing/exam-papers/:id`
  - Strictly Diamond-only (`printing.exams`):
    - `/api/printing/exam-classes`
    - `/api/printing/exam-groups` (all group routes)
    - `/api/printing/exam-reconciliation`
    - `/api/printing/exam-batches/:id/approve-spec`
    - `/api/printing/exam-batches/:id/group`
    - `/api/printing/exam-papers/:id/status`, `/cancel`, `/reprint`, `/deliver`, `DELETE`

## 3. API Endpoints
### Platform Admin (`/api/platform/*`, requires `requirePlatformAdmin`)
- `GET /api/platform/addons?includeRetired=true|false`
- `GET /api/platform/addons/:addonId`
- `POST /api/platform/addons` — creates catalogue item and records initial immutable price versions.
- `PATCH /api/platform/addons/:addonId` — updates metadata/eligibility/entitlements; price updates route through `recordPriceVersion` enforcing the 30-day minimum notice for increases and immediate application for decreases.
- `POST /api/platform/addons/:addonId/retire` — requires reason (`>= 3` chars); blocks new purchases and renewals while existing active subscribers keep access until period end.
- `POST /api/platform/addons/:addonId/reactivate` — re-opens add-on for new purchases.
- `GET /api/platform/companies/:companyId/addons` — inspects a tenant's add-on history.
- `POST /api/platform/price-versions` now validates `itemType === 'addon'` against `subscription_addons` (`404 ADDON_NOT_FOUND`).

### Tenant Billing (`/api/subscriptions/addons*`, requires `requireBillingAuthority()`)
- `GET /api/subscriptions/addons` — catalogue with effective prices, eligibility, open invoices, and owned add-ons scoped to `company_id`.
- `POST /api/subscriptions/addons/preview` — server-computed prorated quote using exact `BigInt` minor units (`HALF_UP`).
- `POST /api/subscriptions/addons/purchase` — creates an immutable `'addon'` invoice with `Idempotency-Key` + SHA-256 request hash and advisory lock. Never unlocks entitlements before payment approval.
- `POST /api/subscriptions/addons/:companyAddonId/cancel` — schedules cancellation at period end (`cancel_at_period_end = TRUE`).
- `POST /api/subscriptions/addons/:companyAddonId/resume` — withdraws a scheduled cancellation before period end for non-retired recurring add-ons.

## 4. Proration & Billing Rules
- **Pure module:** `src/server/services/subscriptionAddonMath.ts` (unit-tested in `src/server/services/subscriptionAddonMath.test.ts`).
- **One-time add-ons:** Never prorated (`unitPrice * quantity`).
- **Recurring add-ons:** `roundHalfUp((unitPrice * quantity * remainingDays) / totalDays)` using exact `BigInt` minor units clamped to `[0, totalDays]`. Zero-total quotes fail closed (`409 ADDON_PRORATION_ZERO`).
- **Activation gate:** Entitlements unlock **only** inside `verifyManualPayment` (`decision === 'approve'`), atomically in the same transaction that approves payment and issues the receipt (`activateAddonFromPaidInvoice`).
- **Scheduled renewals:** `runScheduledRenewalInvoicingForCompany` calls `resolveAddonsForRenewal`:
  - Active recurring add-ons with `cancel_at_period_end = FALSE` are added to the renewal invoice `subtotal`, with per-line provenance in `metadata.addonLines`.
  - Cancelled, one-time, and retired add-ons are excluded.
  - Included, ineligible, or unpriced add-ons write review flags into `subscription_renewal_flags` (`addon_included_in_plan`, `addon_ineligible_on_plan`, `addon_unpriced`) instead of guessing.
  - Approving payment on a renewal invoice extends linked add-ons' `expires_at` (`extendAddonsFromPaidRenewalInvoice`).
- **Reversals & refunds (maker-checker):**
  - Reversing a standalone `'addon'` payment sets `reversal_mode = 'addon_revoked'`, marks the add-on `'reversed'`, and expires access immediately **without** changing or pausing the tenant's main subscription plan.
  - Reversing a `'renewal'` payment restores renewed add-ons to their `previousExpiresAt`.
  - A **full** refund payout (`remainingNetPaid <= 0`) marks the add-on `'refunded'` and revokes access immediately; a **partial** refund logs `ADDON_PARTIAL_REFUND_RECORDED` without revoking access.

## 5. Open Business Decisions (Not Guessed)
1. **Approved price for `printing.exams.basic`:** Currently seeded at `MWK 0.00` (fail-closed) pending `[PRICE]` for monthly and annual billing.
2. **Plan upgrade/downgrade policy for active add-ons:** Currently, when a plan change causes an active add-on to become **included** in the new plan (e.g., Gold → Diamond) or **ineligible** (e.g., Gold → Silver), the system never auto-refunds, auto-credits, or terminates mid-period. Instead, it flags the record (`included_review_required` / `ineligible_review_required`), writes `ADDON_PLAN_CHANGE_REVIEW_FLAGGED`, displays a review banner in Tenant Billing, and flags the upcoming renewal for manual review.
