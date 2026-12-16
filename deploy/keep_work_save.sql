-- Step 1 of keeping the WORK entered in Roy on this server across restore_full.sh (16 Dec 2026: Scancare ran in Roy
-- from 14 Dec while the rest of the hospital was still in Hope; the lab results exist nowhere else).
-- Runs on the CURRENT database, before it is replaced. Copies every record entered in Roy itself (not from Hope) since
-- 11 Dec 2026, except for the test patients, into schema keep_work, with what identifies each thing it points at:
-- internal ids differ in the new database. Put back by keep_work_merge.sql.
\set ON_ERROR_STOP on
DROP SCHEMA IF EXISTS keep_work CASCADE;
CREATE SCHEMA keep_work;
SET search_path = public;

CREATE TABLE keep_work.test_patients AS
  SELECT id FROM royan_patients WHERE concat_ws(' ', first_name, last_name) ~* '(test|dummy|drmpatient)'
    AND (external_source IS NULL OR id IN (SELECT patient_id FROM royan_encounters WHERE external_source IS NULL)
         OR id IN (SELECT patient_id FROM royan_lab_orders WHERE external_source IS NULL)
         OR id IN (SELECT patient_id FROM royan_radiology_orders WHERE external_source IS NULL));

DO $$
DECLARE t record;
BEGIN
  FOR t IN SELECT * FROM (VALUES
    ('royan_patients',            'external_source IS NULL AND registered_at >= ''2026-12-11'' AND id NOT IN (SELECT id FROM keep_work.test_patients)'),
    ('royan_patient_insurance',   'external_source IS NULL AND created_at >= ''2026-12-11'''),
    ('royan_encounters',          'external_source IS NULL AND created_at >= ''2026-12-11'''),
    ('royan_vitals',              'external_source IS NULL AND created_at >= ''2026-12-11'''),
    ('royan_encounter_notes',     'external_source IS NULL AND created_at >= ''2026-12-11'''),
    ('royan_allergies',           'external_source IS NULL AND created_at >= ''2026-12-11'''),
    ('royan_prescriptions',       'external_source IS NULL AND prescribed_at >= ''2026-12-11'''),
    ('royan_dispensing',          'external_source IS NULL AND dispensed_at >= ''2026-12-11'''),
    ('royan_admission_requests',  'created_at >= ''2026-12-11'''),
    ('royan_billing',             'external_source IS NULL AND billed_at >= ''2026-12-11'''),
    ('royan_bill_items',          'billing_id IN (SELECT id FROM royan_billing WHERE external_source IS NULL AND billed_at >= ''2026-12-11'')'),
    ('royan_payments',            'external_source IS NULL AND received_at >= ''2026-12-11'''),
    ('royan_lab_orders',          'external_source IS NULL AND ordered_at >= ''2026-12-11'''),
    ('royan_lab_specimens',       'created_at >= ''2026-12-11'''),
    ('royan_lab_results',         'external_source IS NULL AND resulted_by <> ''hope_ingest'' AND resulted_at >= ''2026-12-11'''),
    ('royan_radiology_orders',    'external_source IS NULL AND created_at >= ''2026-12-11'''),
    ('royan_clinical_event_log',  'occurred_at >= ''2026-12-11'''),
    ('royan_result_emails',       'sent_at >= ''2026-12-11'''),
    ('royan_lab_critical_alerts', 'raised_at >= ''2026-12-11''')) v(src, cond)
  LOOP
    CONTINUE WHEN to_regclass('public.' || t.src) IS NULL;
    EXECUTE format('CREATE TABLE keep_work.%1$I AS SELECT * FROM public.%1$I WHERE %2$s', t.src, t.cond);
    IF t.src <> 'royan_patients' THEN
      EXECUTE format('DELETE FROM keep_work.%I WHERE patient_id IN (SELECT id FROM keep_work.test_patients)', t.src);
    END IF;
  END LOOP;
  -- no patient on these
  FOR t IN SELECT * FROM (VALUES ('scancare_referrers', 'TRUE'), ('royan_result_reviews', 'TRUE'), ('royan_service_releases', 'released_at >= ''2026-12-11'''),
      ('royan_report_templates', 'TRUE'), ('royan_clinic_templates', 'TRUE'), ('royan_message_optouts', 'TRUE'), ('royan_inbox_messages', 'TRUE'),
      ('royan_inbox_state', 'TRUE'), ('royan_receipt_counters', 'TRUE'), ('threads', 'TRUE'), ('thread_messages', 'TRUE'), ('thread_participants', 'TRUE'),
      ('thread_reads', 'TRUE'), ('royan_chat_history', 'TRUE'), ('royan_signatures', 'TRUE'),
      ('royan_department_stock_moves', 'created_at >= ''2026-12-11'''),
      ('royan_department_stock', 'id IN (SELECT stock_id FROM royan_department_stock_moves WHERE created_at >= ''2026-12-11'')')) v(src, cond)
  LOOP
    CONTINUE WHEN to_regclass('public.' || t.src) IS NULL;
    EXECUTE format('CREATE TABLE keep_work.%1$I AS SELECT * FROM public.%1$I WHERE %2$s', t.src, t.cond);
  END LOOP;
END $$;

-- every patient the saved work is about, Hope's own included
CREATE TABLE keep_work.who AS
  SELECT id, mrn, first_name, last_name, date_of_birth, external_source, external_id FROM royan_patients WHERE id IN (
    SELECT id FROM keep_work.royan_patients UNION SELECT patient_id FROM keep_work.royan_encounters UNION SELECT patient_id FROM keep_work.royan_lab_orders
    UNION SELECT patient_id FROM keep_work.royan_radiology_orders UNION SELECT patient_id FROM keep_work.royan_billing UNION SELECT patient_id FROM keep_work.royan_payments
    UNION SELECT patient_id FROM keep_work.royan_lab_results UNION SELECT patient_id FROM keep_work.royan_lab_specimens UNION SELECT patient_id FROM keep_work.royan_vitals
    UNION SELECT patient_id FROM keep_work.royan_encounter_notes UNION SELECT patient_id FROM keep_work.royan_prescriptions UNION SELECT patient_id FROM keep_work.royan_dispensing
    UNION SELECT patient_id FROM keep_work.royan_patient_insurance UNION SELECT patient_id FROM keep_work.royan_allergies UNION SELECT patient_id FROM keep_work.royan_clinical_event_log
    UNION SELECT patient_id FROM keep_work.royan_result_emails UNION SELECT patient_id FROM keep_work.royan_lab_critical_alerts UNION SELECT patient_id FROM keep_work.royan_admission_requests);
CREATE TABLE keep_work.k_encounter AS
  SELECT id, external_source, external_id FROM royan_encounters WHERE external_source IS NOT NULL AND id IN (
    SELECT encounter_id FROM keep_work.royan_lab_orders UNION SELECT encounter_id FROM keep_work.royan_radiology_orders UNION SELECT encounter_id FROM keep_work.royan_billing
    UNION SELECT encounter_id FROM keep_work.royan_bill_items UNION SELECT encounter_id FROM keep_work.royan_vitals UNION SELECT encounter_id FROM keep_work.royan_encounter_notes
    UNION SELECT encounter_id FROM keep_work.royan_prescriptions UNION SELECT encounter_id FROM keep_work.royan_clinical_event_log UNION SELECT encounter_id FROM keep_work.royan_admission_requests);
-- Hope orders, bills and prescriptions that work done in Roy hangs on (a result, a payment, a supply, a reading receipt)
CREATE TABLE keep_work.k_lab AS SELECT id, external_source, external_id FROM royan_lab_orders WHERE external_source IS NOT NULL AND id IN (
    SELECT lab_order_id FROM keep_work.royan_lab_results UNION SELECT lab_order_id FROM keep_work.royan_lab_specimens UNION SELECT order_id FROM keep_work.royan_result_reviews WHERE kind = 'lab');
CREATE TABLE keep_work.k_scan AS SELECT id, external_source, external_id FROM royan_radiology_orders WHERE external_source IS NOT NULL AND id IN (SELECT order_id FROM keep_work.royan_result_reviews WHERE kind = 'scan');
CREATE TABLE keep_work.k_bill AS SELECT id, external_source, external_id FROM royan_billing WHERE external_source IS NOT NULL AND id IN (SELECT billing_id FROM keep_work.royan_payments);
CREATE TABLE keep_work.k_rx AS SELECT id, external_source, external_id FROM royan_prescriptions WHERE external_source IS NOT NULL AND id IN (SELECT prescription_id FROM keep_work.royan_dispensing);
-- Scans of Hope's own orders reported in Roy: the report must come too
CREATE TABLE keep_work.hope_scans_done AS SELECT * FROM royan_radiology_orders WHERE external_source IS NOT NULL AND (pacs_study_uid IS NOT NULL OR reported_at >= '2026-12-11' OR verified_at >= '2026-12-11');

-- the lists they point at, by what stays the same in both databases
CREATE TABLE keep_work.k_staff AS SELECT id, user_id, external_source, external_id, lower(email) AS email, staff_number FROM royan_staff;
CREATE TABLE keep_work.k_service AS SELECT id, name, category, service_code FROM royan_service_catalog;
CREATE TABLE keep_work.k_lab_test AS SELECT id, name, code FROM royan_lab_catalog;
CREATE TABLE keep_work.k_template AS SELECT id, test_name, version FROM royan_lab_test_templates;
CREATE TABLE keep_work.k_hmo AS SELECT id, name FROM royan_hmos;
CREATE TABLE keep_work.k_drug AS SELECT id, generic_name, strength, form, external_id FROM royan_drug_formulary;
CREATE TABLE keep_work.k_batch AS SELECT id, external_source, external_id FROM royan_inventory_batches WHERE id IN (SELECT batch_id FROM keep_work.royan_dispensing);
CREATE TABLE keep_work.k_dept AS SELECT id, name FROM royan_departments;
-- hospital numbers this server already knew (a person holding one keeps it)
CREATE TABLE keep_work.k_mrn AS SELECT mrn FROM royan_patients WHERE external_source IS NOT NULL;

SELECT 'saved ' || t AS what, n FROM (
  SELECT 'patients registered in Roy' t, count(*) n FROM keep_work.royan_patients UNION ALL SELECT 'visits', count(*) FROM keep_work.royan_encounters
  UNION ALL SELECT 'scan orders', count(*) FROM keep_work.royan_radiology_orders UNION ALL SELECT 'lab orders', count(*) FROM keep_work.royan_lab_orders
  UNION ALL SELECT 'lab results', count(*) FROM keep_work.royan_lab_results UNION ALL SELECT 'bills', count(*) FROM keep_work.royan_billing
  UNION ALL SELECT 'payments', count(*) FROM keep_work.royan_payments UNION ALL SELECT 'Scancare referrers', count(*) FROM keep_work.scancare_referrers
  UNION ALL SELECT 'Hope scans reported in Roy', count(*) FROM keep_work.hope_scans_done UNION ALL SELECT '(left out: test patients)', count(*) FROM keep_work.test_patients) x;
