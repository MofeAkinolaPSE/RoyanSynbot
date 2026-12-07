-- Cashier end of day (6 Dec 2026, tracker 6.4, recording 157): each cashier counts what they took (cash in the drawer,
-- POS slips, transfers) against what the system says they received that day, and submits the count. Accounts
-- reviews it. The expected figures are worked out from the payments themselves (royan_payments, card top-ups in
-- fin_customer_receipts, refunds in royan_bill_adjustments) and frozen here at the moment of closing, so a later
-- void shows as a difference instead of silently changing a closed day.
CREATE TABLE IF NOT EXISTS royan_cashier_day_closes (
    id            bigserial PRIMARY KEY,
    cashier       text NOT NULL,                -- royan_users.id (the received_by on the payments)
    day           date NOT NULL,                -- Lagos calendar day
    expected      jsonb NOT NULL,               -- {cash, pos, transfer, other} the system expected in hand
    counted       jsonb NOT NULL,               -- {cash, pos, transfer, other} the cashier counted
    variance      numeric(14,2) NOT NULL,       -- counted total less expected total (negative = short)
    note          text,
    status        text NOT NULL DEFAULT 'SUBMITTED',
    closed_at     timestamptz NOT NULL DEFAULT now(),
    reviewed_by   text,
    reviewed_at   timestamptz,
    review_note   text,
    CONSTRAINT royan_cashier_day_closes_status_chk CHECK (status IN ('SUBMITTED', 'QUERIED', 'REVIEWED')),
    CONSTRAINT royan_cashier_day_closes_uniq UNIQUE (cashier, day)
);
CREATE INDEX IF NOT EXISTS royan_cashier_day_closes_day_idx ON royan_cashier_day_closes (day DESC);

-- The day's payments per cashier are read by Lagos date.
CREATE INDEX IF NOT EXISTS royan_payments_received_day_idx
    ON royan_payments (((received_at AT TIME ZONE 'Africa/Lagos')::date), received_by);
