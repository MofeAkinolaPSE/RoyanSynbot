-- A self-paying patient's card lasts three years, then the front desk takes a renewal fee and gives a new card number
-- (client, 18 Dec 2026). One row for each date a card was given; the dates before Roy come from Hope's registration fees.
-- Safe to run again.
BEGIN;
CREATE TABLE IF NOT EXISTS royan_patient_cards (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  patient_id  bigint NOT NULL REFERENCES royan_patients(id) ON DELETE CASCADE,
  card_number text,
  given_on    date NOT NULL,
  how         text NOT NULL CHECK (how IN ('hope_fee', 'renewed', 'recorded')),   -- renewed = billed here; it counts while its charge stands
  note        text,
  created_by  text,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_patient_cards_patient ON royan_patient_cards (patient_id, given_on DESC);
CREATE UNIQUE INDEX IF NOT EXISTS uq_patient_cards_hope ON royan_patient_cards (patient_id, given_on) WHERE how = 'hope_fee';

DO $$ BEGIN
  IF to_regclass('public.fin_hope_charges') IS NOT NULL THEN
    INSERT INTO royan_patient_cards (patient_id, given_on, how, note)
    SELECT DISTINCT c.patient_id, c.charge_date, 'hope_fee', 'Registration fee in the old system'
      FROM fin_hope_charges c JOIN royan_patients p ON p.id = c.patient_id
     WHERE c.service IN ('New Patient Registration Charges', 'Family Patient Registration Charges') AND c.gross > 0
    ON CONFLICT DO NOTHING;
  END IF;
END $$;

INSERT INTO royan_service_catalog (service_code, name, category, base_price, is_active)
SELECT 'CARD-RENEWAL', 'Patient Card Renewal', 'misc', 5000, true
 WHERE NOT EXISTS (SELECT 1 FROM royan_service_catalog WHERE service_code = 'CARD-RENEWAL');
INSERT INTO royan_billing_settings (key, value) VALUES ('card_valid_years', '3'), ('card_warn_days', '60') ON CONFLICT (key) DO NOTHING;

-- When each patient's card was given and runs out. The latest of: a date above, the registration fee billed on Roy, the day
-- they registered on Roy. A later year written on the card itself (G504/26) wins; only the year is known then, so it runs
-- to the end of that year. A date the front desk recorded from the folder wins over anything from before they recorded it.
-- No evidence at all = no row.
CREATE OR REPLACE VIEW v_patient_card AS
WITH k AS (SELECT COALESCE((SELECT value::int FROM royan_billing_settings WHERE key = 'card_valid_years' AND value ~ '^\d+$'), 3) AS years),
f AS (
  SELECT p.id AS patient_id, r.given_on AS said, r.on_day AS said_on,
         (SELECT max(d) FROM (
            SELECT c.given_on AS d FROM royan_patient_cards c WHERE c.patient_id = p.id
               AND (c.how = 'hope_fee' OR (c.how = 'renewed' AND EXISTS (SELECT 1 FROM royan_bill_items i JOIN royan_billing b ON b.id = i.billing_id
                                                  WHERE i.source = 'card_renewal' AND i.source_id = c.id::text AND b.status <> 'void')))
            UNION ALL
            SELECT (i.created_at AT TIME ZONE 'Africa/Lagos')::date FROM royan_bill_items i JOIN royan_billing b ON b.id = i.billing_id
             WHERE i.source = 'registration' AND i.source_id = p.id::text AND b.status <> 'void'
            UNION ALL
            SELECT (p.registered_at AT TIME ZONE 'Africa/Lagos')::date WHERE p.external_source IS NULL) e
           WHERE r.on_day IS NULL OR e.d >= r.on_day) AS fee_on,
         (SELECT max(2000 + m[1]::int) FROM regexp_matches(p.card_number, '\d\s*/\s*(?:\d{1,2}\s*/\s*)?(?:20)?(\d{2})(?!\d)', 'g') AS m
           WHERE m[1]::int BETWEEN 10 AND (extract(year FROM now())::int - 2000)
             AND (r.on_day IS NULL OR 2000 + m[1]::int > extract(year FROM r.on_day))) AS card_year
    FROM royan_patients p
    LEFT JOIN LATERAL (SELECT c.given_on, (c.created_at AT TIME ZONE 'Africa/Lagos')::date AS on_day FROM royan_patient_cards c
                        WHERE c.patient_id = p.id AND c.how = 'recorded' ORDER BY c.id DESC LIMIT 1) r ON true),
g AS (SELECT patient_id, GREATEST(said, fee_on) AS known_on, card_year, card_year > COALESCE(extract(year FROM GREATEST(said, fee_on)), 0) AS by_year FROM f)
SELECT g.patient_id,
       CASE WHEN g.by_year THEN make_date(g.card_year, 12, 31) ELSE g.known_on END AS given_on,
       COALESCE(g.by_year, false) AS year_only,
       ((CASE WHEN g.by_year THEN make_date(g.card_year, 12, 31) ELSE g.known_on END) + make_interval(years => k.years))::date AS expires_on,
       NOT EXISTS (SELECT 1 FROM royan_patient_insurance i WHERE i.patient_id = g.patient_id AND i.status = 'active') AS self_pay
  FROM g, k
 WHERE g.known_on IS NOT NULL OR g.card_year IS NOT NULL;
COMMIT;
