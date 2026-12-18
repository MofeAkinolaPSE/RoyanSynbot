-- Only stock in date is shown, in the stores and in Roy Books (client, 18 Dec 2026). The books must therefore read the
-- same expiry date as the shelf: a date corrected on the shelf after the batch entered the books is copied across.
-- Safe to run again; no stock or value changes.
UPDATE fin_batches b SET expiry_date = s.d
  FROM (SELECT fin_batch_id, MAX(expiry_date) AS d FROM royan_department_stock
         WHERE fin_batch_id IS NOT NULL AND expiry_date IS NOT NULL GROUP BY fin_batch_id) s
 WHERE b.id::text = s.fin_batch_id::text AND b.expiry_date IS DISTINCT FROM s.d;

UPDATE fin_batches b SET expiry_date = o.expiry_date
  FROM royan_inventory_batches o
 WHERE o.id = b.ops_batch_id AND o.expiry_date IS NOT NULL AND b.expiry_date IS DISTINCT FROM o.expiry_date;
