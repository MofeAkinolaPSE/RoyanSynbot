-- Pharmacy meeting (Dec 2026), step 2.
-- 1. Pharmacy technician: its own role. It works the pharmacy as a pharmacist does (middleware IMPLIED_ROLES) but does
--    not set prices, edit drugs or the brand lists. Must equal constants.STAFF_ROLES.
ALTER TABLE royan_staff DROP CONSTRAINT IF EXISTS chk_staff_role;
ALTER TABLE royan_staff ADD CONSTRAINT chk_staff_role CHECK (role IS NULL OR role = ANY (ARRAY[
  'admin','management','doctor','nurse','pharmacist','pharm_tech','lab','radiology','receptionist','physiotherapist',
  'finance','hr','ops','quality_assurance','hmo','cashier','store','auditor']));
ALTER TABLE royan_staff_registrations DROP CONSTRAINT IF EXISTS royan_staff_registrations_role_check;
ALTER TABLE royan_staff_registrations ADD CONSTRAINT royan_staff_registrations_role_check CHECK (role = ANY (ARRAY[
  'admin','management','doctor','nurse','pharmacist','pharm_tech','lab','radiology','receptionist','physiotherapist',
  'finance','hr','ops','quality_assurance','hmo','cashier','store','auditor']));

-- 2. Brands by payer: the doctor prescribes the drug; the pharmacy gives the product (brand) the patient's payer gets.
--    sold_to: who a product is for - everyone, private patients only, or HMO patients only. A product can also be kept
--    for named HMOs (royan_drug_hmo_brands): then only those HMOs' patients get it.
--    generic_group: the products that stand in for each other (all the amoxicillin / clavulanate products...); read
--    from the name here, corrected by the pharmacist on the drug.
ALTER TABLE royan_drug_formulary ADD COLUMN IF NOT EXISTS sold_to text NOT NULL DEFAULT 'all';
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_formulary_sold_to') THEN
    ALTER TABLE royan_drug_formulary ADD CONSTRAINT chk_formulary_sold_to CHECK (sold_to IN ('all','private','hmo'));
  END IF;
END $$;
ALTER TABLE royan_drug_formulary ADD COLUMN IF NOT EXISTS generic_group text;
UPDATE royan_drug_formulary SET generic_group = NULLIF(btrim(regexp_replace(
         regexp_replace(
           regexp_replace(regexp_replace(upper(COALESCE(generic_name, brand_name, '')), '\s*/\s*', '/', 'g'),
             '\m(TABS?|TABLETS?|CAPS?|CAPSULES?|INJ|INJS|INJECTION|SUSP|SUSPENSION|SYRUP|SYR|SYRP|CREAM|OINT|OINTMENT|DROPS?|INFUS|INFUSION|GEL|LOTION|DISP|SACHETS?|AMP|AMPOULES?|VIAL|SUPP|SUPPOSITORY|SOLUTION|SOLN|SPRAY|INHALER|EYE|EAR|NASAL|IV|IM|ORAL|PAED|PAEDIATRIC|FORTE|PLUS|ER|SR|XR|MR)\M', ' ', 'g'),
           '[0-9(].*$', ''),                       -- strength and pack details: from the first number on
         '\s+', ' ', 'g')), '')
 WHERE generic_group IS NULL;
CREATE INDEX IF NOT EXISTS ix_formulary_generic_group ON royan_drug_formulary (generic_group);

CREATE TABLE IF NOT EXISTS royan_drug_hmo_brands (
  formulary_id bigint NOT NULL REFERENCES royan_drug_formulary(id) ON DELETE CASCADE,
  hmo_id       bigint NOT NULL REFERENCES royan_hmos(id) ON DELETE CASCADE,
  created_by   text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (formulary_id, hmo_id)
);
CREATE INDEX IF NOT EXISTS ix_drug_hmo_brands_hmo ON royan_drug_hmo_brands (hmo_id);

-- 3. Paper prescriptions: a physician clinic (a visiting specialist) writes on paper; the pharmacy enters it so the
--    stock, the bill and the HMO claim follow. Who wrote it is kept.
ALTER TABLE royan_prescriptions ADD COLUMN IF NOT EXISTS paper_prescriber text;
