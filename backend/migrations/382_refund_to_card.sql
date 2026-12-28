-- Money for a service not given goes back on the patient card instead of out in cash (client, 28 Dec 2026):
-- "either it goes back to the patient's card for another service, or it goes as a refund."
-- 'to_card' is a closed refund: the charge came down and the money waits on the card for the next service.
ALTER TABLE royan_refunds DROP CONSTRAINT IF EXISTS royan_refunds_status_check;
ALTER TABLE royan_refunds ADD CONSTRAINT royan_refunds_status_check
    CHECK (status IN ('suggested', 'requested', 'refunded', 'declined', 'dismissed', 'to_card'));
