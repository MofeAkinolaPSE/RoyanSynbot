-- Specialist Clinics > Clinic templates (28 Dec 2026): a hospital adds clinic templates from Roy's library, copies one,
-- or starts blank, and names its own clinics: the fixed list of 15 specialties goes (a specialty is any short code), and
-- a template keeps what it is for, its common diagnoses, its follow-up and the library template it came from.
ALTER TABLE royan_clinic_templates DROP CONSTRAINT IF EXISTS royan_clinic_templates_specialty_check;
ALTER TABLE royan_specialist_notes DROP CONSTRAINT IF EXISTS royan_specialist_notes_specialty_check;
ALTER TABLE royan_clinic_templates ADD COLUMN IF NOT EXISTS about text NOT NULL DEFAULT '';
ALTER TABLE royan_clinic_templates ADD COLUMN IF NOT EXISTS diagnoses jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE royan_clinic_templates ADD COLUMN IF NOT EXISTS follow_up_weeks integer;
ALTER TABLE royan_clinic_templates ADD COLUMN IF NOT EXISTS source text;
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'royan_clinic_templates_specialty_code') THEN
        ALTER TABLE royan_clinic_templates ADD CONSTRAINT royan_clinic_templates_specialty_code
            CHECK (specialty ~ '^[a-z0-9_]{1,40}$') NOT VALID;
    END IF;
END $$;
