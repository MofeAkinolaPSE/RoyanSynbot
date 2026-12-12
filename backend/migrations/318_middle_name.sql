-- 318: a middle name on the patient record (Scancare's request, 12 Dec 2026 - asked for on every registration form).
-- Patients brought over from Hope have it inside first_name where Hope had one; this column is filled from now on.
ALTER TABLE public.royan_patients ADD COLUMN IF NOT EXISTS middle_name TEXT;
