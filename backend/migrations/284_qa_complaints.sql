-- 8.1 QA dashboard: the patient complaints register, and one trail for every QA record.
--
-- Complaints had nowhere to go: patient feedback forms collect ratings, but a complaint made at the desk, by phone,
-- letter or e-mail was not recorded at all, so "open complaints" could not be counted. The register holds them,
-- including a poor feedback reply raised as a complaint (feedback_response_id).
--
-- royan_qa_events is the audit trail the QA manager asked for ("who reported, assigned and resolved each issue, and
-- when"). It is keyed by subject_type / subject_id so the CAPA tracker (8.4) and daily inspections (8.2) can use it too.

CREATE TABLE IF NOT EXISTS royan_qa_complaints (
    id                    bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    ref                   text UNIQUE,
    received_on           date        NOT NULL DEFAULT ((now() AT TIME ZONE 'Africa/Lagos')::date),
    channel               text        NOT NULL DEFAULT 'in_person'
                          CHECK (channel IN ('in_person', 'phone', 'email', 'letter', 'feedback_form', 'social_media', 'whatsapp', 'other')),
    department            text,
    category              text        NOT NULL DEFAULT 'service'
                          CHECK (category IN ('waiting_time', 'staff_attitude', 'clinical_care', 'billing', 'cleanliness',
                                              'facilities', 'communication', 'food', 'privacy', 'service', 'other')),
    severity              text        NOT NULL DEFAULT 'medium' CHECK (severity IN ('low', 'medium', 'high')),
    patient_id            bigint      REFERENCES royan_patients(id) ON DELETE SET NULL,
    complainant_name      text,
    complainant_contact   text,
    summary               text        NOT NULL,
    details               text,
    feedback_response_id  bigint      UNIQUE REFERENCES royan_feedback_responses(id) ON DELETE SET NULL,
    status                text        NOT NULL DEFAULT 'open'
                          CHECK (status IN ('open', 'investigating', 'resolved', 'closed')),
    assigned_to           text,
    due_on                date,
    resolution            text,
    resolved_at           timestamptz,
    resolved_by           text,
    created_by            text,
    created_at            timestamptz NOT NULL DEFAULT now(),
    updated_at            timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_qa_complaints_status ON royan_qa_complaints (status, due_on);
CREATE INDEX IF NOT EXISTS idx_qa_complaints_received ON royan_qa_complaints (received_on DESC);

CREATE TABLE IF NOT EXISTS royan_qa_events (
    id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    subject_type  text        NOT NULL,
    subject_id    text        NOT NULL,
    action        text        NOT NULL,
    note          text,
    by_user       text,
    by_name       text,
    at            timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_qa_events_subject ON royan_qa_events (subject_type, subject_id, at);
CREATE INDEX IF NOT EXISTS idx_qa_events_at ON royan_qa_events (at DESC);
