-- Antenatal visits showed as inpatients at the pharmacy (client, 2 Jan 2027). The front desk had opened them as Maternity
-- (from the visit type), and this trigger made every drug of a visit that is not outpatient a ward prescription: given
-- shift by shift, signed for at discharge, so the claims form was never offered. A drug starts as a ward prescription only
-- for a patient in a bed, or a visit opened as Inpatient (waiting for a bed) or Emergency (care_setting.WARD_KINDS).
-- The open visits already affected are put back by care_setting.repair at start.
CREATE OR REPLACE FUNCTION royan_rx_open_for_inpatient() RETURNS trigger AS $$
BEGIN
    IF NEW.external_source IS NULL AND NEW.encounter_id IS NOT NULL AND NOT NEW.is_open AND EXISTS (
        SELECT 1 FROM royan_encounters e
        WHERE e.id = NEW.encounter_id
          AND (COALESCE(e.encounter_type, 'outpatient') IN ('inpatient', 'emergency') OR e.bed_id IS NOT NULL
               OR EXISTS (SELECT 1 FROM royan_beds b WHERE b.current_encounter_id = e.id))
          AND COALESCE(e.status, '') NOT IN ('discharged', 'completed', 'cancelled')) THEN
        NEW.is_open := true;
    END IF;
    RETURN NEW;
END $$ LANGUAGE plpgsql;
