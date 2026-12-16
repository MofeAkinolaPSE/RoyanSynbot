-- Client, 16 Dec 2026. Safe to run again, and safe on a database in use: only adds, links what was never linked, and
-- never changes a price, a link finance has set, or an HMO policy that already says who pays.

-- 1. Speed. The patient's HMO policy is read on nearly every page and had no index on the patient: each read went
--    through all 25,000 policies. The rest are the other large tables read by a column without an index.
CREATE INDEX IF NOT EXISTS ix_patient_insurance_patient   ON royan_patient_insurance (patient_id, status, is_primary);
CREATE INDEX IF NOT EXISTS ix_lab_results_patient         ON royan_lab_results (patient_id);
CREATE INDEX IF NOT EXISTS ix_appointments_encounter      ON royan_appointments (encounter_id) WHERE encounter_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS ix_payments_patient            ON royan_payments (patient_id);
CREATE INDEX IF NOT EXISTS ix_voucher_entries_patient     ON royan_voucher_entries (patient_id);
CREATE INDEX IF NOT EXISTS ix_card_transactions_patient   ON royan_patient_card_transactions (patient_id);
CREATE INDEX IF NOT EXISTS ix_immunisation_encounter      ON royan_immunisation (encounter_id);
CREATE INDEX IF NOT EXISTS ix_patients_date_of_birth      ON royan_patients (date_of_birth);

-- 2. Consultations. The Physician consultation (first visit 30,000, follow-up 25,000) was on the list as "Internal
--    Medicine (Physician)", so nobody found it under P. Plastic Surgery and Neurosurgery were never linked to their
--    prices because the price list files them as procedures: they showed 0.
UPDATE royan_consultation_tariffs SET specialty = 'Physician (Internal Medicine)', updated_at = now()
 WHERE specialty = 'Internal Medicine (Physician)'
   AND NOT EXISTS (SELECT 1 FROM royan_consultation_tariffs WHERE specialty = 'Physician (Internal Medicine)');
INSERT INTO royan_consultation_tariffs (specialty, updated_by)
SELECT 'Physician (Internal Medicine)', 'migration 328'
 WHERE NOT EXISTS (SELECT 1 FROM royan_consultation_tariffs WHERE specialty ILIKE '%physician%');

INSERT INTO royan_service_catalog (service_code, name, category, base_price, is_active)
SELECT v.code, v.name, 'consultation', v.price, true
  FROM (VALUES ('CONS-PHYSICIAN-INIT', 'PHYSICIAN CONSULTATION FIRST VISIT', 30000),
               ('CONS-PHYSICIAN-FUP',  'PHYSICIAN CONSULTATION FOLLOW UP',   25000)) AS v(code, name, price)
 WHERE NOT EXISTS (SELECT 1 FROM royan_service_catalog s WHERE upper(s.name) = v.name)
ON CONFLICT (service_code) DO NOTHING;

WITH m(specialty, initial_name, follow_name, review_name) AS (VALUES
  ('Physician (Internal Medicine)', 'PHYSICIAN CONSULTATION FIRST VISIT',   'PHYSICIAN CONSULTATION FOLLOW UP',       'PHYSICIAN RESULT REVIEW'),
  ('Plastic Surgery',               'PLASTIC SURGERY INITIAL CONSULTATION', 'PLASTIC SURGERY FOLLOW UP CONSULTATION', NULL),
  ('Neurosurgery',                  'NEUROSURGERY FIRST VISIT',             'NEUROSURGERY RESULT REVIEW',             'NEUROSURGERY RESULT REVIEW'),
  ('Emergency',                     'GENERAL CONSULTATION',                 'GENERAL CONSULTATION FOLLOW UP',         'GENERAL CONSULTATION RESULT REVIEW')
)
UPDATE royan_consultation_tariffs t SET
    initial_service_id   = COALESCE(t.initial_service_id,   (SELECT min(id) FROM royan_service_catalog s WHERE upper(s.name) = m.initial_name)),
    follow_up_service_id = COALESCE(t.follow_up_service_id, (SELECT min(id) FROM royan_service_catalog s WHERE upper(s.name) = m.follow_name)),
    review_service_id    = COALESCE(t.review_service_id,    (SELECT min(id) FROM royan_service_catalog s WHERE upper(s.name) = m.review_name)),
    updated_by = COALESCE(t.updated_by, 'migration 328'), updated_at = now()
  FROM m
 WHERE t.specialty = m.specialty AND (t.initial_service_id IS NULL OR t.follow_up_service_id IS NULL OR t.review_service_id IS NULL);

-- 3. Who is offered as a doctor (front desk, rota, booking, emergencies). "Doctor" on the staff record alone let
--    managers and administrators in. listed_as_doctor is an administrator's own decision and wins over the rule.
ALTER TABLE royan_staff ADD COLUMN IF NOT EXISTS listed_as_doctor boolean;

CREATE OR REPLACE FUNCTION royan_sees_patients(sid uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT COALESCE((
    SELECT s.quarantined_at IS NULL AND COALESCE(s.is_active, true) AND COALESCE(s.listed_as_doctor,
             s.role = 'doctor'
             -- their sign-in, when they have one, is a doctor's
             AND (u.id IS NULL OR 'doctor' = ANY(u.roles))
             -- and what their record says they do is not another job
             AND COALESCE(s.specialty, '')   !~* '(manager|administ|operations|\mhmo\M|front ?desk|reception|cashier|account|financ|store|procure|records|\mhr\M|\mit\M|nurs|matron|pharmac|laborator|scientist|radiograph)'
             AND (COALESCE(s.designation, '') ~* '(doctor|physician|surgeon|consultant|registrar|medical (officer|director|superintendent)|house officer|ologist|paediatric|pediatric|psychiatr)'
                  OR concat_ws(' ', s.designation, s.department)
                       !~* '(manager|administ|operations|\mhmo\M|front ?desk|reception|cashier|account|financ|store|procure|records|human res|\mhr\M|\mit\M|nurs|matron|pharmac|laborator|scientist|radiograph)'))
      FROM royan_staff s LEFT JOIN royan_users u ON u.id = s.user_id
     WHERE s.id = sid), false)
$$;

-- 4. HMO patients shown as private. A function, so it can be run again after a load of Hope's records:
--      SELECT * FROM royan_repair_hmo_cover();
--    a) an active policy with none marked as the one in use: mark it (the one Hope last billed, else the newest);
--    b) no policy at all, yet Hope's latest bill in the past year went to an HMO: add that HMO.
--    A policy that is there is never changed to another HMO, and an ended one is never revived.
CREATE OR REPLACE FUNCTION royan_repair_hmo_cover() RETURNS TABLE (what text, patients bigint) LANGUAGE plpgsql AS $$
DECLARE marked bigint; added bigint;
BEGIN
  CREATE TEMP TABLE _latest_payer ON COMMIT DROP AS
  SELECT DISTINCT ON (c.patient_id) c.patient_id, c.charge_date, y.hmo_id, y.payer_type
    FROM fin_hope_charges c JOIN fin_hope_payers y ON y.tariff_id = c.payer_tariff_id
   WHERE c.patient_id IS NOT NULL
   ORDER BY c.patient_id, c.charge_date DESC, (y.payer_type = 'HMO') DESC, c.id DESC;

  WITH pick AS (
    SELECT DISTINCT ON (i.patient_id) i.id
      FROM royan_patient_insurance i LEFT JOIN _latest_payer l ON l.patient_id = i.patient_id
     WHERE i.status = 'active'
       AND NOT EXISTS (SELECT 1 FROM royan_patient_insurance x WHERE x.patient_id = i.patient_id AND x.status = 'active' AND x.is_primary)
     ORDER BY i.patient_id, (i.hmo_id IS NOT DISTINCT FROM l.hmo_id) DESC, i.id DESC)
  UPDATE royan_patient_insurance i SET is_primary = true, updated_at = now() FROM pick WHERE i.id = pick.id;
  GET DIAGNOSTICS marked = ROW_COUNT;

  INSERT INTO royan_patient_insurance (patient_id, hmo_id, membership_id, status, is_primary, source, notes)
  SELECT l.patient_id, l.hmo_id, COALESCE(NULLIF(trim(p.hmo_id::text), ''), 'Not recorded'), 'active', true, 'hope-billing',
         'Added from Hope''s bills: the latest, on ' || to_char(l.charge_date, 'DD Mon YYYY') || ', went to this HMO. Check the card.'
    FROM _latest_payer l JOIN royan_patients p ON p.id = l.patient_id
   WHERE l.payer_type = 'HMO' AND l.hmo_id IS NOT NULL
     AND l.charge_date >= (SELECT max(charge_date) FROM fin_hope_charges) - 365
     AND NOT EXISTS (SELECT 1 FROM royan_patient_insurance x WHERE x.patient_id = l.patient_id);
  GET DIAGNOSTICS added = ROW_COUNT;
  DROP TABLE _latest_payer;
  RETURN QUERY VALUES ('policy marked as the one in use', marked), ('HMO added from the latest Hope bill', added);
END $$;
SELECT * FROM royan_repair_hmo_cover();

-- 5. Sign out after inactivity: minutes without touching Roy before a person is signed out (0 = never). Changed on
--    User Access by an administrator.
INSERT INTO royan_billing_settings (key, value) VALUES ('idle_sign_out_minutes', '20') ON CONFLICT (key) DO NOTHING;

ANALYZE;
