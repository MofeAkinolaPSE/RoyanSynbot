-- Inpatient open prescriptions (pharmacy meeting, Dec 2026).
-- A ward patient's drug is not given once: the nurse collects it from the pharmacy shift by shift for as long as the
-- doctor keeps it going. Such a prescription is "open" - no fixed quantity to finish, every issue is recorded (who
-- collected it, when, how much) and billed to the patient's visit as issued, and only the doctor stops it.

ALTER TABLE royan_prescriptions
    ADD COLUMN IF NOT EXISTS is_open            boolean NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS discontinued_at    timestamptz,
    ADD COLUMN IF NOT EXISTS discontinued_by    text,
    ADD COLUMN IF NOT EXISTS discontinue_reason text;

ALTER TABLE royan_prescriptions DROP CONSTRAINT IF EXISTS royan_prescriptions_status_check;
ALTER TABLE royan_prescriptions ADD CONSTRAINT royan_prescriptions_status_check
    CHECK (status = ANY (ARRAY['pending', 'dispensed', 'partially_dispensed', 'cancelled', 'returned', 'discontinued']));

-- Each issue: the nurse who collected it, and whether it was an emergency given first and posted after.
ALTER TABLE royan_dispensing
    ADD COLUMN IF NOT EXISTS collected_by text,
    ADD COLUMN IF NOT EXISTS posted_after boolean NOT NULL DEFAULT false;

-- A drug prescribed for an admitted patient starts open (the doctor or pharmacy can make it a one-off).
CREATE OR REPLACE FUNCTION royan_rx_open_for_inpatient() RETURNS trigger AS $$
BEGIN
    IF NEW.external_source IS NULL AND NEW.encounter_id IS NOT NULL AND NOT NEW.is_open AND EXISTS (
        SELECT 1 FROM royan_encounters e
        WHERE e.id = NEW.encounter_id
          AND (COALESCE(e.encounter_type, 'outpatient') <> 'outpatient' OR e.bed_id IS NOT NULL)
          AND COALESCE(e.status, '') NOT IN ('discharged', 'completed', 'cancelled')) THEN
        NEW.is_open := true;
    END IF;
    RETURN NEW;
END $$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_rx_open_for_inpatient ON royan_prescriptions;
CREATE TRIGGER trg_rx_open_for_inpatient BEFORE INSERT ON royan_prescriptions
    FOR EACH ROW EXECUTE FUNCTION royan_rx_open_for_inpatient();

-- Drugs already waiting for patients on the ward, not yet given and not yet on a bill, become open.
UPDATE royan_prescriptions p SET is_open = true
FROM royan_encounters e
WHERE e.id = p.encounter_id AND p.external_source IS NULL AND p.status = 'pending'
  AND (COALESCE(e.encounter_type, 'outpatient') <> 'outpatient' OR e.bed_id IS NOT NULL)
  AND COALESCE(e.status, '') NOT IN ('discharged', 'completed', 'cancelled')
  AND NOT EXISTS (SELECT 1 FROM royan_dispensing d WHERE d.prescription_id = p.id)
  AND NOT EXISTS (SELECT 1 FROM royan_bill_items i JOIN royan_billing b ON b.id = i.billing_id
                  WHERE i.source = 'prescription' AND i.source_id = p.id::text AND b.status <> 'void');

-- Discharged: the drugs still running stop (what went out stays issued and billed).
CREATE OR REPLACE FUNCTION royan_rx_stop_on_discharge() RETURNS trigger AS $$
BEGIN
    IF NEW.status IN ('discharged', 'completed') AND COALESCE(OLD.status, '') NOT IN ('discharged', 'completed') THEN
        UPDATE royan_prescriptions
           SET status = 'discontinued', discontinued_at = now(), discontinue_reason = 'Patient discharged'
         WHERE encounter_id = NEW.id AND is_open AND status IN ('pending', 'partially_dispensed');
    END IF;
    RETURN NEW;
END $$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_rx_stop_on_discharge ON royan_encounters;
CREATE TRIGGER trg_rx_stop_on_discharge AFTER UPDATE OF status ON royan_encounters
    FOR EACH ROW EXECUTE FUNCTION royan_rx_stop_on_discharge();
