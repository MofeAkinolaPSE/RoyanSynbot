-- A visit the doctor wrote a note on, but never pressed Begin for, stayed at "Ready for doctor" (red) on the urology list
-- and the doctor's queue though the patient was seen (client, 29 Dec 2026). From now on the note begins the visit
-- (services/visit_doctor.begin_by_note); this puts today's open visits right once. Outpatients only, the last two days.
UPDATE royan_encounters e
   SET status = 'consulting', consultation_at = COALESCE(e.consultation_at, now()), updated_at = now()
 WHERE e.status IN ('patient_registered', 'triaged', 'nurse_assessment', 'called')
   AND e.bed_id IS NULL AND COALESCE(e.encounter_type, '') <> 'inpatient' AND e.external_source IS NULL
   AND e.created_at > now() - interval '2 days'
   AND (EXISTS (SELECT 1 FROM royan_note_drafts d WHERE d.encounter_id = e.id)
        OR EXISTS (SELECT 1 FROM royan_encounter_notes n WHERE n.encounter_id = e.id AND n.note_type = 'soap'));
