-- A company added in Settings › Hospital identity numbers its own bills and receipts when it is given prefixes
-- (bill_prefix, receipt_prefix): bills <prefix>-YYYY-nnnnnn like RHB/SCB/URB, receipts <prefix>-YYYY-MM-nnnn like
-- RHR/SCR. Without prefixes its bills take the main company's numbers. Royan's three keep their own series.
ALTER TABLE royan_companies ADD COLUMN IF NOT EXISTS receipt_prefix text;
UPDATE royan_companies SET receipt_prefix = 'RHR' WHERE code = 'ROYAN' AND receipt_prefix IS NULL;
UPDATE royan_companies SET receipt_prefix = 'SCR' WHERE code = 'SCANCARE' AND receipt_prefix IS NULL;
UPDATE royan_companies SET receipt_prefix = 'URR' WHERE code = 'UROLOGY' AND receipt_prefix IS NULL;

CREATE TABLE IF NOT EXISTS royan_bill_counters (
    prefix  text PRIMARY KEY,
    last_no bigint NOT NULL DEFAULT 0
);

CREATE OR REPLACE FUNCTION royan_next_bill_number(p_prefix text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE n bigint;
BEGIN
    INSERT INTO royan_bill_counters (prefix, last_no) VALUES (p_prefix, 1)
    ON CONFLICT (prefix) DO UPDATE SET last_no = royan_bill_counters.last_no + 1
    RETURNING last_no INTO n;
    RETURN p_prefix || '-' || to_char(now() AT TIME ZONE 'Africa/Lagos', 'YYYY') || '-' || lpad(n::text, 6, '0');
END $$;

-- A bill can belong to any company in the list (231/367 allowed ROYAN, SCANCARE and UROLOGY only).
ALTER TABLE royan_billing DROP CONSTRAINT IF EXISTS royan_billing_entity_check;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'royan_billing_entity_fk') THEN
    ALTER TABLE royan_billing ADD CONSTRAINT royan_billing_entity_fk
      FOREIGN KEY (entity) REFERENCES royan_companies(code) ON UPDATE CASCADE NOT VALID;
  END IF;
END $$;
