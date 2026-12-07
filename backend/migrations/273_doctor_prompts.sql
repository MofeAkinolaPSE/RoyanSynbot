-- 273: "Prompt doctor" (item 4.2). The front desk or a nurse tells a doctor that a patient needs them - waiting,
-- an urgent result, needs attention - in the app and by SMS or email. The doctor answers (coming now, in 10 minutes,
-- seen, can't come) and the answer goes back to whoever sent it.

CREATE TABLE IF NOT EXISTS royan_doctor_prompts (
    id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    encounter_id   bigint NOT NULL REFERENCES royan_encounters(id) ON DELETE CASCADE,
    patient_id     bigint NOT NULL,
    doctor_staff_id uuid,                 -- royan_staff.id
    doctor_user_id uuid,                  -- the doctor's login, when they have one (in-app pop-up)
    reason         text NOT NULL CHECK (reason IN ('waiting', 'urgent_result', 'attention', 'other')),
    message        text,
    channels       text[] NOT NULL DEFAULT '{}',    -- what was asked for: app, sms, email
    delivery       jsonb NOT NULL DEFAULT '{}'::jsonb,  -- per channel: {"sms": {"status": "sent", "to": "080..."}}
    sent_by        uuid,
    sent_by_name   text,
    sent_at        timestamptz NOT NULL DEFAULT now(),
    response       text CHECK (response IN ('coming', 'ten_minutes', 'seen', 'cannot')),
    responded_at   timestamptz
);
CREATE INDEX IF NOT EXISTS idx_doctor_prompts_encounter ON royan_doctor_prompts (encounter_id, sent_at DESC);
CREATE INDEX IF NOT EXISTS idx_doctor_prompts_doctor_open ON royan_doctor_prompts (doctor_user_id) WHERE response IS NULL;
