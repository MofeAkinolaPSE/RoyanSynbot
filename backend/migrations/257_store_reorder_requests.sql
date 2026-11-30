-- ============================================================================
-- Reorder queue for the pharmacy and department stores.
--
-- When an item on a store's shelf runs below its reorder level, staff press
-- "Prompt reorder". That creates a request here (one shared queue), which
-- procurement/finance approves and marks ordered. When the delivery arrives it
-- is received: the stock goes onto the store's shelf and — once a supplier and
-- invoice number are given and the store is in the books — a supplier bill is
-- posted in Roy Books that clears goods-received-not-invoiced to payables
-- (bill_id links to it). Nothing hits the accounts until goods arrive.
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.royan_store_reorder_requests (
    id              bigserial PRIMARY KEY,
    department      text NOT NULL,
    item_name       text NOT NULL,
    item_code       text,
    requested_qty   numeric(14,3) NOT NULL,
    unit            text,
    urgency         text NOT NULL DEFAULT 'routine',
    status          text NOT NULL DEFAULT 'requested',
    supplier_name   text,
    supplier_id     uuid,
    notes           text,
    requested_by    text,
    requested_at    timestamptz NOT NULL DEFAULT now(),
    decided_by      text,
    decided_at      timestamptz,
    received_at     timestamptz,
    received_qty    numeric(14,3),
    unit_cost       numeric(14,2),
    bill_id         uuid,
    CONSTRAINT royan_store_reorder_status_chk
        CHECK (status IN ('requested','approved','ordered','received','cancelled')),
    CONSTRAINT royan_store_reorder_urgency_chk
        CHECK (urgency IN ('routine','urgent','stat'))
);

CREATE INDEX IF NOT EXISTS ix_store_reorder_status ON public.royan_store_reorder_requests (status);
CREATE INDEX IF NOT EXISTS ix_store_reorder_dept   ON public.royan_store_reorder_requests (department);
