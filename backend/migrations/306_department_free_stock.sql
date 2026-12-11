-- Free stock in the department stores, as in the pharmacy (migration 302).
--
-- A supplier's trial or donation of lab reagents, vaccines or consumables is
-- received "free": no invoice, nil cost, and marked so the store and Finance
-- can tell it from stock the hospital paid for.

ALTER TABLE public.royan_department_stock
    ADD COLUMN IF NOT EXISTS is_free boolean NOT NULL DEFAULT false;
