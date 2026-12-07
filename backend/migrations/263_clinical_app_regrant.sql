-- Re-apply the clinical_app grants (migrations 249, 251, 252) - found 5 Dec 2026.
--
-- A database restored from a dump without privileges (the laptop restore of 4 Dec) keeps the clinical_app role but
-- none of its grants, and those migrations are recorded as applied, so their GRANTs never run again. The clinical
-- module switches to that role per request, so every clinical query then fails with "permission denied" (seen as
-- the stent-reminder sweep failing on start). Idempotent: on a database that already has the grants this changes
-- nothing.
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'clinical_app') THEN
        CREATE ROLE clinical_app NOLOGIN NOBYPASSRLS;
    END IF;
END $$;

GRANT USAGE ON SCHEMA public TO clinical_app;

DO $$
DECLARE t text;
BEGIN
    FOR t IN SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename LIKE 'clinical_%' LOOP
        EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO clinical_app', t);
    END LOOP;
    FOR t IN SELECT sequencename FROM pg_sequences WHERE schemaname = 'public' AND sequencename LIKE 'clinical_%' LOOP
        EXECUTE format('GRANT USAGE, SELECT ON SEQUENCE public.%I TO clinical_app', t);
    END LOOP;
END $$;

GRANT SELECT ON public.royan_patients   TO clinical_app;
GRANT SELECT ON public.royan_encounters TO clinical_app;
