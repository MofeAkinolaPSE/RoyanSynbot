-- Migration 358: the antenatal register (client, 18 Dec 2026, before the first antenatal clinic on Roy)
-- The old system had no antenatal page, so no antenatal record came across. The pregnancies are in the doctors' booking forms,
-- clinic and labour-ward notes, the bills and the lab results; src/services/antenatal_history.py reads them after this
-- migration, once, in the background. This only makes the room for what it reads. Safe to run again.
BEGIN;

ALTER TABLE public.royan_anc_records
    ADD COLUMN IF NOT EXISTS edd_from          text,
    ADD COLUMN IF NOT EXISTS genotype          text,
    ADD COLUMN IF NOT EXISTS partner_genotype  text,
    ADD COLUMN IF NOT EXISTS height_cm         numeric(5,1),
    ADD COLUMN IF NOT EXISTS obstetric_history text,
    ADD COLUMN IF NOT EXISTS medical_history   text,
    ADD COLUMN IF NOT EXISTS surgical_history  text,
    ADD COLUMN IF NOT EXISTS family_history    text,
    ADD COLUMN IF NOT EXISTS allergies         text,
    ADD COLUMN IF NOT EXISTS delivery_plan     text,
    ADD COLUMN IF NOT EXISTS booked_on         date,
    ADD COLUMN IF NOT EXISTS ended_on          date,
    ADD COLUMN IF NOT EXISTS updated_at        timestamptz,
    ADD COLUMN IF NOT EXISTS updated_by        text,
    ADD COLUMN IF NOT EXISTS external_source   text,
    ADD COLUMN IF NOT EXISTS external_id       text;

-- 'closed': a pregnancy whose due date has passed with no outcome written anywhere.
ALTER TABLE public.royan_anc_records DROP CONSTRAINT IF EXISTS royan_anc_records_status_check;
ALTER TABLE public.royan_anc_records ADD CONSTRAINT royan_anc_records_status_check
    CHECK (status IN ('active', 'delivered', 'miscarriage', 'referred', 'closed'));

UPDATE public.royan_anc_records SET booked_on = (created_at AT TIME ZONE 'Africa/Lagos')::date WHERE booked_on IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_royan_anc_records_hope ON public.royan_anc_records (patient_id, external_id) WHERE external_source = 'hope';
CREATE INDEX IF NOT EXISTS idx_royan_anc_records_status ON public.royan_anc_records (status, edd);

ALTER TABLE public.royan_anc_visits
    ADD COLUMN IF NOT EXISTS urine_glucose   text,
    ADD COLUMN IF NOT EXISTS updated_at      timestamptz,
    ADD COLUMN IF NOT EXISTS updated_by      text,
    ADD COLUMN IF NOT EXISTS external_source text,
    ADD COLUMN IF NOT EXISTS external_id     text;
CREATE UNIQUE INDEX IF NOT EXISTS uq_royan_anc_visits_external ON public.royan_anc_visits (external_source, external_id);

ALTER TABLE public.royan_delivery_records
    ADD COLUMN IF NOT EXISTS updated_at      timestamptz,
    ADD COLUMN IF NOT EXISTS updated_by      text,
    ADD COLUMN IF NOT EXISTS external_source text;
-- the old notes do not always say how the baby was born, or of the placenta: left empty rather than assumed
ALTER TABLE public.royan_delivery_records ALTER COLUMN mode_of_delivery DROP NOT NULL;
ALTER TABLE public.royan_delivery_records ALTER COLUMN placenta_complete DROP NOT NULL;

-- One row: the old system's records are brought in once.
CREATE TABLE IF NOT EXISTS public.royan_anc_import (
    id          integer PRIMARY KEY CHECK (id = 1),
    asked_at    timestamptz NOT NULL DEFAULT now(),
    finished_at timestamptz,
    mothers     integer, pregnancies integer, visits integer, deliveries integer, babies integer
);
INSERT INTO public.royan_anc_import (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

COMMIT;
