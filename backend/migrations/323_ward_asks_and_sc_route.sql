-- The ward's faults (client, 14 Dec 2026).
-- 1. Injections under the skin (insulin, Clexane): the form offered "SC" but the database refused it.
ALTER TABLE royan_prescriptions DROP CONSTRAINT IF EXISTS royan_prescriptions_route_check;
ALTER TABLE royan_prescriptions ADD CONSTRAINT royan_prescriptions_route_check
    CHECK (route = ANY (ARRAY['oral','iv','im','sc','topical','inhaled','sublingual','rectal','other']));
ALTER TABLE royan_medication_admin DROP CONSTRAINT IF EXISTS royan_medication_admin_route_check;
ALTER TABLE royan_medication_admin ADD CONSTRAINT royan_medication_admin_route_check
    CHECK (route = ANY (ARRAY['oral','iv','im','sc','topical','inhaled','sublingual','rectal','other']));

-- 2. A drug the ward asks for a patient goes to that patient's prescriptions (not the consumables queue): who asked.
ALTER TABLE royan_prescriptions ADD COLUMN IF NOT EXISTS asked_by_name text;

-- 3. "Request Admission" could be pressed for a patient already in a bed: close those requests.
UPDATE royan_admission_requests r
   SET status = 'cancelled', decided_at = now(), decision_note = 'Already admitted when this was asked', updated_at = now()
 WHERE r.status = 'pending'
   AND EXISTS (SELECT 1 FROM royan_beds b WHERE b.current_encounter_id = r.encounter_id);

-- 4. Requisitions show who asked by name, not by e-mail address.
UPDATE royan_requisitions r SET requested_by_name = s.full_name
  FROM royan_staff s
 WHERE r.requested_by_name LIKE '%@%' AND NULLIF(btrim(s.full_name), '') IS NOT NULL
   AND (s.user_id::text = r.requested_by OR lower(s.email) = lower(r.requested_by_name));
