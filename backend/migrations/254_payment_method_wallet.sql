-- ============================================================================
-- Allow 'wallet' as a payment method on hospital bills.
--
-- Paying from the patient's prepaid card records a payment with method 'wallet';
-- the books posting then applies the patient's existing advance credit to the
-- bill rather than booking new cash (see fin/wallet.py). The existing CHECK
-- constraint did not list 'wallet', so the insert would be rejected.
-- ============================================================================

ALTER TABLE public.royan_payments DROP CONSTRAINT IF EXISTS royan_payments_payment_method_check;

ALTER TABLE public.royan_payments
    ADD CONSTRAINT royan_payments_payment_method_check
    CHECK (payment_method = ANY (ARRAY['cash','card','pos','transfer','hmo','waiver','other','wallet']));
