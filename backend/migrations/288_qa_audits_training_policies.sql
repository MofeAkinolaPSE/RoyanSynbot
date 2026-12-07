-- 8.5 Internal quality audits, training records, and the policies and SOPs library.
--
-- The QA manager asked for "Audit Reports - conduct and document internal quality audits", "Training Records - track
-- staff training and attendance" and "Policies and SOPs - access hospital policies and standard operating procedures"
-- (q&S requirement.txt s2, s4).
--
-- Audits extend royan_facility_audits, so the QA dashboard, calendar, monitoring and report library keep reading one
-- table. An audit is now conducted against criteria (copied from a template when it is planned, editable per audit):
-- each criterion is graded conforms / observation / minor or major non-conformity / not applicable, with the evidence.
-- The score is the share of applicable criteria that conform (observations conform). Each non-conformity can raise a
-- corrective action (qa_capa, source 'audit'). Audits scheduled on the Audits & Maintenance page still work as before.
--
-- Training: a catalogue of topics (how often each must be renewed, and which staff roles must have it), sessions with
-- attendance, and individual records (from a session, or training done elsewhere with its certificate). Each person's
-- status per required topic - current, due within 30 days, expired, never - is computed from the latest record.
--
-- Policies and SOPs: versioned documents (the file is kept in the database, like inspection photos), open to all
-- staff when active, with a review date (QA is told when it falls due) and an optional "I have read this" per version.

-- ---------------------------------------------------------------------------
-- Internal audits
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS royan_qa_audit_templates (
    id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    code         text UNIQUE,
    name         text        NOT NULL,
    audit_type   text        NOT NULL DEFAULT 'quality',
    description  text,
    criteria     jsonb       NOT NULL DEFAULT '[]',   -- [{id, section, text, reference}]
    active       boolean     NOT NULL DEFAULT true,
    created_by   text,
    created_at   timestamptz NOT NULL DEFAULT now(),
    updated_at   timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE royan_facility_audits
    ADD COLUMN IF NOT EXISTS ref              text UNIQUE,
    ADD COLUMN IF NOT EXISTS audit_type       text,
    ADD COLUMN IF NOT EXISTS template_id      bigint REFERENCES royan_qa_audit_templates(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS scope            text,
    ADD COLUMN IF NOT EXISTS auditor_user_id  uuid REFERENCES royan_users(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS auditor_name     text,
    ADD COLUMN IF NOT EXISTS criteria         jsonb,
    ADD COLUMN IF NOT EXISTS results          jsonb,     -- {criterion id: {grade, evidence}}
    ADD COLUMN IF NOT EXISTS conforming       integer,
    ADD COLUMN IF NOT EXISTS observations     integer,
    ADD COLUMN IF NOT EXISTS minor_nc         integer,
    ADD COLUMN IF NOT EXISTS major_nc         integer,
    ADD COLUMN IF NOT EXISTS not_applicable   integer,
    ADD COLUMN IF NOT EXISTS summary          text,
    ADD COLUMN IF NOT EXISTS completed_by     text,
    ADD COLUMN IF NOT EXISTS overdue_notified_at timestamptz;

INSERT INTO royan_qa_audit_templates (code, name, audit_type, description, criteria) VALUES
('medical_records', 'Medical records documentation audit', 'documentation',
 'A sample of case notes (for example 10 per ward or clinic) checked against the documentation standard.',
 '[{"id":"mr1","section":"Identification","text":"Patient name and hospital number on every page","reference":""},
   {"id":"mr2","section":"Identification","text":"Allergies recorded (or \"no known allergies\")","reference":""},
   {"id":"mr3","section":"Assessment","text":"Presenting complaint and history documented","reference":""},
   {"id":"mr4","section":"Assessment","text":"Examination findings and vital signs recorded","reference":""},
   {"id":"mr5","section":"Assessment","text":"Working diagnosis recorded","reference":""},
   {"id":"mr6","section":"Plan","text":"Management plan documented and followed up","reference":""},
   {"id":"mr7","section":"Plan","text":"Drug orders legible, dated, signed, with dose, route and frequency","reference":""},
   {"id":"mr8","section":"Entries","text":"Every entry dated, timed and signed with the writer''s name","reference":""},
   {"id":"mr9","section":"Entries","text":"Nursing notes each shift","reference":""},
   {"id":"mr10","section":"Consent","text":"Signed consent for procedures and surgery","reference":""},
   {"id":"mr11","section":"Discharge","text":"Discharge summary completed and given to the patient","reference":""},
   {"id":"mr12","section":"Entries","text":"No unexplained abbreviations, corrections struck through and signed","reference":""}]'),
('medication', 'Medication management audit', 'medication',
 'Storage, prescribing and administration of medicines on a ward or in the pharmacy.',
 '[{"id":"md1","section":"Storage","text":"Medicines stored locked, clean and organised","reference":""},
   {"id":"md2","section":"Storage","text":"Fridge temperature recorded daily and within 2-8°C","reference":""},
   {"id":"md3","section":"Storage","text":"No expired medicines in stock","reference":""},
   {"id":"md4","section":"Storage","text":"High-alert medicines segregated and labelled","reference":""},
   {"id":"md5","section":"Storage","text":"Look-alike, sound-alike medicines separated","reference":""},
   {"id":"md6","section":"Controlled drugs","text":"Controlled drugs register complete and balance correct","reference":""},
   {"id":"md7","section":"Prescribing","text":"Prescriptions complete, legible and signed","reference":""},
   {"id":"md8","section":"Administration","text":"Administration chart signed for every dose given or reason recorded","reference":""},
   {"id":"md9","section":"Administration","text":"Allergy checked before giving","reference":""},
   {"id":"md10","section":"Emergency","text":"Emergency drugs complete and in date","reference":""},
   {"id":"md11","section":"Errors","text":"Medication errors and near misses reported","reference":""}]'),
('patient_safety', 'Patient safety audit', 'patient_safety',
 'Patient identification, communication, falls, pressure care and safe surgery on a ward or unit.',
 '[{"id":"ps1","section":"Identification","text":"Patients wear an ID band with two identifiers","reference":""},
   {"id":"ps2","section":"Identification","text":"Two identifiers checked before medicines, samples and procedures","reference":""},
   {"id":"ps3","section":"Communication","text":"Structured handover between shifts","reference":""},
   {"id":"ps4","section":"Communication","text":"Critical results communicated and acted on, with time recorded","reference":""},
   {"id":"ps5","section":"Surgery","text":"Surgical safety checklist (sign in, time out, sign out) completed","reference":""},
   {"id":"ps6","section":"Falls","text":"Falls risk assessed on admission and precautions in place","reference":""},
   {"id":"ps7","section":"Pressure care","text":"Pressure ulcer risk assessed and turning chart kept","reference":""},
   {"id":"ps8","section":"Environment","text":"Call bell within reach, bed rails and brakes used","reference":""},
   {"id":"ps9","section":"Reporting","text":"Staff know how to report an incident","reference":""},
   {"id":"ps10","section":"Infection","text":"Hand hygiene before and after patient contact","reference":""}]'),
('ipc', 'Infection prevention and control audit', 'ipc',
 'Hand hygiene facilities, PPE, sharps, waste, cleaning and sterilisation.',
 '[{"id":"ic1","section":"Hand hygiene","text":"Sinks, soap, paper towels and hand rub available at points of care","reference":""},
   {"id":"ic2","section":"PPE","text":"Gloves, aprons, masks available and used correctly","reference":""},
   {"id":"ic3","section":"Sharps","text":"Sharps containers available, labelled, not over three-quarters full","reference":""},
   {"id":"ic4","section":"Waste","text":"Waste segregated in the right coloured bins","reference":""},
   {"id":"ic5","section":"Cleaning","text":"Cleaning schedule in place and signed","reference":""},
   {"id":"ic6","section":"Cleaning","text":"Environment and equipment visibly clean","reference":""},
   {"id":"ic7","section":"Linen","text":"Clean and used linen handled and stored separately","reference":""},
   {"id":"ic8","section":"Isolation","text":"Isolation signage and precautions where needed","reference":""},
   {"id":"ic9","section":"Sterilisation","text":"Autoclave cycles recorded and sterile items in date","reference":""},
   {"id":"ic10","section":"Staff","text":"Staff hepatitis B vaccination records kept","reference":""}]'),
('consent_rights', 'Consent and patient rights audit', 'patient_rights',
 'Informed consent, privacy, confidentiality and the complaints process.',
 '[{"id":"cr1","section":"Consent","text":"Written consent signed before the procedure","reference":""},
   {"id":"cr2","section":"Consent","text":"Risks, benefits and alternatives documented","reference":""},
   {"id":"cr3","section":"Consent","text":"Consent witnessed, and interpreter used where needed","reference":""},
   {"id":"cr4","section":"Rights","text":"Patient rights and responsibilities displayed","reference":""},
   {"id":"cr5","section":"Rights","text":"How to complain displayed and known to staff","reference":""},
   {"id":"cr6","section":"Privacy","text":"Privacy kept during examination (screens, chaperone)","reference":""},
   {"id":"cr7","section":"Confidentiality","text":"Records not left open or unattended; screens locked","reference":""},
   {"id":"cr8","section":"Information","text":"Patients told their diagnosis and plan in a language they understand","reference":""}]')
ON CONFLICT (code) DO NOTHING;

-- ---------------------------------------------------------------------------
-- Training
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS royan_qa_training_topics (
    id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name          text        NOT NULL UNIQUE,
    category      text        NOT NULL DEFAULT 'mandatory',
    renew_months  integer CHECK (renew_months IS NULL OR renew_months > 0),   -- NULL: once is enough
    required_for  text[]      NOT NULL DEFAULT '{}',   -- staff roles that must have it; 'all' for everyone; empty = optional
    description   text,
    active        boolean     NOT NULL DEFAULT true,
    created_at    timestamptz NOT NULL DEFAULT now(),
    updated_at    timestamptz NOT NULL DEFAULT now()
);

-- A starting catalogue. Nothing is required until QA ticks who must have each one.
INSERT INTO royan_qa_training_topics (name, category, renew_months, description) VALUES
('Hand hygiene', 'infection_control', 12, 'The five moments, technique, hand rub and hand washing'),
('Infection prevention and control', 'infection_control', 12, 'Standard precautions, PPE, sharps, waste, isolation'),
('Fire safety and evacuation', 'health_safety', 12, 'Fire extinguishers, alarms, evacuation routes and drills'),
('Basic life support (BLS)', 'clinical', 24, 'Adult and paediatric CPR and AED'),
('Patient safety and incident reporting', 'patient_safety', 12, 'Identification, handover, reporting incidents and near misses'),
('Medication safety', 'clinical', 12, 'Safe prescribing, high-alert medicines, administration checks'),
('Waste management', 'health_safety', 12, 'Segregation, colour coding, sharps disposal'),
('Data protection and confidentiality (NDPA)', 'compliance', 12, 'Handling patient information under the Nigeria Data Protection Act'),
('Customer care and communication', 'service', NULL, 'Courtesy, handling complaints, breaking bad news'),
('Manual handling', 'health_safety', 24, 'Moving and handling patients and loads safely'),
('Induction and orientation', 'induction', NULL, 'New staff orientation to the hospital, policies and systems')
ON CONFLICT (name) DO NOTHING;

CREATE TABLE IF NOT EXISTS royan_qa_training_sessions (
    id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    ref          text UNIQUE,
    topic_id     bigint      NOT NULL REFERENCES royan_qa_training_topics(id),
    title        text        NOT NULL,
    held_on      date        NOT NULL,
    start_time   time,
    hours        numeric(5,2) CHECK (hours IS NULL OR hours > 0),
    facilitator  text,
    venue        text,
    audience     text,
    notes        text,
    status       text        NOT NULL DEFAULT 'planned' CHECK (status IN ('planned', 'held', 'cancelled')),
    created_by   text,
    created_by_name text,
    created_at   timestamptz NOT NULL DEFAULT now(),
    updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_qa_training_sessions ON royan_qa_training_sessions (held_on DESC);

CREATE TABLE IF NOT EXISTS royan_qa_training_records (
    id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    session_id     bigint      REFERENCES royan_qa_training_sessions(id) ON DELETE CASCADE,
    topic_id       bigint      NOT NULL REFERENCES royan_qa_training_topics(id),
    staff_id       uuid        REFERENCES royan_staff(id) ON DELETE SET NULL,
    person_name    text        NOT NULL,
    department     text,
    status         text        NOT NULL DEFAULT 'attended' CHECK (status IN ('invited', 'attended', 'absent', 'excused')),
    completed_on   date,
    valid_until    date,
    score          numeric(5,2),
    passed         boolean,
    provider       text,        -- training done elsewhere
    certificate    bytea,
    certificate_name text,
    certificate_mime text,
    notes          text,
    recorded_by    text,
    recorded_by_name text,
    created_at     timestamptz NOT NULL DEFAULT now(),
    updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_qa_training_records_staff ON royan_qa_training_records (staff_id, topic_id, completed_on DESC);
CREATE INDEX IF NOT EXISTS idx_qa_training_records_session ON royan_qa_training_records (session_id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_qa_training_session_staff ON royan_qa_training_records (session_id, staff_id)
    WHERE session_id IS NOT NULL AND staff_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_qa_training_session_name ON royan_qa_training_records (session_id, lower(person_name))
    WHERE session_id IS NOT NULL AND staff_id IS NULL;

-- ---------------------------------------------------------------------------
-- Policies and SOPs
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS royan_qa_policies (
    id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    ref            text UNIQUE,
    title          text        NOT NULL,
    kind           text        NOT NULL DEFAULT 'policy' CHECK (kind IN ('policy', 'sop', 'guideline', 'protocol', 'form')),
    category       text,
    department     text,        -- NULL: hospital-wide
    owner_name     text,
    status         text        NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'retired')),
    version        text,
    effective_from date,
    review_months  integer     NOT NULL DEFAULT 24 CHECK (review_months > 0),
    review_due     date,
    summary        text,
    body           text,        -- the text itself, when there is no file (and for search)
    ack_required   boolean     NOT NULL DEFAULT false,
    approved_by    text,
    approved_at    timestamptz,
    review_notified_at timestamptz,
    created_by     text,
    created_by_name text,
    created_at     timestamptz NOT NULL DEFAULT now(),
    updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_qa_policies_status ON royan_qa_policies (status, review_due);

CREATE TABLE IF NOT EXISTS royan_qa_policy_versions (
    id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    policy_id    bigint      NOT NULL REFERENCES royan_qa_policies(id) ON DELETE CASCADE,
    version      text        NOT NULL,
    file         bytea,
    filename     text,
    mime         text,
    size_bytes   integer,
    change_note  text,
    uploaded_by  text,
    uploaded_by_name text,
    uploaded_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_qa_policy_versions ON royan_qa_policy_versions (policy_id, id DESC);

CREATE TABLE IF NOT EXISTS royan_qa_policy_reads (
    id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    policy_id  bigint      NOT NULL REFERENCES royan_qa_policies(id) ON DELETE CASCADE,
    version    text        NOT NULL,
    user_id    uuid        NOT NULL REFERENCES royan_users(id) ON DELETE CASCADE,
    name       text,
    read_at    timestamptz NOT NULL DEFAULT now(),
    UNIQUE (policy_id, version, user_id)
);

-- A corrective action raised from one criterion of an audit (or one item of anything else) says which.
ALTER TABLE royan_qa_capas ADD COLUMN IF NOT EXISTS source_item text;
