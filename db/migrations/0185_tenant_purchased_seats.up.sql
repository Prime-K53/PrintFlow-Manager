-- Migration 0184: Tenant Purchased Extra Seats & Seat Policy Configuration
--
-- Strictly additive & non-destructive:
--   1. Adds purchased_extra_seats, pending_purchased_extra_seats, and
--      pending_seats_effective_at to public.subscriptions.
--      Admin-granted seats remain in subscriptions.extra_seats and are NEVER billed.
--   2. Adds system-only public.subscription_seat_policy singleton table with
--      ALL commercial decision fields nullable/unconfigured so self-service
--      seat purchases fail closed until a platform admin configures them.
--   3. Adds 'unpriced_seats' to subscription_renewal_flags.flag_reason CHECK.
--   4. Adds idempotency unique index for 'addon' invoices.

-- ─── 1. Purchased & Pending Seats on public.subscriptions ────────────────────
ALTER TABLE public.subscriptions
  ADD COLUMN IF NOT EXISTS purchased_extra_seats INTEGER NOT NULL DEFAULT 0
    CHECK (purchased_extra_seats >= 0),
  ADD COLUMN IF NOT EXISTS pending_purchased_extra_seats INTEGER
    CHECK (pending_purchased_extra_seats IS NULL OR pending_purchased_extra_seats >= 0),
  ADD COLUMN IF NOT EXISTS pending_seats_effective_at TIMESTAMPTZ;

-- ─── 2. System-Only Seat Policy Configuration (Fail-Closed Defaults) ─────────
CREATE TABLE IF NOT EXISTS public.subscription_seat_policy (
  id                   SMALLINT PRIMARY KEY CHECK (id = 1),
  eligible_plan_slugs  JSONB,
  max_purchased_seats  INTEGER CHECK (max_purchased_seats IS NULL OR max_purchased_seats > 0),
  proration_rule       VARCHAR(48)
                         CHECK (proration_rule IS NULL OR proration_rule IN (
                           'daily_half_up',
                           'full_period_no_proration',
                           'first_day_next_period'
                         )),
  updated_by           BIGINT REFERENCES public.users(id) ON DELETE SET NULL,
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO public.subscription_seat_policy (id, eligible_plan_slugs, max_purchased_seats, proration_rule)
VALUES (1, NULL, NULL, NULL)
ON CONFLICT (id) DO NOTHING;

ALTER TABLE public.subscription_seat_policy ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.subscription_seat_policy FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS p_sub_seat_policy_system_only ON public.subscription_seat_policy;
CREATE POLICY p_sub_seat_policy_system_only ON public.subscription_seat_policy
  USING (current_setting('app.bypass_rls', true) = 'on')
  WITH CHECK (current_setting('app.bypass_rls', true) = 'on');

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'pms_app_role') THEN
    REVOKE ALL ON TABLE public.subscription_seat_policy FROM pms_app_role;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE public.subscription_seat_policy FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE public.subscription_seat_policy FROM authenticated;
  END IF;
END
$$;

-- ─── 3. Allow 'unpriced_seats' Renewal Review Flag ───────────────────────────
ALTER TABLE public.subscription_renewal_flags
  DROP CONSTRAINT IF EXISTS subscription_renewal_flags_flag_reason_check;

ALTER TABLE public.subscription_renewal_flags
  ADD CONSTRAINT subscription_renewal_flags_flag_reason_check
  CHECK (flag_reason IN (
    'quote_only_plan',
    'custom_billing_cycle',
    'unpriced_plan',
    'unpriced_seats',
    'seller_profile_incomplete',
    'downgrade_ineligible',
    'addon_unpriced',
    'addon_ineligible_on_plan',
    'addon_included_in_plan'
  ));

-- ─── 4. Idempotency Index for Add-on / Seat Purchase Invoices ────────────────
CREATE UNIQUE INDEX IF NOT EXISTS uq_sub_invoice_addon_idem
  ON public.subscription_invoices (company_id, idempotency_key)
  WHERE invoice_type = 'addon' AND idempotency_key IS NOT NULL;
