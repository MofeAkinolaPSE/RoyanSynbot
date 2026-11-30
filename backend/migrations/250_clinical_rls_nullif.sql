-- ============================================================================
-- Clinical Follow-up — harden the RLS policies against an empty tenant setting.
--
-- current_setting(..., true) returns '' (not NULL) when a setting was SET then
-- RESET in a session, and ''::bigint raises an error. Wrapping it in NULLIF
-- turns an unset/empty tenant into NULL, so the comparison is simply false and
-- no rows are returned — fail-closed without an error. Re-defines the direct
-- tenant policies from migration 248; the parent-based child policies are
-- unchanged (they inherit the fix through the parent).
-- ============================================================================

DO $$
DECLARE
    t text;
    direct text[] := ARRAY[
        'clinical_followup_episodes', 'clinical_investigations', 'clinical_investigation_results',
        'clinical_doctor_reviews', 'clinical_contact_overrides', 'clinical_contact_attempts', 'clinical_stents'];
BEGIN
    FOREACH t IN ARRAY direct LOOP
        EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON public.%I', t);
        EXECUTE format($f$
            CREATE POLICY tenant_isolation ON public.%I
              USING (organisation_id = NULLIF(current_setting('app.current_org', true), '')::bigint
                     AND facility_id = NULLIF(current_setting('app.current_facility', true), '')::bigint)
              WITH CHECK (organisation_id = NULLIF(current_setting('app.current_org', true), '')::bigint
                     AND facility_id = NULLIF(current_setting('app.current_facility', true), '')::bigint)
        $f$, t);
    END LOOP;
END $$;

DROP POLICY IF EXISTS tenant_isolation ON public.clinical_notifications;
CREATE POLICY tenant_isolation ON public.clinical_notifications
  USING (organisation_id = NULLIF(current_setting('app.current_org', true), '')::bigint)
  WITH CHECK (organisation_id = NULLIF(current_setting('app.current_org', true), '')::bigint);
