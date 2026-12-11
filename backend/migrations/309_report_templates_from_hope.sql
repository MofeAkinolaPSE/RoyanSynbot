-- Scancare report templates in the report panel (11 Dec 2026). The panel's template picker reads
-- royan_report_templates, which was meant to be filled from Scancare's .docx folder and never was, so it showed
-- "No templates match". Hope's own templates were imported (royan_radiology_report_templates + _texts) but nothing
-- read them. This copies them into the picker:
--   * one template per Hope template, named by its own title (or its first line when Hope only says FINDINGS) -
--     Hope's exam-type numbers are not the radiology catalogue's ids, so the study name cannot be looked up;
--   * the study type (xray / ultrasound / ct / mammography) read from the wording, so the picker's default filter
--     (the order's modality) finds them;
--   * the opinion written beside it in Hope (ARTERIAL -> ARTERIAL-OPINIONS, else the group's OPINIONS) added after
--     "OPINION:", which the panel puts in the Impression box;
--   * Hope's test rows left out. Safe to re-run (source_file marks each copy).

INSERT INTO royan_report_templates (modality, body_part, variant_name, template_text, source_file, is_active)
WITH txt AS (
    SELECT t.id, t.exam_type_ref, trim(t.section) AS section,
           btrim(replace(replace(replace(replace(replace(replace(string_agg(x.text, E'\n' ORDER BY x.sort_order, x.id), '\r\n', E'\n'), '\n', E'\n'), E'\r', ''), 'â€“', '-'), 'Â€“', '-'), 'Ã‚â‚¬â€œ', '-'), E' \n\t') AS body
      FROM royan_radiology_report_templates t
      JOIN royan_radiology_report_template_texts x ON x.template_id = t.id
     WHERE t.is_active
     GROUP BY t.id, t.exam_type_ref, t.section
),
kind AS (
    SELECT txt.*,
           (section ~* '(OPINION|IMPRESSION|CONCLUSION)') AS is_opinion,
           (section ~* '^(test.*|temp.*|template ?[0-9]*|radiolo?gy template|crb|result in soft copy)$' OR body ~* 'soft cop(y|ies) of work') AS is_junk,
           CASE WHEN (section || ' ' || left(body, 400)) ~* '(\mCT\M|computed tomograph|axial slices|3D RECONSTRUCTION)' THEN 'ct'
                WHEN (section || ' ' || left(body, 400)) ~* 'mammogra' THEN 'mammography'
                WHEN (section || ' ' || left(body, 400)) ~* '(doppler|ultraso|\muss\M|echo|b.?mode|2d|sonogra|sonic|probe|fetal|gestation|colour (and|flow)|spectral|compressible|thyroid|parotid|umbilical|arter|\mvein|cyst|liver|kidney|uter|ovar|prostat|testi|scrot|breast)' THEN 'ultrasound'
                WHEN (section || ' ' || left(body, 400)) ~* '(x-?ray|radiograph|chest|spine|\mview|joint|bon(e|y)|skull|pelvis ap|fractur|fixator|vertebra|kyphot|pleur|parenchym|degenerative)' THEN 'xray'
                ELSE 'other' END AS modality
      FROM txt
     WHERE length(body) > 20
),
named AS (
    SELECT kind.*,
           CASE WHEN section ~* '^(FINDINGS?|OPINIONS?|IMPRESSION)$' OR length(section) > 70
                THEN upper(left(btrim(split_part(body, E'\n', 1), ' :.'), 70))
                ELSE upper(section) END AS title
      FROM kind
)
SELECT f.modality,
       NULL,
       -- "X-RAY - THORACIC SPINE AP.VIEW", "ULTRASOUND - ARTERIAL": the type first, so a search for xray finds it
       left(CASE f.modality WHEN 'xray' THEN 'X-RAY' WHEN 'ultrasound' THEN 'ULTRASOUND' WHEN 'ct' THEN 'CT'
                            WHEN 'mammography' THEN 'MAMMOGRAPHY' ELSE 'REPORT' END || ' - ' || f.title, 200),
       f.body || coalesce(E'\n\nOPINION:\n' || (
           SELECT o.body FROM kind o
            WHERE o.exam_type_ref = f.exam_type_ref AND o.is_opinion
            ORDER BY (upper(o.section) LIKE upper(split_part(f.section, ' ', 1)) || '%') DESC, o.id
            LIMIT 1), ''),
       'hope:' || f.id,
       true
  FROM named f
 WHERE NOT f.is_opinion AND NOT f.is_junk
   AND NOT EXISTS (SELECT 1 FROM royan_report_templates r WHERE r.source_file = 'hope:' || f.id);
