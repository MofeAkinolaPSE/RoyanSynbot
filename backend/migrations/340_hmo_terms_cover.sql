-- Client, 17 Dec 2026: what an HMO does not cover is kept with its terms. A service marked so is billed to the patient
-- from the start (our list price), instead of being moved off the HMO's bill by hand each time.
ALTER TABLE royan_payer_service_prices ADD COLUMN IF NOT EXISTS covered boolean NOT NULL DEFAULT true;
