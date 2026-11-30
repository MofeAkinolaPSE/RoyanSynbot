-- ============================================================================
-- Add a manufacturing date to department-store stock.
--
-- Department stores (lab reagents, vaccines, ward/urology consumables) record
-- an expiry date per batch but not when the batch was made. Stores asked for
-- the manufacturing date when a delivery is received, so a batch can be read
-- the way a product label reads (made → expires) and shelf-life is visible.
-- Nullable: historical Hope-imported rows have no manufacturing date, and it
-- stays optional on entry.
-- ============================================================================

ALTER TABLE public.royan_department_stock
    ADD COLUMN IF NOT EXISTS manufacture_date date;
