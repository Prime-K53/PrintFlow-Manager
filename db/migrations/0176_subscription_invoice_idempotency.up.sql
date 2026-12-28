-- Phase 5A: Extend subscription invoice idempotency coverage to 'new' and 'renewal' invoices.
-- Leaves historical migration 0173 (upgrade_proration index) completely unchanged.

CREATE UNIQUE INDEX IF NOT EXISTS uq_sub_invoice_standard_idempotency
  ON subscription_invoices (company_id, idempotency_key)
  WHERE invoice_type IN ('new', 'renewal') AND idempotency_key IS NOT NULL;
