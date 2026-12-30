-- A private patient pays for some of what is on the bill and comes back later for the rest (client, 30 Dec 2026): the
-- cashier unticks what is not paid for now, and when the patient returns, ticks it on the same bill. A bill that money was
-- already received on is not changed (its receipts and the books stay as they are): the items come back as an add-on
-- to it, shown and paid inside that bill. added_to_bill_id names the bill an add-on belongs to.
ALTER TABLE royan_billing ADD COLUMN IF NOT EXISTS added_to_bill_id BIGINT REFERENCES royan_billing(id);
CREATE INDEX IF NOT EXISTS idx_royan_billing_added_to ON royan_billing (added_to_bill_id) WHERE added_to_bill_id IS NOT NULL;
