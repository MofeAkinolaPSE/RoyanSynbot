-- Item 4.5: bulk SMS / email to patients as campaigns (client, 5 Dec).
--
-- "Select patients from a list, select all, type a message, add a campaign name" - without the hospital typing numbers,
-- and without overloading the system: a campaign is a list of recipients sent by a background worker in small batches,
-- under an hourly (SMS) and daily (email) ceiling, and can be paused or cancelled half way.

-- A patient's phone as Termii dials it (234XXXXXXXXXX), the same rules as services/messaging.to_international:
-- Hope stores "(080) 312-34567", the front desk types 0803..., +234..., 234.... NULL when it is not a mobile number.
CREATE OR REPLACE FUNCTION royan_intl_phone(raw text) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT CASE
           WHEN d ~ '^2340[789]\d{9}$' THEN '234' || substr(d, 5)
           WHEN d ~ '^0[789]\d{9}$'    THEN '234' || substr(d, 2)
           WHEN d ~ '^[789]\d{9}$'     THEN '234' || d
           WHEN d ~ '^234[789]\d{9}$'  THEN d
           WHEN d !~ '^234' AND btrim(raw) LIKE '+%' AND length(d) BETWEEN 10 AND 15 THEN d
         END
  FROM (SELECT regexp_replace(coalesce(raw, ''), '\D', '', 'g') AS d) x
$$;

CREATE INDEX IF NOT EXISTS idx_royan_patients_intl_phone ON royan_patients (royan_intl_phone(phone))
  WHERE royan_intl_phone(phone) IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_royan_patients_email_lower ON royan_patients (lower(btrim(email)))
  WHERE email IS NOT NULL AND btrim(email) <> '';

CREATE TABLE IF NOT EXISTS royan_message_campaigns (
    id              bigserial PRIMARY KEY,
    name            text NOT NULL,
    channel         text NOT NULL CHECK (channel IN ('sms', 'email')),
    subject         text,
    message         text NOT NULL,
    audience        jsonb NOT NULL DEFAULT '{}'::jsonb,   -- the filter / picks it was built from, for the record
    status          text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'sending', 'paused', 'done', 'cancelled')),
    total           integer NOT NULL DEFAULT 0,
    sent            integer NOT NULL DEFAULT 0,
    failed          integer NOT NULL DEFAULT 0,
    skipped         integer NOT NULL DEFAULT 0,
    sms_pages       integer,                              -- SMS parts per message (cost)
    created_by      text,
    created_by_name text,
    created_at      timestamptz NOT NULL DEFAULT now(),
    started_at      timestamptz,
    finished_at     timestamptz,
    last_error      text
);
CREATE INDEX IF NOT EXISTS idx_message_campaigns_status ON royan_message_campaigns (status, created_at);

CREATE TABLE IF NOT EXISTS royan_campaign_recipients (
    id           bigserial PRIMARY KEY,
    campaign_id  bigint NOT NULL REFERENCES royan_message_campaigns(id) ON DELETE CASCADE,
    patient_id   bigint REFERENCES royan_patients(id) ON DELETE SET NULL,
    recipient    text NOT NULL,                            -- 234... or a lower-case email
    first_name   text,
    full_name    text,
    mrn          text,
    status       text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sending', 'sent', 'failed', 'skipped')),
    error        text,
    sent_at      timestamptz,
    UNIQUE (campaign_id, recipient)                        -- a family sharing one phone gets the message once
);
CREATE INDEX IF NOT EXISTS idx_campaign_recipients_pending ON royan_campaign_recipients (campaign_id, id) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS idx_campaign_recipients_sent_at ON royan_campaign_recipients (sent_at) WHERE sent_at IS NOT NULL;

-- People who asked not to get bulk messages. Campaigns skip them; one-off messages to a patient still go.
CREATE TABLE IF NOT EXISTS royan_message_optouts (
    id          bigserial PRIMARY KEY,
    channel     text NOT NULL CHECK (channel IN ('sms', 'email')),
    recipient   text NOT NULL,
    patient_id  bigint REFERENCES royan_patients(id) ON DELETE SET NULL,
    reason      text,
    created_by  text,
    created_at  timestamptz NOT NULL DEFAULT now(),
    UNIQUE (channel, recipient)
);

-- Patient phones restored from Hope's persons.mobile (scripts/backfill_hope_patient_phones.py): the go-live import
-- brought 674 of 67,381 phones, Hope has 66,376. Each change is recorded here so it can be undone.
CREATE TABLE IF NOT EXISTS royan_patient_contact_backfill (
    id          bigserial PRIMARY KEY,
    patient_id  bigint NOT NULL REFERENCES royan_patients(id) ON DELETE CASCADE,
    field       text NOT NULL,
    old_value   text,
    new_value   text,
    source      text NOT NULL,
    created_at  timestamptz NOT NULL DEFAULT now()
);
