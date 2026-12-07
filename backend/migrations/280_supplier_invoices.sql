-- Item 6.1 (rec 160, walkthrough): the supplier's invoice is recorded where the stock is received - a store reorder or a
-- pharmacy delivery - with its number, date, amount, supplier and a scan/photo. When the store is in the books it
-- becomes a supplier bill in Purchases & Payables at once (bill_id); otherwise it waits for Finance, file included.
-- Files live in the database, like the signatures (243), so the one database backup carries them.
CREATE TABLE IF NOT EXISTS royan_supplier_invoices (
    id               bigserial PRIMARY KEY,
    department       text NOT NULL,                      -- PHARMACY, LAB, UROLOGY ...
    source_type      text NOT NULL,                      -- STORE_REORDER | PHARMACY_BATCH
    source_id        text NOT NULL,                      -- reorder id / pharmacy batch id
    supplier_id      uuid,                               -- suppliers.id (needed for a bill)
    supplier_name    text NOT NULL,
    invoice_number   text NOT NULL,
    invoice_date     date NOT NULL,
    amount           numeric(14, 2) NOT NULL CHECK (amount > 0),
    goods_value      numeric(14, 2),                     -- quantity x unit cost received
    bill_id          uuid REFERENCES fin_supplier_bills(id) ON DELETE SET NULL,
    status           text NOT NULL DEFAULT 'AWAITING_FINANCE',   -- BILLED | AWAITING_FINANCE
    status_note      text,
    item_summary     text,
    created_by       text,
    created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_supplier_invoices_status ON royan_supplier_invoices (status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_supplier_invoices_source ON royan_supplier_invoices (source_type, source_id);
CREATE INDEX IF NOT EXISTS idx_supplier_invoices_bill ON royan_supplier_invoices (bill_id) WHERE bill_id IS NOT NULL;
-- one supplier invoice is recorded once (spaces, dashes and case ignored)
CREATE UNIQUE INDEX IF NOT EXISTS uq_supplier_invoices_number ON royan_supplier_invoices
    (lower(supplier_name), lower(regexp_replace(invoice_number, '[^[:alnum:]]', '', 'g')));

CREATE TABLE IF NOT EXISTS royan_supplier_invoice_files (
    id            bigserial PRIMARY KEY,
    invoice_id    bigint NOT NULL REFERENCES royan_supplier_invoices(id) ON DELETE CASCADE,
    filename      text NOT NULL,
    content_type  text NOT NULL,
    size_bytes    integer NOT NULL,
    content       bytea NOT NULL,
    uploaded_by   text,
    created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_supplier_invoice_files_invoice ON royan_supplier_invoice_files (invoice_id);
