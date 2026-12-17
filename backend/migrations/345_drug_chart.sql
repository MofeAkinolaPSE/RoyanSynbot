-- Client, 17 Dec 2026: the ward nurse says what came from the pharmacy and presses Given at each dose, so the drugs are
-- already confirmed when the patient goes home. Safe to run again, and on live data.
ALTER TABLE royan_medication_admin ADD COLUMN IF NOT EXISTS units_given numeric;     -- tablets, ampoules...; empty for a dose out of a bottle or tube
ALTER TABLE royan_dispensing ADD COLUMN IF NOT EXISTS received_by text;              -- the nurse who has it on the ward
ALTER TABLE royan_dispensing ADD COLUMN IF NOT EXISTS received_at timestamptz;
CREATE INDEX IF NOT EXISTS idx_medication_admin_encounter ON royan_medication_admin (encounter_id, admin_time);
