-- Lab / scan only visits (5 Dec 2026): a patient who has come only for a test and its result does not need a doctor
-- to order it. The front desk picks the tests and scans, the orders go straight onto the lab and radiology queues,
-- and the patient pays only for those tests (scans on Scancare's bill) - no registration, no consultation.
ALTER TABLE royan_visit_purposes ADD COLUMN IF NOT EXISTS desk_orders_tests boolean NOT NULL DEFAULT false;
ALTER TABLE royan_visit_purposes ADD COLUMN IF NOT EXISTS updated_by text;

UPDATE royan_visit_purposes
SET desk_orders_tests = true,
    description = 'Tests or scans only, picked at the desk - the patient pays for the tests, no registration or consultation'
WHERE code = 'investigation';
