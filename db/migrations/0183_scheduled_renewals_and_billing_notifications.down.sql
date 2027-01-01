-- Rollback Migration 0183: Scheduled Renewal Invoicing, Admin Review Flags & In-App Billing Notifications
-- Dependent migrations MUST be rolled back first (0190 -> 0189 -> 0188 -> 0185 -> 0184 -> 0183)
-- so category ('quote') and renewal flag CHECK constraints remain consistent across rollback/re-apply.

DROP TABLE IF EXISTS public.subscription_in_app_notification_reads;
DROP TABLE IF EXISTS public.subscription_in_app_notifications;
DROP TABLE IF EXISTS public.subscription_renewal_flags;

DROP INDEX IF EXISTS public.ix_sub_invoice_renewal_lookup;
DROP INDEX IF EXISTS public.uq_sub_invoice_one_renewal_per_period;

ALTER TABLE public.subscription_invoices
  DROP COLUMN IF EXISTS renewal_period_end,
  DROP COLUMN IF EXISTS renewal_period_start;
