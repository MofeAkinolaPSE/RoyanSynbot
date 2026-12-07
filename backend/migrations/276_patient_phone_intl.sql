-- Item 4.5: the patient's phone as Termii dials it (234...), kept in its own column by a trigger, so the bulk-message
-- audience counts (66,000+ patients) read a column instead of re-parsing every phone on every query (2s -> ms).
-- A plain column with a trigger, not a generated column: code that saves a whole patient row back still works.
ALTER TABLE royan_patients ADD COLUMN IF NOT EXISTS phone_intl text;

CREATE OR REPLACE FUNCTION royan_patients_phone_intl() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.phone_intl := royan_intl_phone(NEW.phone);
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_royan_patients_phone_intl ON royan_patients;
CREATE TRIGGER trg_royan_patients_phone_intl BEFORE INSERT OR UPDATE OF phone, phone_intl ON royan_patients
  FOR EACH ROW EXECUTE FUNCTION royan_patients_phone_intl();

UPDATE royan_patients SET phone_intl = royan_intl_phone(phone)
 WHERE phone_intl IS DISTINCT FROM royan_intl_phone(phone);

DROP INDEX IF EXISTS idx_royan_patients_intl_phone;
CREATE INDEX IF NOT EXISTS idx_royan_patients_phone_intl ON royan_patients (phone_intl) WHERE phone_intl IS NOT NULL;
