-- Pharmacy meeting, step 1 (11 Dec 2026).
--
-- 1. One selling price per drug. Hope brought each drug with up to 8 price rows (one per supplier / batch code:
--    redcare-, man-, theb-, dia-, gni-...), and "the price" was whichever row came first - so 67 shelf batches showed
--    a unit cost above the selling price (e.g. Clexane 40mg: cost 8,675, shown 4,000, its own row 17,500). The row
--    the cost came from carries the right price: that becomes the drug's one active price. A drug with conflicting
--    prices and no such row keeps its most common price, and is listed for the pharmacist to confirm
--    (price_confirmed_at stays empty until she does). Earlier rows stay as history (inactive).
-- 2. A batch can carry its own selling price (a promo / near-expiry batch sold cheaper).
-- 3. The pharmacist can change what the doctor prescribed before dispensing; the doctor's original and every change
--    (who, when, why) are kept. A drug not given (out of stock) is recorded as such.
-- 4. Dispensing unit from the drug's name (Hope left every form as "other" and most units as "Pack").

ALTER TABLE royan_drug_formulary ADD COLUMN IF NOT EXISTS price_confirmed_at timestamptz;
ALTER TABLE royan_drug_formulary ADD COLUMN IF NOT EXISTS price_confirmed_by text;
ALTER TABLE royan_inventory_batches ADD COLUMN IF NOT EXISTS selling_price numeric(14,2);

ALTER TABLE royan_prescriptions ADD COLUMN IF NOT EXISTS original_order jsonb;      -- what the doctor wrote, kept on the first change
ALTER TABLE royan_prescriptions ADD COLUMN IF NOT EXISTS modified_at timestamptz;
ALTER TABLE royan_prescriptions ADD COLUMN IF NOT EXISTS modified_by text;
ALTER TABLE royan_prescriptions ADD COLUMN IF NOT EXISTS modification_reason text;
ALTER TABLE royan_prescriptions ADD COLUMN IF NOT EXISTS not_given_reason text;     -- e.g. out of stock (status cancelled)

CREATE TABLE IF NOT EXISTS royan_prescription_changes (
    id              bigserial PRIMARY KEY,
    prescription_id bigint NOT NULL,
    changed_at      timestamptz NOT NULL DEFAULT now(),
    changed_by      text,
    kind            text NOT NULL DEFAULT 'modified',      -- modified | not_given
    reason          text,
    before          jsonb,
    after           jsonb,
    bill_note       text                                  -- what happened to the bill (revised, extra bill, refund due)
);
CREATE INDEX IF NOT EXISTS royan_prescription_changes_rx ON royan_prescription_changes (prescription_id);

-- 1. one price per drug ------------------------------------------------------------------------------------------
WITH costs AS (          -- the cost on the shelf, per drug (the most recent batch with a cost)
    SELECT DISTINCT ON (formulary_id) formulary_id, unit_cost
      FROM royan_inventory_batches WHERE unit_cost > 0 ORDER BY formulary_id, received_at DESC NULLS LAST, id DESC
), paired AS (           -- the price on the same Hope row as that cost
    SELECT DISTINCT ON (r.formulary_id) r.formulary_id, r.id
      FROM royan_pharmacy_item_rates r JOIN costs c ON c.formulary_id = r.formulary_id
     WHERE r.is_active AND r.purchase_price = c.unit_cost AND COALESCE(NULLIF(r.mrp,0), NULLIF(r.sale_price,0)) > c.unit_cost
     ORDER BY r.formulary_id, COALESCE(NULLIF(r.mrp,0), NULLIF(r.sale_price,0)) DESC, r.id DESC
), modal AS (            -- otherwise the most common price (ties: the higher)
    SELECT DISTINCT ON (formulary_id) formulary_id, id FROM (
        SELECT r.formulary_id, r.id, COALESCE(NULLIF(r.mrp,0), NULLIF(r.sale_price,0)) p,
               count(*) OVER (PARTITION BY r.formulary_id, COALESCE(NULLIF(r.mrp,0), NULLIF(r.sale_price,0))) n
          FROM royan_pharmacy_item_rates r
         WHERE r.is_active AND COALESCE(NULLIF(r.mrp,0), NULLIF(r.sale_price,0)) IS NOT NULL) x
     ORDER BY formulary_id, n DESC, p DESC, id DESC
), keep AS (
    SELECT m.formulary_id, COALESCE(p.id, m.id) AS id FROM modal m LEFT JOIN paired p ON p.formulary_id = m.formulary_id
)
UPDATE royan_pharmacy_item_rates r SET is_active = false
  FROM keep k
 WHERE r.formulary_id = k.formulary_id AND r.is_active AND r.id <> k.id;

-- the kept row: its price in both price columns (sale_price was 0 on Hope rows; some screens read it)
UPDATE royan_pharmacy_item_rates SET sale_price = mrp WHERE is_active AND COALESCE(sale_price, 0) = 0 AND mrp > 0;

-- 4. dispensing unit from the drug's name -------------------------------------------------------------------------
UPDATE royan_drug_formulary f SET form = x.form, unit = x.unit
  FROM (SELECT id,
          CASE WHEN n ~ '\m(INFUS(ION)?|IVF|DRIP|INJ|INJECTION|AMP|AMPOULE|VIAL)\M' THEN 'injection'
               WHEN n ~ '\m(DROPS?)\M' THEN 'drops'
               WHEN n ~ '\m(SYR|SYRUP|SUSP|SUSPENSION|ELIXIR|MIXTURE|LINCTUS|LOTION|SOLUTION|SOLN)\M' THEN 'syrup'
               WHEN n ~ '\m(OINT|OINTMENT)\M' THEN 'ointment'
               WHEN n ~ '\m(CREAM|GEL)\M' THEN 'cream'
               WHEN n ~ '\m(CAP|CAPS|CAPSULE|CAPSULES)\M' THEN 'capsule'
               WHEN n ~ '\m(TAB|TABS|TABLET|TABLETS|CAPLET)\M' THEN 'tablet'
               WHEN n ~ '\m(SUPP|SUPPOSITORY|PESSARY)\M' THEN 'suppository'
               WHEN n ~ '\m(INHALER|PUFF)\M' THEN 'inhaler'
          END AS form,
          CASE WHEN n ~ '\m(INFUS(ION)?|IVF|DRIP)\M' THEN 'bag'
               WHEN n ~ '\m(INJ|INJECTION|AMP|AMPOULE|VIAL)\M' THEN 'vial'
               WHEN n ~ '\m(SYR|SYRUP|SUSP|SUSPENSION|ELIXIR|MIXTURE|LINCTUS|LOTION|SOLUTION|SOLN)\M' THEN 'bottle'
               WHEN n ~ '\m(DROPS?)\M' THEN 'bottle'
               WHEN n ~ '\m(CREAM|OINT|OINTMENT|GEL)\M' THEN 'tube'
               WHEN n ~ '\m(CAP|CAPS|CAPSULE|CAPSULES)\M' THEN 'capsule'
               WHEN n ~ '\m(TAB|TABS|TABLET|TABLETS|CAPLET)\M' THEN 'tablet'
               WHEN n ~ '\m(SUPP|SUPPOSITORY|PESSARY)\M' THEN 'suppository'
               WHEN n ~ '\m(INHALER|PUFF)\M' THEN 'inhaler'
          END AS unit
        FROM (SELECT id, upper(COALESCE(generic_name, '') || ' ' || COALESCE(brand_name, '')) AS n FROM royan_drug_formulary) s) x
 WHERE f.id = x.id AND x.form IS NOT NULL AND COALESCE(f.form, 'other') IN ('other', '') AND COALESCE(f.unit, 'Pack') IN ('Pack', 'unit', '');
