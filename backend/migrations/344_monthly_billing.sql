-- Client, 17 Dec 2026: some patients come in through the month on a running tab and are billed once, at the end of it.
-- Hope kept them under payers called "... MONTHLY BILLING PATIENT", as if an insurer paid; the patient does. They become
-- monthly billing accounts: never held at the till, everything gathers under Awaiting Generation, one bill when asked for.
-- The prices agreed under that payer are kept (price_hmo_id).
-- Safe to run again, and on live data: a patient taken off monthly billing is not put back.
CREATE TABLE IF NOT EXISTS royan_monthly_accounts (
    patient_id   bigint PRIMARY KEY REFERENCES royan_patients(id) ON DELETE CASCADE,
    active       boolean NOT NULL DEFAULT true,
    price_hmo_id bigint,
    source       text NOT NULL DEFAULT 'roy',
    opened_at    timestamptz NOT NULL DEFAULT now(),
    opened_by    text,
    closed_at    timestamptz,
    closed_by    text
);
ALTER TABLE royan_billing ADD COLUMN IF NOT EXISTS monthly_bill_at timestamptz;   -- when this bill was generated as the month's bill

-- Those on it in Hope (their policy is one of these payers), and those charged on it in the last year with no other payer.
WITH payer AS (
    SELECT f.tariff_id, f.hmo_id FROM fin_hope_payers f JOIN royan_hmos h ON h.id = f.hmo_id WHERE h.name ILIKE '%MONTHLY BILLING PATIENT'
), other AS (
    SELECT DISTINCT i.patient_id FROM royan_patient_insurance i
    WHERE i.status = 'active' AND i.is_primary AND i.hmo_id NOT IN (SELECT hmo_id FROM payer)
      AND NOT EXISTS (SELECT 1 FROM fin_hope_payers f WHERE f.hmo_id = i.hmo_id AND f.payer_type = 'PRIVATE')
), found AS (
    SELECT i.patient_id, i.hmo_id, 0 AS rank, now()::date AS on_date FROM royan_patient_insurance i JOIN payer USING (hmo_id) WHERE i.status = 'active'
    UNION ALL
    SELECT c.patient_id, p.hmo_id, 1, max(c.charge_date) FROM fin_hope_charges c JOIN payer p ON p.tariff_id = c.payer_tariff_id
     WHERE c.patient_id IS NOT NULL AND c.charge_date > DATE '2025-12-01' GROUP BY 1, 2
)
INSERT INTO royan_monthly_accounts (patient_id, price_hmo_id, source)
SELECT DISTINCT ON (f.patient_id) f.patient_id, f.hmo_id, 'hope' FROM found f
WHERE f.patient_id NOT IN (SELECT patient_id FROM other)
ORDER BY f.patient_id, f.rank, f.on_date DESC
ON CONFLICT (patient_id) DO NOTHING;

-- Nobody is claimed from for them: the policy is closed and the patient pays, at the same prices.
UPDATE royan_encounters e SET payer_type = 'private'
  FROM royan_monthly_accounts m JOIN royan_patient_insurance i ON i.patient_id = m.patient_id AND i.status = 'active' AND i.hmo_id = m.price_hmo_id
 WHERE e.patient_id = m.patient_id AND m.active AND m.source = 'hope' AND e.external_source IS NULL AND e.payer_type = 'hmo';
UPDATE royan_patients p SET patient_type = 'private', hmo_provider = NULL, hmo_id = NULL
  FROM royan_monthly_accounts m JOIN royan_hmos h ON h.id = m.price_hmo_id
 WHERE p.id = m.patient_id AND m.active AND m.source = 'hope' AND COALESCE(p.hmo_provider, h.name) = h.name
   AND (p.patient_type = 'hmo' OR p.hmo_provider IS NOT NULL);
UPDATE royan_patient_insurance i SET status = 'expired', is_primary = false, valid_to = COALESCE(i.valid_to, CURRENT_DATE), updated_at = now()
  FROM royan_monthly_accounts m WHERE m.patient_id = i.patient_id AND m.active AND m.source = 'hope' AND i.hmo_id = m.price_hmo_id AND i.status = 'active';
