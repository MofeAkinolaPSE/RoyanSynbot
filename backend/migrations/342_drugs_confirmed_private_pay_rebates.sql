-- Client, 17 Dec 2026.
-- 1. What the patient really received of a ward drug, as the nurse confirms it. The pharmacy only knows what it issued.
ALTER TABLE royan_prescriptions
  ADD COLUMN IF NOT EXISTS given_confirmed_qty numeric,
  ADD COLUMN IF NOT EXISTS given_confirmed_by  text,
  ADD COLUMN IF NOT EXISTS given_confirmed_at  timestamptz;

-- 2. An HMO patient pays for one service themselves while the HMO covers the rest: said when the service is added.
ALTER TABLE royan_prescriptions  ADD COLUMN IF NOT EXISTS patient_pays boolean NOT NULL DEFAULT false;
ALTER TABLE royan_lab_orders     ADD COLUMN IF NOT EXISTS patient_pays boolean NOT NULL DEFAULT false;
ALTER TABLE royan_radiology_orders ADD COLUMN IF NOT EXISTS patient_pays boolean NOT NULL DEFAULT false;

-- 3. Card numbers are typed with and without spaces ("G 1537/22", "G1537/22"): both find the folder.
CREATE INDEX IF NOT EXISTS ix_patients_card_tight_trgm ON royan_patients USING gin ((replace(card_number, ' ', '')) gin_trgm_ops);

-- 4. Scancare rebates: a doctor can have their own percentage, and what was paid on each scan or test is kept with it,
--    so a later change of percentage never rewrites a payment already made.
ALTER TABLE scancare_referrers ADD COLUMN IF NOT EXISTS rebate_percent numeric(5,2) CHECK (rebate_percent BETWEEN 0 AND 100);
ALTER TABLE royan_radiology_orders ADD COLUMN IF NOT EXISTS rebate_amount numeric(14,2);
ALTER TABLE royan_lab_orders       ADD COLUMN IF NOT EXISTS rebate_amount numeric(14,2);
CREATE INDEX IF NOT EXISTS ix_radiology_orders_referrer ON royan_radiology_orders (referrer_id) WHERE referrer_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS ix_lab_orders_referrer ON royan_lab_orders (referrer_id) WHERE referrer_id IS NOT NULL;

-- 5. Vaccines are their own kind of service. As "pharmacy" items the cashier could not find them (they are in neither the
--    medicines nor the services list) and their income went to Pharmacy instead of Immunisation in the books.
ALTER TABLE royan_service_catalog DROP CONSTRAINT IF EXISTS royan_service_catalog_category_check;
ALTER TABLE royan_service_catalog ADD CONSTRAINT royan_service_catalog_category_check CHECK
  (category = ANY (ARRAY['consultation','lab','pharmacy','ward','procedure','imaging','immunisation','misc']));
UPDATE royan_service_catalog s SET category = 'immunisation'
 WHERE s.category IN ('pharmacy', 'misc')
   AND (s.name ILIKE '%VACCINE%' OR s.name ILIKE '%IMMUNOGLOBULIN%' OR s.service_code LIKE 'VAC-%'
        OR s.name IN ('IMMUNIZATION VISIT', 'HPV', 'HEPATITIS A', 'PNEUMO 23')
        OR s.id IN (SELECT service_id FROM royan_vaccine_service_map WHERE service_id IS NOT NULL));

-- the schedule's vaccines that had no price-list item though the hospital sells them
INSERT INTO royan_vaccine_service_map (vaccine_name, service_id, updated_by)
SELECT v.name, s.id, 'migration 342' FROM (VALUES ('Hep A', 'HEPATITIS A'), ('Hepatitis A', 'HEPATITIS A')) v(name, item)
JOIN royan_service_catalog s ON s.name = v.item
ON CONFLICT (vaccine_name) DO UPDATE SET service_id = EXCLUDED.service_id WHERE royan_vaccine_service_map.service_id IS NULL;

-- 6. A dose and the bill line that pays for it. hope_charge_id: it was paid in Hope. no_charge: the nurse said it is free,
--    or it was given elsewhere and only copied from the card.
ALTER TABLE royan_immunisation
  ADD COLUMN IF NOT EXISTS bill_item_id   bigint REFERENCES royan_bill_items(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS hope_charge_id bigint,
  ADD COLUMN IF NOT EXISTS no_charge      boolean NOT NULL DEFAULT false;
CREATE INDEX IF NOT EXISTS ix_immunisation_bill_item ON royan_immunisation (bill_item_id) WHERE bill_item_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS ix_immunisation_hope_charge ON royan_immunisation (hope_charge_id) WHERE hope_charge_id IS NOT NULL;
UPDATE royan_immunisation d SET bill_item_id = i.id FROM royan_bill_items i
 WHERE d.bill_item_id IS NULL AND d.encounter_id IS NOT NULL
   AND ((i.source = 'immunisation' AND i.source_id = d.id::text)
     OR (i.source = 'front_desk_service' AND i.source_id = d.encounter_id || ':' || d.service_id));
UPDATE royan_immunisation SET no_charge = true WHERE external_source IS NULL AND notes LIKE 'Given earlier%';

-- 7. What a clinic did for a patient, picked from the price list: charged on the visit like the ward's charges.
ALTER TABLE royan_inpatient_bill_lines
  ADD COLUMN IF NOT EXISTS service_id   bigint REFERENCES royan_service_catalog(id),
  ADD COLUMN IF NOT EXISTS patient_pays boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS done_at      timestamptz,
  ADD COLUMN IF NOT EXISTS done_by      text;
ALTER TABLE royan_inpatient_bill_lines DROP CONSTRAINT IF EXISTS royan_inpatient_bill_lines_category_check;
ALTER TABLE royan_inpatient_bill_lines ADD CONSTRAINT royan_inpatient_bill_lines_category_check CHECK
  (category = ANY (ARRAY['ward','nursing','consultation','lab','imaging','pharmacy','procedure','consumable','ambulance','immunisation','misc']));
