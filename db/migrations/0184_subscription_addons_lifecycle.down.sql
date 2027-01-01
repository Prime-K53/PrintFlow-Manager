-- Down migration 0184: Subscription Add-ons Full Lifecycle
-- Preserves any pre-existing addon rows created outside this migration.

DROP INDEX IF EXISTS public.uq_sub_invoice_addon_idempotency;
DROP INDEX IF EXISTS public.ix_company_sub_addons_invoice;
DROP INDEX IF EXISTS public.ix_company_sub_addons_payment;
DROP INDEX IF EXISTS public.uq_company_addon_source_invoice;
DROP INDEX IF EXISTS public.ix_subscription_addons_active_slug;

ALTER TABLE public.subscription_renewal_flags
  DROP CONSTRAINT IF EXISTS subscription_renewal_flags_flag_reason_check;
ALTER TABLE public.subscription_renewal_flags
  ADD CONSTRAINT subscription_renewal_flags_flag_reason_check
    CHECK (flag_reason IN (
      'quote_only_plan',
      'custom_billing_cycle',
      'unpriced_plan',
      'seller_profile_incomplete',
      'downgrade_ineligible'
    ));

ALTER TABLE public.subscription_invoices
  DROP CONSTRAINT IF EXISTS subscription_invoices_billing_cycle_check;
ALTER TABLE public.subscription_invoices
  ADD CONSTRAINT subscription_invoices_billing_cycle_check
    CHECK (billing_cycle IN ('monthly', 'annual', 'custom'));

ALTER TABLE public.company_subscription_addons
  DROP CONSTRAINT IF EXISTS company_subscription_addons_plan_change_status_check,
  DROP CONSTRAINT IF EXISTS company_subscription_addons_billing_cycle_check,
  DROP CONSTRAINT IF EXISTS company_subscription_addons_status_check;

ALTER TABLE public.company_subscription_addons
  ADD CONSTRAINT company_subscription_addons_status_check
    CHECK (status IN ('active', 'cancelled', 'expired'));

ALTER TABLE public.company_subscription_addons
  DROP COLUMN IF EXISTS metadata,
  DROP COLUMN IF EXISTS plan_change_note,
  DROP COLUMN IF EXISTS plan_change_status,
  DROP COLUMN IF EXISTS refunded_at,
  DROP COLUMN IF EXISTS reversed_at,
  DROP COLUMN IF EXISTS cancel_reason,
  DROP COLUMN IF EXISTS cancel_at_period_end,
  DROP COLUMN IF EXISTS source_payment_submission_id,
  DROP COLUMN IF EXISTS source_invoice_id,
  DROP COLUMN IF EXISTS price_version_id,
  DROP COLUMN IF EXISTS currency,
  DROP COLUMN IF EXISTS unit_price,
  DROP COLUMN IF EXISTS billing_cycle;

ALTER TABLE public.subscription_addons
  DROP CONSTRAINT IF EXISTS subscription_addons_billing_period_check;

ALTER TABLE public.subscription_addons
  DROP COLUMN IF EXISTS created_by,
  DROP COLUMN IF EXISTS retire_reason,
  DROP COLUMN IF EXISTS retired_by,
  DROP COLUMN IF EXISTS retired_at,
  DROP COLUMN IF EXISTS allow_multiple,
  DROP COLUMN IF EXISTS billing_period;
