-- Client, 5 Dec: "Nobody wants to go to the email to pick their feedback" - patients' replies and feedback come back
-- into the platform.
--   1. Replies inbox: emails patients send back to the hospital mailbox are read by the server (IMAP) and kept here,
--      matched to the patient by email; staff answer from the platform.
--   2. Feedback forms (item 8.8, brought forward): QA sends a one-time link by SMS or email; the patient's answers are
--      saved straight into the platform.

CREATE TABLE IF NOT EXISTS royan_inbox_messages (
    id            bigserial PRIMARY KEY,
    direction     text NOT NULL DEFAULT 'in' CHECK (direction IN ('in', 'out')),
    channel       text NOT NULL DEFAULT 'email' CHECK (channel IN ('email', 'sms')),
    address       text NOT NULL,                 -- the patient's side: sender of an incoming, recipient of a reply
    name          text,
    subject       text,
    body          text,
    patient_id    bigint REFERENCES royan_patients(id) ON DELETE SET NULL,
    message_id    text,                          -- RFC Message-ID, for threading and de-duplication
    in_reply_to   text,
    imap_uid      bigint,
    kind          text NOT NULL DEFAULT 'reply' CHECK (kind IN ('reply', 'bounce', 'other')),
    status        text NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'read', 'done', 'archived')),
    attachments   integer NOT NULL DEFAULT 0,
    staff_id      text,                          -- who answered (outgoing) / handled (incoming)
    staff_name    text,
    at            timestamptz NOT NULL DEFAULT now(),
    handled_at    timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_inbox_message_id ON royan_inbox_messages (message_id) WHERE message_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_inbox_status ON royan_inbox_messages (status, at DESC) WHERE direction = 'in';
CREATE INDEX IF NOT EXISTS idx_inbox_address ON royan_inbox_messages (lower(address), at);
CREATE INDEX IF NOT EXISTS idx_inbox_patient ON royan_inbox_messages (patient_id, at) WHERE patient_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS royan_inbox_state (
    mailbox     text PRIMARY KEY,
    uidvalidity bigint,
    last_uid    bigint NOT NULL DEFAULT 0,
    checked_at  timestamptz,
    last_error  text
);

-- ── Feedback forms ───────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS royan_feedback_forms (
    id          bigserial PRIMARY KEY,
    title       text NOT NULL,
    intro       text,
    questions   jsonb NOT NULL DEFAULT '[]'::jsonb,   -- [{id, type: stars|choice|yesno|text, label, options?, required}]
    active      boolean NOT NULL DEFAULT true,
    created_by  text,
    created_at  timestamptz NOT NULL DEFAULT now(),
    updated_at  timestamptz NOT NULL DEFAULT now()
);

-- One link per patient per send. Only a hash of the token is kept: the link itself is in the patient's message only.
CREATE TABLE IF NOT EXISTS royan_feedback_requests (
    id           bigserial PRIMARY KEY,
    form_id      bigint NOT NULL REFERENCES royan_feedback_forms(id),
    token_hash   text NOT NULL UNIQUE,
    patient_id   bigint REFERENCES royan_patients(id) ON DELETE SET NULL,
    campaign_id  bigint REFERENCES royan_message_campaigns(id) ON DELETE SET NULL,
    channel      text,
    recipient    text,
    sent_at      timestamptz NOT NULL DEFAULT now(),
    expires_at   timestamptz NOT NULL DEFAULT now() + interval '30 days',
    opened_at    timestamptz,
    submitted_at timestamptz
);
CREATE INDEX IF NOT EXISTS idx_feedback_requests_form ON royan_feedback_requests (form_id, sent_at DESC);

CREATE TABLE IF NOT EXISTS royan_feedback_responses (
    id           bigserial PRIMARY KEY,
    request_id   bigint UNIQUE REFERENCES royan_feedback_requests(id) ON DELETE SET NULL,
    form_id      bigint NOT NULL REFERENCES royan_feedback_forms(id),
    patient_id   bigint REFERENCES royan_patients(id) ON DELETE SET NULL,
    answers      jsonb NOT NULL,
    rating       numeric(3,1),            -- the first star question, for averages
    comment      text,                    -- the text answers joined, for the list
    status       text NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'reviewed', 'actioned')),
    staff_note   text,
    reviewed_by  text,
    reviewed_at  timestamptz,
    submitted_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_feedback_responses_form ON royan_feedback_responses (form_id, submitted_at DESC);
CREATE INDEX IF NOT EXISTS idx_feedback_responses_status ON royan_feedback_responses (status, submitted_at DESC);

-- A campaign can carry a feedback form: each recipient's message gets their own {link}.
ALTER TABLE royan_message_campaigns ADD COLUMN IF NOT EXISTS feedback_form_id bigint REFERENCES royan_feedback_forms(id);

INSERT INTO royan_feedback_forms (title, intro, questions, created_by)
SELECT 'How was your visit?',
       'Thank you for choosing Royan Hospital. Your answers go straight to our Quality team and take under a minute.',
       '[{"id":"overall","type":"stars","label":"Overall, how was your visit?","required":true},
         {"id":"staff","type":"stars","label":"How kind and helpful were our staff?","required":false},
         {"id":"wait","type":"choice","label":"How long did you wait to be seen?","options":["Under 30 minutes","30 minutes to 1 hour","1 to 2 hours","Over 2 hours"],"required":false},
         {"id":"recommend","type":"yesno","label":"Would you recommend Royan Hospital to family and friends?","required":false},
         {"id":"comment","type":"text","label":"Anything we did well, or should do better?","required":false}]'::jsonb,
       'system'
WHERE NOT EXISTS (SELECT 1 FROM royan_feedback_forms);
