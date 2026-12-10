-- Results a clinician has looked at. A lab result or scan report leaves that
-- clinician's "Results back" once they have opened it (or marked it seen);
-- everyone else's view is untouched. One row per person per order.
CREATE TABLE IF NOT EXISTS royan_result_reviews (
    id          BIGSERIAL PRIMARY KEY,
    kind        TEXT NOT NULL CHECK (kind IN ('lab', 'scan')),
    order_id    BIGINT NOT NULL,
    user_sub    TEXT NOT NULL,
    how         TEXT NOT NULL DEFAULT 'opened',   -- opened | marked
    reviewed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (kind, order_id, user_sub)
);
CREATE INDEX IF NOT EXISTS ix_result_reviews_user ON royan_result_reviews (user_sub, kind);
