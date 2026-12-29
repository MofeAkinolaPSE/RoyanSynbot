-- Lab tests closed as not done (client, 29 Dec 2026). The Pending card counted every test never collected, from every
-- day: the patient left, did not pay, or the doctor dropped it. The laboratory now closes such a test with a reason;
-- the test stays on the record as cancelled, and this row says who closed it, why, and what happened to its charge.
CREATE TABLE IF NOT EXISTS royan_lab_closures (
    id            bigserial PRIMARY KEY,
    lab_order_id  bigint NOT NULL,
    patient_id    bigint,
    encounter_id  bigint,
    test_name     text,
    stage         text,          -- the status it was closed from: ordered | processing ...
    reason        text NOT NULL,
    bill_state    text,          -- none | open (taken off) | settled (left as it was)
    bill_why      text,          -- paid | claimed | ...
    bill_number   text,
    amount        numeric(14, 2),
    closed_by     text,
    closed_at     timestamptz NOT NULL DEFAULT now(),
    reopened_by   text,
    reopened_at   timestamptz
);
CREATE INDEX IF NOT EXISTS ix_lab_closures_order ON royan_lab_closures (lab_order_id);
CREATE INDEX IF NOT EXISTS ix_lab_closures_closed ON royan_lab_closures (closed_at DESC);
