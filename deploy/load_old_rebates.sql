-- Called by load_old_rebates.sh: the old system's referral rebates onto its scans in Roy (migration 402).
-- Safe to run again: a scan already paid out in Roy is never touched, and a doctor is matched, not added twice.
BEGIN;
CREATE TEMP TABLE old_rebate (hope_order_id text, doctor_id text, first_name text, middle_name text, last_name text, phone text,
    email text, bank_name text, account_name text, account_number text, rate numeric, amount numeric, paid numeric,
    is_lab text, order_day date) ON COMMIT DROP;
COPY old_rebate FROM STDIN WITH (FORMAT csv, HEADER true);
\echo 'Lines in the file:'
SELECT count(*) FROM old_rebate;

-- one entry per doctor of the old system; Roy's list holds them as first name + facility (the old list's last name)
CREATE TEMP TABLE old_doc ON COMMIT DROP AS
SELECT DISTINCT ON (doctor_id) doctor_id, upper(nullif(first_name, '')) AS first,
       coalesce(nullif(trim(concat_ws(' ', nullif(first_name, ''), nullif(middle_name, ''))), ''), nullif(last_name, ''), 'Doctor ' || doctor_id) AS name,
       CASE WHEN nullif(first_name, '') IS NULL AND nullif(middle_name, '') IS NULL THEN NULL ELSE nullif(last_name, '') END AS facility,
       nullif(phone, '') AS phone, nullif(email, '') AS email, nullif(bank_name, '') AS bank_name,
       nullif(account_name, '') AS account_name, nullif(account_number, '') AS account_number,
       max(order_day) OVER (PARTITION BY doctor_id) AS last_sent,
       NULL::bigint AS referrer_id, NULL::text AS how
  FROM old_rebate r ORDER BY doctor_id;

UPDATE old_doc d SET referrer_id = r.id, how = 'already linked' FROM scancare_referrers r WHERE r.old_system_id = d.doctor_id;
UPDATE old_doc d SET referrer_id = m.id, how = 'same name and facility'
  FROM (SELECT d2.doctor_id, min(r.id) AS id FROM old_doc d2 JOIN scancare_referrers r
          ON upper(trim(coalesce(r.facility, ''))) = upper(coalesce(d2.facility, ''))
         AND upper(trim(r.name)) IN (upper(d2.name), d2.first)
         WHERE d2.referrer_id IS NULL GROUP BY 1) m
 WHERE m.doctor_id = d.doctor_id;
-- the staff may have written the full name: the first name is one of its words, at the same facility, and only one such entry
UPDATE old_doc d SET referrer_id = m.id, how = 'first name at the same facility'
  FROM (SELECT d2.doctor_id, min(r.id) AS id FROM old_doc d2 JOIN scancare_referrers r
          ON upper(trim(coalesce(r.facility, ''))) = upper(coalesce(d2.facility, ''))
         AND ' ' || upper(trim(r.name)) || ' ' LIKE '% ' || d2.first || ' %'
         WHERE d2.referrer_id IS NULL AND d2.first IS NOT NULL AND coalesce(d2.facility, '') <> '' GROUP BY 1 HAVING count(*) = 1) m
 WHERE m.doctor_id = d.doctor_id;

-- the rest are added, with the old system's details; one nobody has sent a client from in 12 months is not on the pick-list
INSERT INTO scancare_referrers (name, facility, phone, email, bank_name, account_name, account_number, notes, is_active, created_by, old_system_id)
SELECT name, facility, phone, email, bank_name, account_name, account_number, 'From the old system (doctor ' || doctor_id || ')',
       last_sent > current_date - 365, 'old system rebates', doctor_id
  FROM old_doc WHERE referrer_id IS NULL
ON CONFLICT DO NOTHING;
UPDATE old_doc d SET referrer_id = r.id, how = 'added'
  FROM scancare_referrers r WHERE d.referrer_id IS NULL AND r.old_system_id = d.doctor_id;
UPDATE old_doc d SET referrer_id = r.id, how = 'added'
  FROM scancare_referrers r WHERE d.referrer_id IS NULL AND upper(trim(r.name)) = upper(d.name)
   AND upper(trim(coalesce(r.facility, ''))) = upper(coalesce(d.facility, ''));
UPDATE scancare_referrers r SET old_system_id = d.doctor_id
  FROM old_doc d WHERE r.id = d.referrer_id AND r.old_system_id IS NULL;

-- bank details only where Roy has none (what the staff typed is never changed; one account is never half of another)
\echo 'Doctors given the old system''s bank details (Roy had none):'
WITH filled AS (
    UPDATE scancare_referrers r SET bank_name = d.bank_name, account_name = d.account_name, account_number = d.account_number, updated_at = now()
      FROM (SELECT DISTINCT ON (referrer_id) * FROM old_doc WHERE account_number IS NOT NULL ORDER BY referrer_id, last_sent DESC) d
     WHERE r.id = d.referrer_id AND coalesce(trim(r.account_number), '') = ''
    RETURNING r.id)
SELECT count(*) FROM filled;

\echo 'Doctors of the old system, and how each was found in Roy:'
SELECT how, count(*) FROM old_doc GROUP BY 1 ORDER BY 2 DESC;

-- the scans: only those still standing in Roy (a scan kept as Roy's own copy at the switch is counted from Roy's bill)
\echo 'Scans given their doctor and money:'
WITH put AS (
    UPDATE royan_radiology_orders o
       SET referral_source = 'doctor', referrer_id = d.referrer_id, old_amount = x.amount, old_paid = x.paid,
           old_rate = x.rate, old_is_lab = (x.is_lab = '1'), updated_at = now()
      FROM old_rebate x JOIN old_doc d ON d.doctor_id = x.doctor_id
     WHERE o.external_source = 'hope' AND o.external_id = x.hope_order_id
       AND coalesce(o.status, '') <> 'cancelled' AND o.rebate_payment_id IS NULL
    RETURNING o.id)
SELECT count(*) FROM put;

INSERT INTO royan_billing_settings (key, value) VALUES ('scancare_rebates_paid_before', :'before')
ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value;
\echo 'Rebates on work before this day count as paid outside Roy:'
SELECT value FROM royan_billing_settings WHERE key = 'scancare_rebates_paid_before';
COMMIT;
