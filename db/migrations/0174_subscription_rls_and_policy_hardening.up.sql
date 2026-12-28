-- Migration 0174: Subscription RLS & WITH CHECK Policy Hardening (Phase 1)
--
-- Non-destructive & strictly additive policy replacement:
--   Replaces legacy p_subscriptions_isolation (which used only USING
--   company_id = app_current_company_id() without WITH CHECK) with explicit
--   USING (app_rls_allowed(company_id)) AND WITH CHECK (app_rls_allowed(company_id)),
--   matching the tenant isolation standard introduced in migration 0163.
--
--   - Ensures INSERT/UPDATE under pms_app_role cannot assign a subscription row
--     to another tenant's company_id.
--   - Preserves system/platform administrator operations running under
--     withSystemDb (app.bypass_rls = 'on').
--   - Does NOT add broad grants or alter historical migrations (0043/0163).

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = 'subscriptions'
  ) THEN
    ALTER TABLE public.subscriptions ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.subscriptions FORCE ROW LEVEL SECURITY;

    DROP POLICY IF EXISTS p_subscriptions_isolation ON public.subscriptions;
    CREATE POLICY p_subscriptions_isolation ON public.subscriptions
      USING (app_rls_allowed(company_id))
      WITH CHECK (app_rls_allowed(company_id));
  END IF;
END $$;
