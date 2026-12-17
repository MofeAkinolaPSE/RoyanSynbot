-- Client, 17 Dec 2026: HMOs call the same service by their own name and code. Kept beside that HMO's price.
ALTER TABLE royan_payer_service_prices ADD COLUMN IF NOT EXISTS payer_name text, ADD COLUMN IF NOT EXISTS payer_code text;
