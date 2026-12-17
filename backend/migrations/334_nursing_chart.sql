-- The nurses' flowsheet takes new entries (client, 17 Dec 2026): it listed only the old system's ICU chart, so it was
-- empty for nearly everyone. Vitals, fluids and doses come from their own tables; anything else is written here.
ALTER TABLE royan_nursing_flowsheet
  ADD COLUMN IF NOT EXISTS encounter_id bigint REFERENCES royan_encounters(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS recorded_by  text;
