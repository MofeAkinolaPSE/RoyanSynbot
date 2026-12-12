-- Going live: the patients on the ward in Hope, and the allergies Hope had recorded (12 Dec 2026).
--
-- 1. The patients still admitted in Hope when its data was brought over are listed for the nurses; confirming one puts
--    the patient in the bed here and brings the stay with them (services/hope_inpatients.py). These columns hold what
--    was decided; the Hope loader never writes them.
ALTER TABLE royan_ward_stay_history ADD COLUMN IF NOT EXISTS carry_status text;          -- NULL waiting, confirmed, left
ALTER TABLE royan_ward_stay_history ADD COLUMN IF NOT EXISTS carry_at timestamptz;
ALTER TABLE royan_ward_stay_history ADD COLUMN IF NOT EXISTS carry_by text;
ALTER TABLE royan_ward_stay_history ADD COLUMN IF NOT EXISTS carry_by_name text;
ALTER TABLE royan_ward_stay_history ADD COLUMN IF NOT EXISTS carry_note text;
ALTER TABLE royan_ward_stay_history ADD COLUMN IF NOT EXISTS carry_detail jsonb;         -- what moved, so it can be undone
ALTER TABLE royan_ward_stay_history ADD COLUMN IF NOT EXISTS first_admitted_at timestamptz;  -- before any move between beds
ALTER TABLE royan_ward_stay_history ADD COLUMN IF NOT EXISTS encounter_id bigint REFERENCES royan_encounters(id) ON DELETE SET NULL;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'royan_ward_stay_history_carry_status_check') THEN
    ALTER TABLE royan_ward_stay_history ADD CONSTRAINT royan_ward_stay_history_carry_status_check
      CHECK (carry_status IS NULL OR carry_status IN ('confirmed', 'left'));
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS ix_ward_stay_open ON royan_ward_stay_history (admitted_at) WHERE discharged_at IS NULL;
CREATE INDEX IF NOT EXISTS ix_ward_stay_encounter ON royan_ward_stay_history (encounter_id) WHERE encounter_id IS NOT NULL;
-- the doctors' orders of one patient, out of the half million archived
CREATE INDEX IF NOT EXISTS ix_hope_orders_patient ON royan_hope_reference_archive ((payload->>'patient_uniqueid'))
  WHERE source_table = 'new_crop_prescription';

-- 2. Hope's allergy records were only archived, so every patient showed as having none and the pharmacy's allergy check
--    had nothing to check. Loaded here from the archive. "No known allergies", blank and test entries are left out; the
--    strength and form are taken off a name ("CHLOROQUINE TAB" -> "CHLOROQUINE") so it matches what is dispensed, and
--    "A and B" becomes two. "Peanut" with "PRN Constipation" on 64 patients looks like something Hope's form filled in by itself:
--    kept, because leaving an allergy out is the worse mistake, and marked to be checked.
-- which patient a Hope registration is: filled by the Hope load (data-assimilation/scripts/build_patient_alias.py), and
-- made here too so that a database Hope was never loaded into (a new client, a new server) gets through this file
CREATE TABLE IF NOT EXISTS royan_hope_patient_alias (
    hope_patient_id text PRIMARY KEY,
    patient_id      bigint NOT NULL REFERENCES royan_patients(id) ON DELETE CASCADE,
    mrn             text
);
CREATE INDEX IF NOT EXISTS ix_royan_hope_patient_alias_patient ON royan_hope_patient_alias (patient_id);

ALTER TABLE royan_allergies ADD COLUMN IF NOT EXISTS external_source text;
ALTER TABLE royan_allergies ADD COLUMN IF NOT EXISTS external_id text;
CREATE UNIQUE INDEX IF NOT EXISTS uq_royan_allergies_external ON royan_allergies (external_source, external_id);

INSERT INTO royan_allergies (patient_id, allergen, reaction, severity, status, recorded_by, created_at, external_source, external_id)
SELECT patient_id, allergen, reaction, severity, status, 'Hope', created_at, 'hope', hope_id || ':' || part
FROM (
  SELECT h.patient_id, h.hope_id, p.part,
         CASE WHEN lower(p.one) = 'cloroquine' THEN 'CHLOROQUINE' WHEN lower(p.one) = 'amoxicilline' THEN 'AMOXICILLIN'
              ELSE p.one END AS allergen,
         h.reaction, h.severity, h.status, h.created_at
  FROM (
    SELECT al.patient_id, a.source_row_id AS hope_id,
           -- one record has a person's name where the drug goes and the drug under "reaction"
           trim(CASE WHEN a.source_row_id = '845' THEN a.payload->>'reaction' ELSE a.payload->>'name' END) AS name,
           CASE WHEN a.source_row_id = '845' THEN NULL
                WHEN lower(a.payload->>'name') = 'peanut' THEN 'Check with the patient (looks like an entry Hope filled in by itself)'
                WHEN length(regexp_replace(coalesce(a.payload->>'reaction', ''), '[^A-Za-z]', '', 'g')) < 3
                  OR lower(trim(a.payload->>'reaction')) IN ('none', 'unknown', 'prn constipation', 'instruction')
                  THEN nullif(trim(coalesce(a.payload->>'note', '')), '')
                ELSE trim(a.payload->>'reaction') END AS reaction,
           CASE lower(trim(coalesce(a.payload->>'allergyseverityname', '')))
                WHEN 'mild' THEN 'mild' WHEN 'moderate' THEN 'moderate' WHEN 'severe' THEN 'severe' ELSE 'unknown' END AS severity,
           CASE WHEN a.payload->>'is_discontinue' = '1' OR a.payload->>'status' <> 'A' THEN 'inactive' ELSE 'active' END AS status,
           CASE WHEN a.payload->>'created' ~ '^[12][0-9]{3}-' THEN (a.payload->>'created')::timestamptz ELSE now() END AS created_at
    FROM royan_hope_reference_archive a
    JOIN royan_hope_patient_alias al ON al.hope_patient_id = a.payload->>'patient_uniqueid'
    WHERE a.source_table = 'new_crop_allergies'
      AND coalesce(a.payload->>'is_deleted', '0') <> '1'
      AND lower(trim(coalesce(a.payload->>'reaction', ''))) <> 'test'
  ) h
  CROSS JOIN LATERAL (
    SELECT trim(regexp_replace(x, '\s+([0-9.]+\s*(mg|ml|g|mcg|iu)\S*|tabs?|caps?|inj|infus|susp|syrup|syr|generic)(\s.*)?$', '', 'i')) AS one,
           n AS part
    FROM regexp_split_to_table(h.name, '\s+and\s+', 'i') WITH ORDINALITY AS t(x, n)
  ) p
  WHERE h.name <> '' AND p.one <> ''
    AND h.name !~* '^(no\s+know|nkda|none|nil\M)'
) s
ON CONFLICT (external_source, external_id) DO NOTHING;
