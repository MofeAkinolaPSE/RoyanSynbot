-- P13(c): manufacturing date on pharmacy batches.
-- Mirrors 256 for department stock (royan_department_stock.manufacture_date).
-- Nullable: legacy and Hope-migrated batches never carried a made-on date.
ALTER TABLE royan_inventory_batches ADD COLUMN IF NOT EXISTS manufacture_date date;
