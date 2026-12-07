-- Data checks (item 6.2 follow-up): records that look wrong — a delivery dated in the future, stock that had expired
-- before it arrived, a supplier invoice dated ahead, an invoice left waiting for Finance — are flagged by the system and
-- shown to the people they affect (roles) and to admin, until the data is put right (closes itself) or someone dismisses it.
CREATE TABLE IF NOT EXISTS royan_data_flags (
    id           bigserial PRIMARY KEY,
    kind         text NOT NULL,
    ref          text NOT NULL,                 -- what it is about, e.g. hope:GRN/26-17382, batch:123, invoice:45
    title        text NOT NULL,
    message      text NOT NULL,
    severity     text NOT NULL DEFAULT 'warning' CHECK (severity IN ('info', 'warning', 'critical')),
    department   text,
    roles        text[] NOT NULL DEFAULT '{admin}',
    link         text,                          -- where to fix it in the app
    detail       jsonb,
    status       text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'RESOLVED', 'DISMISSED')),
    first_seen   timestamptz NOT NULL DEFAULT now(),
    last_seen    timestamptz NOT NULL DEFAULT now(),
    resolved_at  timestamptz,
    resolved_by  text,
    note         text,
    UNIQUE (kind, ref)
);
CREATE INDEX IF NOT EXISTS ix_data_flags_open ON royan_data_flags (status, last_seen DESC);
CREATE INDEX IF NOT EXISTS ix_data_flags_roles ON royan_data_flags USING gin (roles);
