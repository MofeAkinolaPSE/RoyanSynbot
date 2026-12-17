-- A nurse who collects an admitted patient's drugs signs for the drugs, not for the claims form (client, 17 Dec 2026).
-- Where that signature was copied onto the visit as the patient's, take it off: the patient signs the form themselves.
UPDATE royan_encounters e
   SET claim_signature_url = NULL, claim_signed_at = NULL, claim_signed_by = NULL
 WHERE e.claim_signature_url IS NOT NULL
   AND e.hmo_verified_at IS NULL
   AND EXISTS (SELECT 1 FROM royan_dispensing d JOIN royan_prescriptions p ON p.id = d.prescription_id
                WHERE p.encounter_id = e.id AND d.signature_url = e.claim_signature_url
                  AND COALESCE(trim(d.collected_by), '') <> '');
