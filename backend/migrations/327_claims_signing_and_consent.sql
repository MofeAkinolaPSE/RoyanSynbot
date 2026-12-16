-- Client, 16 Dec 2026. Safe to run again; only adds.
-- 1. Claims form: the pharmacist signs after the patient; what the patient signed is kept exactly as it was on the tablet.
ALTER TABLE royan_encounters ADD COLUMN IF NOT EXISTS claim_pharmacist_signed_at timestamptz;
ALTER TABLE royan_encounters ADD COLUMN IF NOT EXISTS claim_pharmacist_signed_by text;

CREATE TABLE IF NOT EXISTS royan_claim_form_copies (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  encounter_id bigint NOT NULL REFERENCES royan_encounters(id) ON DELETE CASCADE,
  form         jsonb NOT NULL,          -- the claims form as the patient saw it, with the signature
  total        numeric(14,2),
  signed_at    timestamptz NOT NULL DEFAULT now(),
  signed_via   text                     -- signing tablet / pharmacy screen / HMO desk
);
CREATE INDEX IF NOT EXISTS ix_claim_form_copies_encounter ON royan_claim_form_copies (encounter_id, id DESC);

-- 2. Is a tablet open at this desk? Its page says so every few seconds, so the pharmacist is told when it is not.
CREATE TABLE IF NOT EXISTS royan_signing_stations (
  station   text PRIMARY KEY,
  last_seen timestamptz NOT NULL DEFAULT now()
);

-- 3. Consent is for a named procedure: which one, where on the body, what was explained, and who signed.
ALTER TABLE royan_consent_records ADD COLUMN IF NOT EXISTS procedure_name      text;
ALTER TABLE royan_consent_records ADD COLUMN IF NOT EXISTS procedure_site      text;
ALTER TABLE royan_consent_records ADD COLUMN IF NOT EXISTS other_type          text;
ALTER TABLE royan_consent_records ADD COLUMN IF NOT EXISTS risks_explained     text;
ALTER TABLE royan_consent_records ADD COLUMN IF NOT EXISTS benefits            text;
ALTER TABLE royan_consent_records ADD COLUMN IF NOT EXISTS alternatives        text;
ALTER TABLE royan_consent_records ADD COLUMN IF NOT EXISTS explained_by        text;
ALTER TABLE royan_consent_records ADD COLUMN IF NOT EXISTS signed_by_name      text;
ALTER TABLE royan_consent_records ADD COLUMN IF NOT EXISTS signer_relationship text;
ALTER TABLE royan_consent_records ADD COLUMN IF NOT EXISTS signature_url       text;
ALTER TABLE royan_consent_records ADD COLUMN IF NOT EXISTS theatre_case_id     bigint REFERENCES royan_theatre_cases(id) ON DELETE SET NULL;
