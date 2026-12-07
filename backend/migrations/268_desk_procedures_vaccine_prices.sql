-- Client follow-up on 3.1 (5 Dec):
-- 1. The front desk can check a patient in for a procedure again, but only from a short list finance keeps on the
--    fee schedule page (circumcision and wound dressing to start). Wound dressing becomes one of those procedures
--    instead of its own visit type.
-- 2. Vaccine prices are set from the Immunisation page and the immunisation store (see /mch/vaccine-prices); every
--    change is kept here so finance can see who changed a price and when.
ALTER TABLE royan_visit_purposes ADD COLUMN IF NOT EXISTS desk_service_ids bigint[];

UPDATE royan_visit_purposes
   SET is_active = true, label = 'Procedure', updated_at = now(),
       description = 'Circumcision, wound dressing and the other procedures on the front desk list',
       desk_service_ids = (SELECT array_agg(id ORDER BY name) FROM royan_service_catalog
                            WHERE COALESCE(is_active, true)
                              AND upper(name) IN ('CIRCUMCISION NEWBORN', 'MINOR WOUND DRESSING PER DAY', 'MAJOR WOUND DRESSING PER DAY'))
 WHERE code = 'procedure' AND desk_service_ids IS NULL;

UPDATE royan_visit_purposes SET is_active = false, updated_at = now() WHERE code = 'dressing';

CREATE TABLE IF NOT EXISTS royan_service_price_changes (
    id          bigserial PRIMARY KEY,
    service_id  bigint NOT NULL REFERENCES royan_service_catalog(id),
    old_price   numeric,
    new_price   numeric NOT NULL,
    reason      text,
    changed_by  text,
    changed_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS royan_service_price_changes_service_idx ON royan_service_price_changes (service_id, changed_at DESC);
