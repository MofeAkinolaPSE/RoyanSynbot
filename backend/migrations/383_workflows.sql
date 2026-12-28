-- The hospital's processes as steps (Settings › Processes, 28 Dec 2026). Each process is an ordered list of steps
-- ({id, type, label, who, note}); some steps change what Roy does (where payment is taken, the pharmacy check), the
-- rest show the hospital's way of working. A process with no row runs as Royan does (services/workflows.DEFAULTS).
CREATE TABLE IF NOT EXISTS royan_workflows (
    key         text PRIMARY KEY,
    steps       jsonb NOT NULL,
    updated_by  text,
    updated_at  timestamptz NOT NULL DEFAULT now()
);
