-- Item 3.1 (immunisation queue): a dose the nurse records on an immunisation visit is billed on that visit.
--
-- The vaccine schedule uses clinical names ("Polio", "DTaP-HepB-Hib-IPV"); the price list uses the hospital's
-- product names ("OPV VACCINE", "HAXAXIM VACCINE"). This map links them so the record pop-up can pre-fill what the
-- dose is billed as. The nurse can change it per dose; a vaccine with no mapping is recorded but not charged until
-- one is picked. Finance edits the map (or the prices) without a code change.
CREATE TABLE IF NOT EXISTS royan_vaccine_service_map (
    vaccine_name text PRIMARY KEY,
    service_id   bigint REFERENCES royan_service_catalog(id),
    updated_by   text,
    updated_at   timestamptz NOT NULL DEFAULT now()
);

WITH m(vaccine_name, service_name) AS (VALUES
  ('BCG', 'BCG VACCINE'),
  ('Cholera', 'CHOLERA VACCINE'),
  ('DTaP-HepB-Hib-IPV', 'HAXAXIM VACCINE'),
  ('Flu', 'FLU VACCINE'),
  ('HepB', 'HEPATITIS  B VACCINE'),
  ('HPV', 'HPV'),
  ('Measles', 'MEASLES VACCINE'),
  ('Meningococcal Conj. ACYW', 'MENINGOCOCCAL VACCINE'),
  ('MMR', 'MMR VACCINE'),
  ('PCV', 'PNEUMOCCOCA VACCINE'),
  ('Polio', 'OPV VACCINE'),
  ('Rotavirus', 'ROTAVIRUS VACCINE'),
  ('Typhoid', 'THYPHOID VACCINE'),
  ('Varicella', 'CHICKEN POX VACCINE'),
  ('Yellow Fever', 'YELLOW FEVER  VACCINE')
)
INSERT INTO royan_vaccine_service_map (vaccine_name, service_id, updated_by)
SELECT m.vaccine_name, (SELECT id FROM royan_service_catalog s WHERE s.name = m.service_name ORDER BY id LIMIT 1), 'migration 266'
FROM m
-- on an empty database the price list is not there yet: fill the link when this runs again after the load
ON CONFLICT (vaccine_name) DO UPDATE SET service_id = EXCLUDED.service_id WHERE royan_vaccine_service_map.service_id IS NULL;

-- Which visit the dose was given on, and what it was billed as.
ALTER TABLE royan_immunisation ADD COLUMN IF NOT EXISTS encounter_id bigint REFERENCES royan_encounters(id);
ALTER TABLE royan_immunisation ADD COLUMN IF NOT EXISTS service_id bigint REFERENCES royan_service_catalog(id);
