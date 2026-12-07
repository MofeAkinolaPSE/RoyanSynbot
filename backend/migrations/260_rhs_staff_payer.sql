-- 260: RHS - Royan Hospital Staff as a third payer at the front desk, beside Private and HMO.
--
-- Training, 2 Dec 2026: staff treated at the hospital are billed to a staff scheme, not paid at the till. Hope kept
-- these as payers (ROYAN STAFF, PLACEWARE STAFF, SCANCARE STAFF - fin_hope_payers.payer_type = 'STAFF') with their
-- own price lists, and royan_bill_items already accepts payer_type 'staff'. The visit itself could not say "staff":
-- royan_encounters.payer_type allowed only private and hmo.
--
-- payer_hmo_id: which scheme the visit is billed to (one of the STAFF payers). NULL for private and HMO visits,
-- whose HMO still comes from the patient's active policy, exactly as before.
--
-- Re-runnable.

BEGIN;

ALTER TABLE public.royan_encounters DROP CONSTRAINT IF EXISTS royan_encounters_payer_type_check;
ALTER TABLE public.royan_encounters
    ADD CONSTRAINT royan_encounters_payer_type_check
    CHECK (payer_type IS NULL OR payer_type = ANY (ARRAY['private', 'hmo', 'staff']));

ALTER TABLE public.royan_encounters
    ADD COLUMN IF NOT EXISTS payer_hmo_id bigint REFERENCES public.royan_hmos(id) ON DELETE SET NULL;

COMMENT ON COLUMN public.royan_encounters.payer_hmo_id IS
  'Staff (RHS) visits: the staff scheme billed (a STAFF payer in fin_hope_payers). NULL for private and HMO visits.';

COMMIT;
