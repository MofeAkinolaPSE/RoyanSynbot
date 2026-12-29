-- Reliability Console checks its own findings (29 Dec 2026).
-- Each signal now has a state the console keeps up to date:
--   open      : still happening, or not yet re-checked
--   watching  : not seen since it last happened; the console waits for proof (the same request working again,
--               or enough quiet time for how often it used to happen)
--   fixed     : re-checked and gone; it leaves the list. If it happens again it comes back as open (reopened_count).
--   dismissed : a person decided it needs no fix
-- verdict is the console's last finding in plain words; route is the request it came from, when known.
BEGIN;

ALTER TABLE public.royan_capability_signals
    ADD COLUMN IF NOT EXISTS status         varchar(20) NOT NULL DEFAULT 'open',
    ADD COLUMN IF NOT EXISTS verdict        text,
    ADD COLUMN IF NOT EXISTS verified_at    timestamptz,
    ADD COLUMN IF NOT EXISTS fixed_at       timestamptz,
    ADD COLUMN IF NOT EXISTS route          text,
    ADD COLUMN IF NOT EXISTS reopened_at    timestamptz,
    ADD COLUMN IF NOT EXISTS reopened_count integer NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS status_by      varchar(200);

DO $$ BEGIN
    ALTER TABLE public.royan_capability_signals
        ADD CONSTRAINT royan_capability_signals_status_check
        CHECK (status IN ('open', 'watching', 'fixed', 'dismissed'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE INDEX IF NOT EXISTS idx_royan_capability_signals_status
    ON public.royan_capability_signals (status, last_seen_at DESC);

COMMIT;
