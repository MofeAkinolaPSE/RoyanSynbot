-- Migration 301: give the remaining HOPE opening batches their unit cost
-- ============================================================================
--
-- "I'm surprised that 200 items on the pharmacy has no unit cost ... let's
-- check the database once more and make sure that we have all the unit costs."
-- (9 Dec 2026)
--
-- WHY THEY HAD NO COST
-- --------------------
-- The HOPE import opened each drug's stock as one synthetic batch named
-- HOPE-INITIAL, from pharmacy_items.stock (a running total) with no cost.
-- Migration 216 replaced those with the real batch - number, expiry and cost -
-- only where ONE HOPE batch held the whole quantity. The 207 left are drugs
-- whose stock sits across several HOPE batches, so they kept the placeholder
-- and never got a cost. HOPE does know what those batches cost: every one is a
-- row in royan_pharmacy_item_rates with its stock and purchase price.
--
-- WHAT THIS DOES
-- --------------
-- Fills unit_cost only where it is missing (nothing entered by hand changes),
-- for batches holding stock, from - in order:
--   1. the weighted average cost of the drug's HOPE batches still holding
--      stock (sum of stock x cost / sum of stock): the cost of exactly the
--      units that make up the opening total                      (202 batches)
--   2. the drug's latest HOPE purchase cost                       (3 batches)
--   3. the drug's latest costed batch in Synbot
-- Cost = cost_price where HOPE has it, else purchase_price.
-- Two drugs have no cost anywhere (Dicynone 250mg, Olanzapine 5mg): they stay
-- without one and show in Roy Books > Stock > Unit cost and selling price, to be
-- entered from the supplier's invoice.
--
-- Run before go-live these costs become the opening stock value; after it, set
-- a cost through Unit costs instead (it posts to the books).
-- ============================================================================

BEGIN;

WITH need AS (
    SELECT b.id, b.formulary_id
    FROM public.royan_inventory_batches b
    WHERE b.quantity_on_hand > 0 AND COALESCE(b.unit_cost, 0) <= 0
      -- only while the batch is not in the books: once it is, its cost moves through Roy Books
      AND NOT EXISTS (SELECT 1 FROM public.fin_batches fb JOIN public.fin_cost_layers l ON l.batch_id = fb.id
                      WHERE fb.ops_batch_id = b.id)
), cost AS (
    SELECT n.id,
           COALESCE(
             (SELECT ROUND(SUM(r.stock * COALESCE(NULLIF(r.cost_price, 0), r.purchase_price)) / NULLIF(SUM(r.stock), 0), 2)
              FROM public.royan_pharmacy_item_rates r
              WHERE r.formulary_id = n.formulary_id AND r.stock > 0
                AND COALESCE(NULLIF(r.cost_price, 0), r.purchase_price) > 0),
             (SELECT COALESCE(NULLIF(r.cost_price, 0), NULLIF(r.purchase_price, 0))
              FROM public.royan_pharmacy_item_rates r
              WHERE r.formulary_id = n.formulary_id AND COALESCE(NULLIF(r.cost_price, 0), r.purchase_price) > 0
              ORDER BY r.is_active DESC, r.created_at DESC, r.id DESC LIMIT 1),
             (SELECT o.unit_cost FROM public.royan_inventory_batches o
              WHERE o.formulary_id = n.formulary_id AND o.unit_cost > 0
              ORDER BY o.received_at DESC NULLS LAST, o.id DESC LIMIT 1)) AS unit_cost
    FROM need n
)
UPDATE public.royan_inventory_batches b
SET unit_cost  = cost.unit_cost,
    notes      = COALESCE(b.notes, '') ||
                 CASE WHEN COALESCE(b.notes, '') = '' THEN '' ELSE ' | ' END ||
                 'Unit cost from HOPE item rates (migration 301)',
    updated_at = now()
FROM cost
WHERE b.id = cost.id AND cost.unit_cost > 0;

-- Department stores (not yet in the books): a batch without a cost takes the cost of another batch of the same item
-- in the same store. Urology's other uncosted rows had no purchase price in HOPE at all (instruments, gowns,
-- disinfectants, and HOPE's TEST PRODUCT rows): they are entered by hand on the store's Pricing tab.
UPDATE public.royan_department_stock s
SET unit_cost = (SELECT x.unit_cost FROM public.royan_department_stock x
                 WHERE x.department = s.department AND upper(trim(x.item_name)) = upper(trim(s.item_name)) AND x.unit_cost > 0
                 ORDER BY x.updated_at DESC NULLS LAST, x.id DESC LIMIT 1),
    updated_at = now()
WHERE s.quantity > 0 AND COALESCE(s.unit_cost, 0) <= 0 AND NOT s.in_books AND s.is_active
  AND EXISTS (SELECT 1 FROM public.royan_department_stock x
              WHERE x.department = s.department AND upper(trim(x.item_name)) = upper(trim(s.item_name)) AND x.unit_cost > 0);

COMMIT;

-- Verification:
--   SELECT COUNT(*) FROM royan_inventory_batches WHERE quantity_on_hand > 0 AND COALESCE(unit_cost,0) <= 0;
--   -- expect 2 (Dicynone 250mg, Olanzapine 5mg)
