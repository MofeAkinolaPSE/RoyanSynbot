-- Receipt numbers by month (walkthrough, 9 Dec 2026): RHR-2026-12-0001, restarting at 0001 each month, so the
-- cashier and finance can tell at a glance which month a receipt belongs to and how many were issued that month.
-- Scancare keeps its own series the same way: SCR-2026-12-0001. Receipts already issued keep their numbers.
-- The month is Lagos time, so a receipt issued after 23:00 UTC on the last day is not numbered into the next month.

CREATE TABLE IF NOT EXISTS royan_receipt_counters (
    prefix  text NOT NULL,
    period  text NOT NULL,          -- YYYY-MM
    last_no integer NOT NULL DEFAULT 0,
    PRIMARY KEY (prefix, period)
);

CREATE OR REPLACE FUNCTION royan_next_receipt_number(p_prefix text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE
    per text := to_char(now() AT TIME ZONE 'Africa/Lagos', 'YYYY-MM');
    n   integer;
BEGIN
    INSERT INTO royan_receipt_counters (prefix, period, last_no) VALUES (p_prefix, per, 1)
    ON CONFLICT (prefix, period) DO UPDATE SET last_no = royan_receipt_counters.last_no + 1
    RETURNING last_no INTO n;
    RETURN p_prefix || '-' || per || '-' || lpad(n::text, 4, '0');
END $$;

CREATE OR REPLACE FUNCTION public.generate_receipt_number() RETURNS text LANGUAGE plpgsql AS $$
BEGIN
    RETURN royan_next_receipt_number('RHR');
END $$;

CREATE OR REPLACE FUNCTION generate_scancare_receipt_number() RETURNS text LANGUAGE plpgsql AS $$
BEGIN
    RETURN royan_next_receipt_number('SCR');
END $$;
