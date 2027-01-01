-- Migration 0190: Enforce Maker-Checker Controls for Refunds & Payment Reversals
--
-- Leaves migration 0189 immutable and preserves the single-superuser policy on
-- subscription_quotes and accounting_period_reopen_audit.
--
-- For payment reversals:
--   Re-establishes chk_sub_reversal_maker_checker (NOT VALID so any historical
--   single-superuser rows created under 0189 remain intact while all new writes
--   are enforced).
--
-- For refunds:
--   Replaces the table-level CHECK constraint with a BEFORE INSERT OR UPDATE
--   trigger (trg_sub_refund_maker_checker). This strictly blocks any new
--   self-approval or self-rejection (ERRCODE 23514, CONSTRAINT
--   'chk_sub_refund_maker_checker'), while allowing an ALREADY self-approved
--   historical row (status = 'approved', approved_by = requested_by) from 0189
--   to transition safely to status = 'paid' during payout WITHOUT rewriting
--   requested_by, approved_by, approved_at, or any commercial field.

ALTER TABLE public.subscription_payment_reversals
  DROP CONSTRAINT IF EXISTS chk_sub_reversal_maker_checker;

ALTER TABLE public.subscription_payment_reversals
  ADD CONSTRAINT chk_sub_reversal_maker_checker
    CHECK (approved_by IS NULL OR approved_by <> requested_by)
    NOT VALID;

ALTER TABLE public.subscription_refunds
  DROP CONSTRAINT IF EXISTS chk_sub_refund_maker_checker;

CREATE OR REPLACE FUNCTION public.enforce_sub_refund_maker_checker()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.approved_by IS NOT NULL AND NEW.approved_by = NEW.requested_by THEN
    -- Narrow, immutable-history exception for paying out a historical refund
    -- that was already self-approved under migration 0189.
    IF TG_OP = 'UPDATE'
       AND OLD.status = 'approved'
       AND NEW.status = 'paid'
       AND OLD.approved_by IS NOT NULL
       AND OLD.approved_by = OLD.requested_by
       AND NEW.company_id IS NOT DISTINCT FROM OLD.company_id
       AND NEW.subscription_id IS NOT DISTINCT FROM OLD.subscription_id
       AND NEW.invoice_id IS NOT DISTINCT FROM OLD.invoice_id
       AND NEW.payment_submission_id IS NOT DISTINCT FROM OLD.payment_submission_id
       AND NEW.source_credit_id IS NOT DISTINCT FROM OLD.source_credit_id
       AND NEW.refund_source IS NOT DISTINCT FROM OLD.refund_source
       AND NEW.amount IS NOT DISTINCT FROM OLD.amount
       AND NEW.currency IS NOT DISTINCT FROM OLD.currency
       AND NEW.reason IS NOT DISTINCT FROM OLD.reason
       AND NEW.requested_by IS NOT DISTINCT FROM OLD.requested_by
       AND NEW.requested_at IS NOT DISTINCT FROM OLD.requested_at
       AND NEW.approved_by IS NOT DISTINCT FROM OLD.approved_by
       AND NEW.approved_at IS NOT DISTINCT FROM OLD.approved_at
       AND NEW.decision_notes IS NOT DISTINCT FROM OLD.decision_notes THEN
      RETURN NEW;
    END IF;

    RAISE EXCEPTION
      'Maker-checker policy violation: approved_by (%) cannot equal requested_by (%) on subscription_refunds',
      NEW.approved_by, NEW.requested_by
      USING ERRCODE = '23514', CONSTRAINT = 'chk_sub_refund_maker_checker';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_sub_refund_maker_checker ON public.subscription_refunds;
CREATE TRIGGER trg_sub_refund_maker_checker
  BEFORE INSERT OR UPDATE ON public.subscription_refunds
  FOR EACH ROW EXECUTE FUNCTION public.enforce_sub_refund_maker_checker();
