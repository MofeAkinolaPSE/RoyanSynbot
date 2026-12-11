-- Scancare referrals and its own registration (Scancare meeting, 11 Dec 2026).
--
-- Scancare is its own company. A client comes in one of three ways:
--   self    walked in on their own                       -> no rebate
--   royan   sent by a Royan Hospital doctor              -> no rebate
--   doctor  sent by an outside doctor / facility         -> the doctor earns a rebate
-- The rebate is a share (setting scancare_rebate_percent, 5 to start) of what the client actually paid for the
-- study, due once the bill is settled. Marketers / the funders keep the referring doctors and their bank details;
-- finance marks a doctor's dues paid, which raises a draft journal in Scancare Books (Referral Rebates / Bank).
--
-- Patients: one shared record and MRN for both companies (so scans and images find the same person), with
-- registered_entity saying where they were registered. Registration also takes the payer: private, HMO or RHS
-- (Royan Hospital Staff scheme), so a patient is no longer assumed private just because no HMO was typed.

CREATE TABLE IF NOT EXISTS scancare_referrers (
    id             bigserial PRIMARY KEY,
    name           text NOT NULL,                 -- the doctor
    facility       text,                          -- hospital / clinic they work at
    phone          text,
    email          text,
    bank_name      text,
    account_name   text,
    account_number text,
    notes          text,
    is_active      boolean NOT NULL DEFAULT true,
    created_by     text,
    created_at     timestamptz NOT NULL DEFAULT now(),
    updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_scancare_referrers_name_facility
    ON scancare_referrers (upper(trim(name)), upper(trim(coalesce(facility, ''))));

CREATE TABLE IF NOT EXISTS scancare_rebate_payments (
    id             bigserial PRIMARY KEY,
    referrer_id    bigint NOT NULL REFERENCES scancare_referrers(id),
    date_from      date,
    date_to        date,
    rate_percent   numeric(6,3) NOT NULL,
    base_amount    numeric(14,2) NOT NULL,        -- what the referred clients paid
    amount         numeric(14,2) NOT NULL,        -- the rebate paid
    orders         integer NOT NULL,
    paid_on        date NOT NULL,
    paid_from      text,                          -- bank | cash
    reference      text,
    journal_number text,
    paid_by        text,
    created_at     timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE royan_radiology_orders
    ADD COLUMN IF NOT EXISTS referral_source   text,
    ADD COLUMN IF NOT EXISTS referrer_id       bigint REFERENCES scancare_referrers(id),
    ADD COLUMN IF NOT EXISTS rebate_payment_id bigint REFERENCES scancare_rebate_payments(id);
ALTER TABLE royan_radiology_orders DROP CONSTRAINT IF EXISTS royan_radiology_orders_referral_source_check;
ALTER TABLE royan_radiology_orders ADD CONSTRAINT royan_radiology_orders_referral_source_check
    CHECK (referral_source IS NULL OR referral_source IN ('self', 'royan', 'doctor'));
-- live orders so far: from a consultation = Royan; booked at Scancare = walk-in
UPDATE royan_radiology_orders SET referral_source = CASE WHEN encounter_id IS NOT NULL THEN 'royan' ELSE 'self' END
 WHERE referral_source IS NULL AND external_source IS NULL;
CREATE INDEX IF NOT EXISTS ix_radiology_orders_referrer ON royan_radiology_orders (referrer_id) WHERE referrer_id IS NOT NULL;

ALTER TABLE royan_patients
    ADD COLUMN IF NOT EXISTS registered_entity text NOT NULL DEFAULT 'ROYAN',
    ADD COLUMN IF NOT EXISTS staff_scheme_id   bigint;
ALTER TABLE royan_patients DROP CONSTRAINT IF EXISTS royan_patients_patient_type_check;
ALTER TABLE royan_patients ADD CONSTRAINT royan_patients_patient_type_check
    CHECK (patient_type IS NULL OR patient_type = ANY (ARRAY['cash', 'private', 'hmo', 'staff']));

INSERT INTO royan_billing_settings (key, value) VALUES ('scancare_rebate_percent', '5')
ON CONFLICT (key) DO NOTHING;

-- Scancare Books: where rebates are expensed
INSERT INTO fin_accounts (legal_entity_id, code, name, account_type, subtype, normal_balance, is_postable, is_control,
                          currency, description, status, created_by)
SELECT e.id, '62650', 'Referral Rebates', 'EXPENSE', 'OPERATING_EXPENSE', 'DEBIT', true, false, 'NGN',
       'Rebates paid to outside doctors for clients they referred', 'ACTIVE', 'migration 307'
  FROM fin_legal_entities e
 WHERE e.code = 'SCN'
   AND NOT EXISTS (SELECT 1 FROM fin_accounts a WHERE a.legal_entity_id = e.id AND a.code = '62650');
