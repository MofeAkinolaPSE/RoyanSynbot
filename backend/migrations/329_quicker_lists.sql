-- Lists that were read from end to end each time they were opened (load test for 50 people at once, 16 Dec 2026).
CREATE INDEX IF NOT EXISTS ix_patients_middle_trgm      ON royan_patients USING gin (middle_name gin_trgm_ops);
CREATE INDEX IF NOT EXISTS ix_slots_doctor_department   ON royan_appointment_slots (doctor_name, department);
CREATE INDEX IF NOT EXISTS ix_dispensing_patient_recent ON royan_dispensing (patient_id, dispensed_at DESC);
CREATE INDEX IF NOT EXISTS ix_billing_native_recent     ON royan_billing (billed_at DESC) WHERE external_source IS NULL;
ANALYZE royan_patients, royan_appointment_slots, royan_dispensing, royan_billing;
