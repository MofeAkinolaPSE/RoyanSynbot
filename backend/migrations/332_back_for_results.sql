-- A patient who went home and came back another day for a result goes on with the same visit (client, 17 Dec 2026):
-- when they came back. Their place on the queue counts from then. Safe to run again.
ALTER TABLE royan_encounters ADD COLUMN IF NOT EXISTS results_returned_at timestamptz;
CREATE INDEX IF NOT EXISTS ix_encounters_results_plan ON royan_encounters (results_plan) WHERE results_plan IS NOT NULL;
