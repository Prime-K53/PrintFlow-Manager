-- Rollback for migration 0182
-- Dependent migrations MUST be rolled back first (0185 -> 0184 -> 0183 -> 0182).
-- Never add CASCADE here: 0184 links company_subscription_addons.price_version_id with ON DELETE RESTRICT.
ALTER TABLE public.subscription_invoices
  DROP COLUMN IF EXISTS price_source;
ALTER TABLE public.subscription_invoices
  DROP COLUMN IF EXISTS price_version_id;

DROP TABLE IF EXISTS public.subscription_price_grandfathering;
DROP TABLE IF EXISTS public.subscription_price_versions;
DROP FUNCTION IF EXISTS public.prevent_price_version_mutation();
