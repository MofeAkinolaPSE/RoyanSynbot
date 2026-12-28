-- Discharge, balance owed (client, 28 Dec 2026): an admin, finance or management lets a patient go home before the
-- bill is paid, so the bed is free. Nothing is voided: every unpaid bill stays on the patient's account as outstanding
-- and the cashier takes the payment when the patient comes back. Who, when, why and how much is kept here (and in the
-- audit log: visit_discharged_owing).
ALTER TABLE public.royan_encounters
    ADD COLUMN IF NOT EXISTS discharge_owing_at     timestamptz,
    ADD COLUMN IF NOT EXISTS discharge_owing_by     text,
    ADD COLUMN IF NOT EXISTS discharge_owing_reason text,
    ADD COLUMN IF NOT EXISTS discharge_owing_amount numeric(14,2);
