-- Item 3.2 (antenatal queue): an ANC visit recorded from today's queue belongs to the hospital visit the front desk
-- opened, so the queue knows it is done and the visit can be closed.
ALTER TABLE royan_anc_visits ADD COLUMN IF NOT EXISTS encounter_id bigint REFERENCES royan_encounters(id);
CREATE INDEX IF NOT EXISTS royan_anc_visits_encounter_idx ON royan_anc_visits (encounter_id);
