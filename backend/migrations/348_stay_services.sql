-- Client, 18 Dec 2026: the daily nursing fee goes on an admitted patient's bill by itself, and the patient's page asks about
-- oxygen or a specialist named in the notes. This keeps the answers (not used, did not come) and the cashier's choice to stop or
-- start the nursing fee for one stay. Safe to run again, and on live data.
CREATE TABLE IF NOT EXISTS royan_stay_answers (
    id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    encounter_id bigint NOT NULL REFERENCES royan_encounters(id) ON DELETE CASCADE,
    kind         text NOT NULL,               -- nursing_fee | oxygen | consultation:<specialty>
    answer       text NOT NULL CHECK (answer IN ('on', 'off', 'no')),
    by_user      text,
    by_name      text,
    at           timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_stay_answers ON royan_stay_answers (encounter_id, kind, id DESC);

-- which price-list service the daily fee is. Found by name: ids differ from one database to another. A choice already made stays.
INSERT INTO royan_billing_settings (key, value)
SELECT 'nursing_fee_service_id', id::text FROM royan_service_catalog
 WHERE COALESCE(is_active, true) AND name ~* '^\s*nursing fee' ORDER BY (name ~* 'day') DESC, id LIMIT 1
ON CONFLICT (key) DO NOTHING;
