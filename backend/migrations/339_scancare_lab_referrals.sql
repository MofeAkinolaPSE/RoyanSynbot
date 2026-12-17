-- Scancare lab tests know who referred the client, as the scans do (client, 17 Dec 2026): the referring doctor's
-- rebate is on everything their client paid for at Scancare, and a test is paid for once.
ALTER TABLE royan_lab_orders ADD COLUMN IF NOT EXISTS referral_source text;
ALTER TABLE royan_lab_orders ADD COLUMN IF NOT EXISTS referrer_id bigint;
ALTER TABLE royan_lab_orders ADD COLUMN IF NOT EXISTS rebate_payment_id bigint;
CREATE INDEX IF NOT EXISTS ix_lab_orders_referral ON royan_lab_orders (ordered_at DESC) WHERE referral_source IS NOT NULL;

-- tests already booked at Scancare's counter: the doctor is on the scans of the same invoice, or named in its notes
UPDATE royan_lab_orders l
   SET referral_source = CASE WHEN x.referrer_id IS NOT NULL THEN 'doctor' WHEN x.notes LIKE '%referred by Royan Hospital%' THEN 'royan' ELSE 'self' END,
       referrer_id = x.referrer_id
  FROM (SELECT bi.source_id, b.notes,
               coalesce((SELECT max(o.referrer_id) FROM royan_bill_items s JOIN royan_radiology_orders o ON o.id::text = s.source_id
                          WHERE s.billing_id = b.id AND s.source = 'radiology_order'),
                        (SELECT r.id FROM scancare_referrers r
                          WHERE b.notes = 'Scancare walk-in - referred by Dr ' || r.name || coalesce(' (' || nullif(r.facility, '') || ')', '')
                          ORDER BY r.id LIMIT 1)) AS referrer_id
          FROM royan_billing b JOIN royan_bill_items bi ON bi.billing_id = b.id AND bi.source = 'lab_order'
         WHERE b.entity = 'SCANCARE' AND b.status <> 'void' AND b.notes LIKE 'Scancare walk-in%') x
 WHERE l.id::text = x.source_id AND l.referral_source IS NULL;
