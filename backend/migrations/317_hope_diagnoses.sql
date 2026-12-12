-- Hope's diagnoses (12 Dec 2026). 234,000 diagnoses the doctors recorded in Hope since 2016 were read from its dump but
-- never loaded: the table had been taken for a lookup list. data-assimilation/scripts/load_note_diagnoses.py loads them.
ALTER TABLE royan_clinical_diagnoses ADD COLUMN IF NOT EXISTS external_source text;
ALTER TABLE royan_clinical_diagnoses ADD COLUMN IF NOT EXISTS external_id text;
ALTER TABLE royan_clinical_diagnoses ADD COLUMN IF NOT EXISTS hope_visit_id text;       -- Hope's patients.id, one per visit
ALTER TABLE royan_clinical_diagnoses ADD COLUMN IF NOT EXISTS visit_matched_by text;    -- 'visit', or 'date' (nearest visit)
CREATE UNIQUE INDEX IF NOT EXISTS uq_royan_clinical_diagnoses_external ON royan_clinical_diagnoses (external_source, external_id);

-- Which of our visits each Hope visit became, kept so that a later, smaller Hope dump can still be attached.
CREATE TABLE IF NOT EXISTS royan_hope_visit_encounter (
    hope_row_id    text PRIMARY KEY,          -- Hope's diagnoses.id = our encounter's external_id
    hope_visit_id  text NOT NULL,
    seen_at        timestamptz
);
CREATE INDEX IF NOT EXISTS ix_hope_visit_encounter_visit ON royan_hope_visit_encounter (hope_visit_id);

-- A diagnosis whose Hope visit has no visit of ours goes to the patient's nearest one by date. Visits get their real
-- dates in migration 305, after the diagnoses are loaded, so the choice is made (again) here.
UPDATE royan_clinical_diagnoses d SET encounter_id = n.id
FROM (SELECT d2.id AS dx, e.id FROM royan_clinical_diagnoses d2
      CROSS JOIN LATERAL (SELECT e.id FROM royan_encounters e WHERE e.patient_id = d2.patient_id AND e.external_source = 'hope'
                          ORDER BY abs(extract(epoch FROM e.created_at - d2.diagnosed_at)), e.external_id LIMIT 1) e
      WHERE d2.external_source = 'hope' AND d2.visit_matched_by = 'date') n
WHERE n.dx = d.id AND d.encounter_id <> n.id;

-- The copy of Hope's staff table carried their old passwords, some readable. Nothing uses them.
UPDATE royan_hope_reference_archive
SET payload = payload - ARRAY['password', 'previous_password', 'secret_security_question', 'secret_security_answer']
WHERE source_table IN ('users', 'master_users')
  AND payload ?| ARRAY['password', 'previous_password', 'secret_security_question', 'secret_security_answer'];
