-- Step 2 of keeping this server's sign-ins across restore_full.sh.
-- Runs on the NEW database (go-live dump restored + post_restore_cleanup.sql,
-- so royan_users is empty) after keep_accounts_<time>.dump has been restored
-- into schema keep_accounts. Puts back every login exactly as it was (same id,
-- email, password hash, roles, active flag) and re-attaches it to its staff
-- profile. All-or-nothing: any error rolls the whole merge back.
--
-- Staff: the dump's staff ids are referenced by the imported history
-- (appointment slots, lab orders, encounters...), so a login is attached to the
-- matching dump staff row - same id, else same Hope id, else same email, else
-- same staff number. Only profiles with no match are added as new staff rows.
\set ON_ERROR_STOP on
BEGIN;

-- copy a keep_accounts table into public using the columns both have
CREATE FUNCTION keep_accounts.copy_into(src text, dst text, conflict text DEFAULT 'ON CONFLICT DO NOTHING')
RETURNS bigint LANGUAGE plpgsql AS $$
DECLARE cols text; n bigint;
BEGIN
  IF to_regclass('keep_accounts.' || src) IS NULL THEN RETURN 0; END IF;
  SELECT string_agg(quote_ident(d.column_name), ',' ORDER BY d.ordinal_position) INTO cols
  FROM information_schema.columns d
  JOIN information_schema.columns s
    ON s.table_schema = 'keep_accounts' AND s.table_name = src AND s.column_name = d.column_name
  WHERE d.table_schema = 'public' AND d.table_name = dst AND d.is_generated = 'NEVER';
  -- OVERRIDING SYSTEM VALUE: keep the saved ids even on GENERATED ALWAYS
  -- identity columns (clinical_module_grants.id); harmless elsewhere.
  EXECUTE format('INSERT INTO public.%I (%s) OVERRIDING SYSTEM VALUE SELECT %s FROM keep_accounts.%I %s', dst, cols, cols, src, conflict);
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;

CREATE TABLE keep_accounts.report (step text, n bigint);

-- 1. logins (royan_users was emptied by post_restore_cleanup.sql)
INSERT INTO keep_accounts.report SELECT 'logins restored', keep_accounts.copy_into('users', 'royan_users', '');

-- 2. staff profiles -> match to the dump's staff rows
DO $$ BEGIN
  IF to_regclass('keep_accounts.staff') IS NULL THEN
    CREATE TABLE keep_accounts.staff (LIKE public.royan_staff);
  END IF;
END $$;

CREATE TABLE keep_accounts.staff_map AS
SELECT k.id AS client_id, k.user_id,
  COALESCE(
    (SELECT p.id FROM public.royan_staff p WHERE p.id = k.id),
    (SELECT p.id FROM public.royan_staff p WHERE k.external_source IS NOT NULL AND k.external_id IS NOT NULL
                                             AND p.external_source = k.external_source AND p.external_id = k.external_id LIMIT 1),
    (SELECT p.id FROM public.royan_staff p WHERE k.email IS NOT NULL AND lower(p.email) = lower(k.email) LIMIT 1),
    (SELECT p.id FROM public.royan_staff p WHERE k.staff_number IS NOT NULL AND p.staff_number = k.staff_number LIMIT 1)
  ) AS dump_id
FROM keep_accounts.staff k;

-- two logins must never land on one staff row (uq_royan_staff_user_id): the
-- earliest-created keeps the match, the others are added as their own rows
UPDATE keep_accounts.staff_map m SET dump_id = NULL
WHERE dump_id IS NOT NULL AND client_id <> (
  SELECT m2.client_id FROM keep_accounts.staff_map m2 JOIN keep_accounts.staff k2 ON k2.id = m2.client_id
  WHERE m2.dump_id = m.dump_id ORDER BY k2.created_at NULLS LAST, k2.id LIMIT 1);

-- matched: attach the login and keep what the person or the admin filled in on this server - above all the email, which
-- is how the app finds a signed-in person's profile and which Hope does not have. Pay and contract stay as the dump has them.
CREATE TABLE keep_accounts.login_email AS
  SELECT m.dump_id, k.id AS client_id, lower(COALESCE(u.email, k.email)) AS email
  FROM keep_accounts.staff k JOIN keep_accounts.staff_map m ON m.client_id = k.id LEFT JOIN public.royan_users u ON u.id = k.user_id;
UPDATE public.royan_staff p SET email = NULL
FROM keep_accounts.login_email e WHERE lower(p.email) = e.email AND p.id IS DISTINCT FROM e.dump_id;
UPDATE public.royan_staff p
SET user_id    = k.user_id,
    email      = e.email,
    role       = COALESCE(k.role, p.role),
    is_active  = COALESCE(k.is_active, p.is_active),
    tour_state = COALESCE(k.tour_state, p.tour_state),
    full_name  = COALESCE(NULLIF(trim(k.full_name), ''), p.full_name),
    designation = COALESCE(NULLIF(trim(k.designation), ''), p.designation),
    department = COALESCE(NULLIF(trim(k.department), ''), p.department),
    department_id = COALESCE((SELECT d.id FROM public.royan_departments d WHERE lower(d.name) = lower(trim(k.department)) LIMIT 1), p.department_id),
    phone      = COALESCE(k.phone, p.phone),
    personal_email = COALESCE(k.personal_email, p.personal_email),
    specialty  = COALESCE(k.specialty, p.specialty),
    license_number = COALESCE(k.license_number, p.license_number),
    show_name_on_documents = COALESCE(k.show_name_on_documents, p.show_name_on_documents),
    metadata   = COALESCE(p.metadata, '{}'::jsonb) || COALESCE(k.metadata, '{}'::jsonb),
    updated_at = now()
FROM keep_accounts.staff_map m JOIN keep_accounts.staff k ON k.id = m.client_id JOIN keep_accounts.login_email e ON e.client_id = k.id
WHERE p.id = m.dump_id;
INSERT INTO keep_accounts.report SELECT 'staff profiles matched to imported staff', count(*) FROM keep_accounts.staff_map WHERE dump_id IS NOT NULL;

-- unmatched: add as new staff rows (department only if it exists here)
DELETE FROM keep_accounts.staff k USING keep_accounts.staff_map m WHERE m.client_id = k.id AND m.dump_id IS NOT NULL;
UPDATE keep_accounts.staff k SET department_id = NULL
WHERE department_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.royan_departments d WHERE d.id = k.department_id);
INSERT INTO keep_accounts.report SELECT 'staff profiles added (no match in the dump)', keep_accounts.copy_into('staff', 'royan_staff');

-- every saved login must now have its staff profile, or the merge is wrong
DO $$
DECLARE missing int;
BEGIN
  SELECT count(*) INTO missing FROM keep_accounts.staff_map m
  WHERE NOT EXISTS (SELECT 1 FROM public.royan_staff p WHERE p.user_id = m.user_id);
  IF missing > 0 THEN
    RAISE EXCEPTION '% saved login(s) could not be re-attached to a staff profile (email/staff_number clash) - nothing changed', missing;
  END IF;
END $$;

-- 3. sessions, so signed-in users stay signed in
INSERT INTO keep_accounts.report SELECT 'sessions kept', keep_accounts.copy_into('refresh_tokens', 'royan_refresh_tokens');

-- 4. staff registrations (approval history), pointed at the matched staff rows
DO $$ BEGIN
  IF to_regclass('keep_accounts.registrations') IS NOT NULL THEN
    UPDATE keep_accounts.registrations r SET created_staff_id = m.dump_id
      FROM keep_accounts.staff_map m WHERE r.created_staff_id = m.client_id AND m.dump_id IS NOT NULL;
    UPDATE keep_accounts.registrations r SET created_staff_id = NULL
      WHERE created_staff_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.royan_staff p WHERE p.id = r.created_staff_id);
    UPDATE keep_accounts.registrations r SET department_id = NULL
      WHERE department_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.royan_departments d WHERE d.id = r.department_id);
  END IF;
END $$;
INSERT INTO keep_accounts.report SELECT 'staff registrations kept', keep_accounts.copy_into('registrations', 'royan_staff_registrations');

-- 5. preferences and module access (only for organisations/facilities that exist here)
INSERT INTO keep_accounts.report SELECT 'preferences kept', keep_accounts.copy_into('prefs', 'staff_preferences');
DO $$ BEGIN
  IF to_regclass('keep_accounts.grants') IS NOT NULL THEN
    DELETE FROM keep_accounts.grants g WHERE g.organisation_id IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM public.clinical_organisations o WHERE o.id = g.organisation_id);
  END IF;
  IF to_regclass('keep_accounts.memberships') IS NOT NULL THEN
    DELETE FROM keep_accounts.memberships g WHERE NOT EXISTS (SELECT 1 FROM public.clinical_organisations o WHERE o.id = g.organisation_id);
    UPDATE keep_accounts.memberships g SET facility_id = NULL
      WHERE facility_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.clinical_facilities f WHERE f.id = g.facility_id);
  END IF;
END $$;
INSERT INTO keep_accounts.report SELECT 'module grants kept', keep_accounts.copy_into('grants', 'clinical_module_grants');
INSERT INTO keep_accounts.report SELECT 'clinical memberships kept', keep_accounts.copy_into('memberships', 'clinical_user_memberships');

-- 5b. signatures, and the note templates and phrases people wrote for themselves here, put on the same person
DO $$
DECLARE t record; n bigint; cols text;
BEGIN
  FOR t IN SELECT * FROM (VALUES ('signatures', 'royan_staff_signatures', 'staff_id'), ('note_templates', 'royan_note_templates', 'owner_staff_id'),
                                 ('phrases', 'royan_smart_phrases', 'owner_staff_id')) v(src, dst, who) LOOP
    CONTINUE WHEN to_regclass('keep_accounts.' || t.src) IS NULL;
    SELECT string_agg(quote_ident(d.column_name), ',') INTO cols FROM information_schema.columns d
    WHERE d.table_schema = 'public' AND d.table_name = t.dst AND d.column_name NOT IN ('id', t.who)
      AND EXISTS (SELECT 1 FROM information_schema.columns s WHERE s.table_schema = 'keep_accounts' AND s.table_name = t.src AND s.column_name = d.column_name);
    EXECUTE format($f$
      INSERT INTO public.%1$I (%3$I, %4$s)
      SELECT p.id, %5$s FROM keep_accounts.%2$I k
      LEFT JOIN keep_accounts.staff_map m ON m.client_id = k.%3$I
      JOIN public.royan_staff p ON p.id = COALESCE(m.dump_id, k.%3$I)
      ON CONFLICT DO NOTHING$f$, t.dst, t.src, t.who, cols, 'k.' || replace(cols, ',', ',k.'));
    GET DIAGNOSTICS n = ROW_COUNT;
    INSERT INTO keep_accounts.report VALUES (replace(t.src, '_', ' ') || ' kept', n);
  END LOOP;
END $$;

-- 5c. the backup times and the billing switches management set here (pay first, Scancare's share...)
DO $$
DECLARE n bigint;
BEGIN
  IF to_regclass('keep_accounts.backup_settings') IS NOT NULL AND EXISTS (SELECT 1 FROM keep_accounts.backup_settings) THEN
    DELETE FROM public.royan_backup_settings;
    PERFORM keep_accounts.copy_into('backup_settings', 'royan_backup_settings');
  END IF;
  IF to_regclass('keep_accounts.billing_settings') IS NOT NULL THEN
    INSERT INTO public.royan_billing_settings (key, value) SELECT key, value FROM keep_accounts.billing_settings
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value;
    GET DIAGNOSTICS n = ROW_COUNT;
    INSERT INTO keep_accounts.report VALUES ('billing settings kept', n);
  END IF;
END $$;

-- 6. clinic hours and days off, put on the same doctor as the dump knows them
DO $$
DECLARE t record; n bigint;
BEGIN
  FOR t IN SELECT * FROM (VALUES ('doctor_hours', 'royan_doctor_hours', 'weekday, on_date, starts, ends, visit_mins, set_by, created_at'),
                                 ('doctor_days_off', 'royan_doctor_days_off', 'day_from, day_to, reason, set_by, created_at'),
                                 ('staff_shifts', 'royan_staff_shifts', 'department, shift_type, shift_date, start_time, end_time, status, notes, set_by, picked_by_self')) v(src, dst, cols) LOOP
    CONTINUE WHEN to_regclass('keep_accounts.' || t.src) IS NULL OR to_regclass('public.' || t.dst) IS NULL;
    EXECUTE format($f$
      INSERT INTO public.%1$I (%5$I, %3$s)
      SELECT who.id, %4$s FROM keep_accounts.%2$I k CROSS JOIN LATERAL (
        SELECT COALESCE(
          (SELECT p.id FROM public.royan_staff p WHERE p.id = k.doctor_id),
          (SELECT m.dump_id FROM keep_accounts.staff_map m WHERE m.client_id = k.doctor_id),
          (SELECT p.id FROM public.royan_staff p WHERE p.external_source = k.d_source AND p.external_id = k.d_ext LIMIT 1),
          (SELECT p.id FROM public.royan_staff p WHERE lower(p.email) = lower(k.d_email) LIMIT 1),
          (SELECT p.id FROM public.royan_staff p WHERE p.staff_number = k.d_number LIMIT 1)) AS id) who
      WHERE who.id IS NOT NULL$f$, t.dst, t.src, t.cols, 'k.' || replace(t.cols, ', ', ', k.'),
                  CASE WHEN t.src = 'staff_shifts' THEN 'staff_id' ELSE 'doctor_id' END);
    GET DIAGNOSTICS n = ROW_COUNT;
    INSERT INTO keep_accounts.report VALUES (replace(t.src, '_', ' ') || ' kept', n);
  END LOOP;
  IF to_regclass('keep_accounts.rota_duties') IS NOT NULL AND to_regclass('public.royan_rota_duties') IS NOT NULL THEN
    DELETE FROM public.royan_rota_duties;
    INSERT INTO public.royan_rota_duties SELECT * FROM keep_accounts.rota_duties;
    -- the kinds of emergency as the medical director left them
    INSERT INTO public.royan_emergency_types (code, label, sort, active, suggest) SELECT code, label, sort, active, suggest FROM keep_accounts.emergency_types
    ON CONFLICT (code) DO UPDATE SET label = EXCLUDED.label, sort = EXCLUDED.sort, active = EXCLUDED.active, suggest = EXCLUDED.suggest;
  END IF;
END $$;

-- ids were kept, so move each numeric id sequence past them (else the next
-- new grant/registration collides on its primary key)
DO $$
DECLARE t text; seq text; mx bigint;
BEGIN
  FOREACH t IN ARRAY ARRAY['royan_staff_registrations','clinical_module_grants','clinical_user_memberships','royan_refresh_tokens'] LOOP
    IF to_regclass('public.' || t) IS NULL THEN CONTINUE; END IF;
    IF (SELECT data_type FROM information_schema.columns WHERE table_schema='public' AND table_name=t AND column_name='id')
       NOT IN ('integer','bigint','smallint') THEN CONTINUE; END IF;
    seq := pg_get_serial_sequence('public.' || t, 'id');
    IF seq IS NULL THEN CONTINUE; END IF;
    EXECUTE format('SELECT max(id) FROM public.%I', t) INTO mx;
    IF mx IS NOT NULL THEN PERFORM setval(seq, mx); END IF;
  END LOOP;
END $$;

-- bill/receipt counters: keep the higher of this server's and the dump's, so no printed number is reissued
DO $$
DECLARE r record; cur bigint; called boolean;
BEGIN
  IF to_regclass('keep_accounts.seqs') IS NULL THEN RETURN; END IF;
  FOR r IN SELECT * FROM keep_accounts.seqs LOOP
    IF to_regclass('public.' || r.name) IS NULL OR r.last_value IS NULL OR r.last_value < 1 THEN CONTINUE; END IF;
    EXECUTE format('SELECT last_value, is_called FROM public.%I', r.name) INTO cur, called;
    IF NOT called THEN cur := cur - 1; END IF;
    IF r.last_value > cur THEN
      PERFORM setval('public.' || r.name, r.last_value, true);
      INSERT INTO keep_accounts.report VALUES ('counter ' || r.name || ' kept at this server''s value', r.last_value);
    END IF;
  END LOOP;
END $$;

SELECT step, n FROM keep_accounts.report;

COMMIT;
DROP SCHEMA keep_accounts CASCADE;
