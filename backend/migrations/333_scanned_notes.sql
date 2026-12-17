-- Scanned physician notes (client, 17 Dec 2026): doctors still write on paper; the page is scanned or photographed and
-- attached to the patient and the visit. The files sit in one known folder (SCANNED_NOTES_DIR); this is their index,
-- the same table that lists the patient's imported documents.
ALTER TABLE royan_patient_documents
  ADD COLUMN IF NOT EXISTS encounter_id   bigint REFERENCES royan_encounters(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS kind           text,
  ADD COLUMN IF NOT EXISTS file_path      text,
  ADD COLUMN IF NOT EXISTS sha256         text,
  ADD COLUMN IF NOT EXISTS written_by     text,
  ADD COLUMN IF NOT EXISTS uploaded_by    text,
  ADD COLUMN IF NOT EXISTS uploaded_by_name text,
  ADD COLUMN IF NOT EXISTS removed_at     timestamptz,
  ADD COLUMN IF NOT EXISTS removed_by     text,
  ADD COLUMN IF NOT EXISTS removed_reason text;
CREATE INDEX IF NOT EXISTS idx_royan_patient_documents_encounter ON royan_patient_documents (encounter_id) WHERE encounter_id IS NOT NULL;
