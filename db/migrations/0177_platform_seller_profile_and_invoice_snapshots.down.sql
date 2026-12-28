-- Migration 0177 rollback: remove Batch 2b platform seller profile and invoice snapshot columns.

ALTER TABLE public.subscription_invoices
  DROP COLUMN IF EXISTS snapshotted_at,
  DROP COLUMN IF EXISTS snapshot_version,
  DROP COLUMN IF EXISTS line_description_snapshot,
  DROP COLUMN IF EXISTS payment_instructions_snapshot,
  DROP COLUMN IF EXISTS customer_snapshot,
  DROP COLUMN IF EXISTS seller_snapshot;

DROP TABLE IF EXISTS public.platform_seller_profiles;
