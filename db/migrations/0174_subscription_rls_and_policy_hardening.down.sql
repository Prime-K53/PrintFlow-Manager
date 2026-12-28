-- Migration 0174 rollback: restore legacy p_subscriptions_isolation policy from 0043.

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = 'subscriptions'
  ) THEN
    DROP POLICY IF EXISTS p_subscriptions_isolation ON public.subscriptions;
    CREATE POLICY p_subscriptions_isolation ON public.subscriptions
      USING (company_id = app_current_company_id());
  END IF;
END $$;
