-- Finance meeting, 9 Dec 2026: an expense paid from Purchases & Payables carries its receipt / invoice (photo or PDF).
CREATE TABLE IF NOT EXISTS fin_document_files (
    id            bigserial PRIMARY KEY,
    legal_entity_id uuid NOT NULL,
    doc_type      text NOT NULL,      -- SUPPLIER_BILL | CASH_VOUCHER
    doc_id        text NOT NULL,
    filename      text NOT NULL,
    content_type  text NOT NULL,
    data          bytea NOT NULL,
    size_bytes    integer NOT NULL,
    uploaded_by   text,
    uploaded_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS fin_document_files_doc ON fin_document_files (doc_type, doc_id);
