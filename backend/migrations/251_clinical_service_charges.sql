-- ============================================================================
-- Clinical Follow-up — the module's own financial sub-ledger.
--
-- The module's money is neither Royan's nor Scancare's. Every charge it raises
-- belongs to the module's OWN legal entity (code 'CLF', set up via
-- fin.hospital.ensure_clinical_entity), so it posts into a separate set of books
-- that Roy Books shows as its own company and never lumps in with RHL or SCN.
--
-- This table is the module's sub-ledger: what was charged, to whom, for which
-- episode/investigation, and how much has been paid. Posting it into the CLF
-- general ledger (fin_journals) is an explicit, auditable step (posted_journal_id
-- records the link) — never a silent write into the wider finance system.
--
-- Same tenant isolation as the rest of the module: organisation_id + facility_id
-- + FORCE row-level security under the clinical_app role.
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.clinical_service_charges (
    id               bigint        GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    organisation_id  bigint        NOT NULL REFERENCES public.clinical_organisations(id) ON DELETE RESTRICT,
    facility_id      bigint        NOT NULL REFERENCES public.clinical_facilities(id) ON DELETE RESTRICT,
    legal_entity_id  uuid          NOT NULL,                 -- the CLF books this charge belongs to
    patient_id       bigint        NOT NULL REFERENCES public.royan_patients(id) ON DELETE RESTRICT,
    episode_id       bigint        REFERENCES public.clinical_followup_episodes(id) ON DELETE SET NULL,
    investigation_id bigint        REFERENCES public.clinical_investigations(id) ON DELETE SET NULL,
    service_code     text,
    description      text          NOT NULL,
    quantity         numeric(12,2) NOT NULL DEFAULT 1,
    unit_amount      numeric(14,2) NOT NULL DEFAULT 0,
    amount           numeric(14,2) NOT NULL DEFAULT 0,
    currency         text          NOT NULL DEFAULT 'NGN',
    status           text          NOT NULL DEFAULT 'draft'
                                   CHECK (status IN ('draft', 'billed', 'part_paid', 'paid', 'void')),
    amount_paid      numeric(14,2) NOT NULL DEFAULT 0,
    posted_journal_id uuid,                                  -- set when posted to the CLF general ledger
    charged_by       uuid,
    charged_at       timestamptz   NOT NULL DEFAULT now(),
    void_reason      text,
    notes            text,
    version          integer       NOT NULL DEFAULT 1,
    created_at       timestamptz   NOT NULL DEFAULT now(),
    updated_at       timestamptz   NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_csc_tenant_status ON public.clinical_service_charges (organisation_id, facility_id, status);
CREATE INDEX IF NOT EXISTS idx_csc_episode       ON public.clinical_service_charges (episode_id);
CREATE INDEX IF NOT EXISTS idx_csc_patient       ON public.clinical_service_charges (patient_id);
CREATE INDEX IF NOT EXISTS idx_csc_entity        ON public.clinical_service_charges (legal_entity_id);

-- Row-level security (same fail-closed, NULLIF-hardened policy as the other tenant tables).
ALTER TABLE public.clinical_service_charges ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.clinical_service_charges FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON public.clinical_service_charges;
CREATE POLICY tenant_isolation ON public.clinical_service_charges
  USING (organisation_id = NULLIF(current_setting('app.current_org', true), '')::bigint
         AND facility_id = NULLIF(current_setting('app.current_facility', true), '')::bigint)
  WITH CHECK (organisation_id = NULLIF(current_setting('app.current_org', true), '')::bigint
         AND facility_id = NULLIF(current_setting('app.current_facility', true), '')::bigint);

-- The clinical role must reach this new table (migration 249's grant loop ran before it existed).
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'clinical_app') THEN
        GRANT SELECT, INSERT, UPDATE, DELETE ON public.clinical_service_charges TO clinical_app;
    END IF;
END $$;
