-- Scancare workflow (11 Dec 2026): the client is registered and queued, scanned, the images reach the image server,
-- and the report is written on Synbot. When the images arrive the order is matched to them and moves to "Awaiting
-- report" by itself (no Start scan / End test clicks); this records when they arrived.
ALTER TABLE royan_radiology_orders ADD COLUMN IF NOT EXISTS images_received_at timestamptz;

-- orders already linked to their images
UPDATE royan_radiology_orders SET images_received_at = coalesce(started_at, updated_at, ordered_at)
 WHERE pacs_study_uid IS NOT NULL AND images_received_at IS NULL;
