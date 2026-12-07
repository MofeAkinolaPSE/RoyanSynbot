-- Patient feedback through a Google Apps Script relay (user, 6 Dec): patients open the form on Google's servers, the
-- answers wait in a Google Sheet, and the app collects them (outbound only) - the hospital system's address is never in
-- a patient's message. This row remembers how far the app has collected, so Google can delete what it already has.
CREATE TABLE IF NOT EXISTS royan_feedback_relay_state (
    id            integer PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    last_seq      bigint NOT NULL DEFAULT 0,      -- last answer collected (Responses sheet)
    last_open_seq bigint NOT NULL DEFAULT 0,      -- last "link opened" collected (Opens sheet)
    synced_at     timestamptz,
    last_error    text,
    collected     bigint NOT NULL DEFAULT 0
);
INSERT INTO royan_feedback_relay_state (id) VALUES (1) ON CONFLICT DO NOTHING;
