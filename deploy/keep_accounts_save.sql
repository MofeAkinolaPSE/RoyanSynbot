-- Step 1 of keeping this server's sign-ins across restore_full.sh.
-- Runs on the CURRENT database, before it is replaced. Copies every login and
-- what hangs off it into schema keep_accounts (plain tables, no constraints),
-- which restore_full.sh then pg_dumps to keep_accounts_<time>.dump.
-- Merged back by keep_accounts_merge.sql after the go-live dump is restored.
DROP SCHEMA IF EXISTS keep_accounts CASCADE;
CREATE SCHEMA keep_accounts;

DO $$
DECLARE
  t record;
BEGIN
  FOR t IN SELECT * FROM (VALUES
      ('royan_users',               'users',         'TRUE'),
      ('royan_staff',               'staff',         'user_id IS NOT NULL'),
      ('royan_refresh_tokens',      'refresh_tokens','TRUE'),
      ('royan_staff_registrations', 'registrations', 'TRUE'),
      ('staff_preferences',         'prefs',         'TRUE'),
      ('clinical_module_grants',    'grants',        'TRUE'),
      ('clinical_user_memberships', 'memberships',   'TRUE'),
      ('royan_staff_signatures',    'signatures',    'TRUE'),
      ('royan_note_templates',      'note_templates','owner_staff_id IS NOT NULL AND external_id IS NULL'),
      ('royan_smart_phrases',       'phrases',       'owner_staff_id IS NOT NULL AND external_id IS NULL'),
      ('royan_backup_settings',     'backup_settings','TRUE'),
      ('royan_billing_settings',    'billing_settings', $c$key !~ '_(id|since)$'$c$)
    ) v(src, dst, cond)
  LOOP
    IF to_regclass('public.' || t.src) IS NOT NULL THEN
      EXECUTE format('CREATE TABLE keep_accounts.%I AS SELECT * FROM public.%I WHERE %s', t.dst, t.src, t.cond);
    END IF;
  END LOOP;
END $$;

-- Document-number counters (bills, receipts): the client keeps numbering where IT got to, so a number already
-- printed on a bill or receipt here is never issued again after the restore.
CREATE TABLE keep_accounts.seqs (name text PRIMARY KEY, last_value bigint);
DO $$
DECLARE s text; v bigint; called boolean;
BEGIN
  FOREACH s IN ARRAY ARRAY['royan_bill_seq','royan_receipt_seq','scancare_bill_seq','scancare_receipt_seq'] LOOP
    IF to_regclass('public.' || s) IS NOT NULL THEN
      EXECUTE format('SELECT last_value, is_called FROM public.%I', s) INTO v, called;
      INSERT INTO keep_accounts.seqs VALUES (s, CASE WHEN called THEN v ELSE v - 1 END);
    END IF;
  END LOOP;
END $$;

-- Clinic hours and days off the doctors have already set here, with what identifies the doctor in the dump's staff list
DO $$ BEGIN
  IF to_regclass('public.royan_doctor_hours') IS NOT NULL THEN
    CREATE TABLE keep_accounts.doctor_hours AS
      SELECT h.*, s.external_source AS d_source, s.external_id AS d_ext, s.email AS d_email, s.staff_number AS d_number
      FROM public.royan_doctor_hours h JOIN public.royan_staff s ON s.id = h.doctor_id;
    CREATE TABLE keep_accounts.doctor_days_off AS
      SELECT h.*, s.external_source AS d_source, s.external_id AS d_ext, s.email AS d_email, s.staff_number AS d_number
      FROM public.royan_doctor_days_off h JOIN public.royan_staff s ON s.id = h.doctor_id;
  END IF;
  -- the rota from today on, and its duty times
  IF to_regclass('public.royan_rota_duties') IS NOT NULL THEN
    CREATE TABLE keep_accounts.staff_shifts AS
      SELECT h.*, s.external_source AS d_source, s.external_id AS d_ext, s.email AS d_email, s.staff_number AS d_number, h.staff_id AS doctor_id
      FROM public.royan_staff_shifts h JOIN public.royan_staff s ON s.id = h.staff_id WHERE h.shift_date >= current_date;
    CREATE TABLE keep_accounts.rota_duties AS SELECT * FROM public.royan_rota_duties;
    CREATE TABLE keep_accounts.emergency_types AS SELECT * FROM public.royan_emergency_types;
  END IF;
END $$;

SELECT 'saved logins' AS what, count(*) FROM keep_accounts.users
UNION ALL SELECT 'saved staff profiles linked to a login', count(*) FROM keep_accounts.staff;
