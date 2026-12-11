-- Medicines only (11 Dec 2026): a patient who comes to buy medicines over the counter - no vitals, no doctor. The
-- cashier picks the medicines, takes the payment, and the pharmacy dispenses them (POST /queue/service-visit).
INSERT INTO royan_visit_purposes (code, label, description, sort, charge_registration, charge_consultation, needs_specialty,
                                  default_department, is_active, updated_at)
VALUES ('pharmacy', 'Medicines only (over the counter)',
        'Buys medicines at the counter - the cashier adds them and the patient pays for those only; no vitals, no doctor',
        75, false, false, false, 'Pharmacy', true, now())
ON CONFLICT (code) DO NOTHING;
