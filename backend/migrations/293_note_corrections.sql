-- Client walkthrough (8 Dec 2026): "Amend" corrects the original note and marks it Corrected, instead of appending an
-- addendum. The wording before the correction is kept in the note's history (royan_encounter_note_addenda, kind
-- 'original'), so the record still shows what was first written, by whom and when.
ALTER TABLE royan_encounter_notes
    ADD COLUMN IF NOT EXISTS corrected_at      timestamptz,
    ADD COLUMN IF NOT EXISTS corrected_by      text,
    ADD COLUMN IF NOT EXISTS correction_reason text;

ALTER TABLE royan_encounter_note_addenda
    ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'addendum';
