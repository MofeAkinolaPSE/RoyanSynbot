-- ============================================================================
-- Clinical Follow-up — module settings (configurable stent reminders + channels)
-- and the AR link on service charges.
--
--  * clinical_module_settings: per-facility, holds the stent reminder schedule
--    (days-before offsets, overdue cadence, due-soon window), the clinical
--    sign-off on that schedule, and which external channels are enabled.
--  * clinical_service_charges.posted_invoice_id: when a charge is posted to the
--    CLF books it now becomes a proper AR sales invoice (not a bare journal);
--    this links the charge to that invoice.
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.clinical_module_settings (
    id                          bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    organisation_id             bigint      NOT NULL REFERENCES public.clinical_organisations(id) ON DELETE CASCADE,
    facility_id                 bigint      NOT NULL REFERENCES public.clinical_facilities(id) ON DELETE CASCADE,
    stent_reminder_days_before  integer[]   NOT NULL DEFAULT '{14,7,1}',   -- alert this many days before planned removal
    stent_overdue_daily         boolean     NOT NULL DEFAULT true,          -- a daily nudge once overdue
    stent_due_soon_window       integer     NOT NULL DEFAULT 14,            -- the "due soon" dashboard window
    reminders_approved_by       uuid,                                       -- clinical sign-off on the schedule
    reminders_approved_at       timestamptz,
    external_channels           text[]      NOT NULL DEFAULT '{}',          -- {whatsapp,email}; in-app is always on
    updated_by                  uuid,
    updated_at                  timestamptz NOT NULL DEFAULT now(),
    UNIQUE (organisation_id, facility_id)
);

-- Seed defaults for the launch facility (RHL main).
INSERT INTO public.clinical_module_settings (organisation_id, facility_id)
    SELECT f.organisation_id, f.id FROM public.clinical_facilities f
    JOIN public.clinical_organisations o ON o.id = f.organisation_id
    WHERE o.code = 'RHL'
    ON CONFLICT (organisation_id, facility_id) DO NOTHING;

ALTER TABLE public.clinical_module_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.clinical_module_settings FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON public.clinical_module_settings;
CREATE POLICY tenant_isolation ON public.clinical_module_settings
  USING (organisation_id = NULLIF(current_setting('app.current_org', true), '')::bigint
         AND facility_id = NULLIF(current_setting('app.current_facility', true), '')::bigint)
  WITH CHECK (organisation_id = NULLIF(current_setting('app.current_org', true), '')::bigint
         AND facility_id = NULLIF(current_setting('app.current_facility', true), '')::bigint);

ALTER TABLE public.clinical_service_charges ADD COLUMN IF NOT EXISTS posted_invoice_id uuid;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'clinical_app') THEN
        GRANT SELECT, INSERT, UPDATE, DELETE ON public.clinical_module_settings TO clinical_app;
    END IF;
END $$;
