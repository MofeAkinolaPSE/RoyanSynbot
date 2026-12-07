-- 8.3 Monitoring: staff compliance observations.
--
-- The QA manager asked to "monitor staff punctuality, dress code and conduct" (q&S requirement.txt s2). Punctuality is
-- measured from the records the hospital already keeps - clock-ins (staff_time_sessions) against the rota
-- (royan_staff_shifts) - so it needs no new table. Dress code, ID cards, conduct and hand hygiene are seen, not
-- clocked: QA (or a ward or department lead) records what was observed here. A compliant observation is recorded too,
-- so the compliance rate means something.

CREATE TABLE IF NOT EXISTS royan_qa_staff_observations (
    id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    observed_on    date        NOT NULL DEFAULT ((now() AT TIME ZONE 'Africa/Lagos')::date),
    staff_id       uuid        REFERENCES royan_staff(id) ON DELETE SET NULL,
    staff_name     text,
    department     text,
    category       text        NOT NULL CHECK (category IN ('punctuality', 'dress_code', 'id_card', 'conduct', 'hand_hygiene', 'other')),
    compliant      boolean     NOT NULL,
    details        text,
    action_taken   text        NOT NULL DEFAULT 'none'
                   CHECK (action_taken IN ('none', 'advised', 'verbal_warning', 'written_warning', 'referred_hr')),
    observer_id    text,
    observer_name  text,
    created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_qa_obs_day ON royan_qa_staff_observations (observed_on DESC);
CREATE INDEX IF NOT EXISTS idx_qa_obs_staff ON royan_qa_staff_observations (staff_id, observed_on DESC);
