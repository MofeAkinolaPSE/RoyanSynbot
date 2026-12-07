-- Front desk clean-up (user, 5 Dec 2026): the front desk only says what the patient came for. It does not pick
-- tests, scans or vaccines - the department does, when the patient arrives.
--   * "Lab test only" and "Scan only (ScanCare)" replace "Lab / scan only": the patient lands on the lab's or
--     radiology's list of front-desk walk-ins, and the attendant adds the tests / scans and sends them to the cashier.
--   * Procedure is taken off the desk until the client says who books procedures (a doctor, into the theatre queue).
-- Old rows are switched off, not deleted: encounters already carry those codes.
INSERT INTO royan_visit_purposes (code, label, description, sort, charge_registration, charge_consultation, needs_specialty,
                                  default_department)
VALUES
  ('lab',  'Lab test only', 'Goes to the lab - the lab adds the tests and the patient pays for those only', 70,
           false, false, false, 'Laboratory & Diagnostics'),
  ('scan', 'Scan only (ScanCare)', 'Goes to ScanCare - radiology adds the scans, billed by ScanCare', 75,
           false, false, false, 'Laboratory & Diagnostics')
ON CONFLICT (code) DO NOTHING;

UPDATE royan_visit_purposes SET is_active = false, updated_by = 'migration 264', updated_at = now()
WHERE code IN ('investigation', 'procedure');

ALTER TABLE royan_visit_purposes DROP COLUMN IF EXISTS desk_orders_tests;
