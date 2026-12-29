-- Rollback Migration 0179: Drop subscription_notification_outbox table

DROP TRIGGER IF EXISTS trg_sub_notif_outbox_updated_at ON public.subscription_notification_outbox;
DROP TABLE IF EXISTS public.subscription_notification_outbox;
