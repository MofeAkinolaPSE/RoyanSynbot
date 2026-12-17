-- Client, 17 Dec 2026. Safe on live data and safe to run again.

-- 1. Past medicines. Hope's pharmacy sale header has no drug on it, so the import named every one "Imported prescription"
--    and left it pending. The drugs are on the sale's lines (royan_dispensing): name the prescription from them.
CREATE OR REPLACE FUNCTION royan_name_hope_prescriptions() RETURNS integer LANGUAGE plpgsql AS $$
DECLARE n integer;
BEGIN
  WITH d AS (
    SELECT prescription_id, string_agg(drug_name, ', ' ORDER BY first_id) AS drugs, min(at) AS at, sum(qty) AS qty, count(*) AS kinds
    FROM (SELECT d.prescription_id, trim(d.drug_name) AS drug_name, min(d.id) AS first_id, min(d.dispensed_at) AS at, sum(d.quantity_dispensed) AS qty
          FROM royan_dispensing d
          WHERE d.external_source = 'hope' AND d.prescription_id IS NOT NULL AND d.drug_name <> 'Imported prescription'
          GROUP BY 1, 2) x
    GROUP BY 1)
  UPDATE royan_prescriptions p
     SET drug_name = d.drugs, status = 'dispensed', dispensed_at = d.at,
         quantity = CASE WHEN d.kinds = 1 AND d.qty > 0 THEN d.qty ELSE p.quantity END
    FROM d
   WHERE p.id = d.prescription_id AND p.external_source = 'hope' AND p.drug_name = 'Imported prescription';
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;
SELECT royan_name_hope_prescriptions();

-- The history pages list the newest first
CREATE INDEX IF NOT EXISTS ix_prescriptions_recent ON royan_prescriptions (prescribed_at DESC);
CREATE INDEX IF NOT EXISTS ix_lab_orders_recent ON royan_lab_orders (ordered_at DESC);
CREATE INDEX IF NOT EXISTS ix_hope_charges_surgery ON fin_hope_charges (charge_date DESC) WHERE category IN ('Surgery', 'OPERATION THEATER CHARGE', 'ANAESTHESIA');
CREATE INDEX IF NOT EXISTS ix_hope_charges_immunization ON fin_hope_charges (charge_date DESC) WHERE category = 'IMMUNIZATION';

-- 2. The hospital's card (folder) number, next to the MRN
ALTER TABLE royan_patients ADD COLUMN IF NOT EXISTS card_number text;
CREATE INDEX IF NOT EXISTS ix_patients_card_number ON royan_patients (lower(card_number)) WHERE card_number IS NOT NULL;

-- 3. The patient waits for the result and keeps their place; the doctor calls them when it is ready
ALTER TABLE royan_encounters ADD COLUMN IF NOT EXISTS results_plan text;          -- 'waiting' | 'returning'
ALTER TABLE royan_encounters ADD COLUMN IF NOT EXISTS results_called_at timestamptz;
ALTER TABLE royan_encounters ADD COLUMN IF NOT EXISTS results_called_by text;

-- 4. A change made after the drugs were given
ALTER TABLE royan_dispensing ADD COLUMN IF NOT EXISTS amended_at timestamptz;
ALTER TABLE royan_dispensing ADD COLUMN IF NOT EXISTS amended_by text;
ALTER TABLE royan_dispensing ADD COLUMN IF NOT EXISTS amend_reason text;

ANALYZE royan_prescriptions;
