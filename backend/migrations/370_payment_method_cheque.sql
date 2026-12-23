-- ============================================================================
-- Cheque at the hospital cashier (client, 23 Dec 2026: patients pay with cheques).
--
-- A cheque is a payment of its own kind: it carries the cheque number (and the bank on it) in the reference, counts
-- under Cheque at the end of the day, and lands in the account set for cheques in Roy Books (else the transfer bank).
-- A bounced cheque is a voided receipt, as before.
-- ============================================================================

ALTER TABLE public.royan_payments DROP CONSTRAINT IF EXISTS royan_payments_payment_method_check;

ALTER TABLE public.royan_payments
    ADD CONSTRAINT royan_payments_payment_method_check
    CHECK (payment_method = ANY (ARRAY['cash','card','pos','transfer','cheque','hmo','waiver','other','wallet']));
