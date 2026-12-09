-- The "Imported lab order" result template (an import placeholder holding a blood count's lines) was tied to the
-- urine pregnancy test's catalog entry, so that test opened with WBC / neutrophils / ... lines. Switch it off: the
-- test then gets its own lines from services/lab_templates (client walkthrough, 8 Dec 2026).
UPDATE royan_lab_test_templates SET is_active = false WHERE test_name = 'Imported lab order' AND is_active;
