-- Department stores tied to the work (client, 23 Dec 2026).
--  1. What a service uses from a store (urology's first): when the service is charged to a patient, the items come off
--     the store's shelf by themselves, and go back if the charge is taken off. Like the lab's tests (royan_test_items).
--  2. The pharmacy items each department uses: the pharmacy keeps them, the department sees them in its store.
--  3. Scancare keeps its own store, for Scancare's books.
BEGIN;

CREATE TABLE IF NOT EXISTS royan_service_items (
    id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    service_id  bigint NOT NULL REFERENCES royan_service_catalog(id) ON DELETE CASCADE,
    department  text NOT NULL,
    item_name   text NOT NULL,
    quantity    numeric(14,3) NOT NULL DEFAULT 1 CHECK (quantity > 0),
    status      text NOT NULL DEFAULT 'agreed' CHECK (status IN ('agreed', 'off')),
    since       timestamptz NOT NULL DEFAULT now(),     -- charges from then on take the item
    decided_by  text,
    decided_at  timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS royan_service_items_one ON royan_service_items (service_id, department, upper(item_name));

ALTER TABLE royan_store_item_uses ADD COLUMN IF NOT EXISTS bill_item_id bigint;
CREATE INDEX IF NOT EXISTS royan_store_item_uses_bill_item ON royan_store_item_uses (bill_item_id) WHERE bill_item_id IS NOT NULL;
ALTER TABLE royan_store_item_uses DROP CONSTRAINT IF EXISTS royan_store_item_uses_status_check;
ALTER TABLE royan_store_item_uses ADD CONSTRAINT royan_store_item_uses_status_check CHECK (status IN ('taken', 'none_left', 'returned'));

CREATE TABLE IF NOT EXISTS royan_pharmacy_item_departments (
    formulary_id bigint NOT NULL REFERENCES royan_drug_formulary(id) ON DELETE CASCADE,
    department   text NOT NULL,
    source       text NOT NULL CHECK (source IN ('use', 'name', 'hope', 'set')),
    why          text,
    status       text NOT NULL DEFAULT 'suggested' CHECK (status IN ('suggested', 'agreed', 'off')),
    decided_by   text,
    decided_at   timestamptz,
    updated_at   timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (formulary_id, department)
);

INSERT INTO royan_stores (code, name, sort, is_active) VALUES ('SCANCARE', 'Scancare', 9, true) ON CONFLICT DO NOTHING;

COMMIT;
