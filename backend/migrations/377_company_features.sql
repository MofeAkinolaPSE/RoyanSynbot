-- What each company does differently, as switches on its row (stage 3, 28 Dec 2026), instead of "if it is Scancare" in
-- the code. Seeded so Royan's three companies behave exactly as before.
--
--   patient_card          its bills can be paid from the patient's card (deposit)              Royan only
--   follows_hmo_cover     HMO and staff patients get their scheme's prices and cover          Royan, Urology (Scancare keeps its own list)
--   cashier_edits         the cashier edits its bills, adds services, lets a patient pay after care   Royan, Urology
--   hmo_receipt_signature an HMO patient signs the receipt after paying                       Royan, Urology
--   runs                  the parts of Roy it runs as its own business: 'imaging' (the scan counter, its day report and
--                         dashboard), 'urology' (the urology clinic's bills, prices and dashboard)
BEGIN;

ALTER TABLE royan_companies
    ADD COLUMN IF NOT EXISTS patient_card boolean NOT NULL DEFAULT true,
    ADD COLUMN IF NOT EXISTS follows_hmo_cover boolean NOT NULL DEFAULT true,
    ADD COLUMN IF NOT EXISTS cashier_edits boolean NOT NULL DEFAULT true,
    ADD COLUMN IF NOT EXISTS hmo_receipt_signature boolean NOT NULL DEFAULT true,
    ADD COLUMN IF NOT EXISTS runs text[] NOT NULL DEFAULT '{}';

UPDATE royan_companies SET patient_card = false, follows_hmo_cover = false, cashier_edits = false, hmo_receipt_signature = false,
                           runs = ARRAY['imaging']
 WHERE code = 'SCANCARE' AND runs = '{}';
UPDATE royan_companies SET patient_card = false, runs = ARRAY['urology'] WHERE code = 'UROLOGY' AND runs = '{}';

COMMIT;
