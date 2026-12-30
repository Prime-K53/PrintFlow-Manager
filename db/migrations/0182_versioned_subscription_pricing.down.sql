-- Rollback for migration 0182
ALTER TABLE public.subscription_invoices
  DROP COLUMN IF EXISTS price_source;
ALTER TABLE public.subscription_invoices
  DROP COLUMN IF EXISTS price_version_id;

DROP TABLE IF EXISTS public.subscription_price_grandfathering;
DROP TABLE IF EXISTS public.subscription_price_versions;
DROP FUNCTION IF EXISTS public.prevent_price_version_mutation();
