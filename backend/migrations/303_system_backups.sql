-- Migration 303: automatic backups (database dump + PACS images)
-- ============================================================================
--
-- User, 10 Dec 2026: the daily data dump should happen on its own at a set time
-- and land in a folder on the server, with a second copy on another disk, and
-- the PACS images should be copied every night. The app makes the backups (not
-- a cron container), so a backup missed while the server was off is made as
-- soon as it is back, and every run is recorded here for the Settings screen.
--
--   royan_backup_settings   one row: the hour, how many dumps to keep, on/off
--   royan_backups           every run: database dump or PACS copy, scheduled
--                           or asked for, where it was saved, size, checksum
-- ============================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS public.royan_backup_settings (
    id            int PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    db_enabled    boolean NOT NULL DEFAULT true,
    pacs_enabled  boolean NOT NULL DEFAULT true,
    run_hour      int NOT NULL DEFAULT 21 CHECK (run_hour BETWEEN 0 AND 23),
    keep_last     int NOT NULL DEFAULT 14 CHECK (keep_last BETWEEN 1 AND 90),
    updated_by    text,
    updated_at    timestamptz NOT NULL DEFAULT now()
);
INSERT INTO public.royan_backup_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.royan_backups (
    id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    what                text NOT NULL CHECK (what IN ('DATABASE', 'PACS')),
    kind                text NOT NULL CHECK (kind IN ('SCHEDULED', 'MANUAL')),
    status              text NOT NULL DEFAULT 'RUNNING' CHECK (status IN ('RUNNING', 'READY', 'FAILED', 'DELETED')),
    file_name           text,
    size_bytes          bigint,
    sha256              text,
    saved_to            jsonb NOT NULL DEFAULT '[]'::jsonb,   -- [{"where": "main"|"copy"|"pacs", "path": "...", "ok": true}]
    files_copied        int,
    files_total         int,
    error               text,
    warning             text,
    requested_by        text,
    started_at          timestamptz NOT NULL DEFAULT now(),
    finished_at         timestamptz,
    heartbeat_at        timestamptz NOT NULL DEFAULT now(),   -- a run still alive moves this; a stale RUNNING row was interrupted
    download_count      int NOT NULL DEFAULT 0,
    last_downloaded_at  timestamptz,
    last_downloaded_by  text
);
CREATE INDEX IF NOT EXISTS royan_backups_recent ON public.royan_backups (what, started_at DESC);

COMMIT;
