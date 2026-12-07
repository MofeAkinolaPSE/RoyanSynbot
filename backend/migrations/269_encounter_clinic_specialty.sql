-- Item 3.4 (specialist clinic queues): the clinic the front desk sent the patient to (a consultation tariff's
-- specialty, e.g. Cardiology). It was used only to price the bill; kept now so each clinic has its own queue.
ALTER TABLE royan_encounters ADD COLUMN IF NOT EXISTS clinic_specialty text;
CREATE INDEX IF NOT EXISTS royan_encounters_clinic_idx ON royan_encounters (clinic_specialty, created_at DESC)
    WHERE clinic_specialty IS NOT NULL;
