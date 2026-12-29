-- Clock-out reminders (29 Dec 2026): staff clocked in and left without clocking out, and clocks ran on for 21 and
-- 200+ hours. A running clock now reminds its owner: after the hospital's set hours (Settings > Hospital rules >
-- Staff and HR), and again at 16 hours. reminders_sent says how many went out, so each goes once.
BEGIN;
ALTER TABLE staff_time_sessions
    ADD COLUMN IF NOT EXISTS reminders_sent   integer NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS last_reminder_at timestamptz;
COMMIT;
