-- Inspections (client, 21 Dec 2026): the checklist's questions were taken for the inspection itself, and every "Safety"
-- box was ticked as an answer. A standard checklist whose every item is marked Safety, with no inspection done on it yet,
-- gets its own safety items back. Nothing else on it changes. Re-runnable.
UPDATE royan_qa_checklists k
   SET items = (SELECT jsonb_agg(i || jsonb_build_object('critical', (i->>'id') = ANY (s.ids)) ORDER BY o)
                  FROM jsonb_array_elements(k.items) WITH ORDINALITY x(i, o)),
       updated_at = now()
  FROM (VALUES
    ('ward_daily', ARRAY['w06','w09','w11','w14','w15','w16','w18']),
    ('toilet', ARRAY['t06','t07']),
    ('department_daily', ARRAY['d05','d06','d07','d11']),
    ('ipc_spot', ARRAY['i01','i02','i05','i07','i11']),
    ('theatre_daily', ARRAY['o01','o04','o05','o06','o07','o08','o09','o13']),
    ('emergency_trolley', ARRAY['e03','e04','e05','e06','e07','e08','e09','e10'])
  ) AS s(code, ids)
 WHERE k.code = s.code
   AND jsonb_array_length(k.items) > 0
   AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(k.items) i WHERE COALESCE((i->>'critical')::boolean, false) = false)
   AND NOT EXISTS (SELECT 1 FROM royan_qa_inspections n WHERE n.checklist_id = k.id);
