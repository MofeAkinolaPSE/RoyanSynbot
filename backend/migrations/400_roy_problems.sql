-- Roy fixes, stage 2 (client, 2 Jan 2027): Roy checks the records every 30 minutes (services/roy_checks.py). Each problem
-- found is one row while it lasts: when first and last seen, the fix Roy prepared for it (if there is one), and when it
-- ended: fixed (its fix was confirmed) or gone (the records no longer show it).
CREATE TABLE IF NOT EXISTS royan_roy_problems (
    id            bigserial PRIMARY KEY,
    check_key     text NOT NULL,
    subject       text NOT NULL,                 -- what it is about, e.g. encounter:123, one open row per check and subject
    target        text,
    note          text,
    link          text,                          -- the page where it is fixed by hand, for a check with no fix of Roy's
    fix_key       text,
    params        jsonb,
    fix_id        bigint REFERENCES royan_roy_fixes(id) ON DELETE SET NULL,
    first_seen    timestamptz NOT NULL DEFAULT now(),
    last_seen     timestamptz NOT NULL DEFAULT now(),
    resolved_at   timestamptz,
    resolved_how  text CHECK (resolved_how IS NULL OR resolved_how IN ('fixed', 'gone'))
);

CREATE UNIQUE INDEX IF NOT EXISTS royan_roy_problems_open_uq ON royan_roy_problems (check_key, subject) WHERE resolved_at IS NULL;
CREATE INDEX IF NOT EXISTS royan_roy_problems_seen_idx ON royan_roy_problems (resolved_at, last_seen DESC);
