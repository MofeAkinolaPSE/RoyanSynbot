-- Urology is its own department, run like Scancare (client, 22 Dec 2026): the same Royan number for every patient,
-- a urology tag on those registered through urology, and urology's own bills (URB-) and receipts (URR-) posted to its
-- own company in Roy Books (the one the follow-up module already keeps, code CLF, now called Urology). Its prices are
-- the ones already in the system; a service marked company = 'UROLOGY' is billed by urology, everything else by Royan
-- (lab tests by the Royan laboratory, scans by Scancare, drugs by the pharmacy).

-- 1. Urology's bills and receipts carry their own numbers, so neither Royan's nor Scancare's series has gaps.
CREATE SEQUENCE IF NOT EXISTS urology_bill_seq;
CREATE SEQUENCE IF NOT EXISTS urology_receipt_seq;
CREATE OR REPLACE FUNCTION generate_urology_bill_number() RETURNS text LANGUAGE plpgsql AS $$
BEGIN
    RETURN 'URB-' || to_char(now(), 'YYYY') || '-' || lpad(nextval('urology_bill_seq')::text, 6, '0');
END $$;
CREATE OR REPLACE FUNCTION generate_urology_receipt_number() RETURNS text LANGUAGE plpgsql AS $$
BEGIN
    RETURN 'URR-' || to_char(now(), 'YYYY') || '-' || lpad(nextval('urology_receipt_seq')::text, 6, '0');
END $$;

-- 2. A bill belongs to Royan, Scancare or Urology.
ALTER TABLE royan_billing DROP CONSTRAINT IF EXISTS royan_billing_entity_check;
ALTER TABLE royan_billing ADD CONSTRAINT royan_billing_entity_check CHECK (entity = ANY (ARRAY['ROYAN'::text, 'SCANCARE'::text, 'UROLOGY'::text]));

-- 3. Which services urology bills: its consultations and its procedures, at the prices already on the list.
ALTER TABLE royan_service_catalog ADD COLUMN IF NOT EXISTS company text;
ALTER TABLE royan_service_catalog DROP CONSTRAINT IF EXISTS royan_service_catalog_company_check;
ALTER TABLE royan_service_catalog ADD CONSTRAINT royan_service_catalog_company_check CHECK (company IS NULL OR company = 'UROLOGY');

UPDATE royan_service_catalog s SET company = 'UROLOGY', updated_at = now()
 WHERE s.company IS NULL
   AND (s.id IN (SELECT unnest(ARRAY[t.initial_service_id, t.follow_up_service_id, t.review_service_id])
                   FROM royan_consultation_tariffs t WHERE t.specialty ILIKE 'urolog%')
        OR (COALESCE(s.category, '') NOT IN ('lab', 'pharmacy')
            AND s.name ~* '\m(urolog|cystoscop|ureteroscop|urethroplast|ureteral reimplant|ureterocele|turp|transurethral|prostatectom|prostate biopsy|orchidectom|orchidopexy|hydrocelectom|varicocelectom|lithotrips|lithopaxy|cystolith|pcnl|nephrectom|nephrolithotom|pyeloplast|endopyelotom|endoureterotom|suprapubic|renal cyst|bladder biopsy|bladder tumo|complex (urethral )?cathe|stent (placement|exchange|removal))'));

-- A few urology operations were filed as scans (imaging): they sat on Scancare's list and could not be picked as
-- procedures. They are urology's procedures.
UPDATE royan_service_catalog SET category = 'procedure', updated_at = now()
 WHERE company = 'UROLOGY' AND category = 'imaging';

-- 4. Urology's company in Roy Books is the one the follow-up module set up (CLF): it is the urology department's.
UPDATE fin_legal_entities SET name = 'Urology' WHERE code = 'CLF' AND name = 'Clinical Follow-up';

-- 5. The follow-up of the minutes: when a result is expected (an investigation past it is overdue), and a test the
-- patient did elsewhere (its result is marked in by hand when they bring it; one done at Royan completes by itself).
ALTER TABLE clinical_investigations ADD COLUMN IF NOT EXISTS expected_by date;
ALTER TABLE clinical_investigations ADD COLUMN IF NOT EXISTS done_outside boolean NOT NULL DEFAULT false;
