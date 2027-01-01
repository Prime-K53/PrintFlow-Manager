-- Migration 0184: Subscription Add-ons Full Lifecycle
--
-- Strictly additive & non-destructive:
--   - All existing subscription_addons and company_subscription_addons rows keep
--     working unchanged.
--   - Extends subscription_addons with billing_period, allow_multiple, retired_at,
--     retired_by, retire_reason, and created_by.
--   - Extends company_subscription_addons with lifecycle/provenance columns
--     (billing_cycle, unit_price, currency, price_version_id, source_invoice_id,
--     source_payment_submission_id, cancel_at_period_end, cancel_reason,
--     reversed_at, refunded_at, plan_change_status, plan_change_note, metadata)
--     and expands status CHECK to include 'reversed' and 'refunded'.
--   - Allows 'one_time' billing_cycle on subscription_invoices for one-time add-ons
--     and adds partial unique index for idempotent add-on invoice creation.
--   - Extends subscription_renewal_flags.flag_reason CHECK for add-on review flags.
--   - Seeds printing.exams.basic as the first catalogue item with MWK 0.00
--     (unpriced fail-closed pending commercial price sign-off).
--   - Backfills existing subscription_addons prices into subscription_price_versions.

-- ─── 1. Extend subscription_addons catalogue ─────────────────────────────────
ALTER TABLE public.subscription_addons
  ADD COLUMN IF NOT EXISTS billing_period VARCHAR(16) NOT NULL DEFAULT 'both',
  ADD COLUMN IF NOT EXISTS allow_multiple BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS retired_at     TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS retired_by     BIGINT REFERENCES public.users(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS retire_reason  TEXT,
  ADD COLUMN IF NOT EXISTS created_by     BIGINT REFERENCES public.users(id) ON DELETE RESTRICT;

ALTER TABLE public.subscription_addons
  DROP CONSTRAINT IF EXISTS subscription_addons_billing_period_check;
ALTER TABLE public.subscription_addons
  ADD CONSTRAINT subscription_addons_billing_period_check
    CHECK (billing_period IN ('monthly', 'annual', 'one_time', 'both'));

CREATE INDEX IF NOT EXISTS ix_subscription_addons_active_slug
  ON public.subscription_addons (is_active, LOWER(slug));

-- ─── 2. Extend company_subscription_addons lifecycle & provenance ────────────
ALTER TABLE public.company_subscription_addons
  ADD COLUMN IF NOT EXISTS billing_cycle                VARCHAR(16),
  ADD COLUMN IF NOT EXISTS unit_price                   NUMERIC(14,2),
  ADD COLUMN IF NOT EXISTS currency                     VARCHAR(3),
  ADD COLUMN IF NOT EXISTS price_version_id             BIGINT REFERENCES public.subscription_price_versions(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS source_invoice_id            BIGINT REFERENCES public.subscription_invoices(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS source_payment_submission_id BIGINT REFERENCES public.subscription_payment_submissions(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS cancel_at_period_end         BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS cancel_reason                TEXT,
  ADD COLUMN IF NOT EXISTS reversed_at                  TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS refunded_at                  TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS plan_change_status           VARCHAR(32),
  ADD COLUMN IF NOT EXISTS plan_change_note             TEXT,
  ADD COLUMN IF NOT EXISTS metadata                     JSONB NOT NULL DEFAULT '{}'::JSONB;

ALTER TABLE public.company_subscription_addons
  DROP CONSTRAINT IF EXISTS company_subscription_addons_status_check;
ALTER TABLE public.company_subscription_addons
  ADD CONSTRAINT company_subscription_addons_status_check
    CHECK (status IN ('active', 'cancelled', 'expired', 'reversed', 'refunded'));

ALTER TABLE public.company_subscription_addons
  DROP CONSTRAINT IF EXISTS company_subscription_addons_billing_cycle_check;
ALTER TABLE public.company_subscription_addons
  ADD CONSTRAINT company_subscription_addons_billing_cycle_check
    CHECK (billing_cycle IS NULL OR billing_cycle IN ('monthly', 'annual', 'one_time'));

ALTER TABLE public.company_subscription_addons
  DROP CONSTRAINT IF EXISTS company_subscription_addons_plan_change_status_check;
ALTER TABLE public.company_subscription_addons
  ADD CONSTRAINT company_subscription_addons_plan_change_status_check
    CHECK (plan_change_status IS NULL OR plan_change_status IN ('included_review_required', 'ineligible_review_required'));

-- Guarantees idempotent activation if a payment approval is replayed.
CREATE UNIQUE INDEX IF NOT EXISTS uq_company_addon_source_invoice
  ON public.company_subscription_addons (company_id, source_invoice_id, addon_id)
  WHERE source_invoice_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS ix_company_sub_addons_payment
  ON public.company_subscription_addons (source_payment_submission_id)
  WHERE source_payment_submission_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS ix_company_sub_addons_invoice
  ON public.company_subscription_addons (source_invoice_id)
  WHERE source_invoice_id IS NOT NULL;

-- ─── 3. Allow 'one_time' billing cycle & idempotency index for addon invoices ─
ALTER TABLE public.subscription_invoices
  DROP CONSTRAINT IF EXISTS subscription_invoices_billing_cycle_check;
ALTER TABLE public.subscription_invoices
  ADD CONSTRAINT subscription_invoices_billing_cycle_check
    CHECK (billing_cycle IN ('monthly', 'annual', 'custom', 'one_time'));

CREATE UNIQUE INDEX IF NOT EXISTS uq_sub_invoice_addon_idempotency
  ON public.subscription_invoices (company_id, idempotency_key)
  WHERE invoice_type = 'addon' AND idempotency_key IS NOT NULL;

-- ─── 4. Extend renewal review flag reasons for add-ons ───────────────────────
ALTER TABLE public.subscription_renewal_flags
  DROP CONSTRAINT IF EXISTS subscription_renewal_flags_flag_reason_check;
ALTER TABLE public.subscription_renewal_flags
  ADD CONSTRAINT subscription_renewal_flags_flag_reason_check
    CHECK (flag_reason IN (
      'quote_only_plan',
      'custom_billing_cycle',
      'unpriced_plan',
      'seller_profile_incomplete',
      'downgrade_ineligible',
      'addon_unpriced',
      'addon_ineligible_on_plan',
      'addon_included_in_plan'
    ));

-- ─── 5. Seed printing.exams.basic (unpriced fail-closed pending [PRICE]) ─────
INSERT INTO public.subscription_addons (
  slug,
  display_name,
  description,
  addon_type,
  billing_period,
  currency,
  monthly_price,
  annual_price,
  compatible_tiers,
  required_entitlements,
  granted_entitlements,
  allowance_delta,
  allow_multiple,
  is_recurring,
  is_active
)
VALUES (
  'printing.exams.basic',
  'Basic Examination Orders',
  'Basic exam batch and paper order entry, listing, event history, and order edits. Excludes confidential spec approval, batch groups, QC, status transitions, cancellations, reprints, deliveries, deletions, and exam reconciliation (Diamond printing.exams).',
  'module',
  'both',
  'MWK',
  0.00,
  0.00,
  '["gold"]'::JSONB,
  '["printing.core"]'::JSONB,
  '["printing.exams.basic"]'::JSONB,
  '{}'::JSONB,
  FALSE,
  TRUE,
  TRUE
)
ON CONFLICT (slug) DO NOTHING;

-- ─── 6. Backfill existing subscription_addons prices into version 1 ──────────
INSERT INTO public.subscription_price_versions (
  item_type, item_key, plan_id, billing_cycle, version_number,
  unit_price, currency, effective_from, change_kind, status,
  default_grandfather_rule, reason
)
SELECT
  'addon',
  LOWER(sa.slug),
  NULL,
  'monthly',
  1,
  sa.monthly_price,
  sa.currency,
  COALESCE(sa.created_at, NOW()),
  'migration',
  'active',
  'until_next_renewal',
  'Initial migration of add-on monthly price'
FROM public.subscription_addons sa
WHERE sa.billing_period IN ('monthly', 'both')
ON CONFLICT DO NOTHING;

INSERT INTO public.subscription_price_versions (
  item_type, item_key, plan_id, billing_cycle, version_number,
  unit_price, currency, effective_from, change_kind, status,
  default_grandfather_rule, reason
)
SELECT
  'addon',
  LOWER(sa.slug),
  NULL,
  'annual',
  1,
  sa.annual_price,
  sa.currency,
  COALESCE(sa.created_at, NOW()),
  'migration',
  'active',
  'until_next_renewal',
  'Initial migration of add-on annual price'
FROM public.subscription_addons sa
WHERE sa.billing_period IN ('annual', 'both')
ON CONFLICT DO NOTHING;

INSERT INTO public.subscription_price_versions (
  item_type, item_key, plan_id, billing_cycle, version_number,
  unit_price, currency, effective_from, change_kind, status,
  default_grandfather_rule, reason
)
SELECT
  'addon',
  LOWER(sa.slug),
  NULL,
  'one_time',
  1,
  sa.monthly_price,
  sa.currency,
  COALESCE(sa.created_at, NOW()),
  'migration',
  'active',
  'none',
  'Initial migration of one-time add-on price'
FROM public.subscription_addons sa
WHERE sa.billing_period = 'one_time'
ON CONFLICT DO NOTHING;
