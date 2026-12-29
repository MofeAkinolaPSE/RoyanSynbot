-- The imprest (client, 29 Dec 2026): the hospital's petty-cash float, kept by the admin officer. Small cash spends
-- (recharge card, transport, fuel...) are entered as they happen and post at once to their expense account in Roy
-- Books (a spend voucher out of the petty-cash account). When the float runs low the spends are retired: the MD
-- approves the retirement and the float is topped back up from the account chosen (a transfer voucher).
-- The old monthly Excel sheets are kept as history, to view and report on; they are not posted.

CREATE TABLE IF NOT EXISTS fin_imprests (
    id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    legal_entity_id  uuid NOT NULL REFERENCES fin_legal_entities(id),
    name             text NOT NULL DEFAULT 'Hospital imprest',
    bank_account_id  uuid NOT NULL REFERENCES fin_bank_accounts(id),       -- the petty-cash account the cash sits in
    topup_from_id    uuid REFERENCES fin_bank_accounts(id),                -- where top-ups usually come from
    float_amount     numeric(14, 2) NOT NULL DEFAULT 200000,
    warn_below       numeric(14, 2) NOT NULL DEFAULT 20000,
    spend_limit      numeric(14, 2),                                       -- one spend above this is refused (pay it by bank)
    custodians       text[] NOT NULL DEFAULT '{}',                         -- user ids: they enter spends and retire
    approvers        text[] NOT NULL DEFAULT '{}',                         -- user ids: they approve retirements (the MD)
    start_date       date NOT NULL DEFAULT CURRENT_DATE,                   -- the first day run in Roy
    status           text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'CLOSED')),
    created_by       text,
    created_at       timestamptz NOT NULL DEFAULT now(),
    updated_at       timestamptz NOT NULL DEFAULT now()
);

-- What the money can be spent on: the drop-down, each with its expense account and words that suggest it.
CREATE TABLE IF NOT EXISTS fin_imprest_types (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    imprest_id  uuid NOT NULL REFERENCES fin_imprests(id) ON DELETE CASCADE,
    name        text NOT NULL,
    account_id  uuid REFERENCES fin_accounts(id),
    keywords    text[] NOT NULL DEFAULT '{}',
    is_refund   boolean NOT NULL DEFAULT false,      -- a patient refund: paid through Refunds, from the imprest cash
    sort        int NOT NULL DEFAULT 100,
    is_active   boolean NOT NULL DEFAULT true,
    UNIQUE (imprest_id, name)
);

CREATE TABLE IF NOT EXISTS fin_imprest_retirements (
    id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    imprest_id        uuid NOT NULL REFERENCES fin_imprests(id),
    number            text NOT NULL,
    status            text NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted', 'approved', 'rejected')),
    total             numeric(14, 2) NOT NULL,
    entries           int NOT NULL,
    first_date        date,
    last_date         date,
    balance_before    numeric(14, 2),
    topup_amount      numeric(14, 2),
    topup_from_id     uuid REFERENCES fin_bank_accounts(id),
    note              text,
    submitted_by      text,
    submitted_at      timestamptz NOT NULL DEFAULT now(),
    decided_by        text,
    decided_at        timestamptz,
    decision_note     text,
    voucher_id        uuid
);

-- The cash book: every movement of the float, as the Excel sheet had it.
CREATE TABLE IF NOT EXISTS fin_imprest_entries (
    id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    imprest_id     uuid NOT NULL REFERENCES fin_imprests(id),
    entry_date     date NOT NULL,
    kind           text NOT NULL CHECK (kind IN ('opening', 'spend', 'refund', 'topup')),
    type_id        uuid REFERENCES fin_imprest_types(id),
    description    text NOT NULL,
    amount         numeric(14, 2) NOT NULL CHECK (amount > 0),
    patient_id     bigint,
    refund_id      bigint,
    receipt_ref    text,
    retirement_id  uuid REFERENCES fin_imprest_retirements(id),
    voucher_id     uuid,                              -- the Roy Books voucher it posted (none for a refund: Refunds posts it)
    status         text NOT NULL DEFAULT 'posted' CHECK (status IN ('posted', 'void')),
    void_reason    text,
    voided_by      text,
    voided_at      timestamptz,
    created_by     text,
    created_by_name text,
    created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_imprest_entries_book ON fin_imprest_entries (imprest_id, entry_date, created_at);
CREATE INDEX IF NOT EXISTS ix_imprest_entries_open ON fin_imprest_entries (imprest_id) WHERE retirement_id IS NULL AND status = 'posted';

-- The old monthly sheets (IMPREST RETIREMENT CHART), kept to view and report on. Not posted.
CREATE TABLE IF NOT EXISTS fin_imprest_history (
    id             bigserial PRIMARY KEY,
    imprest_id     uuid NOT NULL REFERENCES fin_imprests(id) ON DELETE CASCADE,
    sheet          text NOT NULL,
    month          date NOT NULL,              -- first day of the sheet's month
    row_no         int NOT NULL,
    entry_date     date,
    description    text,
    amount         numeric(14, 2),             -- daily imprest (spent)
    reimbursement  numeric(14, 2),             -- the float before it
    balance        numeric(14, 2),
    retirement     numeric(14, 2),             -- a retirement total written on this row
    type_id        uuid REFERENCES fin_imprest_types(id),
    batch          text NOT NULL,
    imported_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_imprest_history_month ON fin_imprest_history (imprest_id, month);
