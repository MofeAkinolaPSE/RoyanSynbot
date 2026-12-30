-- Money left on a patient's card in Hope (client, 30 Dec 2026). Hope's card ledger (royan_patient_card_transactions) shows
-- what was loaded, paid from the card and refunded up to the switch, but it may be history: the money may have been
-- used or refunded in a way Hope did not record. So nothing is carried over by itself. The Hope balance shows on the
-- patient card as "to check"; finance, billing or the cashier asks the patient and decides: bring it onto the card
-- (a receipt in Roy Books against opening balance equity, no money received today) or mark it as already used. Each
-- decision is kept here with who, when and why; an undone decision stays, marked undone.
CREATE TABLE IF NOT EXISTS royan_hope_card_checks (
    id              BIGSERIAL PRIMARY KEY,
    patient_id      BIGINT NOT NULL REFERENCES royan_patients(id),
    hope_balance    NUMERIC(16,2) NOT NULL,
    decision        TEXT NOT NULL CHECK (decision IN ('on_card', 'cleared')),
    amount          NUMERIC(16,2) NOT NULL DEFAULT 0 CHECK (amount >= 0),
    reason          TEXT NOT NULL,
    receipt_id      TEXT,
    receipt_number  TEXT,
    decided_by      TEXT,
    decided_by_name TEXT,
    decided_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    undone_at       TIMESTAMPTZ,
    undone_by_name  TEXT,
    undo_reason     TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_royan_hope_card_checks_live ON royan_hope_card_checks (patient_id) WHERE undone_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_royan_patient_card_tx_patient ON royan_patient_card_transactions (patient_id);
