-- The pharmacy confirmed the price of a private patient's drug, so it is waiting at the cashier and no longer reads "To give"
-- (pharmacy, 21 Dec 2026). Emptied when the drug is changed for another.
ALTER TABLE royan_prescriptions ADD COLUMN IF NOT EXISTS price_confirmed_at timestamptz;
ALTER TABLE royan_prescriptions ADD COLUMN IF NOT EXISTS price_confirmed_by text;
