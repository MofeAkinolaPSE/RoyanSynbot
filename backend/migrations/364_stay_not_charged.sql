-- A stay (or a visit) that is cancelled is charged nothing, for good (client, 21 Dec 2026): two inpatients' bills were
-- voided, and Discharge billed the whole stay again each time, so they could never leave their beds.
ALTER TABLE public.royan_encounters ADD COLUMN IF NOT EXISTS charges_voided_at timestamptz;
ALTER TABLE public.royan_encounters ADD COLUMN IF NOT EXISTS charges_voided_by text;
ALTER TABLE public.royan_encounters ADD COLUMN IF NOT EXISTS charges_voided_reason text;
