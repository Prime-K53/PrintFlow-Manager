-- Rollback Migration 0183: Scheduled Renewal Invoicing, Admin Review Flags & In-App Billing Notifications

DROP TABLE IF EXISTS public.subscription_in_app_notification_reads;
DROP TABLE IF EXISTS public.subscription_in_app_notifications;
DROP TABLE IF EXISTS public.subscription_renewal_flags;

DROP INDEX IF EXISTS public.ix_sub_invoice_renewal_lookup;
DROP INDEX IF EXISTS public.uq_sub_invoice_one_renewal_per_period;

ALTER TABLE public.subscription_invoices
  DROP COLUMN IF EXISTS renewal_period_end,
  DROP COLUMN IF EXISTS renewal_period_start;
