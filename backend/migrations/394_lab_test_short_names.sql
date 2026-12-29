-- The lab searched "TFT" and "EUCR" and found no template, because those tests are in the catalogue written out in full
-- ("THYROID FUNCTION TEST (T3,T4 AND TSH)", "ELECTROLYTES/UREA/CREATININE") and only 7 tests had a short name
-- (client, 29 Dec 2026). This gives the common tests the short name the lab and the doctors use, so the lab finds them
-- on Result templates and a doctor typing "TFT" finds the test to order. Only where the test has no short name yet, and
-- matched on the whole name, so a client's own names are left alone.
UPDATE royan_lab_catalog c
   SET abbreviation = v.abbr, updated_at = now()
  FROM (VALUES
    ('ELECTROLYTES/UREA/CREATININE', 'E/U/Cr'),
    ('THYROID FUNCTION TEST (T3,T4 AND TSH)', 'TFT'),
    ('LIVER FUNCTION TEST', 'LFT'),
    ('LIPID PROFILE (CHOLESTEROL,  HDL AND LDL, TRIGLYCERIDES)', 'Lipid'),
    ('GLYCOSYLATED HEAMOGLOBIN(HBA1C)', 'HbA1c'),
    ('FASTING BLOOD SUGAR', 'FBS'),
    ('PACKED CELL VOLUME (PCV)', 'PCV'),
    ('MALARIA PARASITE TEST(MP)', 'MP'),
    ('C-REACTIVE PROTEINS (QUANTITATIVE)-QCRP', 'CRP'),
    ('PROSTATE SPECIFIC ANTIGEN (PSA)', 'PSA'),
    ('HIGH VAGINAL SWAB (HVS) M/C/S', 'HVS'),
    ('ENDOCERVICAL SWAB FOR MCS(ECS M/C/S)', 'ECS'),
    ('ORAL GLUCOSE TOLERANCE TEST(OGTT)', 'OGTT'),
    ('2HRS POST PRANDIAL SUGAR', '2HPP'),
    ('SERUM FREE T3(S-FT3 DIRECT)', 'FT3'),
    ('SERUM FREE T4(S-FT4 THYROXINE)', 'FT4')
  ) AS v(name, abbr)
 WHERE upper(c.name) = v.name
   AND NULLIF(trim(c.abbreviation), '') IS NULL;
