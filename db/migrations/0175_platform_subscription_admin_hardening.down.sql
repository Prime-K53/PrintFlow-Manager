-- Migration 0175 rollback: remove Phase 2 platform subscription admin additions.

DROP INDEX IF EXISTS public.ix_sub_invoices_status_due_at;
DROP INDEX IF EXISTS public.ix_subscriptions_status_trial_end;
DROP INDEX IF EXISTS public.ix_subscriptions_status_period_end;
DROP INDEX IF EXISTS public.ix_platform_admin_idempotency_company;

DROP TABLE IF EXISTS public.platform_admin_idempotency;

ALTER TABLE public.subscriptions
  DROP CONSTRAINT IF EXISTS chk_subscriptions_last_activation_source;

ALTER TABLE public.subscriptions
  DROP COLUMN IF EXISTS last_activation_source,
  DROP COLUMN IF EXISTS admin_override_at,
  DROP COLUMN IF EXISTS admin_override_by,
  DROP COLUMN IF EXISTS admin_override_expires_at,
  DROP COLUMN IF EXISTS admin_override_reason,
  DROP COLUMN IF EXISTS admin_override_active,
  DROP COLUMN IF EXISTS suspended_reason,
  DROP COLUMN IF EXISTS suspended_at;
