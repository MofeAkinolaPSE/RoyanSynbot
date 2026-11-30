-- ============================================================================
-- Clinical Follow-up — the non-superuser role that makes RLS actually bite.
--
-- The application connects as a superuser, and superusers bypass row-level
-- security no matter what. So the clinical service switches role for the
-- duration of each request transaction (SET LOCAL ROLE clinical_app) — a plain
-- NOLOGIN role with no superuser and no BYPASSRLS — and under that role the
-- policies in migration 248 are enforced. The switch is transaction-local; the
-- connection and pool are unchanged, and nothing outside the clinical module is
-- affected. The role is granted only what the module touches.
-- ============================================================================

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'clinical_app') THEN
        CREATE ROLE clinical_app NOLOGIN NOBYPASSRLS;
    END IF;
END $$;

GRANT USAGE ON SCHEMA public TO clinical_app;

-- Full DML on the module's own tables (RLS then restricts WHICH rows).
DO $$
DECLARE t text;
BEGIN
    FOR t IN SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename LIKE 'clinical_%' LOOP
        EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO clinical_app', t);
    END LOOP;
END $$;

-- Read-only access to the canonical records the adapter reads (never written here).
GRANT SELECT ON public.royan_patients   TO clinical_app;
GRANT SELECT ON public.royan_encounters TO clinical_app;
