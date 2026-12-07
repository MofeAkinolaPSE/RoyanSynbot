-- Pharmacy recalls (6 Dec 2026), modelled on ACE's invoice-linked recalls for a hospital: the recalled item is a pharmacy
-- batch (royan_inventory_batches), the "customers" are patients and the "invoices" are the hospital's bills (RHB-/SCB-),
-- Roy Books invoices and Hope's invoices (BL26-...). A recall can be opened from a batch or from an invoice's drug line.
--   royan_recalls                    the recall: drug, batch, reason, severity, status (OPEN / CLOSED / VOID)
--   royan_recall_lines               one per patient invoice that took the batch out: quantity, price, contact, return, credit
--   royan_recall_supplier_returns    stock sent back to the supplier (debit note against their bill when there is one)
-- A batch under an open recall is frozen (status RECALLED): it is skipped when dispensing.

ALTER TABLE royan_inventory_batches ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'AVAILABLE';
ALTER TABLE royan_inventory_batches DROP CONSTRAINT IF EXISTS royan_inventory_batches_status_chk;
ALTER TABLE royan_inventory_batches ADD CONSTRAINT royan_inventory_batches_status_chk
    CHECK (status IN ('AVAILABLE', 'QUARANTINED', 'RECALLED'));

CREATE TABLE IF NOT EXISTS royan_recalls (
    id                 bigserial PRIMARY KEY,
    recall_number      text NOT NULL UNIQUE,
    formulary_id       bigint REFERENCES royan_drug_formulary(id),
    batch_id           bigint REFERENCES royan_inventory_batches(id),
    shelf_batch_id     bigint REFERENCES royan_inventory_batches(id),  -- Hope: the code's shelf record holding the stock (frozen too)
    batch_number       text,
    trace_from         date,                  -- Hope dispensings (batch code only) from this day are traced: the delivery's arrival
    trace_to           date,                  -- ...up to (not including) this day: the next delivery of the same code
    reason             text NOT NULL,
    source             text NOT NULL DEFAULT 'INTERNAL' CHECK (source IN ('MANUFACTURER', 'NAFDAC', 'SUPPLIER', 'INTERNAL', 'PATIENT_COMPLAINT')),
    severity           text NOT NULL DEFAULT 'CLASS_II' CHECK (severity IN ('CLASS_I', 'CLASS_II', 'CLASS_III')),
    status             text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'CLOSED', 'VOID')),
    nafdac_notified_at timestamptz,
    incident_id        uuid,                  -- the Quality & Safety incident it came from / raised
    started_from       text,                  -- 'batch' or the invoice it was opened from, e.g. 'bill:RHB-2026-000012'
    notes              text,
    opened_by          text,
    opened_at          timestamptz NOT NULL DEFAULT now(),
    closed_by          text,
    closed_at          timestamptz,
    void_reason        text,
    voided_by          text,
    voided_at          timestamptz
);
CREATE INDEX IF NOT EXISTS ix_royan_recalls_batch ON royan_recalls (batch_id);
CREATE INDEX IF NOT EXISTS ix_royan_recalls_status ON royan_recalls (status, opened_at DESC);

CREATE TABLE IF NOT EXISTS royan_recall_lines (
    id                bigserial PRIMARY KEY,
    recall_id         bigint NOT NULL REFERENCES royan_recalls(id) ON DELETE CASCADE,
    patient_id        bigint REFERENCES royan_patients(id),
    invoice_kind      text NOT NULL CHECK (invoice_kind IN ('BILL', 'BOOKS', 'HOPE', 'NONE')),
    invoice_id        text,                   -- royan_billing.id / fin_sales_invoices.id / royan_billing_summaries.id
    invoice_number    text,
    invoice_date      date,
    bill_item_id      bigint,                 -- the drug's line on a hospital bill
    dispensing_ids    bigint[] NOT NULL DEFAULT '{}',
    quantity_out      numeric(14,3) NOT NULL DEFAULT 0,
    unit_price        numeric(14,2),
    contact_status    text NOT NULL DEFAULT 'TO_CONTACT'
                      CHECK (contact_status IN ('TO_CONTACT', 'CONTACTED', 'RETURNED', 'UNREACHABLE', 'NOT_NEEDED')),
    quantity_returned numeric(14,3) NOT NULL DEFAULT 0,
    credit_amount     numeric(14,2) NOT NULL DEFAULT 0,
    credit_kind       text,                   -- REDUCTION / REFUND (bill adjustment) / TO_REFUND (Hope invoice, for Finance) / NONE
    adjustment_ids    bigint[] NOT NULL DEFAULT '{}',
    excluded          boolean NOT NULL DEFAULT false,
    exclude_reason    text,
    added_by_hand     boolean NOT NULL DEFAULT false,
    notes             text,
    updated_by        text,
    updated_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_royan_recall_lines_recall ON royan_recall_lines (recall_id);
CREATE INDEX IF NOT EXISTS ix_royan_recall_lines_invoice ON royan_recall_lines (invoice_kind, invoice_id);

CREATE TABLE IF NOT EXISTS royan_recall_supplier_returns (
    id             bigserial PRIMARY KEY,
    recall_id      bigint NOT NULL REFERENCES royan_recalls(id) ON DELETE CASCADE,
    supplier_id    uuid,
    supplier_name  text,
    reference      text,                      -- GRN / supplier invoice / bill the batch came in on
    bill_id        uuid,
    debit_note_id  uuid,
    quantity       numeric(14,3) NOT NULL,
    unit_cost      numeric(14,2),
    note           text,
    created_by     text,
    created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_royan_recall_supplier_returns_recall ON royan_recall_supplier_returns (recall_id);

-- Medication incidents carry the drug, batch and dispensing they are about, so Quality & Safety, Pharmacy QC and a recall
-- can open each other.
ALTER TABLE royan_incident_reports ADD COLUMN IF NOT EXISTS formulary_id   bigint;
ALTER TABLE royan_incident_reports ADD COLUMN IF NOT EXISTS batch_id       bigint;
ALTER TABLE royan_incident_reports ADD COLUMN IF NOT EXISTS dispensing_id  bigint;
ALTER TABLE royan_incident_reports ADD COLUMN IF NOT EXISTS drug_name      text;
ALTER TABLE royan_incident_reports ADD COLUMN IF NOT EXISTS med_error_type text;   -- wrong drug / dose / patient / route / time, omission, ADR, quality defect, near miss
ALTER TABLE royan_incident_reports ADD COLUMN IF NOT EXISTS med_stage      text;   -- prescribing / dispensing / administration / monitoring / storage
ALTER TABLE royan_incident_reports ADD COLUMN IF NOT EXISTS reached_patient boolean;
ALTER TABLE royan_incident_reports ADD COLUMN IF NOT EXISTS recall_id      bigint;
CREATE INDEX IF NOT EXISTS ix_incident_reports_medication ON royan_incident_reports (category, created_at DESC);

-- Tracing a batch to the patients who received it.
CREATE INDEX IF NOT EXISTS ix_royan_dispensing_batch ON royan_dispensing (batch_id) WHERE batch_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS ix_royan_dispensing_formulary_date ON royan_dispensing (formulary_id, dispensed_at);
