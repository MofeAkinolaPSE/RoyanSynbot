-- ============================================================================
-- Pay after care (client, 24 Dec 2026): some private patients pay for everything once all their care is given. Only
-- the cashier turns it on, for one visit; the lab, pharmacy, scans and the doctor then serve the patient without
-- waiting for payment, and the bills stay open until the patient pays before leaving (discharge still needs them paid).
-- Turning it on and off is in the audit log (visit_pay_after_care_on / _off).
-- ============================================================================

ALTER TABLE public.royan_encounters ADD COLUMN IF NOT EXISTS pay_after_care_at     timestamptz;
ALTER TABLE public.royan_encounters ADD COLUMN IF NOT EXISTS pay_after_care_by     text;
ALTER TABLE public.royan_encounters ADD COLUMN IF NOT EXISTS pay_after_care_reason text;
