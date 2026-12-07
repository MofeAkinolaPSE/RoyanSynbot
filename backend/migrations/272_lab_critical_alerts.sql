-- 272: critical lab results reach the doctor and the nurse at once (item 4.1, meeting recording 156).
--
-- "Let's say they did PCV now... 15%, and that's an emergency... there should be a way that they can alert
--  even the doctor or the nurse... a red button... when they enter the results."
--
-- One row per alert: the result, who it went to, and who has seen it. An alert stays on screen for each person it
-- went to until that person acknowledges it, so a ward nurse cannot miss a PCV of 15% the way a printed result can be.

CREATE TABLE IF NOT EXISTS royan_lab_critical_alerts (
    id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    lab_order_id  bigint NOT NULL REFERENCES royan_lab_orders(id) ON DELETE CASCADE,
    result_id     bigint REFERENCES royan_lab_results(id) ON DELETE SET NULL,
    patient_id    bigint NOT NULL,
    encounter_id  bigint,
    test_name     text,
    summary       text,                 -- the critical lines, e.g. "PCV 15 % (critical below 20)"
    source        text NOT NULL DEFAULT 'lab',  -- 'lab' (the red button) or 'limits' (beyond the critical limits)
    recipients    uuid[] NOT NULL DEFAULT '{}',
    acks          jsonb NOT NULL DEFAULT '[]'::jsonb,   -- [{"user_id", "name", "at", "note"}]
    raised_by     text,
    raised_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_lab_critical_alerts_order ON royan_lab_critical_alerts (lab_order_id);
CREATE INDEX IF NOT EXISTS idx_lab_critical_alerts_recipients ON royan_lab_critical_alerts USING gin (recipients);
CREATE INDEX IF NOT EXISTS idx_lab_critical_alerts_raised ON royan_lab_critical_alerts (raised_at DESC);

-- Starting critical limits for the common tests, so a value like PCV 15% is caught even when the scientist does not
-- press the button. The lab lead reviews and edits these on Laboratory > Reference ranges.
-- A blank unit means any unit: Hope's lines often carry a wrong unit (potassium as "mg/dl") or none. A limit with a
-- unit applies to a line in that unit, or to a line with no unit whose own normal range sits on that scale (glucose is
-- given in both mmol/L and mg/dL). Calcium is left out: Hope mixes mg/dL and mmol/L under one name.
INSERT INTO royan_lab_reference_ranges (test_name, unit, critical_low, critical_high, notes)
SELECT v.test_name, v.unit, v.lo, v.hi, 'Critical limit for alerts (starting value - lab lead to confirm)'
FROM (VALUES
    ('PCV',              '',       20,   60),
    ('Haemoglobin',      '',    7,    20),
    ('Potassium',        '',  2.5,  6.5),
    ('Sodium',           '',  120,  160),
    ('Glucose',          'mmol/L',  2.5,  25),
    ('Glucose',          'mg/dL',   45,   450),
    ('Platelets',        '',        20,   1000),
    ('White blood cells','',        2,    30)
) AS v(test_name, unit, lo, hi)
WHERE NOT EXISTS (SELECT 1 FROM royan_lab_reference_ranges r
                  WHERE lower(r.test_name) = lower(v.test_name) AND COALESCE(r.unit, '') = v.unit
                    AND (r.critical_low IS NOT NULL OR r.critical_high IS NOT NULL));
