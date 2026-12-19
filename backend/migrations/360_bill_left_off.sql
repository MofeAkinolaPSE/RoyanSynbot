-- Migration 360: what the cashier took off a bill and is not to be charged (client, 19 Dec 2026)
-- A line taken off a bill went back to "not billed yet", so on a stay it came back by itself when the payment was taken.
-- What is written here is left out of every later bill of that visit until it is put back. Safe to run again.
BEGIN;
CREATE TABLE IF NOT EXISTS public.royan_bill_left_off (
    id           bigserial PRIMARY KEY,
    encounter_id bigint NOT NULL,
    source       text NOT NULL,
    source_key   text NOT NULL,
    quantity     numeric NOT NULL DEFAULT 1,
    description  text,
    amount       numeric,
    reason       text,
    left_by      text,
    created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_bill_left_off_visit ON public.royan_bill_left_off (encounter_id);
COMMIT;
