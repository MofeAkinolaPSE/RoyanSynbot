-- Items 2.2 and 2.3 (training, 2 Dec 2026; recording 159): what the patient came for, and what that visit costs.
--
-- encounter_type stays the care setting (outpatient / inpatient / emergency ...). Billing and pay-first read any
-- non-outpatient type as "admitted", so the visit's purpose is kept in its own column. The front desk picks the
-- purpose; the purpose decides the bill at the desk:
--   consultation / specialist : registration (new patients) + the consultation fee
--   antenatal                 : registration (new) + the ANC booking fee once per pregnancy, then follow-ups
--   immunisation              : registration (new) + each vaccine given - no consultation
--   procedure                 : registration (new) + the procedure (e.g. newborn circumcision) - no consultation
--   dressing                  : the dressing only
--   investigation             : nothing at the desk - each lab test / scan is billed when it is ordered
-- The rules are rows, so finance can change them without a code change.

CREATE TABLE IF NOT EXISTS royan_visit_purposes (
    code                 text PRIMARY KEY,
    label                text NOT NULL,
    description          text,
    sort                 int NOT NULL DEFAULT 100,
    charge_registration  boolean NOT NULL DEFAULT true,     -- new patients pay registration
    charge_consultation  boolean NOT NULL DEFAULT false,    -- a doctor's consultation fee
    needs_specialty      boolean NOT NULL DEFAULT false,    -- the desk must pick the specialist clinic
    -- the services the desk can pick for this visit: by catalogue category and/or name pattern
    service_category     text,
    service_name_like    text[],
    -- a booking fee charged once in a window (ANC: once per pregnancy), then the follow-up item
    initial_service_id   bigint REFERENCES royan_service_catalog(id),
    follow_up_service_id bigint REFERENCES royan_service_catalog(id),
    follow_up_days       int,
    default_department   text NOT NULL DEFAULT 'OPD',
    is_active            boolean NOT NULL DEFAULT true,
    updated_at           timestamptz NOT NULL DEFAULT now()
);

INSERT INTO royan_visit_purposes (code, label, description, sort, charge_registration, charge_consultation, needs_specialty,
                                  service_category, service_name_like, default_department)
VALUES
  ('consultation',  'Doctor consultation', 'See a doctor (general practice)', 10, true, true, false, NULL, NULL, 'OPD'),
  ('specialist',    'Specialist clinic', 'See a specialist - the specialty''s own fee', 20, true, true, true, NULL, NULL, 'OPD'),
  ('antenatal',     'Antenatal (ANC)', 'Booking fee once per pregnancy, then follow-up visits', 30, true, false, false,
                    NULL, NULL, 'Maternity'),
  ('immunisation',  'Immunisation', 'Vaccines only - each vaccine is billed, no consultation', 40, true, false, false,
                    NULL, ARRAY['%VACCINE%', '%IMMUNOGLOBULIN%', 'IMMUNIZATION VISIT'], 'OPD'),
  ('procedure',     'Procedure', 'A booked procedure such as newborn circumcision - no consultation', 50, true, false, false,
                    'procedure', NULL, 'Surgery'),
  ('dressing',      'Wound dressing', 'Dressing only - no registration or consultation', 60, false, false, false,
                    NULL, ARRAY['%DRESSING%'], 'OPD'),
  ('investigation', 'Lab / scan only', 'Tests or scans only - billed when ordered, no registration or consultation', 70,
                    false, false, false, NULL, NULL, 'Laboratory & Diagnostics')
ON CONFLICT (code) DO NOTHING;

UPDATE royan_visit_purposes SET
    initial_service_id   = (SELECT id FROM royan_service_catalog WHERE name = 'ANTENATAL CONSULTATION -PER PREGNANCY ( INITIAL VISIT)' ORDER BY id LIMIT 1),
    follow_up_service_id = (SELECT id FROM royan_service_catalog WHERE name = 'ANTENATAL FOLLOW UP VISIT' ORDER BY id LIMIT 1),
    follow_up_days       = 280
WHERE code = 'antenatal' AND initial_service_id IS NULL;

ALTER TABLE royan_encounters
    ADD COLUMN IF NOT EXISTS visit_purpose text NOT NULL DEFAULT 'consultation' REFERENCES royan_visit_purposes(code);

-- The services the desk picked for a service visit (vaccines, dressing, procedure), so the nurse sees what was paid for.
ALTER TABLE royan_encounters ADD COLUMN IF NOT EXISTS visit_services bigint[];


-- Item 2.3 / 2.4: every specialty needs its fee. Only General Practice and Emergency were linked to a catalogue
-- item, so a specialist consultation was quoted at N0. Link each specialty to its first-visit / follow-up / result
-- review items (by name, the catalogue's own wording), never overwriting a link finance has already set.
INSERT INTO royan_consultation_tariffs (specialty, department_code) VALUES
  ('Internal Medicine (Physician)', NULL), ('Oncology', NULL), ('Neonatology', NULL), ('Nephrology', NULL),
  ('Rheumatology', NULL), ('Paediatric Surgery', NULL)
ON CONFLICT (specialty) DO NOTHING;

WITH m(specialty, initial_name, follow_name, review_name) AS (VALUES
  ('General Practice',              'General Consultation',                       'GENERAL CONSULTATION FOLLOW UP',         'GENERAL CONSULTATION RESULT REVIEW'),
  ('Cardiology',                    'CARDIOLOGIST INTIAL CONSULTATION',           'CARDIOLOGIST FOLLOW UP VISIT',           NULL),
  ('Ear, Nose & Throat',            'ENT CONSULTATION',                           NULL,                                     'ENT RESULT REVIEW'),
  ('Gynaecology',                   'GYNAECOLOGIST CONSULTATION (Initial)',       'GYNAECOLOGIST FOLLOW UP CONSULTATION',   'GYNAECOLOGIST RESULT REVIEW'),
  ('Antenatal',                     'ANTENATAL CONSULTATION -PER PREGNANCY ( INITIAL VISIT)', 'ANTENATAL FOLLOW UP VISIT',  NULL),
  ('Paediatrics',                   'PAEDIATRICIAN CONSULTATION',                 'PAEDIATRICIAN FOLLOW UP VISIT',          'PAEDIATRICIAN RESULT REVIEW'),
  ('Physiotherapy',                 'PHYSIOTHERAPY CONSULTATION',                 'PHYSIOTHERAPY VISIT',                    NULL),
  ('Surgery',                       'SURGEON CONSULTATION (INITIAL VISIT)',       'SURGEON FOLLOW UP VISIT',                NULL),
  ('Orthopaedics',                  'ORTHOPEDICS CONSULTATION FIRST VISIT',       'ORTHOPEDICS CONSULTATION FOLLOW UP',     'ORTHOPEDICS RESULT REVIEW'),
  ('Neurology',                     'NEUROLOGY CONSULTATION (INITIAL VISIT)',     'NEUROLOGY CONSULTATION FOLLOW UP',       NULL),
  ('Psychiatry',                    'PSYCHIATRIST CONSULTATION FIRST VISIT',      'PSYCHIATRIST CONSULTATION FOLLOW UP',    NULL),
  ('Urology',                       'UROLOGIST CONSULTATION FIRST VISIT',         'UROLOGIST CONSULTATION FOLLOW UP',       'UROLOGIST RESULT REVIEW'),
  ('Cardiothoracic Surgery',        'CARDIOTHORACIC CONSULTATION FIRST VISIT',    'CARDIOTHORACIC SURGEON FOLLOW UP',       NULL),
  ('Endocrinology',                 'ENDOCRINOLOGY INITIAL CONSULTATION',         'ENDOCRINOLOGY FOLLOW UP CONSULTATION',   NULL),
  ('Gastroenterology',              'GASTROENTEROLOGY CONSULTATION FIRST VISIT',  'GASTROENTEROLOGY CONSULTATION FOLLOW UP', NULL),
  ('Haematology',                   'HEAMATOLOGY CONSULTATION (INITIAL VISIT)',   'HEAMATOLOGY FOLLOW UP',                  NULL),
  ('Family Planning',               'FAMILY PLANNING FIRST VISIT',                'FAMILY PLANNING FOLLOW UP CONSULTATION', NULL),
  ('Ophthalmology',                 'Opthamologist',                              NULL,                                     NULL),
  ('Internal Medicine (Physician)', 'PHYSICIAN CONSULTATION FIRST VISIT',         'PHYSICIAN CONSULTATION FOLLOW UP',       'PHYSICIAN RESULT REVIEW'),
  ('Oncology',                      'ONCOLOGY CONSULTATION (INITIAL VISIT)',      'ONCOLOGY FOLLOW UP VISIT',               NULL),
  ('Neonatology',                   'NEONATOLOGIST',                              'NEONATOLOGIST FOLLOW-UP',                NULL),
  ('Nephrology',                    'NEPHROLOGIST CONSULTATION',                  NULL,                                     NULL),
  ('Rheumatology',                  'RHEUMATOLOGY (INITIAL VISIT)',               NULL,                                     NULL),
  ('Paediatric Surgery',            'PAEDIATRIC SURGEON',                         NULL,                                     NULL)
), ids AS (
  SELECT m.specialty,
         (SELECT id FROM royan_service_catalog s WHERE s.name = m.initial_name ORDER BY id LIMIT 1) AS i,
         (SELECT id FROM royan_service_catalog s WHERE s.name = m.follow_name  ORDER BY id LIMIT 1) AS f,
         (SELECT id FROM royan_service_catalog s WHERE s.name = m.review_name  ORDER BY id LIMIT 1) AS r
  FROM m
)
UPDATE royan_consultation_tariffs t SET
    initial_service_id   = COALESCE(t.initial_service_id, ids.i),
    follow_up_service_id = COALESCE(t.follow_up_service_id, ids.f),
    review_service_id    = COALESCE(t.review_service_id, ids.r),
    updated_by           = COALESCE(t.updated_by, 'migration 261'),
    updated_at           = now()
FROM ids
WHERE t.specialty = ids.specialty
  AND (t.initial_service_id IS NULL OR t.follow_up_service_id IS NULL OR t.review_service_id IS NULL);

-- New patients pay registration (rec 159: "new patient - registration plus consultation"). Not set until now,
-- so no new patient was ever charged it. Set only when finance has not chosen one.
INSERT INTO royan_billing_settings (key, value)
SELECT 'registration_service_id', id::text FROM royan_service_catalog
WHERE name = 'New Patient Registration Charges' ORDER BY id LIMIT 1
ON CONFLICT (key) DO NOTHING;
