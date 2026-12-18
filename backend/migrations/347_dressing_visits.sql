-- Client, 18 Dec 2026: the front desk registers a patient for a dressing (major or minor) or a circumcision, so they join the
-- queue and the bill carries it. The services are found by name: their ids differ from one database to another.
-- Safe to run again, and on live data: a list finance has already chosen for a visit type is added to, never replaced.
UPDATE royan_visit_purposes p
   SET label = 'Dressing', description = 'Major or minor wound dressing', is_active = true, default_department = 'OPD', sort = 45, updated_at = now(),
       desk_service_ids = s.ids
  FROM (SELECT array_agg(id ORDER BY name) AS ids FROM royan_service_catalog
         WHERE COALESCE(is_active, true) AND name ILIKE ANY (ARRAY['%MAJOR%DRESSING%', '%MINOR%DRESSING%'])) s
 WHERE p.code = 'dressing' AND s.ids IS NOT NULL AND p.desk_service_ids IS NULL;

UPDATE royan_visit_purposes p
   SET is_active = true, updated_at = now(),
       desk_service_ids = ARRAY(SELECT DISTINCT x FROM unnest(COALESCE(p.desk_service_ids, '{}') || s.ids) x
                                 WHERE x NOT IN (SELECT unnest(COALESCE(d.desk_service_ids, '{}')) FROM royan_visit_purposes d WHERE d.code = 'dressing'))
  FROM (SELECT array_agg(id) AS ids FROM royan_service_catalog WHERE COALESCE(is_active, true) AND name ILIKE '%CIRCUMCISION%' AND category <> 'imaging') s
 WHERE p.code = 'procedure' AND s.ids IS NOT NULL
   AND (NOT p.is_active OR NOT COALESCE(p.desk_service_ids, '{}') @> s.ids
        OR EXISTS (SELECT 1 FROM royan_visit_purposes d WHERE d.code = 'dressing' AND d.desk_service_ids && p.desk_service_ids));
