-- Step 2 of keeping the work entered in Roy across restore_full.sh. Runs on the NEW database, after the go-live dump and
-- keep_accounts_merge.sql, with schema keep_work restored into it. All-or-nothing: any error leaves nothing half done.
--   * A patient registered in Roy who is also in Hope becomes ONE patient: Hope's record, carrying the number Roy printed.
--   * Someone else who was given that number while the new database was built gets a fresh one (nobody has seen theirs yet).
--   * A scan typed in both systems stays once: Roy's, with its report, images and referrer.
--   * Money is counted once. Hope holds the cash for nearly every Scancare job (a lab job sits there as a scan called
--     "Other"), at the price really charged: that payment stays, tied to Roy's bill and receipt number.
--   * Everything gets new internal ids here; bill and receipt numbers stay as printed.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL search_path = public;
CREATE EXTENSION IF NOT EXISTS fuzzystrmatch;
CREATE TABLE keep_work.report (n serial, step text, rows bigint);

CREATE FUNCTION keep_work.toks(text) RETURNS text[] LANGUAGE sql IMMUTABLE AS
$$ SELECT COALESCE(array_agg(DISTINCT x), '{}') FROM unnest(regexp_split_to_array(upper(trim($1)), '[^A-Z]+')) x WHERE length(x) > 1 $$;

-- ---------------------------------------------------------------- patients
CREATE TABLE keep_work.m_patient (old bigint PRIMARY KEY, new bigint, how text);
-- Hope's own patients: the same hospital number and the same person; else the same Hope number
INSERT INTO keep_work.m_patient
SELECT w.id, COALESCE(
    (SELECT p.id FROM royan_patients p WHERE p.mrn = w.mrn AND (p.date_of_birth = w.date_of_birth OR upper(p.last_name) = upper(w.last_name))),
    (SELECT p.id FROM royan_patients p WHERE p.external_source = w.external_source AND p.external_id = w.external_id),
    (SELECT a.patient_id FROM royan_hope_patient_alias a WHERE a.hope_patient_id = w.external_id)), 'hope patient'
FROM keep_work.who w WHERE w.external_source IS NOT NULL;
DO $$ DECLARE m text; BEGIN
  SELECT string_agg(w.mrn, ', ') INTO m FROM keep_work.m_patient x JOIN keep_work.who w ON w.id = x.old WHERE x.new IS NULL;
  IF m IS NOT NULL THEN RAISE EXCEPTION 'Hope patient(s) not found in the new database: %', m; END IF;
END $$;

-- registered in Roy: the same person in Hope, seen there since 11 Dec (Hope number 380700 on) or with the same full name and birth date
CREATE TEMP TABLE near AS
SELECT k.id AS old, p.id AS new,
       (SELECT count(*) FROM (SELECT unnest(keep_work.toks(concat_ws(' ', k.first_name, k.last_name))) INTERSECT SELECT unnest(keep_work.toks(concat_ws(' ', p.first_name, p.last_name)))) s) AS shared,
       COALESCE(k.date_of_birth = p.date_of_birth, false) AS same_dob,
       (p.date_of_birth IS NULL OR k.date_of_birth IS NULL OR (extract(year FROM p.date_of_birth) = extract(year FROM k.date_of_birth)
          AND (extract(day FROM p.date_of_birth) = extract(day FROM k.date_of_birth)
               OR (extract(day FROM p.date_of_birth) = extract(month FROM k.date_of_birth) AND extract(month FROM p.date_of_birth) = extract(day FROM k.date_of_birth))))) AS near_dob,
       p.external_id ~ '^[0-9]{1,9}$' AND substring(p.external_id FROM '^[0-9]{1,9}')::bigint >= 380700 AS recent,
       COALESCE((SELECT min(levenshtein(a, b)) FROM unnest(keep_work.toks(concat_ws(' ', k.first_name, k.last_name))) a, unnest(keep_work.toks(concat_ws(' ', p.first_name, p.last_name))) b
         WHERE a <> b AND length(a) > 4 AND length(b) > 4), 99) AS typo
FROM keep_work.royan_patients k JOIN royan_patients p
  ON p.external_source IS NOT NULL AND (p.date_of_birth = k.date_of_birth OR (p.external_id ~ '^[0-9]{1,9}$' AND substring(p.external_id FROM '^[0-9]{1,9}')::bigint >= 380700));
DELETE FROM near WHERE NOT ((same_dob AND shared >= 2) OR (recent AND near_dob AND shared >= 2) OR (recent AND same_dob AND shared = 1 AND typo <= 2));
-- only when exactly one person fits, and one person is not two different Roy registrations
INSERT INTO keep_work.m_patient
SELECT old, min(new), 'also in Hope' FROM near n WHERE NOT EXISTS (SELECT 1 FROM near b WHERE b.old = n.old AND b.new <> n.new) GROUP BY old;

-- the numbers Roy gave out belong to Roy's patients: whoever holds one here moves to a fresh number
CREATE TEMP TABLE printed AS SELECT id AS old, mrn FROM keep_work.royan_patients;
CREATE TEMP TABLE moved AS
SELECT p.id, p.mrn AS was, 'RH' || to_char(now(), 'YY') || '-' || ((SELECT max(x) FROM (
           SELECT split_part(mrn, '-', 2)::bigint x FROM royan_patients WHERE mrn ~ '^RH[0-9]{2}-[0-9]+$' AND split_part(mrn, '-', 2)::bigint < 100000000
           UNION ALL SELECT split_part(mrn, '-', 2)::bigint FROM printed WHERE mrn ~ '^RH[0-9]{2}-[0-9]+$' AND split_part(mrn, '-', 2)::bigint < 100000000) y)
         + row_number() OVER (ORDER BY p.id)) AS mrn
FROM royan_patients p WHERE p.mrn IN (SELECT mrn FROM printed);
UPDATE royan_patients p SET mrn = m.mrn FROM moved m WHERE m.id = p.id;
-- a person new to Royan takes the number Roy printed; one whose number this server already knew keeps it
CREATE TEMP TABLE renamed AS
SELECT x.new AS id, k.mrn FROM keep_work.m_patient x JOIN keep_work.royan_patients k ON k.id = x.old JOIN royan_patients p ON p.id = x.new
WHERE x.how = 'also in Hope' AND NOT EXISTS (SELECT 1 FROM keep_work.k_mrn o WHERE o.mrn = p.mrn);
UPDATE royan_patients p SET mrn = r.mrn FROM renamed r WHERE r.id = p.id;
-- what the desk typed in Roy fills what Hope left empty
UPDATE royan_patients p SET phone = COALESCE(NULLIF(trim(p.phone), ''), trim(k.phone)), email = COALESCE(p.email, k.email), address = COALESCE(p.address, k.address),
    date_of_birth = COALESCE(p.date_of_birth, k.date_of_birth), next_of_kin_name = COALESCE(p.next_of_kin_name, k.next_of_kin_name),
    next_of_kin_phone = COALESCE(p.next_of_kin_phone, k.next_of_kin_phone), blood_group = COALESCE(p.blood_group, k.blood_group), genotype = COALESCE(p.genotype, k.genotype),
    registered_entity = COALESCE(p.registered_entity, k.registered_entity), updated_at = now()
FROM keep_work.m_patient x JOIN keep_work.royan_patients k ON k.id = x.old WHERE x.how = 'also in Hope' AND p.id = x.new;
-- the copies of the number kept elsewhere
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['royan_hope_patient_alias', 'dim_patient', 'fin_hope_charges'] LOOP
    IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = t AND column_name = 'mrn') THEN
      EXECUTE format('UPDATE public.%I d SET mrn = p.mrn FROM royan_patients p WHERE p.id = d.patient_id AND d.mrn IS DISTINCT FROM p.mrn AND p.id IN (SELECT id FROM moved UNION SELECT id FROM renamed)', t);
    END IF;
  END LOOP; END $$;
-- not in Hope: a patient of their own
SELECT setval(pg_get_serial_sequence('public.royan_patients', 'id'), (SELECT max(id) FROM royan_patients)) \g /dev/null
INSERT INTO keep_work.m_patient SELECT id, nextval(pg_get_serial_sequence('public.royan_patients', 'id')), 'new' FROM keep_work.royan_patients k
WHERE NOT EXISTS (SELECT 1 FROM keep_work.m_patient x WHERE x.old = k.id);

-- ---------------------------------------------------------------- the lists, by name
CREATE TABLE keep_work.m_staff AS SELECT k.id AS old, COALESCE(
    (SELECT s.id FROM royan_staff s WHERE s.user_id = k.user_id LIMIT 1), (SELECT s.id FROM royan_staff s WHERE s.external_source = k.external_source AND s.external_id = k.external_id LIMIT 1),
    (SELECT s.id FROM royan_staff s WHERE lower(s.email) = k.email LIMIT 1), (SELECT s.id FROM royan_staff s WHERE s.staff_number = k.staff_number LIMIT 1)) AS new FROM keep_work.k_staff k;
CREATE TABLE keep_work.m_service AS SELECT k.id AS old, (SELECT s.id FROM royan_service_catalog s WHERE s.name = k.name ORDER BY s.category IS NOT DISTINCT FROM k.category DESC, s.service_code IS NOT DISTINCT FROM k.service_code DESC, s.id LIMIT 1) AS new FROM keep_work.k_service k;
CREATE TABLE keep_work.m_lab_test AS SELECT k.id AS old, (SELECT s.id FROM royan_lab_catalog s WHERE s.name = k.name ORDER BY s.code IS NOT DISTINCT FROM k.code DESC, s.id LIMIT 1) AS new FROM keep_work.k_lab_test k;
CREATE TABLE keep_work.m_template AS SELECT k.id AS old, (SELECT s.id FROM royan_lab_test_templates s WHERE s.test_name = k.test_name ORDER BY s.version = k.version DESC, s.id DESC LIMIT 1) AS new FROM keep_work.k_template k;
CREATE TABLE keep_work.m_hmo AS SELECT k.id AS old, (SELECT s.id FROM royan_hmos s WHERE s.name = k.name ORDER BY s.id LIMIT 1) AS new FROM keep_work.k_hmo k;
CREATE TABLE keep_work.m_drug AS SELECT k.id AS old, (SELECT s.id FROM royan_drug_formulary s WHERE s.external_id = k.external_id OR (s.generic_name = k.generic_name AND s.strength IS NOT DISTINCT FROM k.strength AND s.form IS NOT DISTINCT FROM k.form)
    ORDER BY (s.external_id IS NOT NULL AND s.external_id = k.external_id) DESC, s.id LIMIT 1) AS new FROM keep_work.k_drug k;
CREATE TABLE keep_work.m_batch AS SELECT k.id AS old, (SELECT s.id FROM royan_inventory_batches s WHERE s.external_source = k.external_source AND s.external_id = k.external_id LIMIT 1) AS new FROM keep_work.k_batch k;
CREATE TABLE keep_work.m_dept AS SELECT k.id AS old, (SELECT s.id FROM royan_departments s WHERE s.name = k.name LIMIT 1) AS new FROM keep_work.k_dept k;

-- ---------------------------------------------------------------- new ids
DO $$ DECLARE t record; BEGIN
  FOR t IN SELECT * FROM (VALUES ('royan_encounters', 'm_encounter'), ('royan_vitals', 'm_vitals'), ('royan_prescriptions', 'm_rx'), ('royan_dispensing', 'm_dispensing'), ('royan_billing', 'm_bill'),
      ('royan_payments', 'm_payment'), ('royan_lab_orders', 'm_lab'), ('royan_lab_specimens', 'm_specimen'), ('royan_lab_results', 'm_result'), ('royan_radiology_orders', 'm_scan'), ('scancare_referrers', 'm_referrer')) v(src, dst) LOOP
    EXECUTE format('SELECT setval(pg_get_serial_sequence(%L, ''id''), (SELECT COALESCE(max(id), 1) FROM public.%I), EXISTS (SELECT 1 FROM public.%2$I))', 'public.' || t.src, t.src);
    EXECUTE format('CREATE TABLE keep_work.%I AS SELECT id AS old, nextval(pg_get_serial_sequence(%L, ''id'')) AS new FROM (SELECT id FROM keep_work.%I ORDER BY id) x', t.dst, 'public.' || t.src, t.src);
  END LOOP; END $$;
INSERT INTO keep_work.m_encounter SELECT k.id, e.id FROM keep_work.k_encounter k JOIN royan_encounters e ON e.external_source = k.external_source AND e.external_id = k.external_id;
INSERT INTO keep_work.m_lab SELECT k.id, e.id FROM keep_work.k_lab k JOIN royan_lab_orders e ON e.external_source = k.external_source AND e.external_id = k.external_id;
INSERT INTO keep_work.m_scan SELECT k.id, e.id FROM keep_work.k_scan k JOIN royan_radiology_orders e ON e.external_source = k.external_source AND e.external_id = k.external_id;
INSERT INTO keep_work.m_bill SELECT k.id, e.id FROM keep_work.k_bill k JOIN royan_billing e ON e.external_source = k.external_source AND e.external_id = k.external_id;
INSERT INTO keep_work.m_rx SELECT k.id, e.id FROM keep_work.k_rx k JOIN royan_prescriptions e ON e.external_source = k.external_source AND e.external_id = k.external_id;
CREATE TABLE keep_work.m_any AS
  SELECT 'lab' s, * FROM keep_work.m_lab UNION ALL SELECT 'lab_order', * FROM keep_work.m_lab UNION ALL SELECT 'scan', * FROM keep_work.m_scan UNION ALL SELECT 'radiology_order', * FROM keep_work.m_scan
  UNION ALL SELECT 'prescription', * FROM keep_work.m_rx UNION ALL SELECT 'bill', * FROM keep_work.m_bill UNION ALL SELECT 'lab_specimen', * FROM keep_work.m_specimen UNION ALL SELECT 'vitals', * FROM keep_work.m_vitals
  UNION ALL SELECT 'registration', old, new FROM keep_work.m_patient UNION ALL SELECT 'consultation', * FROM keep_work.m_encounter UNION ALL SELECT 'visit_package', * FROM keep_work.m_encounter;

-- put a saved table back: the columns both have, with the given ones translated ('-' leaves the column to its default)
CREATE FUNCTION keep_work.put(tbl text, label text, ov jsonb, cond text DEFAULT 'TRUE', conflict text DEFAULT '') RETURNS void LANGUAGE plpgsql AS $$
DECLARE cols text; vals text; n bigint;
BEGIN
  IF to_regclass('keep_work.' || tbl) IS NULL OR to_regclass('public.' || tbl) IS NULL THEN RETURN; END IF;
  SELECT string_agg(quote_ident(d.column_name), ',' ORDER BY d.ordinal_position), string_agg(COALESCE(ov ->> d.column_name, 'k.' || quote_ident(d.column_name)), ',' ORDER BY d.ordinal_position)
    INTO cols, vals
  FROM information_schema.columns d JOIN information_schema.columns s ON s.table_schema = 'keep_work' AND s.table_name = tbl AND s.column_name = d.column_name
  WHERE d.table_schema = 'public' AND d.table_name = tbl AND d.is_generated = 'NEVER' AND COALESCE(ov ->> d.column_name, '') <> '-';
  EXECUTE format('INSERT INTO public.%I (%s) OVERRIDING SYSTEM VALUE SELECT %s FROM keep_work.%I k WHERE %s %s', tbl, cols, vals, tbl, cond, conflict);
  GET DIAGNOSTICS n = ROW_COUNT;
  INSERT INTO keep_work.report (step, rows) VALUES (label, n);
END $$;
-- m('m_bill','billing_id') -> the new id of k.billing_id
CREATE FUNCTION keep_work.m(map text, col text) RETURNS text LANGUAGE sql AS $$ SELECT format('(SELECT x.new FROM keep_work.%I x WHERE x.old = k.%I LIMIT 1)', map, col) $$;

-- ---------------------------------------------------------------- the work
\o /dev/null
SELECT keep_work.put('royan_patients', 'patients only in Roy, added', jsonb_build_object('id', keep_work.m('m_patient','id'), 'primary_doctor_id', keep_work.m('m_staff','primary_doctor_id'),
  'primary_dept_id', keep_work.m('m_dept','primary_dept_id'), 'mother_patient_id', keep_work.m('m_patient','mother_patient_id'), 'staff_scheme_id', 'NULL'),
  'k.id IN (SELECT old FROM keep_work.m_patient WHERE how = ''new'')');
INSERT INTO keep_work.report (step, rows) SELECT 'patients in both, joined into one', count(*) FROM keep_work.m_patient WHERE how = 'also in Hope';
SELECT keep_work.put('royan_patient_insurance', 'HMO cover', jsonb_build_object('id', '-', 'patient_id', keep_work.m('m_patient','patient_id'), 'hmo_id', keep_work.m('m_hmo','hmo_id'), 'plan_id', 'NULL',
  'is_primary', '(k.is_primary AND NOT EXISTS (SELECT 1 FROM royan_patient_insurance i WHERE i.patient_id = (SELECT x.new FROM keep_work.m_patient x WHERE x.old = k.patient_id) AND i.is_primary AND i.status = ''active''))'));
SELECT keep_work.put('royan_encounters', 'visits', jsonb_build_object('id', keep_work.m('m_encounter','id'), 'patient_id', keep_work.m('m_patient','patient_id'), 'doctor_id', keep_work.m('m_staff','doctor_id'),
  'assigned_nurse_id', keep_work.m('m_staff','assigned_nurse_id'), 'department_id', keep_work.m('m_dept','department_id'), 'ward_id', 'NULL', 'bed_id', 'NULL', 'payer_hmo_id', keep_work.m('m_hmo','payer_hmo_id')));
SELECT keep_work.put('royan_vitals', 'vital signs', jsonb_build_object('id', keep_work.m('m_vitals','id'), 'patient_id', keep_work.m('m_patient','patient_id'), 'encounter_id', keep_work.m('m_encounter','encounter_id')));
SELECT keep_work.put('royan_encounter_notes', 'doctors'' notes', jsonb_build_object('id', '-', 'patient_id', keep_work.m('m_patient','patient_id'), 'encounter_id', keep_work.m('m_encounter','encounter_id'),
  'vitals_id', keep_work.m('m_vitals','vitals_id'), 'signed_by', keep_work.m('m_staff','signed_by'), 'note_title_id', 'NULL'));
SELECT keep_work.put('royan_allergies', 'allergies', jsonb_build_object('id', '-', 'patient_id', keep_work.m('m_patient','patient_id')));
SELECT keep_work.put('royan_prescriptions', 'prescriptions', jsonb_build_object('id', keep_work.m('m_rx','id'), 'patient_id', keep_work.m('m_patient','patient_id'), 'encounter_id', keep_work.m('m_encounter','encounter_id'),
  'formulary_id', keep_work.m('m_drug','formulary_id'), 'prescribed_by_id', keep_work.m('m_staff','prescribed_by_id')));
SELECT keep_work.put('royan_dispensing', 'medicines given out', jsonb_build_object('id', keep_work.m('m_dispensing','id'), 'patient_id', keep_work.m('m_patient','patient_id'), 'prescription_id', keep_work.m('m_rx','prescription_id'),
  'formulary_id', keep_work.m('m_drug','formulary_id'), 'batch_id', keep_work.m('m_batch','batch_id'), 'requisition_line_id', 'NULL'));
SELECT keep_work.put('royan_admission_requests', 'admission requests', jsonb_build_object('id', '-', 'patient_id', keep_work.m('m_patient','patient_id'), 'encounter_id', keep_work.m('m_encounter','encounter_id'), 'bed_id', 'NULL'));
-- referrers: one already here under the same name and place is the same referrer
UPDATE keep_work.m_referrer m SET new = r.id FROM keep_work.scancare_referrers k JOIN scancare_referrers r
  ON upper(trim(r.name)) = upper(trim(k.name)) AND upper(trim(COALESCE(r.facility, ''))) = upper(trim(COALESCE(k.facility, ''))) WHERE m.old = k.id;
SELECT keep_work.put('scancare_referrers', 'Scancare referrers', jsonb_build_object('id', keep_work.m('m_referrer','id')), 'TRUE', 'ON CONFLICT DO NOTHING');
SELECT keep_work.put('royan_lab_orders', 'lab orders', jsonb_build_object('id', keep_work.m('m_lab','id'), 'patient_id', keep_work.m('m_patient','patient_id'), 'encounter_id', keep_work.m('m_encounter','encounter_id'),
  'catalog_id', keep_work.m('m_lab_test','catalog_id'), 'ordered_by_id', keep_work.m('m_staff','ordered_by_id')));
SELECT keep_work.put('royan_lab_specimens', 'lab samples', jsonb_build_object('id', keep_work.m('m_specimen','id'), 'patient_id', keep_work.m('m_patient','patient_id'), 'lab_order_id', keep_work.m('m_lab','lab_order_id'),
  'collected_by_id', keep_work.m('m_staff','collected_by_id')));
SELECT keep_work.put('royan_lab_results', 'lab results', jsonb_build_object('id', keep_work.m('m_result','id'), 'patient_id', keep_work.m('m_patient','patient_id'), 'lab_order_id', keep_work.m('m_lab','lab_order_id'),
  'template_id', keep_work.m('m_template','template_id'), 'amends_result_id', keep_work.m('m_result','amends_result_id')));
SELECT keep_work.put('royan_lab_critical_alerts', 'critical result alerts', jsonb_build_object('id', '-', 'patient_id', keep_work.m('m_patient','patient_id'), 'encounter_id', keep_work.m('m_encounter','encounter_id'),
  'lab_order_id', keep_work.m('m_lab','lab_order_id'), 'result_id', keep_work.m('m_result','result_id')));
SELECT keep_work.put('royan_radiology_orders', 'scan orders with their reports and images', jsonb_build_object('id', keep_work.m('m_scan','id'), 'patient_id', keep_work.m('m_patient','patient_id'),
  'encounter_id', keep_work.m('m_encounter','encounter_id'), 'referrer_id', keep_work.m('m_referrer','referrer_id'), 'rebate_payment_id', 'NULL'));

-- the same scan typed in Hope (never reported there) is the same scan: keep Roy's
CREATE TABLE keep_work.twins AS
SELECT DISTINCT h.id FROM royan_radiology_orders h JOIN royan_radiology_orders r ON r.patient_id = h.patient_id
  AND (upper(trim(r.test_name)) = upper(trim(h.test_name)) OR (r.test_name ILIKE 'XRAY PELVIS%' AND h.test_name ILIKE 'XRAY PELVIS%'))
WHERE r.id IN (SELECT x.new FROM keep_work.m_scan x JOIN keep_work.royan_radiology_orders k ON k.id = x.old)
  AND h.external_source IS NOT NULL AND h.status = 'ordered' AND h.report IS NULL AND h.pacs_study_uid IS NULL
  AND h.order_date BETWEEN COALESCE(r.order_date, r.created_at::date) - 4 AND COALESCE(r.order_date, r.created_at::date) + 3;
DELETE FROM royan_radiology_orders WHERE id IN (SELECT id FROM keep_work.twins);
INSERT INTO keep_work.report (step, rows) SELECT 'the same scans also typed in Hope, not repeated', count(*) FROM keep_work.twins;
-- a scan booked twice in Roy itself (billed again the next day): the one done, else the first, stays; the spare booking is cancelled
CREATE TABLE keep_work.rebooked AS
SELECT b.id, a.id AS kept FROM royan_radiology_orders b JOIN LATERAL (
    SELECT a.id FROM royan_radiology_orders a JOIN keep_work.m_scan xa ON xa.new = a.id JOIN keep_work.royan_radiology_orders ka ON ka.id = xa.old
    WHERE a.patient_id = b.patient_id AND a.id <> b.id AND upper(trim(a.test_name)) = upper(trim(b.test_name)) AND abs(extract(epoch FROM a.created_at - b.created_at)) < 2 * 86400
      AND ((a.report IS NOT NULL OR a.pacs_study_uid IS NOT NULL) OR a.id < b.id)
    ORDER BY (a.report IS NOT NULL OR a.pacs_study_uid IS NOT NULL) DESC, a.id LIMIT 1) a ON true
WHERE b.id IN (SELECT x.new FROM keep_work.m_scan x JOIN keep_work.royan_radiology_orders k ON k.id = x.old)
  AND b.status = 'ordered' AND b.report IS NULL AND b.pacs_study_uid IS NULL;
UPDATE royan_radiology_orders o SET status = 'cancelled', notes = concat_ws(E'\n', NULLIF(o.notes, ''), 'Booked twice: this is the same scan as order ' || r.kept || '. Cancelled when Hope and Roy were joined, 16 Dec 2026.'), updated_at = now()
FROM keep_work.rebooked r WHERE r.id = o.id;
INSERT INTO keep_work.report (step, rows) SELECT 'scans booked twice in Roy: spare booking cancelled', count(*) FROM keep_work.rebooked;
-- a Hope scan reported in Roy keeps its report
UPDATE royan_radiology_orders o SET status = k.status, report = k.report, findings = k.findings, impression = k.impression, pacs_study_uid = k.pacs_study_uid, images_received_at = k.images_received_at,
    radiologist_id = k.radiologist_id, reported_at = k.reported_at, verified_by = k.verified_by, verified_at = k.verified_at, report_history = k.report_history
FROM keep_work.hope_scans_done k WHERE o.external_source = k.external_source AND o.external_id = k.external_id;

SELECT keep_work.put('royan_billing', 'bills', jsonb_build_object('id', keep_work.m('m_bill','id'), 'patient_id', keep_work.m('m_patient','patient_id'), 'encounter_id', keep_work.m('m_encounter','encounter_id'),
  'hmo_id', keep_work.m('m_hmo','hmo_id')));
SELECT keep_work.put('royan_bill_items', 'bill lines', jsonb_build_object('id', '-', 'billing_id', keep_work.m('m_bill','billing_id'), 'patient_id', keep_work.m('m_patient','patient_id'), 'encounter_id', keep_work.m('m_encounter','encounter_id'),
  'service_id', keep_work.m('m_service','service_id'), 'coverage_rule_id', 'NULL',
  -- '63033' -> its new order; '8:void:277790' keeps its tail
  'source_id', $q$CASE WHEN k.source_id ~ '^[0-9]+' AND k.source IN (SELECT s FROM keep_work.m_any)
      THEN COALESCE((SELECT x.new::text FROM keep_work.m_any x WHERE x.s = k.source AND x.old = substring(k.source_id FROM '^[0-9]+')::bigint LIMIT 1), 'before:' || substring(k.source_id FROM '^[0-9]+')) || regexp_replace(k.source_id, '^[0-9]+', '')
      ELSE k.source_id END$q$));
SELECT keep_work.put('royan_payments', 'payments', jsonb_build_object('id', keep_work.m('m_payment','id'), 'patient_id', keep_work.m('m_patient','patient_id'), 'billing_id', keep_work.m('m_bill','billing_id')));
-- the same work billed more than once in Roy (booked again, or billed again the next day): the copy whose work was done, then the paid one, then the first, is the bill
CREATE TABLE keep_work.bill_group AS
WITH b AS (SELECT b.id, b.patient_id, b.billed_at, b.status, (SELECT string_agg(upper(trim(i.description)), '|' ORDER BY i.description) FROM royan_bill_items i WHERE i.billing_id = b.id) AS work,
      (SELECT count(*) FROM royan_bill_items i WHERE i.billing_id = b.id AND ((i.source = 'lab_order' AND EXISTS (SELECT 1 FROM royan_lab_results l WHERE l.lab_order_id::text = i.source_id))
          OR (i.source = 'radiology_order' AND EXISTS (SELECT 1 FROM royan_radiology_orders o WHERE o.id::text = i.source_id AND (o.report IS NOT NULL OR o.pacs_study_uid IS NOT NULL))))) AS done
    FROM royan_billing b WHERE b.id IN (SELECT x.new FROM keep_work.m_bill x JOIN keep_work.royan_billing k ON k.id = x.old) AND b.status <> 'void' AND b.entity = 'SCANCARE')
SELECT b.id, (SELECT a.id FROM b a WHERE a.patient_id = b.patient_id AND a.work = b.work AND abs(extract(epoch FROM a.billed_at - b.billed_at)) < 2 * 86400
              ORDER BY a.done DESC, (a.status = 'paid') DESC, a.id LIMIT 1) AS kept FROM b;
-- Hope's line for that work, and the cash Hope took for it
CREATE TABLE keep_work.hope_line AS
SELECT DISTINCT ON (c.id) c.id, c.hope_id, c.patient_id, c.charge_date, c.paid, b.id AS bill
FROM royan_billing b JOIN royan_bill_items i ON i.billing_id = b.id
JOIN fin_hope_charges c ON c.patient_id = b.patient_id AND c.source = 'RADIOLOGY' AND c.charge_date BETWEEN b.billed_at::date - 4 AND b.billed_at::date + 1
  AND ((i.source = 'lab_order' AND c.service = 'Other') OR (i.source = 'radiology_order' AND (upper(trim(c.service)) = upper(trim(i.description)) OR (c.service ILIKE 'XRAY PELVIS%' AND i.description ILIKE 'XRAY PELVIS%'))))
WHERE b.id IN (SELECT kept FROM keep_work.bill_group) ORDER BY c.id, abs(c.charge_date - b.billed_at::date), b.id;
CREATE TABLE keep_work.joined_pay AS
SELECT l.bill, p.id AS payment FROM (SELECT l.*, row_number() OVER (PARTITION BY patient_id, paid, charge_date ORDER BY hope_id::bigint) n FROM keep_work.hope_line l WHERE paid > 0) l
JOIN (SELECT p.id, p.patient_id, p.amount, p.received_at::date d, row_number() OVER (PARTITION BY p.patient_id, p.amount, p.received_at::date ORDER BY p.received_at, p.id) n
      FROM royan_payments p WHERE p.external_source IS NOT NULL AND p.billing_id IS NULL AND p.received_at >= '2026-12-11' AND p.patient_id IN (SELECT patient_id FROM keep_work.hope_line)) p
  ON p.patient_id = l.patient_id AND p.amount = l.paid AND p.d = l.charge_date AND p.n = l.n;
-- Roy's own entry of a payment Hope already holds is not counted again; the receipt number goes on the one that stays
CREATE TABLE keep_work.pay_dropped AS
SELECT p.id, p.receipt_number, p.amount, p.payment_method, p.billing_id, g.kept FROM royan_payments p JOIN keep_work.bill_group g ON g.id = p.billing_id
WHERE p.id IN (SELECT new FROM keep_work.m_payment) AND g.kept IN (SELECT bill FROM keep_work.joined_pay);
DELETE FROM royan_payments WHERE id IN (SELECT id FROM keep_work.pay_dropped);
UPDATE royan_payments p SET billing_id = j.bill,
    receipt_number = CASE WHEN j.n = 1 THEN COALESCE(p.receipt_number, (SELECT d.receipt_number FROM keep_work.pay_dropped d WHERE d.kept = j.bill ORDER BY (d.billing_id = j.bill) DESC, d.id LIMIT 1)) ELSE p.receipt_number END,
    notes = concat_ws(E'\n', NULLIF(p.notes, ''), 'Taken in Hope; entered in Roy as ' || (SELECT string_agg(d.receipt_number || ' N' || to_char(d.amount, 'FM999,999,990') || ' ' || d.payment_method, ', ' ORDER BY d.id) FROM keep_work.pay_dropped d WHERE d.kept = j.bill))
FROM (SELECT *, row_number() OVER (PARTITION BY bill ORDER BY payment) n FROM keep_work.joined_pay) j WHERE p.id = j.payment;
INSERT INTO keep_work.report (step, rows) SELECT 'payments in both, counted once (Hope''s)', count(*) FROM keep_work.pay_dropped;
-- the spare bill of the same work, with no payment of its own left, is void
CREATE TABLE keep_work.bill_spare AS SELECT g.id, g.kept FROM keep_work.bill_group g WHERE g.id <> g.kept
  AND NOT EXISTS (SELECT 1 FROM royan_payments p WHERE p.billing_id = g.id AND COALESCE(p.status, 'posted') <> 'void');
UPDATE royan_billing b SET status = 'void', voided_at = now(), voided_by = 'system', void_reason = 'The same work was billed twice; it stands on bill ' || (SELECT bill_number FROM royan_billing x WHERE x.id = s.kept)
FROM keep_work.bill_spare s WHERE s.id = b.id;
INSERT INTO keep_work.report (step, rows) SELECT 'the same work billed twice in Roy: spare bill void', count(*) FROM keep_work.bill_spare;
-- a bill Roy still showed as unpaid, whose cash is in Hope, is paid
UPDATE royan_billing b SET status = 'paid', paid_at = COALESCE(b.paid_at, x.at) FROM (SELECT billing_id, sum(amount) a, max(received_at) at FROM royan_payments WHERE billing_id IN (SELECT bill FROM keep_work.joined_pay) GROUP BY 1) x
WHERE b.id = x.billing_id AND b.status IN ('pending', 'partial') AND x.a >= b.patient_balance;
-- a lab test on a spare bill that was never done is the same test
UPDATE royan_lab_orders o SET status = 'cancelled', notes = concat_ws(E'\n', NULLIF(o.notes, ''), 'Booked twice; done under the other booking. Cancelled when Hope and Roy were joined, 16 Dec 2026.'), updated_at = now()
FROM royan_bill_items i JOIN keep_work.bill_spare s ON s.id = i.billing_id
WHERE i.source = 'lab_order' AND i.source_id = o.id::text AND NOT EXISTS (SELECT 1 FROM royan_lab_results l WHERE l.lab_order_id = o.id);
-- Hope's "Other" scan that stood for a Scancare lab job: the lab job itself is here now
CREATE TABLE keep_work.lab_shadow AS SELECT o.id FROM royan_radiology_orders o JOIN keep_work.hope_line l ON l.hope_id::text = o.external_id AND l.patient_id = o.patient_id
  WHERE o.external_source IS NOT NULL AND o.test_name = 'Other' AND o.status = 'ordered' AND o.report IS NULL AND o.pacs_study_uid IS NULL;
DELETE FROM royan_radiology_orders WHERE id IN (SELECT id FROM keep_work.lab_shadow);
INSERT INTO keep_work.report (step, rows) SELECT 'lab jobs that Hope listed as a scan called Other, not repeated', count(*) FROM keep_work.lab_shadow;
SELECT keep_work.put('royan_service_releases', 'released before payment', jsonb_build_object('id', '-', 'source_id', '(SELECT x.new FROM keep_work.m_any x WHERE x.s = k.source AND x.old::text = k.source_id::text LIMIT 1)'),
  'EXISTS (SELECT 1 FROM keep_work.m_any x WHERE x.s = k.source AND x.old::text = k.source_id::text)', 'ON CONFLICT DO NOTHING');
SELECT keep_work.put('royan_result_reviews', 'results read by staff', jsonb_build_object('id', '-', 'order_id', '(SELECT x.new FROM keep_work.m_any x WHERE x.s = k.kind AND x.old = k.order_id LIMIT 1)'),
  'EXISTS (SELECT 1 FROM keep_work.m_any x WHERE x.s = k.kind AND x.old = k.order_id)', 'ON CONFLICT DO NOTHING');
SELECT keep_work.put('royan_result_emails', 'results emailed', jsonb_build_object('id', '-', 'patient_id', keep_work.m('m_patient','patient_id'), 'order_ids',
  'ARRAY(SELECT x.new FROM keep_work.m_any x WHERE x.s = k.kind AND x.old = ANY(k.order_ids))'));
SELECT keep_work.put('royan_clinical_event_log', 'patient timeline', jsonb_build_object('id', '-', 'patient_id', keep_work.m('m_patient','patient_id'), 'encounter_id', keep_work.m('m_encounter','encounter_id'),
  'performed_by_id', keep_work.m('m_staff','performed_by_id'), 'department_id', keep_work.m('m_dept','department_id'), 'entity_id',
  '(SELECT x.new FROM keep_work.m_any x WHERE x.s = k.entity_type AND x.old = k.entity_id LIMIT 1)'));

-- department store: what was received or used in Roy
CREATE TABLE keep_work.m_stock AS SELECT k.id AS old, (SELECT s.id FROM royan_department_stock s WHERE s.department = k.department AND s.item_name = k.item_name AND s.batch_number IS NOT DISTINCT FROM k.batch_number ORDER BY s.id LIMIT 1) AS new, false AS added
  FROM keep_work.royan_department_stock k;
UPDATE keep_work.m_stock SET new = nextval(pg_get_serial_sequence('public.royan_department_stock', 'id')), added = true WHERE new IS NULL;
SELECT keep_work.put('royan_department_stock', 'store items only in Roy', jsonb_build_object('id', keep_work.m('m_stock','id'), 'fin_batch_id', 'NULL'), 'k.id IN (SELECT old FROM keep_work.m_stock WHERE added)');
UPDATE royan_department_stock s SET quantity = s.quantity + d.q FROM (SELECT m.new, sum(v.quantity) q FROM keep_work.royan_department_stock_moves v JOIN keep_work.m_stock m ON m.old = v.stock_id WHERE NOT m.added GROUP BY 1) d WHERE s.id = d.new;
SELECT keep_work.put('royan_department_stock_moves', 'store movements', jsonb_build_object('id', '-', 'stock_id', keep_work.m('m_stock','stock_id'), 'journal_id', 'NULL'));

-- report wording, clinic forms, messages, blocked addresses
SELECT keep_work.put('royan_report_templates', 'scan report wordings', '{"id":"-"}', 'NOT EXISTS (SELECT 1 FROM royan_report_templates t WHERE t.variant_name = k.variant_name AND t.source_file IS NOT DISTINCT FROM k.source_file)');
SELECT keep_work.put('royan_clinic_templates', 'clinic forms', jsonb_build_object('created_by', keep_work.m('m_staff','created_by')), 'NOT EXISTS (SELECT 1 FROM royan_clinic_templates t WHERE t.specialty = k.specialty AND t.template_name = k.template_name)', 'ON CONFLICT DO NOTHING');
SELECT keep_work.put('royan_message_optouts', 'addresses not to write to', jsonb_build_object('id', '-', 'patient_id', 'NULL'), 'TRUE', 'ON CONFLICT DO NOTHING');
SELECT keep_work.put('royan_inbox_messages', 'mail received', jsonb_build_object('id', '-', 'patient_id', 'NULL'), 'TRUE', 'ON CONFLICT DO NOTHING');
DELETE FROM royan_inbox_state;
SELECT keep_work.put('royan_inbox_state', 'mail position', '{}');
SELECT keep_work.put('threads', 'staff chats', '{}', 'TRUE', 'ON CONFLICT DO NOTHING');
SELECT keep_work.put('thread_participants', 'chat members', '{}', 'k.thread_id IN (SELECT id FROM threads)', 'ON CONFLICT DO NOTHING');
SELECT keep_work.put('thread_messages', 'chat messages', '{}', 'k.thread_id IN (SELECT id FROM threads)', 'ON CONFLICT DO NOTHING');
SELECT keep_work.put('thread_reads', 'chat read marks', '{}', 'k.thread_id IN (SELECT id FROM threads)', 'ON CONFLICT DO NOTHING');
SELECT keep_work.put('royan_chat_history', 'questions asked to Roy', '{}', 'k.user_id IN (SELECT id FROM royan_users)', 'ON CONFLICT DO NOTHING');
SELECT keep_work.put('royan_signatures', 'signature pictures', '{}', 'TRUE', 'ON CONFLICT DO NOTHING');
\o

-- receipt numbers continue where this server got to
INSERT INTO royan_receipt_counters (prefix, period, last_no) SELECT prefix, period, last_no FROM keep_work.royan_receipt_counters
ON CONFLICT (prefix, period) DO UPDATE SET last_no = GREATEST(royan_receipt_counters.last_no, EXCLUDED.last_no);

-- ---------------------------------------------------------------- proof: everything saved is here, on the right person, or nothing is kept
DO $$
DECLARE t record; a bigint; b bigint; x numeric; y numeric;
BEGIN
  FOR t IN SELECT * FROM (VALUES ('royan_encounters','m_encounter'),('royan_lab_orders','m_lab'),('royan_lab_results','m_result'),('royan_lab_specimens','m_specimen'),('royan_radiology_orders','m_scan'),
      ('royan_billing','m_bill'),('royan_prescriptions','m_rx'),('royan_dispensing','m_dispensing'),('royan_vitals','m_vitals')) v(tbl, map) LOOP
    EXECUTE format('SELECT count(*) FROM keep_work.%I', t.tbl) INTO a;
    EXECUTE format('SELECT count(*) FROM keep_work.%I k JOIN keep_work.%I m ON m.old = k.id JOIN public.%I p ON p.id = m.new JOIN keep_work.m_patient w ON w.old = k.patient_id AND w.new = p.patient_id', t.tbl, t.map, t.tbl) INTO b;
    IF a <> b THEN RAISE EXCEPTION '%: % saved but % put back on the right patient - nothing changed', t.tbl, a, b; END IF;
  END LOOP;
  SELECT COALESCE(sum(amount), 0) INTO x FROM keep_work.royan_payments;
  SELECT COALESCE(sum(p.amount), 0) + (SELECT COALESCE(sum(amount), 0) FROM keep_work.pay_dropped) INTO y FROM royan_payments p JOIN keep_work.m_payment m ON m.new = p.id;
  IF x <> y THEN RAISE EXCEPTION 'payments do not add up: % saved, % put back or joined', x, y; END IF;
  SELECT count(*) INTO a FROM keep_work.royan_bill_items;
  SELECT count(*) INTO b FROM royan_bill_items i WHERE i.billing_id IN (SELECT new FROM keep_work.m_bill);
  IF b < a THEN RAISE EXCEPTION 'bill lines missing: % saved, % put back', a, b; END IF;
  SELECT count(*) INTO a FROM (SELECT mrn FROM royan_patients GROUP BY mrn HAVING count(*) > 1) d;
  IF a > 0 THEN RAISE EXCEPTION '% hospital numbers are shared by two patients', a; END IF;
  INSERT INTO keep_work.report (step, rows) SELECT 'payments only in Roy, naira', COALESCE(sum(p.amount), 0) FROM royan_payments p JOIN keep_work.m_payment m ON m.new = p.id;
END $$;
INSERT INTO keep_work.report (step, rows) SELECT 'patients given a fresh number (theirs was already printed by Roy for someone else)', count(*) FROM moved;

SELECT step, rows FROM keep_work.report ORDER BY n;
\echo 'Registered in Roy with no certain match in Hope - the front desk should check for a second record:'
SELECT k.mrn, k.first_name, k.last_name, k.date_of_birth FROM keep_work.m_patient x JOIN keep_work.royan_patients k ON k.id = x.old WHERE x.how = 'new';
COMMIT;
