-- Refunds the cashier starts and the accounts team pays (client, 26 Dec 2026): the cashier sees every patient owed money
-- back in one place, finance is told, pays it and marks it done; it then posts to the books and clears from both lists.
CREATE TABLE IF NOT EXISTS royan_refunds (
    id              BIGSERIAL PRIMARY KEY,
    billing_id      BIGINT REFERENCES royan_billing(id),
    patient_id      BIGINT REFERENCES royan_patients(id),
    amount          NUMERIC(14,2) NOT NULL CHECK (amount > 0),
    lines           JSONB NOT NULL DEFAULT '[]'::jsonb,       -- [{bill_item_id, description, quantity, amount}]
    reduce_charge   BOOLEAN NOT NULL DEFAULT TRUE,             -- the charge comes down first (false: money paid over the bill)
    reason          TEXT NOT NULL,
    source          TEXT NOT NULL DEFAULT 'cashier',           -- cashier | pharmacy | ward | overpaid
    source_key      TEXT,
    status          TEXT NOT NULL DEFAULT 'requested' CHECK (status IN ('suggested', 'requested', 'refunded', 'declined', 'dismissed')),
    requested_by    TEXT,
    requested_at    TIMESTAMPTZ,
    decided_by      TEXT,
    decided_at      TIMESTAMPTZ,
    decision_note   TEXT,
    method          TEXT,
    reference       TEXT,
    adjustment_ids  JSONB NOT NULL DEFAULT '[]'::jsonb,
    created_by      TEXT,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_royan_refunds_status ON royan_refunds (status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_royan_refunds_bill ON royan_refunds (billing_id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_royan_refunds_source ON royan_refunds (source, source_key) WHERE source_key IS NOT NULL;
