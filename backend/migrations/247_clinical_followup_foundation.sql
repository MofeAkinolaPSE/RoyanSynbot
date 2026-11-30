-- ============================================================================
-- Clinical Follow-up module — Phase 1 foundation (data model + access + audit).
--
-- A bounded clinical domain that lives in the same database as the rest of
-- RoyanHealth but owns its own `clinical_*` tables. Every business-owned row
-- carries organisation_id + facility_id so one company/facility's follow-up
-- records can never be read or mixed with another's. The module is reached
-- only by users holding an explicit per-user grant (clinical_module_grants);
-- that grant is checked server-side on every request and is NOT implied by the
-- admin role — an admin without the grant is denied, exactly like anyone else.
--
-- Patients and encounters are NOT duplicated: clinical rows reference the
-- canonical royan_patients(id)/royan_encounters(id). Statuses are controlled
-- enumerations (CHECK constraints), timestamps are timestamptz (stored UTC).
--
-- Forward-only, idempotent (CREATE ... IF NOT EXISTS), auto-run on backend
-- start, consistent with the existing migration convention.
-- ============================================================================

-- ─── Tenancy ────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.clinical_organisations (
    id            bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    code          text        NOT NULL UNIQUE,              -- stable short key, e.g. 'RHL'
    legal_name    text        NOT NULL,
    status        text        NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'closed')),
    created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.clinical_facilities (
    id               bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    organisation_id  bigint      NOT NULL REFERENCES public.clinical_organisations(id) ON DELETE RESTRICT,
    code             text        NOT NULL,                  -- unique within its organisation
    name             text        NOT NULL,
    timezone         text        NOT NULL DEFAULT 'Africa/Lagos',
    status           text        NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'closed')),
    created_at       timestamptz NOT NULL DEFAULT now(),
    UNIQUE (organisation_id, code)
);

-- Launch tenant: Royan Hospital, one facility. Others are added later without a redesign.
INSERT INTO public.clinical_organisations (code, legal_name)
    VALUES ('RHL', 'Royan Hospital')
    ON CONFLICT (code) DO NOTHING;
INSERT INTO public.clinical_facilities (organisation_id, code, name)
    SELECT o.id, 'RHL-MAIN', 'Royan Hospital — Main'
    FROM public.clinical_organisations o WHERE o.code = 'RHL'
    ON CONFLICT (organisation_id, code) DO NOTHING;

-- ─── Module entitlement (the client's "tick") ───────────────────────────────
-- An active grant = a row with revoked_at IS NULL. Keyed by module_key so the
-- same table can gate future modules. Admin is not special here.
CREATE TABLE IF NOT EXISTS public.clinical_module_grants (
    id           bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id      uuid        NOT NULL REFERENCES public.royan_users(id) ON DELETE CASCADE,
    module_key   text        NOT NULL DEFAULT 'clinical_followup_access',
    organisation_id bigint   REFERENCES public.clinical_organisations(id) ON DELETE CASCADE,
    granted_by   uuid,
    granted_at   timestamptz NOT NULL DEFAULT now(),
    revoked_by   uuid,
    revoked_at   timestamptz,
    reason       text,
    UNIQUE (user_id, module_key)
);
CREATE INDEX IF NOT EXISTS idx_clinical_grants_active
    ON public.clinical_module_grants (module_key, user_id) WHERE revoked_at IS NULL;

-- A user's membership of an organisation/facility within the module (which
-- tenant scope their actions default to). Separate from the grant: a user may
-- be granted the module but must still belong to the tenant they act in.
CREATE TABLE IF NOT EXISTS public.clinical_user_memberships (
    id              bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id         uuid        NOT NULL REFERENCES public.royan_users(id) ON DELETE CASCADE,
    organisation_id bigint      NOT NULL REFERENCES public.clinical_organisations(id) ON DELETE CASCADE,
    facility_id     bigint      REFERENCES public.clinical_facilities(id) ON DELETE SET NULL,
    is_default      boolean     NOT NULL DEFAULT true,
    status          text        NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
    created_at      timestamptz NOT NULL DEFAULT now(),
    UNIQUE (user_id, organisation_id, facility_id)
);

-- ─── Follow-up episodes ─────────────────────────────────────────────────────
-- One planned follow-up that depends on a set of required investigations.
-- Readiness is computed by the backend from the links below; it is never a
-- value the client may set directly.
CREATE TABLE IF NOT EXISTS public.clinical_followup_episodes (
    id               bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    organisation_id  bigint      NOT NULL REFERENCES public.clinical_organisations(id) ON DELETE RESTRICT,
    facility_id      bigint      NOT NULL REFERENCES public.clinical_facilities(id) ON DELETE RESTRICT,
    patient_id       bigint      NOT NULL REFERENCES public.royan_patients(id) ON DELETE RESTRICT,
    encounter_id     bigint      REFERENCES public.royan_encounters(id) ON DELETE SET NULL,
    title            text,
    status           text        NOT NULL DEFAULT 'draft' CHECK (status IN (
                                     'draft', 'waiting_for_results', 'ready_for_review',
                                     'awaiting_contact', 'contacted', 'completed',
                                     'cancelled', 'exception')),
    owner_user_id    uuid,                                  -- responsible clinician / coordinator
    owner_team       text,
    priority         text        NOT NULL DEFAULT 'routine' CHECK (priority IN ('routine', 'urgent', 'stat')),
    ready_at         timestamptz,                           -- when all required results became final
    closed_at        timestamptz,
    cancel_reason    text,
    notes            text,
    version          integer     NOT NULL DEFAULT 1,        -- optimistic concurrency
    created_by       uuid,
    created_at       timestamptz NOT NULL DEFAULT now(),
    updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_cfe_tenant_status ON public.clinical_followup_episodes (organisation_id, facility_id, status);
CREATE INDEX IF NOT EXISTS idx_cfe_patient       ON public.clinical_followup_episodes (patient_id);
CREATE INDEX IF NOT EXISTS idx_cfe_owner         ON public.clinical_followup_episodes (owner_user_id) WHERE owner_user_id IS NOT NULL;

-- ─── Investigations ─────────────────────────────────────────────────────────
-- An ordered test. Its own identity, type, accession and lifecycle. May point
-- at a legacy royan_lab_orders / royan_radiology_orders row via source_table +
-- source_id (read-only link, never a write-through).
CREATE TABLE IF NOT EXISTS public.clinical_investigations (
    id               bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    organisation_id  bigint      NOT NULL REFERENCES public.clinical_organisations(id) ON DELETE RESTRICT,
    facility_id      bigint      NOT NULL REFERENCES public.clinical_facilities(id) ON DELETE RESTRICT,
    patient_id       bigint      NOT NULL REFERENCES public.royan_patients(id) ON DELETE RESTRICT,
    encounter_id     bigint      REFERENCES public.royan_encounters(id) ON DELETE SET NULL,
    type             text        NOT NULL CHECK (type IN ('laboratory', 'radiology')),
    test_code        text,
    test_name        text        NOT NULL,
    accession_no     text,
    priority         text        NOT NULL DEFAULT 'routine' CHECK (priority IN ('routine', 'urgent', 'stat')),
    status           text        NOT NULL DEFAULT 'ordered' CHECK (status IN (
                                     'ordered', 'received', 'processing', 'preliminary',
                                     'finalised', 'cancelled', 'rejected', 'recollection_required')),
    ordered_by       uuid,
    ordered_at       timestamptz NOT NULL DEFAULT now(),
    finalised_at     timestamptz,
    cancel_reason    text,
    source_table     text,                                  -- e.g. 'royan_lab_orders' when linked to legacy
    source_id        bigint,
    version          integer     NOT NULL DEFAULT 1,
    created_at       timestamptz NOT NULL DEFAULT now(),
    updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_cinv_tenant_status ON public.clinical_investigations (organisation_id, facility_id, status);
CREATE INDEX IF NOT EXISTS idx_cinv_patient       ON public.clinical_investigations (patient_id);
CREATE INDEX IF NOT EXISTS idx_cinv_accession     ON public.clinical_investigations (accession_no) WHERE accession_no IS NOT NULL;

-- Episode ↔ investigation membership. required_for_readiness drives the gate;
-- membership_status lets a test be cancelled/waived out of the required set
-- with a recorded reason (never silently).
CREATE TABLE IF NOT EXISTS public.clinical_episode_investigations (
    id                    bigint  GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    episode_id            bigint  NOT NULL REFERENCES public.clinical_followup_episodes(id) ON DELETE CASCADE,
    investigation_id      bigint  NOT NULL REFERENCES public.clinical_investigations(id) ON DELETE CASCADE,
    required_for_readiness boolean NOT NULL DEFAULT true,
    membership_status     text    NOT NULL DEFAULT 'active' CHECK (membership_status IN ('active', 'cancelled', 'waived')),
    reason                text,                             -- required when cancelled/waived
    added_by              uuid,
    decided_by            uuid,
    decided_at            timestamptz,
    created_at            timestamptz NOT NULL DEFAULT now(),
    UNIQUE (episode_id, investigation_id)
);
CREATE INDEX IF NOT EXISTS idx_cei_episode ON public.clinical_episode_investigations (episode_id);

-- ─── Results (with amend history) ───────────────────────────────────────────
-- The current result of an investigation. is_final is only true in the
-- 'finalised'/authenticated state. Amendments append a new result_version and
-- re-open review; the old value is preserved, never overwritten.
CREATE TABLE IF NOT EXISTS public.clinical_investigation_results (
    id               bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    investigation_id bigint      NOT NULL UNIQUE REFERENCES public.clinical_investigations(id) ON DELETE CASCADE,
    organisation_id  bigint      NOT NULL REFERENCES public.clinical_organisations(id) ON DELETE RESTRICT,
    facility_id      bigint      NOT NULL REFERENCES public.clinical_facilities(id) ON DELETE RESTRICT,
    status           text        NOT NULL DEFAULT 'pending' CHECK (status IN (
                                     'pending', 'preliminary', 'finalised', 'amended', 'rejected')),
    is_final         boolean     NOT NULL DEFAULT false,
    result_summary   text,
    result_payload   jsonb,                                 -- validated structured result; documented schema
    interpretation   text,
    entered_by       uuid,
    entered_at       timestamptz,
    verified_by      uuid,                                  -- authenticator / finaliser
    verified_at      timestamptz,
    current_version  integer     NOT NULL DEFAULT 1,
    created_at       timestamptz NOT NULL DEFAULT now(),
    updated_at       timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.clinical_result_versions (
    id               bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    result_id        bigint      NOT NULL REFERENCES public.clinical_investigation_results(id) ON DELETE CASCADE,
    version          integer     NOT NULL,
    status           text        NOT NULL,
    result_summary   text,
    result_payload   jsonb,
    interpretation   text,
    authored_by      uuid,
    authored_at      timestamptz NOT NULL DEFAULT now(),
    amend_reason     text,
    UNIQUE (result_id, version)
);

-- ─── Doctor review ──────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.clinical_doctor_reviews (
    id               bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    episode_id       bigint      NOT NULL REFERENCES public.clinical_followup_episodes(id) ON DELETE CASCADE,
    organisation_id  bigint      NOT NULL REFERENCES public.clinical_organisations(id) ON DELETE RESTRICT,
    facility_id      bigint      NOT NULL REFERENCES public.clinical_facilities(id) ON DELETE RESTRICT,
    reviewed_by      uuid        NOT NULL,
    outcome          text        NOT NULL CHECK (outcome IN ('contact_patient', 'no_action', 'repeat_test', 'refer', 'close', 'other')),
    notes            text,
    reviewed_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_cdr_episode ON public.clinical_doctor_reviews (episode_id);

-- Early-contact override: proceed before all results are final. Never changes
-- the underlying test status; it only records the decision, with a reason.
CREATE TABLE IF NOT EXISTS public.clinical_contact_overrides (
    id               bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    episode_id       bigint      NOT NULL REFERENCES public.clinical_followup_episodes(id) ON DELETE CASCADE,
    organisation_id  bigint      NOT NULL REFERENCES public.clinical_organisations(id) ON DELETE RESTRICT,
    facility_id      bigint      NOT NULL REFERENCES public.clinical_facilities(id) ON DELETE RESTRICT,
    authorised_by    uuid        NOT NULL,
    reason           text        NOT NULL,
    outstanding_snapshot jsonb,                             -- which tests were still pending at override time
    created_at       timestamptz NOT NULL DEFAULT now()
);

-- ─── Patient contact history ────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.clinical_contact_attempts (
    id               bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    episode_id       bigint      NOT NULL REFERENCES public.clinical_followup_episodes(id) ON DELETE CASCADE,
    organisation_id  bigint      NOT NULL REFERENCES public.clinical_organisations(id) ON DELETE RESTRICT,
    facility_id      bigint      NOT NULL REFERENCES public.clinical_facilities(id) ON DELETE RESTRICT,
    patient_id       bigint      NOT NULL REFERENCES public.royan_patients(id) ON DELETE RESTRICT,
    method           text        NOT NULL CHECK (method IN ('phone', 'sms', 'whatsapp', 'email', 'in_person', 'other')),
    outcome          text        NOT NULL CHECK (outcome IN ('reached', 'no_answer', 'wrong_number', 'callback_requested', 'declined', 'other')),
    notes            text,
    next_action_at   timestamptz,
    attempted_by     uuid        NOT NULL,
    attempted_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_cca_episode ON public.clinical_contact_attempts (episode_id);

-- ─── Ureteral stent registry ────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.clinical_stents (
    id               bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    organisation_id  bigint      NOT NULL REFERENCES public.clinical_organisations(id) ON DELETE RESTRICT,
    facility_id      bigint      NOT NULL REFERENCES public.clinical_facilities(id) ON DELETE RESTRICT,
    patient_id       bigint      NOT NULL REFERENCES public.royan_patients(id) ON DELETE RESTRICT,
    encounter_id     bigint      REFERENCES public.royan_encounters(id) ON DELETE SET NULL,
    side             text        NOT NULL CHECK (side IN ('left', 'right', 'bilateral')),
    stent_type       text,
    description      text,
    manufacturer     text,
    size_fr          numeric(4,1),                          -- French gauge
    length_mm        integer,
    inserted_by      uuid,
    inserted_at      date        NOT NULL,
    planned_removal_at date,
    removed_at       date,
    removed_by       uuid,
    responsible_user_id uuid,
    responsible_team text,
    status           text        NOT NULL DEFAULT 'in_situ' CHECK (status IN ('in_situ', 'removed', 'exchanged')),
    -- due_soon / overdue are DERIVED from planned_removal_at + status, never stored as authoritative status.
    replaced_by_stent_id bigint  REFERENCES public.clinical_stents(id) ON DELETE SET NULL,
    notes            text,
    version          integer     NOT NULL DEFAULT 1,
    created_at       timestamptz NOT NULL DEFAULT now(),
    updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_cst_tenant_status ON public.clinical_stents (organisation_id, facility_id, status);
CREATE INDEX IF NOT EXISTS idx_cst_patient       ON public.clinical_stents (patient_id);
CREATE INDEX IF NOT EXISTS idx_cst_due           ON public.clinical_stents (planned_removal_at) WHERE status = 'in_situ';

-- Append-only lifecycle log for a stent (insert, exchange, removal, adjust, note).
CREATE TABLE IF NOT EXISTS public.clinical_stent_events (
    id               bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    stent_id         bigint      NOT NULL REFERENCES public.clinical_stents(id) ON DELETE CASCADE,
    event_type       text        NOT NULL CHECK (event_type IN ('inserted', 'exchanged', 'removed', 'adjusted', 'note')),
    performed_by     uuid,
    performed_at     timestamptz NOT NULL DEFAULT now(),
    detail           text
);
CREATE INDEX IF NOT EXISTS idx_cse_stent ON public.clinical_stent_events (stent_id);

-- ─── Notifications (in-app, v1) ─────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.clinical_notifications (
    id               bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    organisation_id  bigint      NOT NULL REFERENCES public.clinical_organisations(id) ON DELETE RESTRICT,
    facility_id      bigint      REFERENCES public.clinical_facilities(id) ON DELETE SET NULL,
    recipient_user_id uuid       NOT NULL,
    event_type       text        NOT NULL CHECK (event_type IN (
                                     'all_results_ready', 'result_amended', 'review_required',
                                     'episode_overdue', 'stent_due_soon', 'stent_overdue')),
    entity_type      text        NOT NULL CHECK (entity_type IN ('episode', 'investigation', 'stent')),
    entity_id        bigint      NOT NULL,
    title            text        NOT NULL,
    body             text,
    delivery_status  text        NOT NULL DEFAULT 'pending' CHECK (delivery_status IN ('pending', 'sent', 'acknowledged', 'failed', 'suppressed')),
    -- idempotency: one notification per (recipient, event, entity, dedupe_key) — stops duplicate alerts on retry.
    dedupe_key       text        NOT NULL,
    acknowledged_at  timestamptz,
    created_at       timestamptz NOT NULL DEFAULT now(),
    sent_at          timestamptz,
    UNIQUE (recipient_user_id, event_type, entity_type, entity_id, dedupe_key)
);
CREATE INDEX IF NOT EXISTS idx_cnotif_recipient ON public.clinical_notifications (recipient_user_id, delivery_status);

-- ─── Append-only audit ──────────────────────────────────────────────────────
-- Every clinical mutation, finalisation, override, contact, stent change,
-- notification and grant change writes one row here. Never updated or deleted.
CREATE TABLE IF NOT EXISTS public.clinical_audit_events (
    id               bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    organisation_id  bigint,
    facility_id      bigint,
    actor_user_id    uuid,
    action           text        NOT NULL,                  -- e.g. 'result.finalise', 'episode.ready', 'grant.revoke'
    entity_type      text,
    entity_id        bigint,
    correlation_id   text,
    source_client    text,
    change_payload   jsonb,                                 -- before/after or a safe diff
    occurred_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_caudit_entity ON public.clinical_audit_events (entity_type, entity_id);
CREATE INDEX IF NOT EXISTS idx_caudit_actor  ON public.clinical_audit_events (actor_user_id, occurred_at);
