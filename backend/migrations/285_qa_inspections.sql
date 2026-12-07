-- 8.2 Daily inspections: standard checklists, inspection rounds, inspections, findings, before-and-after photos.
--
-- The QA manager asked to "record daily ward, toilet and departmental inspections", to "use standard checklists
-- instead of writing everything from scratch" and to "attach before-and-after pictures" (q&S requirement.txt s2, s5).
--
--   royan_qa_checklists   the standard checklists (six are seeded below; QA can edit them or add more)
--   royan_qa_rounds       which checklist is done where, and how often - this is what makes an inspection "due"
--   royan_qa_inspections  one inspection: every item answered pass / fail / not applicable, scored on submit
--   royan_qa_findings     each failed item, followed until it is fixed and QA has checked the fix
--   royan_qa_photos       pictures: "before" taken during the inspection, "after" when the finding is fixed

CREATE TABLE IF NOT EXISTS royan_qa_checklists (
    id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    code         text UNIQUE,
    name         text        NOT NULL,
    area_type    text        NOT NULL DEFAULT 'department',
    description  text,
    items        jsonb       NOT NULL DEFAULT '[]'::jsonb,
    active       boolean     NOT NULL DEFAULT true,
    created_by   text,
    created_at   timestamptz NOT NULL DEFAULT now(),
    updated_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS royan_qa_rounds (
    id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    checklist_id  bigint      NOT NULL REFERENCES royan_qa_checklists(id),
    area          text        NOT NULL,
    department    text,
    frequency     text        NOT NULL DEFAULT 'daily' CHECK (frequency IN ('daily', 'weekly', 'monthly')),
    active        boolean     NOT NULL DEFAULT true,
    created_by    text,
    created_at    timestamptz NOT NULL DEFAULT now(),
    UNIQUE (checklist_id, area)
);

CREATE TABLE IF NOT EXISTS royan_qa_inspections (
    id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    ref             text UNIQUE,
    round_id        bigint      REFERENCES royan_qa_rounds(id) ON DELETE SET NULL,
    checklist_id    bigint      NOT NULL REFERENCES royan_qa_checklists(id),
    checklist_name  text        NOT NULL,
    area            text        NOT NULL,
    department      text,
    inspected_on    date        NOT NULL DEFAULT ((now() AT TIME ZONE 'Africa/Lagos')::date),
    status          text        NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'submitted')),
    results         jsonb       NOT NULL DEFAULT '[]'::jsonb,
    score           numeric(5,1),
    passed          integer,
    failed          integer,
    not_applicable  integer,
    critical_failed integer,
    notes           text,
    inspector_id    text,
    inspector_name  text,
    created_at      timestamptz NOT NULL DEFAULT now(),
    submitted_at    timestamptz,
    updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_qa_inspections_round ON royan_qa_inspections (round_id, inspected_on DESC);
CREATE INDEX IF NOT EXISTS idx_qa_inspections_day ON royan_qa_inspections (inspected_on DESC);

CREATE TABLE IF NOT EXISTS royan_qa_findings (
    id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    inspection_id  bigint      NOT NULL REFERENCES royan_qa_inspections(id) ON DELETE CASCADE,
    item_id        text        NOT NULL,
    section        text,
    item_text      text        NOT NULL,
    critical       boolean     NOT NULL DEFAULT false,
    comment        text,
    area           text,
    department     text,
    severity       text        NOT NULL DEFAULT 'medium' CHECK (severity IN ('low', 'medium', 'high')),
    status         text        NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'fixed', 'verified')),
    assigned_to    text,
    due_on         date,
    fix_note       text,
    fixed_at       timestamptz,
    fixed_by       text,
    verified_at    timestamptz,
    verified_by    text,
    created_at     timestamptz NOT NULL DEFAULT now(),
    updated_at     timestamptz NOT NULL DEFAULT now(),
    UNIQUE (inspection_id, item_id)
);
CREATE INDEX IF NOT EXISTS idx_qa_findings_status ON royan_qa_findings (status, due_on);

CREATE TABLE IF NOT EXISTS royan_qa_photos (
    id                bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    inspection_id     bigint      NOT NULL REFERENCES royan_qa_inspections(id) ON DELETE CASCADE,
    finding_id        bigint      REFERENCES royan_qa_findings(id) ON DELETE CASCADE,
    item_id           text,
    stage             text        NOT NULL DEFAULT 'before' CHECK (stage IN ('before', 'after', 'general')),
    content_type      text        NOT NULL,
    size_bytes        integer     NOT NULL,
    content           bytea       NOT NULL,
    uploaded_by       text,
    uploaded_by_name  text,
    created_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_qa_photos_inspection ON royan_qa_photos (inspection_id, item_id);
CREATE INDEX IF NOT EXISTS idx_qa_photos_finding ON royan_qa_photos (finding_id);

-- The standard checklists. "critical" items are safety items: failing one makes the finding high priority, due next day.
INSERT INTO royan_qa_checklists (code, name, area_type, description, items) VALUES
('ward_daily', 'Ward daily inspection', 'ward',
 'Cleanliness, infection prevention, patient safety, equipment and records on an inpatient ward.',
 '[
  {"id":"w01","section":"Cleanliness and environment","text":"Floors clean, dry and free of clutter","critical":false},
  {"id":"w02","section":"Cleanliness and environment","text":"Beds, lockers and bedside tables clean","critical":false},
  {"id":"w03","section":"Cleanliness and environment","text":"Linen clean, beds made, no stained or torn linen in use","critical":false},
  {"id":"w04","section":"Cleanliness and environment","text":"Lighting, fans and air conditioning working","critical":false},
  {"id":"w05","section":"Cleanliness and environment","text":"No pests (insects, rodents) seen","critical":false},
  {"id":"w06","section":"Infection prevention","text":"Hand-wash sink has running water, soap and paper towels","critical":true},
  {"id":"w07","section":"Infection prevention","text":"Hand sanitiser available at the entrance and at each bed area","critical":false},
  {"id":"w08","section":"Infection prevention","text":"Waste segregated in colour-coded bins, bins lined and not overfilled","critical":false},
  {"id":"w09","section":"Infection prevention","text":"Sharps containers available, below the fill line and closed when full","critical":true},
  {"id":"w10","section":"Infection prevention","text":"Isolation signage and PPE in place where a patient is isolated","critical":false},
  {"id":"w11","section":"Patient safety","text":"Patients wear identification bands","critical":true},
  {"id":"w12","section":"Patient safety","text":"Bed rails and call bells working; call bells within patients'' reach","critical":false},
  {"id":"w13","section":"Patient safety","text":"Fall-risk patients identified and precautions in place","critical":false},
  {"id":"w14","section":"Patient safety","text":"Corridors and fire exits clear; fire extinguisher in date","critical":true},
  {"id":"w15","section":"Equipment and supplies","text":"Emergency trolley checked today and sealed","critical":true},
  {"id":"w16","section":"Equipment and supplies","text":"Oxygen and suction working and ready","critical":true},
  {"id":"w17","section":"Equipment and supplies","text":"Drug fridge temperature recorded today and within 2-8 °C","critical":false},
  {"id":"w18","section":"Equipment and supplies","text":"Drugs stored securely; no expired drugs on the ward","critical":true},
  {"id":"w19","section":"Records and staff","text":"Nursing notes and observation charts up to date","critical":false},
  {"id":"w20","section":"Records and staff","text":"Staff in correct uniform and wearing ID cards","critical":false},
  {"id":"w21","section":"Records and staff","text":"Patient information kept confidential (no records left open)","critical":false}
 ]'::jsonb),
('toilet', 'Toilet and washroom inspection', 'toilet',
 'Patient, visitor and staff toilets and washrooms.',
 '[
  {"id":"t01","section":"Cleanliness","text":"Toilet bowls, urinals and seats clean","critical":false},
  {"id":"t02","section":"Cleanliness","text":"Floor clean and dry","critical":false},
  {"id":"t03","section":"Cleanliness","text":"Walls, doors and mirrors clean","critical":false},
  {"id":"t04","section":"Cleanliness","text":"No bad odour","critical":false},
  {"id":"t05","section":"Cleanliness","text":"Cleaning log on the door signed for today","critical":false},
  {"id":"t06","section":"Supplies","text":"Running water at the sinks","critical":true},
  {"id":"t07","section":"Supplies","text":"Soap available","critical":true},
  {"id":"t08","section":"Supplies","text":"Toilet paper available","critical":false},
  {"id":"t09","section":"Supplies","text":"Paper towels or hand dryer working","critical":false},
  {"id":"t10","section":"Supplies","text":"Waste bin lined and not overflowing","critical":false},
  {"id":"t11","section":"Fittings and safety","text":"Flush working","critical":false},
  {"id":"t12","section":"Fittings and safety","text":"No leaking taps, pipes or cisterns","critical":false},
  {"id":"t13","section":"Fittings and safety","text":"Door locks working","critical":false},
  {"id":"t14","section":"Fittings and safety","text":"Lighting working","critical":false},
  {"id":"t15","section":"Fittings and safety","text":"Grab rails secure (accessible toilets)","critical":false}
 ]'::jsonb),
('department_daily', 'Department daily inspection', 'department',
 'Outpatients, reception, laboratory, pharmacy, radiology and other departments.',
 '[
  {"id":"d01","section":"Environment","text":"Waiting area clean and seats in good repair","critical":false},
  {"id":"d02","section":"Environment","text":"Work areas and counters clean and tidy","critical":false},
  {"id":"d03","section":"Environment","text":"Lighting, fans and air conditioning working","critical":false},
  {"id":"d04","section":"Environment","text":"Signage clear (department name, queue, prices where required)","critical":false},
  {"id":"d05","section":"Infection prevention","text":"Hand-washing or sanitiser available to staff and patients","critical":true},
  {"id":"d06","section":"Infection prevention","text":"Waste segregated correctly; sharps containers safe","critical":true},
  {"id":"d07","section":"Safety","text":"Fire exits clear; fire extinguisher in date","critical":true},
  {"id":"d08","section":"Safety","text":"No trailing cables, wet floors or trip hazards","critical":false},
  {"id":"d09","section":"Equipment","text":"Equipment working; faulty equipment labelled and reported","critical":false},
  {"id":"d10","section":"Equipment","text":"Fridge temperatures recorded today (where the department has one)","critical":false},
  {"id":"d11","section":"Stock","text":"No expired drugs, reagents or consumables in use","critical":true},
  {"id":"d12","section":"Stock","text":"Stock stored off the floor, labelled and in order","critical":false},
  {"id":"d13","section":"Staff and service","text":"Staff in correct uniform and wearing ID cards","critical":false},
  {"id":"d14","section":"Staff and service","text":"Staff on duty as per the rota","critical":false},
  {"id":"d15","section":"Staff and service","text":"Patients attended to promptly; nobody waiting without being told why","critical":false},
  {"id":"d16","section":"Staff and service","text":"Patient records kept confidential","critical":false}
 ]'::jsonb),
('ipc_spot', 'Hand hygiene and infection prevention spot check', 'any',
 'A short observation of infection-control practice in any clinical area.',
 '[
  {"id":"i01","section":"Hand hygiene","text":"Staff clean their hands before touching a patient","critical":true},
  {"id":"i02","section":"Hand hygiene","text":"Staff clean their hands after touching a patient or their surroundings","critical":true},
  {"id":"i03","section":"Hand hygiene","text":"Staff bare below the elbows (no watches, bracelets, long sleeves)","critical":false},
  {"id":"i04","section":"Hand hygiene","text":"Hand-wash posters displayed at sinks","critical":false},
  {"id":"i05","section":"Protective equipment","text":"Gloves worn for contact with blood and body fluids, changed between patients","critical":true},
  {"id":"i06","section":"Protective equipment","text":"Masks, aprons and gowns available and used where needed","critical":false},
  {"id":"i07","section":"Sharps and waste","text":"Needles not recapped; sharps disposed of at the point of use","critical":true},
  {"id":"i08","section":"Sharps and waste","text":"Clinical waste in the right bin","critical":false},
  {"id":"i09","section":"Cleaning","text":"Equipment cleaned between patients (BP cuffs, thermometers, couches)","critical":false},
  {"id":"i10","section":"Cleaning","text":"Spills cleaned promptly with the right disinfectant","critical":false},
  {"id":"i11","section":"Cleaning","text":"Sterile items in date and packs intact","critical":true}
 ]'::jsonb),
('theatre_daily', 'Theatre daily inspection', 'theatre',
 'Operating theatre and recovery, before the first case.',
 '[
  {"id":"o01","section":"Environment","text":"Theatre cleaned and damp-dusted before the first case","critical":true},
  {"id":"o02","section":"Environment","text":"Temperature and humidity recorded and within range","critical":false},
  {"id":"o03","section":"Environment","text":"Doors kept closed; traffic restricted","critical":false},
  {"id":"o04","section":"Equipment","text":"Anaesthetic machine checked and the check recorded","critical":true},
  {"id":"o05","section":"Equipment","text":"Suction, diathermy and operating lights working","critical":true},
  {"id":"o06","section":"Equipment","text":"Emergency drugs and the difficult-airway kit available and in date","critical":true},
  {"id":"o07","section":"Equipment","text":"Oxygen supply and a spare cylinder available","critical":true},
  {"id":"o08","section":"Sterile supplies","text":"Autoclave run log complete and indicator results recorded","critical":true},
  {"id":"o09","section":"Sterile supplies","text":"Sterile packs in date, dry and intact","critical":true},
  {"id":"o10","section":"Safety and records","text":"Surgical safety checklist completed for yesterday''s cases","critical":false},
  {"id":"o11","section":"Safety and records","text":"Swab and instrument count sheets available","critical":false},
  {"id":"o12","section":"Safety and records","text":"Staff in theatre attire with caps and masks","critical":false},
  {"id":"o13","section":"Recovery","text":"Recovery area equipped (oxygen, suction, monitor) and clean","critical":true}
 ]'::jsonb),
('emergency_trolley', 'Emergency trolley check', 'any',
 'Daily check of an emergency (resuscitation) trolley.',
 '[
  {"id":"e01","section":"Trolley","text":"Trolley clean, sealed and the seal number recorded","critical":false},
  {"id":"e02","section":"Trolley","text":"Check list on the trolley signed for every day this week","critical":false},
  {"id":"e03","section":"Equipment","text":"Defibrillator charged, tested and pads in date","critical":true},
  {"id":"e04","section":"Equipment","text":"Bag-valve-mask (adult and child) and face masks present","critical":true},
  {"id":"e05","section":"Equipment","text":"Laryngoscope working with spare batteries and bulbs","critical":true},
  {"id":"e06","section":"Equipment","text":"Airways and endotracheal tubes in all sizes","critical":true},
  {"id":"e07","section":"Equipment","text":"Suction working","critical":true},
  {"id":"e08","section":"Equipment","text":"Oxygen cylinder full with a working regulator","critical":true},
  {"id":"e09","section":"Drugs","text":"Adrenaline, atropine, amiodarone and other emergency drugs present","critical":true},
  {"id":"e10","section":"Drugs","text":"No emergency drug expired or expiring this month","critical":true},
  {"id":"e11","section":"Drugs","text":"IV cannulas, giving sets and fluids present and in date","critical":false}
 ]'::jsonb)
ON CONFLICT (code) DO NOTHING;
