-- Signing tablet (walkthrough, 9 Dec 2026): the pharmacist sends "please sign" to a tablet kept open on the signing
-- page; the patient signs there with the pen and the signature lands on the visit's HMO claims form.
CREATE TABLE IF NOT EXISTS royan_signature_requests (
    id            bigserial PRIMARY KEY,
    station       text        NOT NULL DEFAULT 'pharmacy',
    purpose       text        NOT NULL DEFAULT 'hmo_claim',
    encounter_id  bigint      NOT NULL,
    patient_name  text,
    summary       text,
    status        text        NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'signed', 'cancelled')),
    requested_by  text,
    signature_url text,
    created_at    timestamptz NOT NULL DEFAULT now(),
    signed_at     timestamptz
);
CREATE INDEX IF NOT EXISTS royan_signature_requests_station_idx ON royan_signature_requests (station, status, created_at DESC);
