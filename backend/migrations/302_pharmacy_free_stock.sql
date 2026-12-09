-- Migration 302: free stock in the pharmacy, and archiving what is left of it
-- ============================================================================
--
-- Pharmacy meeting (Dec 2026): suppliers sometimes give stock free - a trial,
-- or a short-dated lot. The pharmacy records it, sells from it, and at a cut-off
-- (say 1 January) wants to archive whatever is left so an auditor does not see
-- it "expire on the shelf". Only free stock can be archived: stock the hospital
-- paid for leaves the shelf through an adjustment that Finance approves.
--
--   is_free         received free (no supplier invoice, valued at nil)
--   archived_*      who archived the rest of a free batch, when, how many, why
--   status          gains ARCHIVED
-- ============================================================================

BEGIN;

ALTER TABLE public.royan_inventory_batches
    ADD COLUMN IF NOT EXISTS is_free        boolean NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS archived_at    timestamptz,
    ADD COLUMN IF NOT EXISTS archived_by    text,
    ADD COLUMN IF NOT EXISTS archived_qty   numeric,
    ADD COLUMN IF NOT EXISTS archive_reason text;

ALTER TABLE public.royan_inventory_batches DROP CONSTRAINT IF EXISTS royan_inventory_batches_status_chk;
ALTER TABLE public.royan_inventory_batches ADD CONSTRAINT royan_inventory_batches_status_chk
    CHECK (status = ANY (ARRAY['AVAILABLE', 'QUARANTINED', 'RECALLED', 'ARCHIVED']));

CREATE INDEX IF NOT EXISTS idx_inventory_batches_free_live
    ON public.royan_inventory_batches (formulary_id) WHERE is_free AND quantity_on_hand > 0;

COMMIT;
