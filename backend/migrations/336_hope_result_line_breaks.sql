-- Client, 16 Dec 2026 ("Hormonal Profile not coming out well"). About 21,600 results from Hope carry the letters \r\n where
-- a new line was meant, and they printed like that. Safe on live data and safe to run again (nothing is left to match).
UPDATE royan_lab_results
   SET result_data = replace(result_data::text, '\\r\\n', '\n')::jsonb
 WHERE external_source = 'hope' AND result_data::text LIKE '%\\\\r\\\\n%';
UPDATE royan_lab_results
   SET result_summary = replace(result_summary, '\r\n', E'\n')
 WHERE external_source = 'hope' AND result_summary LIKE '%\\r\\n%';
