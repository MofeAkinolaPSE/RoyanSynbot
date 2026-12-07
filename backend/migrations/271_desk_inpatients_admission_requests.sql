-- Front desk admission (5 Dec, user): a patient registered as Inpatient at the front desk now raises an admission
-- request, so they wait on "patients waiting admission" (nurse dashboard, top of the IPD queue) instead of falling
-- onto the OPD queue. This raises the request for any such patient registered before the fix and still waiting.
INSERT INTO royan_admission_requests (encounter_id, patient_id, requested_by, urgency, reason)
SELECT e.id, e.patient_id, COALESCE(e.registered_by, 'front desk'), 'routine',
       'Admitted at the front desk' || COALESCE(': ' || NULLIF(e.chief_complaint, ''), '')
FROM royan_encounters e
WHERE e.external_source IS NULL AND e.encounter_type = 'inpatient'
  AND e.status NOT IN ('discharged', 'cancelled')
  AND NOT EXISTS (SELECT 1 FROM royan_beds b WHERE b.current_encounter_id = e.id OR b.current_patient_id = e.patient_id)
  AND NOT EXISTS (SELECT 1 FROM royan_admission_requests r WHERE r.encounter_id = e.id AND r.status = 'pending');
