-- Imported (Hope) encounters carry their real dates.
--
-- The import created every Hope encounter, and one extra "encounter" per bill,
-- pharmacy issue and lab order, stamped with the moment of import (1 Dec 2026).
-- The PCE then showed every past visit on that day. The real dates survive on
-- the records inside each encounter, so each one takes:
--   records    the earliest bill / prescription / lab order / note / vitals in it
--   matched    (a Hope visit with nothing inside) the day this patient was billed,
--              dispensed or tested, when that falls within 3 days of where the
--              visit's Hope number places it
--   estimated  otherwise, the date of the nearest dated Hope visit by number
--              (Hope numbered visits in order; shown as approximate)
-- The import time is kept in imported_at, so this can be reversed:
--   UPDATE royan_encounters SET created_at = imported_at WHERE imported_at IS NOT NULL;
-- Native encounters (external_source IS NULL) are never touched. Runs once:
-- rows already carrying imported_at are skipped.

ALTER TABLE royan_encounters ADD COLUMN IF NOT EXISTS imported_at timestamptz;
ALTER TABLE royan_encounters ADD COLUMN IF NOT EXISTS date_source text;

SET LOCAL statement_timeout = 0;

-- Temp tables are plain session tables (not ON COMMIT DROP): a fresh server's
-- initdb runs this file statement by statement, where ON COMMIT DROP tables
-- vanish before the next statement reads them.

-- 1. From the records inside the encounter. A record counts when it is dated
-- before the encounter was imported (any import date, not only 1 Dec): rows the
-- import itself stamped come after that moment.
DROP TABLE IF EXISTS _real;
CREATE TEMP TABLE _real AS
SELECT x.encounter_id, min(x.ts) AS real_at FROM (
    SELECT encounter_id, billed_at AS ts FROM royan_billing WHERE encounter_id IS NOT NULL
    UNION ALL SELECT encounter_id, prescribed_at FROM royan_prescriptions WHERE encounter_id IS NOT NULL
    UNION ALL SELECT encounter_id, ordered_at FROM royan_lab_orders WHERE encounter_id IS NOT NULL
    UNION ALL SELECT encounter_id, created_at FROM royan_encounter_notes WHERE encounter_id IS NOT NULL
    UNION ALL SELECT encounter_id, recorded_at FROM royan_vitals WHERE encounter_id IS NOT NULL
    UNION ALL SELECT encounter_id, coalesce(ordered_at, order_date::timestamptz) FROM royan_radiology_orders WHERE encounter_id IS NOT NULL
) x
JOIN royan_encounters e ON e.id = x.encounter_id
WHERE x.ts IS NOT NULL AND x.ts < e.created_at
  AND e.external_source = 'hope' AND e.imported_at IS NULL
GROUP BY x.encounter_id;

UPDATE royan_encounters e
   SET imported_at = e.created_at, created_at = r.real_at, date_source = 'records'
  FROM _real r
 WHERE r.encounter_id = e.id AND e.external_source = 'hope' AND e.imported_at IS NULL;

CREATE INDEX IF NOT EXISTS ix_encounters_patient_created ON royan_encounters (patient_id, created_at DESC);

-- 2. Hope visits with nothing inside: place by Hope number, then snap to a real day for the patient.
DROP TABLE IF EXISTS _dated;
CREATE TEMP TABLE _dated AS
SELECT external_id::bigint AS hid, created_at FROM royan_encounters
 WHERE external_source = 'hope' AND external_id ~ '^[0-9]+$' AND date_source = 'records';
CREATE INDEX ON _dated (hid);

DROP TABLE IF EXISTS _guess;
CREATE TEMP TABLE _guess AS
SELECT u.id, u.patient_id,
       CASE WHEN lo.created_at IS NULL THEN hi.created_at
            WHEN hi.created_at IS NULL THEN lo.created_at
            ELSE least(lo.created_at, hi.created_at) END AS guess
  FROM royan_encounters u
  LEFT JOIN LATERAL (SELECT created_at FROM _dated d WHERE d.hid < u.external_id::bigint ORDER BY d.hid DESC LIMIT 1) lo ON true
  LEFT JOIN LATERAL (SELECT created_at FROM _dated d WHERE d.hid > u.external_id::bigint ORDER BY d.hid LIMIT 1) hi ON true
 WHERE u.external_source = 'hope' AND u.external_id ~ '^[0-9]+$' AND u.imported_at IS NULL;

DROP TABLE IF EXISTS _placed;
CREATE TEMP TABLE _placed AS
SELECT g.id, coalesce(m.at, g.guess) AS at, CASE WHEN m.at IS NOT NULL THEN 'matched' ELSE 'estimated' END AS src
  FROM _guess g
  LEFT JOIN LATERAL (
        SELECT f.created_at AS at FROM royan_encounters f
         WHERE f.patient_id = g.patient_id AND f.external_source = 'hope' AND f.date_source = 'records'
           AND f.created_at BETWEEN g.guess - interval '3 days' AND g.guess + interval '3 days'
         ORDER BY abs(extract(epoch FROM f.created_at - g.guess)) LIMIT 1) m ON true
 WHERE g.guess IS NOT NULL;

UPDATE royan_encounters e
   SET imported_at = e.created_at, created_at = p.at, date_source = p.src
  FROM _placed p
 WHERE p.id = e.id AND e.imported_at IS NULL;

