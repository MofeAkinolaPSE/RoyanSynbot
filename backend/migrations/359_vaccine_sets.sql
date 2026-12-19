-- Vaccines given together are charged as one item (client, 19 Dec 2026): the hospital has always billed the newborn's three as
-- BCG-HBV-OPV, the 6, 10 and 14 week injections as PENTA-PCV-IPV and the 9 month ones as MenA-Yellow fever-Measles. Roy added up
-- the single prices instead (12,000 for a newborn in place of 10,000). Re-runnable.
BEGIN;
CREATE TABLE IF NOT EXISTS royan_vaccine_sets (
    id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    service_id bigint NOT NULL UNIQUE,          -- the price-list item the set is charged as
    covers     text[] NOT NULL,                 -- the schedule's vaccine names it pays for, one dose of each
    from_days  integer NOT NULL DEFAULT 0,      -- the child's age in days it applies to
    to_days    integer NOT NULL DEFAULT 5844,
    is_active  boolean NOT NULL DEFAULT true
);
INSERT INTO royan_vaccine_sets (service_id, covers, from_days, to_days)
SELECT s.id, v.covers, v.a, v.b
  FROM (VALUES ('BCG-HBV-OPV VACCINE', ARRAY['BCG','HepB','Polio'], 0, 540),
               ('PENTA-PCV-IPV VACCINE', ARRAY['DTaP-HepB-Hib-IPV','PCV'], 0, 364),
               ('MENINGOCOCCAL A-YELLOW FEVER-MEASLES VACCINE', ARRAY['Yellow Fever','Measles','Meningococcal Conj. ACYW'], 180, 364)) v(name, covers, a, b)
  JOIN royan_service_catalog s ON regexp_replace(upper(trim(s.name)), '[[:space:]]+', ' ', 'g') = v.name AND s.category = 'immunisation'
ON CONFLICT (service_id) DO NOTHING;

-- The cervical cancer vaccine is the one the hospital charges for (70,000 all year); nothing was ever charged as "HPV".
UPDATE royan_vaccine_service_map m SET service_id = c.id, updated_at = now()
  FROM royan_service_catalog h, royan_service_catalog c
 WHERE m.vaccine_name = 'HPV' AND h.id = m.service_id AND upper(trim(h.name)) = 'HPV' AND upper(trim(c.name)) = 'CERVICAL CANCER VACCINE';

-- The front desk may pick any vaccine on the price list for an immunisation visit.
UPDATE royan_visit_purposes SET service_category = 'immunisation' WHERE code = 'immunisation' AND service_category IS NULL;
COMMIT;
