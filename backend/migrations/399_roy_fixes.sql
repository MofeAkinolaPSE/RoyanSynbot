-- Roy fixes (client, 2 Jan 2027): Roy proposes a named fix from a fixed list (services/roy_fixes.py), shows exactly what
-- will change, and an admin (or someone given the "Roy fixes" right) confirms it. Each proposal, who confirmed it, the
-- before and after, and any undo are kept here; the audit log has the same.
CREATE TABLE IF NOT EXISTS royan_roy_fixes (
    id            bigserial PRIMARY KEY,
    fix_key       text NOT NULL,
    params        jsonb NOT NULL DEFAULT '{}'::jsonb,
    target        text,
    preview       jsonb NOT NULL DEFAULT '{}'::jsonb,     -- {changes: [...]} as shown to the person who confirms
    fingerprint   text NOT NULL,                          -- the record's state when previewed: it must still match to run
    status        text NOT NULL DEFAULT 'proposed'
                  CHECK (status IN ('proposed', 'running', 'done', 'failed', 'rejected', 'expired', 'undone')),
    via           text NOT NULL DEFAULT 'page' CHECK (via IN ('chat', 'page', 'check', 'report')),
    reason        text,
    proposed_by   text,
    proposed_at   timestamptz NOT NULL DEFAULT now(),
    decided_by    text,
    decided_at    timestamptz,
    result        jsonb,
    undo          jsonb,                                  -- what Undo needs; NULL when the fix cannot be undone
    undone_by     text,
    undone_at     timestamptz,
    error         text
);

CREATE INDEX IF NOT EXISTS royan_roy_fixes_status_idx ON royan_roy_fixes (status, proposed_at DESC);
CREATE INDEX IF NOT EXISTS royan_roy_fixes_key_idx ON royan_roy_fixes (fix_key, proposed_at DESC);
