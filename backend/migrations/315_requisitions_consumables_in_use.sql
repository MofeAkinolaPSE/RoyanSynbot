-- Ward requisitions and consumables in use (pharmacy meeting, Dec 2026).
-- Nurses ask the pharmacy for what the ward needs in the app (not on paper): the pharmacy is told, issues it from its
-- shelf and records who collected it. An item for a named patient is given to that patient and billed on their visit;
-- an item for the ward's own use (Dettol, hydrogen peroxide, povidone, plaster...) is not charged to anyone - the
-- whole container is "opened / in use" in that department at what it cost, so the hospital sees what each department
-- spends on consumables.

-- Whether a product is charged to the patient it is used on (the ward's antiseptics and plasters are not).
ALTER TABLE royan_drug_formulary ADD COLUMN IF NOT EXISTS charge_to_patient boolean NOT NULL DEFAULT true;
UPDATE royan_drug_formulary SET charge_to_patient = false
WHERE charge_to_patient AND generic_name ~* '(dettol|hydrogen peroxide|povidone|savlon|methylated spirit|^spirit|izal|jik|hand sanitiz|cotton wool|plaster)';

CREATE TABLE IF NOT EXISTS royan_requisitions (
    id                bigserial PRIMARY KEY,
    department        text NOT NULL DEFAULT 'WARD',      -- the store / unit asking (royan_stores.code)
    ward_name         text,                              -- e.g. "Male ward", free text
    urgency           text NOT NULL DEFAULT 'routine' CHECK (urgency IN ('routine', 'urgent', 'stat')),
    status            text NOT NULL DEFAULT 'requested' CHECK (status IN ('requested', 'part_issued', 'issued', 'cancelled')),
    notes             text,
    requested_by      text,                              -- user id
    requested_by_name text,
    requested_at      timestamptz NOT NULL DEFAULT now(),
    issued_by         text,
    issued_at         timestamptz,
    collected_by      text,
    cancelled_reason  text
);
CREATE INDEX IF NOT EXISTS ix_requisitions_status ON royan_requisitions (status, requested_at DESC);

CREATE TABLE IF NOT EXISTS royan_requisition_lines (
    id              bigserial PRIMARY KEY,
    requisition_id  bigint NOT NULL REFERENCES royan_requisitions(id) ON DELETE CASCADE,
    formulary_id    bigint,
    item_name       text NOT NULL,
    quantity        numeric(14,3) NOT NULL CHECK (quantity > 0),
    unit            text,
    patient_id      bigint,                              -- for a named patient (charged on their visit)
    encounter_id    bigint,
    charge_patient  boolean NOT NULL DEFAULT false,
    qty_issued      numeric(14,3) NOT NULL DEFAULT 0,
    unit_price      numeric(14,2),                       -- what the patient is charged per unit
    cost_value      numeric(14,2),                       -- what it cost the pharmacy
    note            text
);
CREATE INDEX IF NOT EXISTS ix_requisition_lines_req ON royan_requisition_lines (requisition_id);
CREATE INDEX IF NOT EXISTS ix_requisition_lines_enc ON royan_requisition_lines (encounter_id) WHERE encounter_id IS NOT NULL;

-- The patient's copy of an issue is a dispensing record (stock, cost of drugs, the patient's medication history).
ALTER TABLE royan_dispensing ADD COLUMN IF NOT EXISTS requisition_line_id bigint;

-- Containers opened for a department's own use: expensed at cost when they leave the pharmacy.
CREATE TABLE IF NOT EXISTS royan_consumables_in_use (
    id                   bigserial PRIMARY KEY,
    department           text NOT NULL,
    ward_name            text,
    formulary_id         bigint,
    item_name            text NOT NULL,
    quantity             numeric(14,3) NOT NULL CHECK (quantity > 0),
    unit                 text,
    unit_cost            numeric(14,2) NOT NULL DEFAULT 0,
    value                numeric(14,2) NOT NULL DEFAULT 0,
    batch_id             bigint,
    batch_number         text,
    expiry_date          date,
    requisition_line_id  bigint,
    issued_by            text,
    collected_by         text,
    opened_at            timestamptz NOT NULL DEFAULT now(),
    finished_at          timestamptz,
    finished_by          text,
    notes                text
);
CREATE INDEX IF NOT EXISTS ix_consumables_in_use_dept ON royan_consumables_in_use (department, opened_at DESC);
