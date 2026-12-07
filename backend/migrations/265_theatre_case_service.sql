-- Procedures as a doctor's plan (user, 5 Dec 2026): the doctor picks the procedure in the consultation's Plan; it is
-- booked as a theatre case and billed like any other order. The case records which priced catalogue service was
-- picked (royan_service_catalog, category procedure - the surgery catalogue has no prices), so the bill is exact.
ALTER TABLE royan_theatre_cases ADD COLUMN IF NOT EXISTS service_id bigint REFERENCES royan_service_catalog(id);
