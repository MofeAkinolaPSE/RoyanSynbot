-- ============================================================================
-- Clinical Follow-up — Stage 1 Row-Level Security (tenant isolation at the DB).
--
-- Defense-in-depth on top of the service layer's org/facility filtering. The
-- app connects as the table owner, so plain RLS would be bypassed; FORCE ROW
-- LEVEL SECURITY makes the policies apply to the owner too. The clinical
-- service sets two transaction-local settings at the start of every request
-- (app.current_org, app.current_facility); the policies read them with the
-- missing_ok form of current_setting, so when they are UNSET the comparison is
-- against NULL and NO rows are visible (fail-closed). A session that forgets to
-- set the tenant sees nothing rather than everything.
--
-- Only the clinical_* tenant tables are touched. Child tables without their own
-- org/facility columns are gated through their RLS-protected parent.
--
-- Forward-only, idempotent. Dropping a policy first keeps re-runs clean.
-- ============================================================================

DO $$
DECLARE
    t text;
    -- tables that carry organisation_id + facility_id directly
    direct text[] := ARRAY[
        'clinical_followup_episodes', 'clinical_investigations', 'clinical_investigation_results',
        'clinical_doctor_reviews', 'clinical_contact_overrides', 'clinical_contact_attempts', 'clinical_stents'];
BEGIN
    FOREACH t IN ARRAY direct LOOP
        EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
        EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', t);
        EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON public.%I', t);
        EXECUTE format($f$
            CREATE POLICY tenant_isolation ON public.%I
              USING (organisation_id = current_setting('app.current_org', true)::bigint
                     AND facility_id = current_setting('app.current_facility', true)::bigint)
              WITH CHECK (organisation_id = current_setting('app.current_org', true)::bigint
                     AND facility_id = current_setting('app.current_facility', true)::bigint)
        $f$, t);
    END LOOP;
END $$;

-- Notifications: organisation-scoped (facility may be null for org-wide alerts).
ALTER TABLE public.clinical_notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.clinical_notifications FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON public.clinical_notifications;
CREATE POLICY tenant_isolation ON public.clinical_notifications
  USING (organisation_id = current_setting('app.current_org', true)::bigint)
  WITH CHECK (organisation_id = current_setting('app.current_org', true)::bigint);

-- Child tables (no org/facility column): gated through their RLS-protected parent, which is itself filtered by
-- the policies above, so the EXISTS naturally returns nothing for the wrong tenant.
ALTER TABLE public.clinical_episode_investigations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.clinical_episode_investigations FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON public.clinical_episode_investigations;
CREATE POLICY tenant_isolation ON public.clinical_episode_investigations
  USING (EXISTS (SELECT 1 FROM public.clinical_followup_episodes e WHERE e.id = episode_id))
  WITH CHECK (EXISTS (SELECT 1 FROM public.clinical_followup_episodes e WHERE e.id = episode_id));

ALTER TABLE public.clinical_result_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.clinical_result_versions FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON public.clinical_result_versions;
CREATE POLICY tenant_isolation ON public.clinical_result_versions
  USING (EXISTS (SELECT 1 FROM public.clinical_investigation_results r WHERE r.id = result_id))
  WITH CHECK (EXISTS (SELECT 1 FROM public.clinical_investigation_results r WHERE r.id = result_id));

ALTER TABLE public.clinical_stent_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.clinical_stent_events FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON public.clinical_stent_events;
CREATE POLICY tenant_isolation ON public.clinical_stent_events
  USING (EXISTS (SELECT 1 FROM public.clinical_stents s WHERE s.id = stent_id))
  WITH CHECK (EXISTS (SELECT 1 FROM public.clinical_stents s WHERE s.id = stent_id));
