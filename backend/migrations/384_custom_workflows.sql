-- Workflow page (28 Dec 2026): besides the built-in processes (outpatient visit, walk-in test, admission, discharge),
-- a hospital can add workflows of its own. A custom workflow has a name and a description and is guidance for staff and
-- the assistant; a built-in one keeps name/about empty (the product names it) and stores only its steps.
ALTER TABLE royan_workflows ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'built_in';
ALTER TABLE royan_workflows ADD COLUMN IF NOT EXISTS name text;
ALTER TABLE royan_workflows ADD COLUMN IF NOT EXISTS about text;
ALTER TABLE royan_workflows ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now();
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'royan_workflows_kind_check') THEN
        ALTER TABLE royan_workflows ADD CONSTRAINT royan_workflows_kind_check
            CHECK (kind IN ('built_in', 'custom') AND (kind = 'built_in' OR coalesce(name, '') <> ''));
    END IF;
END $$;
