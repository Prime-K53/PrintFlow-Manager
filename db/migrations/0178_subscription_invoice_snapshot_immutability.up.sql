-- Migration 0178: Immutable subscription invoice snapshots (Batch 2b hardening)
--
-- Strictly additive & non-destructive:
--   Guards the snapshot columns added by migration 0177 against mutation once
--   an invoice has any snapshot data set. Status transitions, voiding, notes,
--   paid_at and other non-snapshot columns remain fully updatable. Legacy
--   invoices with all snapshot columns NULL may still be snapshotted once.

CREATE OR REPLACE FUNCTION public.prevent_subscription_invoice_snapshot_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF (
    OLD.seller_snapshot IS NOT NULL OR
    OLD.customer_snapshot IS NOT NULL OR
    OLD.payment_instructions_snapshot IS NOT NULL OR
    OLD.line_description_snapshot IS NOT NULL OR
    OLD.snapshot_version IS NOT NULL OR
    OLD.snapshotted_at IS NOT NULL
  ) THEN
    IF NEW.seller_snapshot IS DISTINCT FROM OLD.seller_snapshot
       OR NEW.customer_snapshot IS DISTINCT FROM OLD.customer_snapshot
       OR NEW.payment_instructions_snapshot IS DISTINCT FROM OLD.payment_instructions_snapshot
       OR NEW.line_description_snapshot IS DISTINCT FROM OLD.line_description_snapshot
       OR NEW.snapshot_version IS DISTINCT FROM OLD.snapshot_version
       OR NEW.snapshotted_at IS DISTINCT FROM OLD.snapshotted_at
    THEN
      RAISE EXCEPTION
        'subscription_invoices snapshot columns are immutable once set (invoice id %)',
        OLD.id
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_subscription_invoice_snapshot_immutable ON public.subscription_invoices;
CREATE TRIGGER trg_subscription_invoice_snapshot_immutable
  BEFORE UPDATE ON public.subscription_invoices
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_subscription_invoice_snapshot_mutation();
