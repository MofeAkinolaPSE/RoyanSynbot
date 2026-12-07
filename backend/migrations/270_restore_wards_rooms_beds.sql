-- Item 3.5 (verify the "waiting for admission" card): the go-live database has no wards, rooms or beds
-- (royan_wards / royan_rooms / royan_beds are empty in synbot_health_ready_20261202.dump), so a nurse could not admit
-- anyone - the card's bed list was always empty, and the Wards page had nothing to show.
--
-- This loads Royan's ward set-up exactly as Hope holds it (Hope export 1 Dec 2026: `wards`, `rooms`, `beds`):
--     First Floor         8 rooms, 10 beds   Room101-108 (Room104 and Room106 have 2 beds)
--     Ground Floor        5 rooms, 12 beds   General ward R1/R2 (3 each), Room1-3 (2 each)
--     Stepdown Unit       1 room,   1 bed
--     NEONATAL            2 rooms,  7 beds   Neonatal (4), Neonatal Incubator (3)
--     COT/Mothersbedside  1 room,   7 beds   Cot (Hope lists 10; beds 8-10 are switched off there)
-- Each room's nightly price comes from the ward price list (Room101 = ₦30,000 ...). Who is in each bed is NOT loaded
-- here: occupancy is taken at cut-over from a fresh Hope export, so nobody is charged for a bed they have left.
-- Idempotent: nothing is created twice and nothing existing is changed.
BEGIN;

CREATE TEMP TABLE hope_rooms (ward text, ward_type text, floor text, room text, code text, beds int) ON COMMIT DROP;
INSERT INTO hope_rooms VALUES
  ('First Floor', 'general', 'First floor', 'Room101', 'R', 1),
  ('First Floor', 'general', 'First floor', 'Room102', 'R2', 1),
  ('First Floor', 'general', 'First floor', 'Room103', 'R3', 1),
  ('First Floor', 'general', 'First floor', 'Room104', 'R4', 2),
  ('First Floor', 'general', 'First floor', 'Room105', 'R5', 1),
  ('First Floor', 'general', 'First floor', 'Room106', 'R6', 2),
  ('First Floor', 'general', 'First floor', 'Room107', 'R7', 1),
  ('First Floor', 'general', 'First floor', 'Room108', 'R8', 1),
  ('Ground Floor', 'general', 'Ground floor', 'General ward R1', 'GW1', 3),
  ('Ground Floor', 'general', 'Ground floor', 'General ward R2', 'GW2', 3),
  ('Ground Floor', 'general', 'Ground floor', 'Room1', 'R1', 2),
  ('Ground Floor', 'general', 'Ground floor', 'Room2', 'R2', 2),
  ('Ground Floor', 'general', 'Ground floor', 'Room3', 'R3', 2),
  ('Stepdown Unit', 'icu', NULL, 'Stepdown Unit', 'SU1', 1),
  ('NEONATAL', 'paediatric', NULL, 'Neonatal', 'NR', 4),
  ('NEONATAL', 'paediatric', NULL, 'Neonatal Incubator', 'NI', 3),
  ('COT/Mothersbedside', 'maternity', NULL, 'Cot', 'Cot', 7);

INSERT INTO royan_wards (name, ward_type, floor, notes)
SELECT DISTINCT h.ward, h.ward_type, h.floor, 'From Hope (migration 270)'
FROM hope_rooms h
WHERE NOT EXISTS (SELECT 1 FROM royan_wards w WHERE lower(btrim(w.name)) = lower(h.ward));

INSERT INTO royan_rooms (ward_id, name, room_type, notes)
SELECT w.id, h.room, CASE WHEN h.beds = 1 THEN 'private' ELSE 'shared' END, 'Hope code ' || h.code
FROM hope_rooms h JOIN royan_wards w ON lower(btrim(w.name)) = lower(h.ward)
ON CONFLICT DO NOTHING;

UPDATE royan_rooms r
SET daily_rate = s.base_price, updated_at = now()
FROM royan_service_catalog s
WHERE s.category = 'ward' AND s.base_price > 0
  AND replace(lower(btrim(s.name)), ' ', '') = replace(lower(btrim(r.name)), ' ', '')
  AND r.daily_rate IS NULL;

INSERT INTO royan_beds (ward_id, room_id, bed_number, bed_type, status)
SELECT r.ward_id, r.id, n::text,
       CASE h.ward_type WHEN 'icu' THEN 'icu' WHEN 'maternity' THEN 'maternity' ELSE 'standard' END, 'available'
FROM hope_rooms h
JOIN royan_wards w ON lower(btrim(w.name)) = lower(h.ward)
JOIN royan_rooms r ON r.ward_id = w.id AND lower(btrim(r.name)) = lower(h.room)
CROSS JOIN LATERAL generate_series(1, h.beds) AS n
WHERE NOT EXISTS (SELECT 1 FROM royan_beds b WHERE b.room_id = r.id AND btrim(b.bed_number) = n::text)
ON CONFLICT DO NOTHING;

UPDATE royan_wards w SET total_beds = (SELECT count(*) FROM royan_beds b WHERE b.ward_id = w.id)
WHERE total_beds = 0;

COMMIT;
