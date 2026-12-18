-- Lines charged on Roy at a price migration 357 corrected, to patients who pay for themselves: for finance to review. Reads only.
COPY (
SELECT b.bill_number, (b.billed_at AT TIME ZONE 'Africa/Lagos')::date AS billed_on, b.status AS bill_status, p.mrn,
       i.description AS service, i.quantity, i.unit_price AS charged, c.new_price AS should_be, (i.unit_price - c.new_price) * i.quantity AS too_much,
       EXISTS (SELECT 1 FROM royan_payments y WHERE y.billing_id = b.id AND COALESCE(y.status, 'posted') <> 'void') AS money_received
  FROM royan_service_price_changes c
  JOIN royan_bill_items i ON i.service_id = c.service_id AND i.unit_price = c.old_price
  JOIN royan_billing b ON b.id = i.billing_id AND b.external_source IS NULL AND b.status <> 'void'
  JOIN royan_patients p ON p.id = b.patient_id
 WHERE c.changed_by = 'migration 357' AND c.old_price > c.new_price AND i.created_at < c.changed_at AND COALESCE(i.payer_type, 'private') = 'private'
 ORDER BY b.billed_at, b.bill_number
) TO STDOUT WITH CSV HEADER;
