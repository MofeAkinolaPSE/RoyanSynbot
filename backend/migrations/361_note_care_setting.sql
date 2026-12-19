-- Inpatient and outpatient notes, told apart (management, 19 Dec 2026).
--
-- A surgeon looked for the notes of an operation and found the ward's notes among the clinic's with nothing to tell them
-- apart. Every note now says where the patient was when it was written. A note written in Roy takes it from the visit
-- (admitted or not); a note from Hope from the ward stays Hope kept, and from what it is: Hope's progress notes and its
-- nurses' shift notes were only ever written on the ward.
CREATE OR REPLACE FUNCTION royan_note_setting(p_encounter bigint, p_patient bigint, p_type text, p_at timestamptz, p_source text, p_external text)
RETURNS text LANGUAGE sql STABLE AS $$
  SELECT CASE
    WHEN p_source = 'hope' AND (p_type = 'progress' OR p_external LIKE 'shift\_note:%' OR p_external LIKE 'nurse\_note:%') THEN 'inpatient'
    -- the note that admits is written shortly before the bed, the discharge note shortly after it. Some stays were never
    -- closed in Hope: those count for 60 days at most
    WHEN p_source = 'hope' THEN CASE WHEN EXISTS (
        SELECT 1 FROM royan_ward_stay_history w WHERE w.patient_id = p_patient
           AND p_at >= w.admitted_at - interval '3 hours'
           AND p_at <= LEAST(COALESCE(w.discharged_at, w.admitted_at + interval '60 days'), w.admitted_at + interval '60 days') + interval '6 hours')
      THEN 'inpatient' ELSE 'outpatient' END
    WHEN EXISTS (SELECT 1 FROM royan_encounters e WHERE e.id = p_encounter AND (e.encounter_type = 'inpatient' OR e.bed_id IS NOT NULL)) THEN 'inpatient'
    ELSE 'outpatient' END
$$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'royan_encounter_notes' AND column_name = 'care_setting') THEN
    ALTER TABLE royan_encounter_notes ADD COLUMN care_setting text DEFAULT 'outpatient'
      CONSTRAINT royan_encounter_notes_care_setting_check CHECK (care_setting IN ('inpatient', 'outpatient'));
    ALTER TABLE royan_encounter_notes ALTER COLUMN care_setting DROP DEFAULT;   -- the trigger below decides for new ones
    -- the notes there already; when they were last changed stays as it was
    ALTER TABLE royan_encounter_notes DISABLE TRIGGER USER;
    -- (written as joins: calling the function for each of 310,000 notes took a minute)
    UPDATE royan_encounter_notes n SET care_setting = 'inpatient'
     WHERE n.external_source = 'hope' AND (n.note_type = 'progress' OR n.external_id LIKE 'shift\_note:%' OR n.external_id LIKE 'nurse\_note:%');
    UPDATE royan_encounter_notes n SET care_setting = 'inpatient'
      FROM (SELECT DISTINCT x.id FROM royan_ward_stay_history w JOIN royan_encounter_notes x ON x.patient_id = w.patient_id
             WHERE x.external_source = 'hope' AND x.care_setting = 'outpatient' AND x.created_at >= w.admitted_at - interval '3 hours'
               AND x.created_at <= LEAST(COALESCE(w.discharged_at, w.admitted_at + interval '60 days'), w.admitted_at + interval '60 days') + interval '6 hours') s
     WHERE s.id = n.id;
    UPDATE royan_encounter_notes n SET care_setting = 'inpatient'
      FROM royan_encounters e
     WHERE e.id = n.encounter_id AND (e.encounter_type = 'inpatient' OR e.bed_id IS NOT NULL) AND n.external_source IS DISTINCT FROM 'hope'
       -- seen in the clinic first and admitted on the same visit: what was written before the admission was asked for is the clinic's
       AND n.created_at >= COALESCE((SELECT min(a.requested_at) FROM royan_admission_requests a WHERE a.encounter_id = n.encounter_id), n.created_at);
    ALTER TABLE royan_encounter_notes ENABLE TRIGGER USER;
  END IF;
END $$;

CREATE OR REPLACE FUNCTION royan_note_setting_set() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.care_setting IS NULL THEN
    NEW.care_setting := royan_note_setting(NEW.encounter_id, NEW.patient_id, NEW.note_type, COALESCE(NEW.created_at, now()), NEW.external_source, NEW.external_id);
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_royan_enc_notes_setting ON royan_encounter_notes;
CREATE TRIGGER trg_royan_enc_notes_setting BEFORE INSERT ON royan_encounter_notes FOR EACH ROW EXECUTE FUNCTION royan_note_setting_set();
