-- Scancare edits its own prices (client, 14 Dec 2026): who last changed each one, and what it was before.
ALTER TABLE royan_payer_service_prices ADD COLUMN IF NOT EXISTS updated_by text;
ALTER TABLE royan_payer_service_prices ADD COLUMN IF NOT EXISTS previous_price numeric(14,2);
