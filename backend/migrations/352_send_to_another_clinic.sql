-- 352: a patient on the queue is sent on to another clinic inside the same visit (client, 18 Dec 2026): the general
-- practitioner refers to the physician, who is here today, and nobody ends the visit or registers the patient again.
-- When they were sent, from where, by whom and why. Safe to run again.
BEGIN;
ALTER TABLE public.royan_encounters
    ADD COLUMN IF NOT EXISTS clinic_sent_at     timestamptz,
    ADD COLUMN IF NOT EXISTS clinic_sent_from   text,
    ADD COLUMN IF NOT EXISTS clinic_sent_by     text,
    ADD COLUMN IF NOT EXISTS clinic_sent_reason text;
COMMIT;
