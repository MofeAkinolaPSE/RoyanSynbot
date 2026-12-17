-- Client, 17 Dec 2026: a ward drug stayed "partially dispensed" however much was given, so the visit never left the
-- pharmacy and the patient could not be discharged. A ward drug given in full is now dispensed (the pharmacy can still
-- issue more while the patient is in). The ones already given in full follow, and their visits move on.
UPDATE royan_prescriptions p SET status = 'dispensed'
WHERE p.status = 'partially_dispensed' AND p.external_source IS NULL
  AND (SELECT COALESCE(SUM(d.quantity_dispensed), 0) FROM royan_dispensing d WHERE d.prescription_id = p.id) >= COALESCE(p.quantity, 1);

-- Waiting at the pharmacy with nothing left for the pharmacy to do but what runs on the ward: on to the bill.
UPDATE royan_encounters e SET status = 'billing_pending', updated_at = now()
WHERE e.status = 'pharmacy_dispensing' AND e.external_source IS NULL
  AND EXISTS (SELECT 1 FROM royan_prescriptions p WHERE p.encounter_id = e.id AND p.is_open
              AND p.status IN ('dispensed', 'partially_dispensed', 'discontinued'))
  AND NOT EXISTS (SELECT 1 FROM royan_prescriptions p WHERE p.encounter_id = e.id AND NOT p.is_open
                  AND p.external_source IS NULL AND p.status IN ('pending', 'partially_dispensed'));
