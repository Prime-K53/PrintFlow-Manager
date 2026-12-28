-- Migration 0178 rollback: remove the subscription invoice snapshot immutability trigger.

DROP TRIGGER IF EXISTS trg_subscription_invoice_snapshot_immutable ON public.subscription_invoices;
DROP FUNCTION IF EXISTS public.prevent_subscription_invoice_snapshot_mutation();
