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
      ('clinical_user_memberships', 'memberships',   'TRUE')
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

SELECT 'saved logins' AS what, count(*) FROM keep_accounts.users
UNION ALL SELECT 'saved staff profiles linked to a login', count(*) FROM keep_accounts.staff;
