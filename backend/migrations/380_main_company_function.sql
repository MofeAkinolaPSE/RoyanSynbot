-- The company a record with no company belongs to: the main one in Settings › Hospital identity (Royan here). Queries
-- say COALESCE(b.entity, royan_main_company()) instead of a fixed 'ROYAN', so another client's server needs no change.
CREATE OR REPLACE FUNCTION royan_main_company() RETURNS text LANGUAGE sql STABLE AS
$$ SELECT COALESCE((SELECT code FROM royan_companies WHERE is_main LIMIT 1), 'ROYAN') $$;
