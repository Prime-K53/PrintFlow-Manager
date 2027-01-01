-- Migration 0189: Single Platform Superuser Approval Policy & Exceptional Period Reopening Audit
--
-- PrintFlow Manager is a multi-tenant SaaS platform operated by ONE platform superuser.
-- It does NOT require a second platform administrator for quotes, reversals, or refunds.
--
-- Changes (strictly additive & reversible):
--   1. Drops two-admin maker-checker CHECK constraints on:
--        - public.subscription_quotes (creator/submitter <> approver)
--        - public.subscription_payment_reversals (requested_by <> approved_by)
--        - public.subscription_refunds (requested_by <> approved_by)
--      while preserving ALL integrity checks (approved_by IS NOT NULL before send/accept,
--      immutable sent quotes, single-invoice unique indexes, FORCE RLS).
--   2. Adds explicit quote approval audit columns:
--        - approval_confirmed_at TIMESTAMPTZ
--        - approved_revision_number INTEGER
--        - approved_amount NUMERIC(14,2)
--      with CHECK constraints ensuring approved_amount = total_amount and
--      approved_revision_number = revision_number whenever set.
--   3. Creates append-only public.accounting_period_reopen_audit (FORCE RLS)
--      to record exceptional platform-superuser-only period reopen & explicit reclose
--      actions with mandatory written justification, explicit confirmation,
--      before/after state snapshots, and financial reconciliation snapshots.

-- ─── 1. Single-superuser quote approval policy & audit fields ────────────────
ALTER TABLE public.subscription_quotes
  DROP CONSTRAINT IF EXISTS chk_sub_quotes_maker_checker_creator,
  DROP CONSTRAINT IF EXISTS chk_sub_quotes_maker_checker_submitter;

ALTER TABLE public.subscription_quotes
  ADD COLUMN IF NOT EXISTS approval_confirmed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS approved_revision_number INTEGER,
  ADD COLUMN IF NOT EXISTS approved_amount NUMERIC(14,2);

ALTER TABLE public.subscription_quotes
  DROP CONSTRAINT IF EXISTS chk_sub_quotes_approved_amount_matches,
  DROP CONSTRAINT IF EXISTS chk_sub_quotes_approved_revision_matches;

ALTER TABLE public.subscription_quotes
  ADD CONSTRAINT chk_sub_quotes_approved_amount_matches
    CHECK (approved_amount IS NULL OR approved_amount = total_amount),
  ADD CONSTRAINT chk_sub_quotes_approved_revision_matches
    CHECK (approved_revision_number IS NULL OR approved_revision_number = revision_number);

-- Backfill existing approved/sent/accepted quotes so audit columns are consistent.
UPDATE public.subscription_quotes
   SET approval_confirmed_at = COALESCE(approval_confirmed_at, approved_at),
       approved_revision_number = COALESCE(approved_revision_number, revision_number),
       approved_amount = COALESCE(approved_amount, total_amount)
 WHERE approved_by IS NOT NULL
   AND (approval_confirmed_at IS NULL OR approved_revision_number IS NULL OR approved_amount IS NULL);

-- Freeze approval audit metadata once set on non-draft quotes.
CREATE OR REPLACE FUNCTION public.trg_subscription_quotes_immutability()
RETURNS TRIGGER AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Subscription quotes are immutable and cannot be deleted (quote id=%)', OLD.id
      USING ERRCODE = '42501';
  END IF;

  IF OLD.status <> 'draft' THEN
    IF NEW.company_id IS DISTINCT FROM OLD.company_id
       OR NEW.quote_group_id IS DISTINCT FROM OLD.quote_group_id
       OR NEW.quote_number IS DISTINCT FROM OLD.quote_number
       OR NEW.revision_number IS DISTINCT FROM OLD.revision_number
       OR NEW.supersedes_quote_id IS DISTINCT FROM OLD.supersedes_quote_id
       OR NEW.renewal_of_quote_id IS DISTINCT FROM OLD.renewal_of_quote_id
       OR NEW.plan_id IS DISTINCT FROM OLD.plan_id
       OR NEW.plan_slug IS DISTINCT FROM OLD.plan_slug
       OR NEW.billing_cycle IS DISTINCT FROM OLD.billing_cycle
       OR NEW.period_months IS DISTINCT FROM OLD.period_months
       OR NEW.period_start IS DISTINCT FROM OLD.period_start
       OR NEW.period_end IS DISTINCT FROM OLD.period_end
       OR NEW.included_seats IS DISTINCT FROM OLD.included_seats
       OR NEW.extra_seats IS DISTINCT FROM OLD.extra_seats
       OR NEW.addons_json IS DISTINCT FROM OLD.addons_json
       OR NEW.currency IS DISTINCT FROM OLD.currency
       OR NEW.subtotal IS DISTINCT FROM OLD.subtotal
       OR NEW.discount_amount IS DISTINCT FROM OLD.discount_amount
       OR NEW.total_amount IS DISTINCT FROM OLD.total_amount
       OR NEW.valid_until IS DISTINCT FROM OLD.valid_until
       OR NEW.terms_and_conditions IS DISTINCT FROM OLD.terms_and_conditions
       OR NEW.created_by IS DISTINCT FROM OLD.created_by THEN
      RAISE EXCEPTION 'Non-draft subscription quote % (status=%) is immutable; create a new revision instead.',
        OLD.quote_number, OLD.status
        USING ERRCODE = '22023';
    END IF;
  END IF;

  IF OLD.approved_by IS NOT NULL AND (
       NEW.approved_by IS DISTINCT FROM OLD.approved_by
       OR NEW.approved_at IS DISTINCT FROM OLD.approved_at
       OR NEW.approval_confirmed_at IS DISTINCT FROM OLD.approval_confirmed_at
       OR NEW.approved_revision_number IS DISTINCT FROM OLD.approved_revision_number
       OR NEW.approved_amount IS DISTINCT FROM OLD.approved_amount
     ) THEN
    RAISE EXCEPTION 'Approval record on subscription quote % is immutable.', OLD.quote_number
      USING ERRCODE = '22023';
  END IF;

  IF OLD.converted_invoice_id IS NOT NULL AND NEW.converted_invoice_id IS DISTINCT FROM OLD.converted_invoice_id THEN
    RAISE EXCEPTION 'Converted invoice link on quote % is immutable.', OLD.quote_number
      USING ERRCODE = '22023';
  END IF;

  IF OLD.status IN ('accepted', 'declined', 'expired', 'superseded', 'cancelled')
     AND NEW.status IS DISTINCT FROM OLD.status THEN
    RAISE EXCEPTION 'Terminal quote status % on quote % cannot transition to %.',
      OLD.status, OLD.quote_number, NEW.status
      USING ERRCODE = '22023';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- ─── 2. Single-superuser policy for platform reversals & refunds ─────────────
ALTER TABLE public.subscription_payment_reversals
  DROP CONSTRAINT IF EXISTS chk_sub_reversal_maker_checker;

ALTER TABLE public.subscription_refunds
  DROP CONSTRAINT IF EXISTS chk_sub_refund_maker_checker;

-- ─── 3. Append-Only Accounting Period Reopen / Reclose Audit Table ───────────
CREATE TABLE IF NOT EXISTS public.accounting_period_reopen_audit (
  id                       BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
  company_id               BIGINT NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
  period_id                BIGINT,
  financial_year_id        BIGINT,
  entity_type              VARCHAR(32) NOT NULL
                             CHECK (entity_type IN ('fiscal_period', 'financial_year', 'closing_date_lock')),
  period_label             VARCHAR(160) NOT NULL,
  action                   VARCHAR(16) NOT NULL
                             CHECK (action IN ('reopen', 'reclose')),
  superuser_user_id        BIGINT NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  superuser_username       VARCHAR(160) NOT NULL,
  justification            TEXT NOT NULL
                             CHECK (char_length(btrim(justification)) >= 20),
  confirmed                BOOLEAN NOT NULL
                             CHECK (confirmed = TRUE),
  before_state             JSONB NOT NULL,
  after_state              JSONB NOT NULL,
  reconciliation_snapshot  JSONB NOT NULL,
  created_at               TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT fk_period_reopen_audit_period FOREIGN KEY (company_id, period_id)
    REFERENCES public.fiscal_periods (company_id, id) ON DELETE RESTRICT,
  CONSTRAINT fk_period_reopen_audit_fy FOREIGN KEY (company_id, financial_year_id)
    REFERENCES public.financial_years (company_id, id) ON DELETE RESTRICT,
  CONSTRAINT chk_period_reopen_audit_target CHECK (
    (entity_type = 'fiscal_period' AND period_id IS NOT NULL) OR
    (entity_type = 'financial_year' AND financial_year_id IS NOT NULL) OR
    (entity_type = 'closing_date_lock')
  )
);

CREATE INDEX IF NOT EXISTS ix_period_reopen_audit_company_created
  ON public.accounting_period_reopen_audit (company_id, created_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS ix_period_reopen_audit_period
  ON public.accounting_period_reopen_audit (period_id, created_at DESC)
  WHERE period_id IS NOT NULL;

CREATE OR REPLACE FUNCTION public.prevent_period_reopen_audit_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION
    'accounting_period_reopen_audit is append-only and cannot be modified or deleted (id %)',
    OLD.id
    USING ERRCODE = 'check_violation';
END;
$$;

DROP TRIGGER IF EXISTS trg_period_reopen_audit_immutable ON public.accounting_period_reopen_audit;
CREATE TRIGGER trg_period_reopen_audit_immutable
  BEFORE UPDATE OR DELETE ON public.accounting_period_reopen_audit
  FOR EACH ROW EXECUTE FUNCTION public.prevent_period_reopen_audit_mutation();

ALTER TABLE public.accounting_period_reopen_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.accounting_period_reopen_audit FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS p_period_reopen_audit_isolation ON public.accounting_period_reopen_audit;
CREATE POLICY p_period_reopen_audit_isolation ON public.accounting_period_reopen_audit
  USING (app_rls_allowed(company_id))
  WITH CHECK (app_rls_allowed(company_id));

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'pms_app_role') THEN
    GRANT SELECT, INSERT ON TABLE public.accounting_period_reopen_audit TO pms_app_role;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE public.accounting_period_reopen_audit FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE public.accounting_period_reopen_audit FROM authenticated;
  END IF;
END
$$;
