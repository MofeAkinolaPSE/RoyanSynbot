-- 350: a signed claims form is a finished claim (client, 18 Dec 2026). The HMO desk confirmed each one by hand after the
-- patient signed; that step is gone, so the forms already signed are finished too. Safe to run again.
BEGIN;

UPDATE public.royan_encounters
   SET hmo_verified_at = claim_signed_at, hmo_verified_by = COALESCE(hmo_verified_by, 'Signed by the patient')
 WHERE external_source IS NULL AND claim_signed_at IS NOT NULL AND hmo_verified_at IS NULL;

UPDATE public.royan_bill_items i
   SET hmo_decision = 'covered', hmo_decided_by = 'Signed by the patient', hmo_decided_at = e.claim_signed_at
  FROM public.royan_billing b JOIN public.royan_encounters e ON e.id = b.encounter_id
 WHERE b.id = i.billing_id AND b.status <> 'void' AND e.external_source IS NULL AND e.claim_signed_at IS NOT NULL
   AND i.hmo_decision IS NULL AND i.covered_amount > 0;

COMMIT;
