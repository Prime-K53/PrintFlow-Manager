-- Down migration 0184: Revert tenant purchased extra seats & seat policy

DROP INDEX IF EXISTS public.uq_sub_invoice_addon_idem;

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

DROP TABLE IF EXISTS public.subscription_seat_policy;

ALTER TABLE public.subscriptions
  DROP COLUMN IF EXISTS pending_seats_effective_at,
  DROP COLUMN IF EXISTS pending_purchased_extra_seats,
  DROP COLUMN IF EXISTS purchased_extra_seats;
