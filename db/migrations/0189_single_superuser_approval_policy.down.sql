-- Rollback Migration 0189: Restore two-admin maker-checker constraints and drop period reopen audit table
-- Note: Re-adding maker-checker CHECKs uses NOT VALID so historical single-superuser rows do not break rollback.

DROP TRIGGER IF EXISTS trg_period_reopen_audit_immutable ON public.accounting_period_reopen_audit;
DROP FUNCTION IF EXISTS public.prevent_period_reopen_audit_mutation();
DROP TABLE IF EXISTS public.accounting_period_reopen_audit;

ALTER TABLE public.subscription_refunds
  ADD CONSTRAINT chk_sub_refund_maker_checker
  CHECK (approved_by IS NULL OR approved_by <> requested_by) NOT VALID;

ALTER TABLE public.subscription_payment_reversals
  ADD CONSTRAINT chk_sub_reversal_maker_checker
  CHECK (approved_by IS NULL OR approved_by <> requested_by) NOT VALID;

ALTER TABLE public.subscription_quotes
  DROP CONSTRAINT IF EXISTS chk_sub_quotes_approved_amount_matches,
  DROP CONSTRAINT IF EXISTS chk_sub_quotes_approved_revision_matches;

ALTER TABLE public.subscription_quotes
  DROP COLUMN IF EXISTS approved_amount,
  DROP COLUMN IF EXISTS approved_revision_number,
  DROP COLUMN IF EXISTS approval_confirmed_at;

ALTER TABLE public.subscription_quotes
  ADD CONSTRAINT chk_sub_quotes_maker_checker_creator
  CHECK (approved_by IS NULL OR approved_by <> created_by) NOT VALID,
  ADD CONSTRAINT chk_sub_quotes_maker_checker_submitter
  CHECK (approved_by IS NULL OR submitted_for_approval_by IS NULL OR approved_by <> submitted_for_approval_by) NOT VALID;
