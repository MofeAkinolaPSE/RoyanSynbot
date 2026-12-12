-- The emergency board (12 Dec 2026): one press at the front desk opens it, every team is called, and what is needed, who
-- is coming and what was done is kept in one place while the patient is treated. The type can wait until it is known.
CREATE TABLE IF NOT EXISTS royan_emergency_types (
    code    text PRIMARY KEY,
    label   text NOT NULL,
    sort    int  NOT NULL DEFAULT 100,
    active  boolean NOT NULL DEFAULT true,
    -- {"check": [text], "ask": [code of services/emergency.ASKS], "labs": [test name], "scans": [scan name]}: prompts for
    -- the team, not orders. The hospital changes them on the emergency page.
    suggest jsonb NOT NULL DEFAULT '{}'
);

CREATE TABLE IF NOT EXISTS royan_emergencies (
    id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    encounter_id    bigint NOT NULL REFERENCES royan_encounters(id) ON DELETE CASCADE,
    patient_id      bigint NOT NULL REFERENCES royan_patients(id),
    type_code       text REFERENCES royan_emergency_types(code),
    complaint       text,
    place           text,
    age_about       text,
    new_patient     boolean NOT NULL DEFAULT false,   -- the record was made by the button; it may turn out to be someone already here
    identified      boolean NOT NULL DEFAULT true,
    visit_billed    boolean NOT NULL DEFAULT true,    -- false: the registration and consultation wait until we know who it is
    told            uuid[] NOT NULL DEFAULT '{}',
    opened_by       uuid,
    opened_by_name  text,
    opened_at       timestamptz NOT NULL DEFAULT now(),
    closed_at       timestamptz,
    closed_by_name  text,
    outcome         text
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_emergency_open ON royan_emergencies (encounter_id) WHERE closed_at IS NULL;
CREATE INDEX IF NOT EXISTS ix_emergencies_opened ON royan_emergencies (opened_at DESC);

CREATE TABLE IF NOT EXISTS royan_emergency_events (
    id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    emergency_id  bigint NOT NULL REFERENCES royan_emergencies(id) ON DELETE CASCADE,
    at            timestamptz NOT NULL DEFAULT now(),
    by_user       uuid,
    by_name       text,
    kind          text NOT NULL CHECK (kind IN ('opened', 'answer', 'ask', 'note', 'check', 'type', 'identified', 'closed')),
    code          text,
    text          text,
    state         text CHECK (state IN ('waiting', 'on_it', 'done', 'cannot')),   -- of an ask
    state_by      text,
    state_at      timestamptz
);
CREATE INDEX IF NOT EXISTS ix_emergency_events ON royan_emergency_events (emergency_id, id);

-- Suggestions to start from; test and scan names are the hospital's own price list. Kept as they are if already edited.
INSERT INTO royan_emergency_types (code, label, sort, suggest) VALUES
('unknown', 'Not known yet', 0, '{"check":["Awake and breathing?","Full set of vitals","Blood sugar at the bedside","Ask what happened, allergies and medicines taken"],"ask":["doctor","hands"],"labs":["Random Blood Sugar","FBC"],"scans":[]}'),
('accident', 'Accident or injury', 10, '{"check":["Airway clear, neck kept still","Breathing and oxygen level","Press on any bleeding","Response and pupils (GCS)","Look for other injuries, keep warm"],"ask":["doctor","iv","blood","scan","vaccine"],"labs":["PACKED CELL VOLUME (PCV)","FBC","BLOOD GROUP"],"scans":["XRAY CHEST PA","XRAY PELVIS AP ONLY","XRAY CERVICAL SPINE AP, LATERAL","CT SCAN BRAIN","ULTRASOUND ABDOMINOPELVIC"]}'),
('bleeding', 'Heavy bleeding', 20, '{"check":["Press on the bleeding","Blood pressure and pulse, repeat often","Two IV lines if possible","Blood thinners taken?"],"ask":["doctor","iv","blood","theatre"],"labs":["PACKED CELL VOLUME (PCV)","FBC","BLOOD GROUP","GROUPING & CROSSMATCHING ONE PINT OF RHESUS POSITIVE BLOOD","CLOTTING PROFILE (PT/PTTCONTROL/PT/INR)"],"scans":[]}'),
('chest_pain', 'Chest pain', 30, '{"check":["ECG now","Oxygen level","Time the pain started","Heart disease, blood pressure, diabetes?"],"ask":["doctor","iv","medicine"],"labs":["Troponin I (SERUM)","ELECTROLYTES/UREA/CREATININE","FBC","Random Blood Sugar"],"scans":["XRAY CHEST PA","ULTRASOUND ECHOCARDIOGRAPHY"]}'),
('breathing', 'Difficulty breathing', 40, '{"check":["Sit up","Oxygen level, give oxygen if low","Wheeze, swelling, anything stuck in the throat?","Asthma or allergy known?"],"ask":["doctor","oxygen","medicine"],"labs":["FBC","Blood gas Analysis(ABG)"],"scans":["XRAY CHEST PA"]}'),
('unconscious', 'Unconscious or stroke signs', 50, '{"check":["Airway and breathing first","Blood sugar at the bedside","Response and pupils (GCS)","Face, arm, speech: any weakness?","When were they last seen well?"],"ask":["doctor","oxygen","iv","scan"],"labs":["Random Blood Sugar","ELECTROLYTES/UREA/CREATININE","FBC"],"scans":["CT SCAN BRAIN"]}'),
('seizure', 'Seizure', 60, '{"check":["Lay on the side, nothing in the mouth","Note the time it started","Blood sugar at the bedside","Temperature","Pregnant?"],"ask":["doctor","oxygen","medicine"],"labs":["Random Blood Sugar","ELECTROLYTES/UREA/CREATININE","MALARIA PARASITE TEST(MP)"],"scans":["CT SCAN BRAIN"]}'),
('child', 'Very sick child', 70, '{"check":["Weight, for the doses","Temperature","Breathing rate and oxygen level","Drinking, passing urine?","Blood sugar at the bedside"],"ask":["doctor","iv","medicine"],"labs":["Random Blood Sugar","Malaria Rapid Test","PACKED CELL VOLUME (PCV)","FBC"],"scans":["XRAY CHEST PA"]}'),
('maternity', 'Pregnancy or labour', 80, '{"check":["How many weeks?","Bleeding, or waters broken?","Blood pressure, and protein in urine","Baby''s heartbeat","Contractions: how often?"],"ask":["doctor","iv","blood","theatre"],"labs":["PACKED CELL VOLUME (PCV)","BLOOD GROUP","URINALYSIS"],"scans":["ULTRASOUND OBSTETRIC"]}'),
('abdomen', 'Severe belly pain', 90, '{"check":["Where, and when it started","Vomiting, last meal","Women: could she be pregnant?","Nothing by mouth until seen"],"ask":["doctor","iv"],"labs":["FBC","ELECTROLYTES/UREA/CREATININE","URINALYSIS","BLOOD PREGNANCY TEST"],"scans":["ULTRASOUND ABDOMINOPELVIC","XRAY ABDOMEN ERECT & SUPINE"]}'),
('burns', 'Burns', 100, '{"check":["Cool with running water","Burns near the face: check the airway","How much of the body, how deep","Weight","Cover with a clean dressing, keep warm"],"ask":["doctor","iv","medicine","vaccine"],"labs":["FBC","ELECTROLYTES/UREA/CREATININE"],"scans":[]}'),
('poison', 'Poisoning or overdose', 110, '{"check":["What was taken, how much, when","Keep the container","Do not make them vomit","Response (GCS) and breathing"],"ask":["doctor","iv","medicine"],"labs":["Random Blood Sugar","ELECTROLYTES/UREA/CREATININE","LIVER FUNCTION TEST"],"scans":[]}'),
('allergy', 'Severe allergic reaction', 120, '{"check":["Stop what caused it","Airway: swelling, wheeze","Blood pressure","Write the allergy on the record"],"ask":["doctor","oxygen","medicine","iv"],"labs":[],"scans":[]}'),
('sickle', 'Sickle cell crisis', 130, '{"check":["Pain score","Oxygen level and temperature","Chest pain or breathless?","Fluids"],"ask":["doctor","iv","medicine"],"labs":["PACKED CELL VOLUME (PCV)","FBC","RETICULOCYTES COUNT","MALARIA PARASITE TEST(MP)"],"scans":["XRAY CHEST PA"]}'),
('sugar', 'Very high or low sugar', 140, '{"check":["Blood sugar at the bedside, now and after treatment","Awake enough to swallow?","Insulin or tablets: last dose"],"ask":["doctor","iv","medicine"],"labs":["Random Blood Sugar","ELECTROLYTES/UREA/CREATININE","URINALYSIS"],"scans":[]}'),
('wound', 'Cut, bite or wound', 150, '{"check":["Press on the bleeding","Wash the wound","Last tetanus injection?","Bite: which animal, was it vaccinated?"],"ask":["doctor","vaccine","medicine"],"labs":[],"scans":[]}'),
('other', 'Something else', 900, '{"check":["Full set of vitals"],"ask":["doctor"],"labs":[],"scans":[]}')
ON CONFLICT (code) DO NOTHING;

-- The doctors' rota lives in the shift roster HR already has (royan_staff_shifts), so the desk's "who is in today", the
-- punctuality report and the booking times all read the same thing.
ALTER TABLE royan_staff_shifts ADD COLUMN IF NOT EXISTS set_by text;
ALTER TABLE royan_staff_shifts ADD COLUMN IF NOT EXISTS picked_by_self boolean NOT NULL DEFAULT false;
CREATE TABLE IF NOT EXISTS royan_rota_duties (
    shift_type  text PRIMARY KEY CHECK (shift_type IN ('morning', 'afternoon', 'night', 'on_call')),
    label       text NOT NULL,
    starts      time NOT NULL,
    ends        time NOT NULL,
    needed      smallint NOT NULL DEFAULT 1 CHECK (needed BETWEEN 0 AND 50),   -- doctors wanted on this duty each day
    bookable    boolean NOT NULL DEFAULT false,                                -- patients can be booked during it
    active      boolean NOT NULL DEFAULT true
);
INSERT INTO royan_rota_duties (shift_type, label, starts, ends, needed, bookable, active) VALUES
('morning', 'Day', '08:00', '20:00', 2, true, true),
('night', 'Night', '20:00', '08:00', 1, false, true),
('afternoon', 'Afternoon', '14:00', '20:00', 1, true, false),
('on_call', 'On call', '08:00', '08:00', 1, false, false)
ON CONFLICT (shift_type) DO NOTHING;
