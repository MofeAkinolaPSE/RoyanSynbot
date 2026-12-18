-- Client, 18 Dec 2026: a note not signed yet was kept only in the browser it was typed in, so a doctor could not finish it from
-- another computer or find it again. It is saved here as it is written, one for each doctor on a visit, and leaves when the note
-- is signed. Safe to run again, and on live data.
CREATE TABLE IF NOT EXISTS royan_note_drafts (
    encounter_id bigint NOT NULL REFERENCES royan_encounters(id) ON DELETE CASCADE,
    user_id      text NOT NULL,
    user_name    text,
    draft        jsonb NOT NULL,
    missing      text[] NOT NULL DEFAULT '{}',      -- what it still needs before it can be signed
    started_at   timestamptz NOT NULL DEFAULT now(),
    saved_at     timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (encounter_id, user_id)
);
CREATE INDEX IF NOT EXISTS ix_note_drafts_user ON royan_note_drafts (user_id, saved_at DESC);
