-- 331 (17 Dec 2026): lists that take several seconds to work out from the whole history, kept ready for every worker.
-- First use: what Hope recorded for each lab test (the Result templates page read 8 seconds of history on first open).
CREATE TABLE IF NOT EXISTS royan_page_cache (
    key      text PRIMARY KEY,
    value    jsonb NOT NULL,
    built_at timestamptz NOT NULL DEFAULT now()
);
-- each clinic's history: Hope's specialist consultations
CREATE INDEX IF NOT EXISTS ix_hope_charges_clinics ON fin_hope_charges (charge_date DESC)
    WHERE category = 'CONSULTATION' AND service NOT LIKE 'GENERAL%';
-- a medicine changed after it was given: the line it replaced stays on record at nothing given (amended_at says when)
ALTER TABLE royan_dispensing DROP CONSTRAINT IF EXISTS royan_dispensing_quantity_dispensed_check;
ALTER TABLE royan_dispensing ADD CONSTRAINT royan_dispensing_quantity_dispensed_check
    CHECK (quantity_dispensed > 0 OR (quantity_dispensed = 0 AND amended_at IS NOT NULL)) NOT VALID;
