-- 8.7 Requests to finance: equipment and items, with the quotation attached (rec 152).
--
-- The QA manager (and any department) asked for "a page where I can request and get finance ... to make requests for
-- equipments, so that finance can see it", instead of handing the quotation over on paper. "Could be anything":
-- equipment, furniture, a replacement part, supplies, a service.
--
-- A request: what is needed (one or more lines with quantity and estimated unit cost), why, for which department, how
-- urgently, and by when. Quotations (and later the invoice / receipt / delivery note, or a photo of the broken item) are
-- uploaded with it and kept in the database, like inspection photos. It can point at the record that caused it: a
-- repair job, a corrective action, an inspection finding or an audit.
--
--   submitted -> (info_requested <-> submitted) -> approved | rejected -> ordered -> delivered
--   cancelled: by the requester at any point before it is ordered.
--
-- Finance (and management, admin) decide: approve (the amount, and which quotation), ask a question, or decline with a
-- reason; then record that it was ordered / paid and, when it arrives, the requester (or finance) marks it delivered.
-- Every step, and every message between the two sides, is kept on the request's thread.

CREATE TABLE IF NOT EXISTS royan_finance_requests (
    id                bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    ref               text UNIQUE,                                   -- REQ-YYYY-NNNN
    title             text        NOT NULL,
    category          text        NOT NULL DEFAULT 'equipment',
    department        text        NOT NULL,
    urgency           text        NOT NULL DEFAULT 'routine' CHECK (urgency IN ('routine', 'urgent', 'emergency')),
    needed_by         date,
    items             jsonb       NOT NULL DEFAULT '[]',             -- [{description, quantity, unit, unit_cost}]
    estimated_total   numeric(14,2) NOT NULL DEFAULT 0,
    justification     text        NOT NULL,
    source_type       text,                                          -- maintenance | capa | finding | audit
    source_id         text,
    source_label      text,
    status            text        NOT NULL DEFAULT 'submitted'
                      CHECK (status IN ('submitted', 'info_requested', 'approved', 'rejected', 'ordered', 'delivered', 'cancelled')),
    requested_by      text        NOT NULL,                          -- royan_users.id
    requester_name    text        NOT NULL,
    decided_by        text,
    decided_by_name   text,
    decided_at        timestamptz,
    decision_note     text,
    approved_amount   numeric(14,2),
    chosen_file_id    bigint,                                        -- the quotation finance went with
    supplier          text,
    order_ref         text,                                          -- PO / payment / voucher reference
    ordered_at        timestamptz,
    delivered_at      timestamptz,
    delivered_note    text,
    reminded_at       timestamptz,                                   -- finance told it has waited too long (once)
    created_at        timestamptz NOT NULL DEFAULT now(),
    updated_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_finance_requests_status ON royan_finance_requests (status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_finance_requests_requester ON royan_finance_requests (requested_by, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_finance_requests_source ON royan_finance_requests (source_type, source_id);

CREATE TABLE IF NOT EXISTS royan_finance_request_files (
    id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    request_id       bigint      NOT NULL REFERENCES royan_finance_requests(id) ON DELETE CASCADE,
    kind             text        NOT NULL DEFAULT 'quotation' CHECK (kind IN ('quotation', 'invoice', 'receipt', 'delivery', 'photo', 'other')),
    supplier         text,
    amount           numeric(14,2),
    file             bytea       NOT NULL,
    filename         text        NOT NULL,
    mime             text        NOT NULL,
    size_bytes       integer     NOT NULL,
    uploaded_by      text,
    uploaded_by_name text,
    uploaded_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_finance_request_files ON royan_finance_request_files (request_id);

CREATE TABLE IF NOT EXISTS royan_finance_request_events (
    id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    request_id  bigint      NOT NULL REFERENCES royan_finance_requests(id) ON DELETE CASCADE,
    action      text        NOT NULL,      -- submitted, message, info_requested, replied, approved, rejected, ordered, delivered, cancelled, file, edited
    note        text,
    by_user     text,
    by_name     text,
    by_finance  boolean     NOT NULL DEFAULT false,
    at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_finance_request_events ON royan_finance_request_events (request_id, at);
