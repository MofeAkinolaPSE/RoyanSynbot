-- 274: results emailed to the patient (item 4.3). One row per send, so the report screen can say
-- "Sent to ada@example.com on 5 Dec by Grace" and nobody sends it twice without knowing.

CREATE TABLE IF NOT EXISTS royan_result_emails (
    id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    kind        text NOT NULL CHECK (kind IN ('lab', 'scan')),
    order_ids   bigint[] NOT NULL,
    patient_id  bigint NOT NULL,
    to_email    text NOT NULL,
    note        text,
    status      text NOT NULL CHECK (status IN ('sent', 'failed')),
    error       text,
    sent_by     uuid,
    sent_by_name text,
    sent_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_result_emails_orders ON royan_result_emails USING gin (order_ids);
CREATE INDEX IF NOT EXISTS idx_result_emails_patient ON royan_result_emails (patient_id, sent_at DESC);
