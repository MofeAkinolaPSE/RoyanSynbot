-- ============================================================================
-- Patient MRN numbering — continue Royan's EXISTING sequence.
--
-- 66,543 of 66,546 patients use the format RH<yy>-<N> (e.g. RH26-66610), where N
-- is a single ascending counter across every patient and <yy> is the 2-digit
-- registration year. The old generate_mrn() instead produced RH<yyyy><6 digits>
-- (e.g. RH2026000032) — a new pattern on top of the client's existing one, which
-- the client flagged. This makes new registrations continue the real sequence:
-- the next MRN after RH26-66610 is RH26-66611.
--
--  * pg_advisory_xact_lock serialises generation so two concurrent registrations
--    can't claim the same number (royan_patients_mrn_key is the final backstop).
--  * the single malformed legacy record (RH22-3538666666666666) is excluded so it
--    can't inflate the next number.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.generate_mrn()
RETURNS text
LANGUAGE plpgsql
AS $function$
DECLARE
    next_n bigint;
BEGIN
    PERFORM pg_advisory_xact_lock(hashtext('royan_generate_mrn'));

    SELECT COALESCE(MAX((split_part(mrn, '-', 2))::bigint), 0) + 1
      INTO next_n
      FROM public.royan_patients
     WHERE mrn ~ '^RH[0-9]{2}-[0-9]+$'
       AND (split_part(mrn, '-', 2))::bigint < 100000000;   -- skip the malformed outlier

    RETURN 'RH' || to_char(now(), 'YY') || '-' || next_n::text;
END;
$function$;
