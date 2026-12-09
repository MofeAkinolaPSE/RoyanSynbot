-- Walkthrough, 9 Dec 2026: a real patient was used for training and filler tests, notes and scans landed on their
-- record. Admin and management can now take such an entry off the record. The entry and everything under it
-- (results, specimens, addenda) is kept here, whole, with who removed it and why, and can be put back.
CREATE TABLE IF NOT EXISTS royan_removed_records (
    id           bigserial PRIMARY KEY,
    kind         text NOT NULL,             -- lab | scan | note | prescription
    record_id    bigint NOT NULL,
    patient_id   bigint,
    encounter_id bigint,
    label        text,
    snapshot     jsonb NOT NULL,            -- {"table": row, "children": {"table": [rows]}}
    reason       text NOT NULL,
    removed_by   text,
    removed_at   timestamptz NOT NULL DEFAULT now(),
    restored_by  text,
    restored_at  timestamptz
);
CREATE INDEX IF NOT EXISTS royan_removed_records_patient ON royan_removed_records (patient_id, removed_at DESC);
