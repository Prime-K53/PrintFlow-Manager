-- Rollback for migration 0181
DROP TABLE IF EXISTS public.subscription_refunds;
DROP TABLE IF EXISTS public.subscription_tenant_credits;
DROP TABLE IF EXISTS public.subscription_payment_reversals;
DROP TABLE IF EXISTS public.subscription_payment_receipts;
DROP FUNCTION IF EXISTS public.prevent_subscription_ledger_mutation();

ALTER TABLE public.subscription_invoices
  DROP CONSTRAINT IF EXISTS subscription_invoices_status_check;

ALTER TABLE public.subscription_invoices
  ADD CONSTRAINT subscription_invoices_status_check
  CHECK (status IN ('open', 'pending_verification', 'paid', 'void', 'cancelled', 'rejected'));
