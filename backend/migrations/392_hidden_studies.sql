-- Scancare's Recent studies (client, 29 Dec 2026): admin and management take a wrong study off the list (test images,
-- sent twice, the wrong patient). The images stay on the image server; the row is hidden, with who and why, and can be
-- shown again. Taking the scan order itself off the record is the Remove scan of the record clean-up (royan_removed_records).
CREATE TABLE IF NOT EXISTS royan_hidden_studies (
    study_id        text PRIMARY KEY,                 -- the image server's id of the study
    study_uid       text,
    patient_id      text,
    patient_name    text,
    description     text,
    study_date      text,
    reason          text NOT NULL,
    hidden_by       uuid,
    hidden_by_name  text,
    hidden_at       timestamptz NOT NULL DEFAULT now()
);
