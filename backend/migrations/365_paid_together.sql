-- One payment made in more than one way, part cash and part POS or transfer (Scancare, 21 Dec 2026): each way is a payment
-- of its own, so the end of day and the books count it under cash, POS or transfer; paid_with (the first one's id) keeps
-- them together, and they print on one receipt.
ALTER TABLE public.royan_payments ADD COLUMN IF NOT EXISTS paid_with bigint;
