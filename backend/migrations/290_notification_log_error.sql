-- Why a message was not sent, kept with the message (Dec 2026). Every SMS failed for days with only "failed" on
-- Message Logs: Termii was refusing the sender ID as still pending, and nobody could see that.
ALTER TABLE public.royan_notification_logs ADD COLUMN IF NOT EXISTS error text;
