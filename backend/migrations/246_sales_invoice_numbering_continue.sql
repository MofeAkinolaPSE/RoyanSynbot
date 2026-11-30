-- 246: Sales-invoice numbering continues the existing RHB-/SCB- sequence.
--
-- Roy-generated sales invoices follow <ALPHA>-<YEAR>-<counter>, e.g. RHB-2026-294646 (Royan Hospital)
-- and SCB-2026-000001 (Scancare). But no fin_number_sequences row existed for doc_type 'SALES_INVOICE',
-- so next_number() fell back to the generic 'SI-' prefix and would emit SI-000001 for the next invoice
-- instead of continuing the series. Seed the sequence per legal entity from the highest existing number
-- so the next invoice continues it (Royan -> RHB-2026-294647, Scancare -> SCB-2026-000002).
--
-- NOTE: the year lives in the prefix (RHB-2026-). The counter is a continuous running number, not reset
-- per year. A future year-rollover (2027) just needs the prefix's year bumped; the counter carries on.

INSERT INTO fin_number_sequences (legal_entity_id, doc_type, prefix, next_value, pad)
SELECT legal_entity_id,
       'SALES_INVOICE',
       split_part(invoice_number, '-', 1) || '-' || split_part(invoice_number, '-', 2) || '-' AS prefix,
       (split_part(invoice_number, '-', 3))::bigint + 1                                        AS next_value,
       GREATEST(6, length(split_part(invoice_number, '-', 3)))::smallint                       AS pad
FROM (
    SELECT DISTINCT ON (legal_entity_id) legal_entity_id, invoice_number
    FROM fin_sales_invoices
    WHERE invoice_number ~ '^[A-Za-z]+-[0-9]{4}-[0-9]+$'
    ORDER BY legal_entity_id, (split_part(invoice_number, '-', 3))::bigint DESC
) last_per_entity
ON CONFLICT (legal_entity_id, doc_type)
DO UPDATE SET prefix     = EXCLUDED.prefix,
              -- never move the counter backwards if a sequence has already advanced
              next_value = GREATEST(fin_number_sequences.next_value, EXCLUDED.next_value),
              pad        = EXCLUDED.pad;
