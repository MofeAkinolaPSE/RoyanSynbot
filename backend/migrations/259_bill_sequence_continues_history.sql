-- 259: hospital bill numbers continue after the highest bill number already used.
--
-- royan_bill_seq feeds generate_bill_number() (RHB-YYYY-nnnnnn). Imported Hope bills (HOPE-<n>) and bills
-- restored from a dump never advance it, so a freshly loaded database issued RHB-2026-000001 for its first
-- new bill instead of continuing the hospital's series (found 2026-12-02: the go-live dump had the sequence
-- at 1). Same for Scancare (SCB-, scancare_bill_seq).
--
-- Re-runnable and never moves a counter backwards. deploy/restore_full.sh also keeps the client server's own
-- counters when they are higher.

DO $$
DECLARE
    hi bigint;
BEGIN
    -- Royan: HOPE-<n> and RHB-YYYY-<n>
    SELECT max((regexp_match(bill_number, '(\d+)$'))[1]::bigint) INTO hi
    FROM royan_billing
    WHERE COALESCE(entity, 'ROYAN') = 'ROYAN'
      AND (bill_number ~ '^HOPE-\d+$' OR bill_number ~ '^RHB-\d{4}-\d+$');
    IF hi IS NOT NULL AND to_regclass('public.royan_bill_seq') IS NOT NULL THEN
        PERFORM setval('royan_bill_seq', GREATEST(hi,
                       (SELECT CASE WHEN is_called THEN last_value ELSE last_value - 1 END FROM royan_bill_seq)), true);
    END IF;

    -- Scancare: SCB-YYYY-<n>
    IF to_regclass('public.scancare_bill_seq') IS NOT NULL THEN
        SELECT max((regexp_match(bill_number, '(\d+)$'))[1]::bigint) INTO hi
        FROM royan_billing WHERE bill_number ~ '^SCB-\d{4}-\d+$';
        IF hi IS NOT NULL THEN
            PERFORM setval('scancare_bill_seq', GREATEST(hi,
                           (SELECT CASE WHEN is_called THEN last_value ELSE last_value - 1 END FROM scancare_bill_seq)), true);
        END IF;
    END IF;
END $$;
