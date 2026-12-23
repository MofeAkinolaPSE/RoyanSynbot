-- ============================================================================
-- Vital signs can be corrected after they are saved, anywhere in Roy (client, 23 Dec 2026: "inability to edit vital
-- signs once saved at the OPD"). The reading keeps its time and who took it; these columns say who corrected it, when
-- and why. The values before each correction are kept in the audit log (vitals_corrected).
-- ============================================================================

ALTER TABLE public.royan_vitals ADD COLUMN IF NOT EXISTS corrected_at      timestamptz;
ALTER TABLE public.royan_vitals ADD COLUMN IF NOT EXISTS corrected_by      text;
ALTER TABLE public.royan_vitals ADD COLUMN IF NOT EXISTS correction_reason text;
