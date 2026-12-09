-- Walkthrough, 9 Dec 2026:
--  * Each member of staff decides once whether their NAME prints on receipts and reports (My signature). Their
--    signature and role always print. Default: the name prints, as before.
--  * The patient can sign the receipt: on the signing tablet or on the cashier's screen, straight after paying.
ALTER TABLE royan_staff ADD COLUMN IF NOT EXISTS show_name_on_documents boolean NOT NULL DEFAULT true;

ALTER TABLE royan_payments ADD COLUMN IF NOT EXISTS patient_signature_url text;
ALTER TABLE royan_payments ADD COLUMN IF NOT EXISTS patient_signed_at timestamptz;

-- a signing request is for a visit's HMO claims form (encounter_id) or for one receipt (payment_id)
ALTER TABLE royan_signature_requests ALTER COLUMN encounter_id DROP NOT NULL;
ALTER TABLE royan_signature_requests ADD COLUMN IF NOT EXISTS payment_id bigint;
