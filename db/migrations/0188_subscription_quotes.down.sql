-- Revert Migration 0188: Subscription Custom Quotes Workflow

DELETE FROM public.subscription_notification_outbox WHERE category = 'quote';

ALTER TABLE public.subscription_notification_outbox
  DROP CONSTRAINT IF EXISTS subscription_notification_outbox_category_check;

ALTER TABLE public.subscription_notification_outbox
  ADD CONSTRAINT subscription_notification_outbox_category_check
  CHECK (category IN ('lifecycle', 'payment', 'invoice'));

DELETE FROM public.subscription_in_app_notifications WHERE category = 'quote';

ALTER TABLE public.subscription_in_app_notifications
  DROP CONSTRAINT IF EXISTS subscription_in_app_notifications_category_check;

ALTER TABLE public.subscription_in_app_notifications
  ADD CONSTRAINT subscription_in_app_notifications_category_check
  CHECK (category IN ('invoice', 'renewal', 'payment', 'lifecycle', 'refund', 'reversal'));

DROP TRIGGER IF EXISTS trg_subscription_quote_lines_immutability ON public.subscription_quote_line_items;
DROP FUNCTION IF EXISTS public.trg_subscription_quote_lines_immutability();

DROP TRIGGER IF EXISTS trg_subscription_quotes_immutability ON public.subscription_quotes;
DROP FUNCTION IF EXISTS public.trg_subscription_quotes_immutability();

DROP TABLE IF EXISTS public.subscription_quote_line_items;
DROP TABLE IF EXISTS public.subscription_quotes;
DROP TABLE IF EXISTS public.subscription_quote_requests;
