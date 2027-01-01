-- Down migration 0190: Revert maker-checker enforcement on refunds & reversals
-- Restores the prior 0189 state without altering historical financial records.

DROP TRIGGER IF EXISTS trg_sub_refund_maker_checker ON public.subscription_refunds;
DROP FUNCTION IF EXISTS public.enforce_sub_refund_maker_checker();

ALTER TABLE public.subscription_payment_reversals
  DROP CONSTRAINT IF EXISTS chk_sub_reversal_maker_checker;

ALTER TABLE public.subscription_refunds
  DROP CONSTRAINT IF EXISTS chk_sub_refund_maker_checker;
