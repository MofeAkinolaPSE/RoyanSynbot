-- ============================================================================
-- Doctor signatures — a clinician uploads their signature once, and it is then
-- stamped on anything they sign (SOAP notes today; printed records next).
--
-- One active signature per staff member, stored inline as a small data URL
-- (signatures are a few KB). Keyed by royan_staff.id, the same id that
-- royan_encounter_notes.signed_by already records, so a signed note joins
-- straight to the signer's signature.
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.royan_staff_signatures (
    id          bigint       GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    staff_id    uuid         NOT NULL UNIQUE REFERENCES public.royan_staff(id) ON DELETE CASCADE,
    image_data  text         NOT NULL,                         -- data:image/png;base64,....
    mime_type   text         NOT NULL DEFAULT 'image/png',
    created_at  timestamptz  NOT NULL DEFAULT now(),
    updated_at  timestamptz  NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.royan_staff_signatures IS
    'One signature image per clinician, applied to documents they sign. See migration 253.';
