-- Migration 0177: Platform Seller Profile & Subscription Invoice Snapshots (Batch 2b)
--
-- Strictly additive & non-destructive:
--   1. Adds singleton system-scoped public.platform_seller_profiles (NO grant to
--      pms_app_role; accessed exclusively via withSystemDb, matching
--      platform_admins and platform_admin_idempotency from migrations 0163/0175).
--      Intentionally seeds NO rows and NO invented values.
--   2. Adds nullable snapshot columns to public.subscription_invoices so newly
--      created invoices freeze seller, customer, payment instructions, and line
--      description at creation time. Existing invoices remain NULL (no backfill).
--   3. Does NOT modify any historical migrations.

CREATE TABLE IF NOT EXISTS public.platform_seller_profiles (
  id                   INTEGER PRIMARY KEY DEFAULT 1,
  legal_name           TEXT,
  address              TEXT,
  phone                TEXT,
  email                TEXT,
  website              TEXT,
  tpin                 TEXT,
  payment_instructions JSONB NOT NULL DEFAULT '{"bank":[],"mobileMoney":[]}'::jsonb,
  updated_by           BIGINT REFERENCES public.users(id) ON DELETE RESTRICT,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_platform_seller_profiles_singleton CHECK (id = 1)
);

-- System/platform-admin isolation (overrides ALTER DEFAULT PRIVILEGES in db bootstrap):
-- Explicitly revoke all privileges from tenant/public roles and enforce deny-by-default RLS.
ALTER TABLE public.platform_seller_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.platform_seller_profiles FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS p_platform_seller_profiles_system_only ON public.platform_seller_profiles;
CREATE POLICY p_platform_seller_profiles_system_only ON public.platform_seller_profiles
  USING (current_setting('app.bypass_rls', true) = 'on')
  WITH CHECK (current_setting('app.bypass_rls', true) = 'on');

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'pms_app_role') THEN
    REVOKE ALL ON TABLE public.platform_seller_profiles FROM pms_app_role;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE public.platform_seller_profiles FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE public.platform_seller_profiles FROM authenticated;
  END IF;
END $$;

ALTER TABLE public.subscription_invoices
  ADD COLUMN IF NOT EXISTS seller_snapshot               JSONB,
  ADD COLUMN IF NOT EXISTS customer_snapshot             JSONB,
  ADD COLUMN IF NOT EXISTS payment_instructions_snapshot JSONB,
  ADD COLUMN IF NOT EXISTS line_description_snapshot     TEXT,
  ADD COLUMN IF NOT EXISTS snapshot_version              SMALLINT,
  ADD COLUMN IF NOT EXISTS snapshotted_at                TIMESTAMPTZ;
