-- 8.4 Corrective and preventive action (CAPA) tracker.
--
-- The QA manager asked for a "corrective action tracker - monitor issues until they are resolved", an "escalation
-- system - escalate unresolved issues to management", an "audit trail - who reported, assigned and resolved each
-- issue, and when", and "notifications when reported issues are resolved or overdue" (q&S requirement.txt s2, s4, s5).
--
-- A CAPA is raised from what caused it (an incident, complaint, inspection finding, repair, staff observation...) or on
-- its own. It has an owner (a user, so they are told and can update it), a deadline, the root cause and the plan, and
-- optional steps each with their own owner and date. The owner marks it done; QA checks whether it worked (effective)
-- and closes it, or sends it back. Overdue CAPAs are escalated to management automatically (services/qa_capa.py
-- sweep), or by hand with a reason. The trail is in royan_qa_events (subject_type 'capa').

CREATE TABLE IF NOT EXISTS royan_qa_capas (
    id                   bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    ref                  text UNIQUE,
    kind                 text        NOT NULL DEFAULT 'corrective' CHECK (kind IN ('corrective', 'preventive')),
    title                text        NOT NULL,
    problem              text        NOT NULL,
    root_cause           text,
    action_plan          text,
    source_type          text        CHECK (source_type IN ('incident', 'complaint', 'finding', 'inspection', 'repair', 'audit',
                                                            'observation', 'infection', 'feedback', 'other')),
    source_id            text,
    source_label         text,
    department           text,
    priority             text        NOT NULL DEFAULT 'medium' CHECK (priority IN ('low', 'medium', 'high')),
    owner_user_id        uuid        REFERENCES royan_users(id) ON DELETE SET NULL,
    owner_name           text        NOT NULL,
    due_on               date        NOT NULL,
    status               text        NOT NULL DEFAULT 'open'
                         CHECK (status IN ('open', 'in_progress', 'completed', 'closed', 'cancelled')),
    escalated_at         timestamptz,
    escalated_by         text,
    escalation_reason    text,
    reminder_sent_at     timestamptz,
    overdue_notified_at  timestamptz,
    completed_at         timestamptz,
    completed_by         text,
    completion_note      text,
    closed_at            timestamptz,
    closed_by            text,
    effective            boolean,
    effectiveness_note   text,
    cancelled_reason     text,
    created_by           text,
    created_by_name      text,
    created_at           timestamptz NOT NULL DEFAULT now(),
    updated_at           timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_qa_capas_status ON royan_qa_capas (status, due_on);
CREATE INDEX IF NOT EXISTS idx_qa_capas_owner ON royan_qa_capas (owner_user_id, status);
CREATE INDEX IF NOT EXISTS idx_qa_capas_source ON royan_qa_capas (source_type, source_id);

CREATE TABLE IF NOT EXISTS royan_qa_capa_tasks (
    id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    capa_id     bigint      NOT NULL REFERENCES royan_qa_capas(id) ON DELETE CASCADE,
    text        text        NOT NULL,
    owner_name  text,
    due_on      date,
    done_at     timestamptz,
    done_by     text,
    created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_qa_capa_tasks ON royan_qa_capa_tasks (capa_id, id);

-- overdue alerts go once, not every sweep
ALTER TABLE royan_qa_complaints ADD COLUMN IF NOT EXISTS overdue_notified_at timestamptz;
ALTER TABLE royan_qa_findings ADD COLUMN IF NOT EXISTS overdue_notified_at timestamptz;
