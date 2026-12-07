-- Items 5.1 and 5.2 (walkthrough, rec 153): "give the user access page a button where you can forward their signing
-- credentials directly to their email from the app."
--   5.1 A personal email on each staff member's HR profile. The sign-in email stays @royanhospital.com, and
--       royan_staff.email keeps mirroring it (other code relies on that).
--   5.2 "Send sign-in details" emails a one-time temporary password. The person must choose their own at first
--       sign-in, and the temporary one stops working after a few days if it was never used.

ALTER TABLE royan_staff ADD COLUMN IF NOT EXISTS personal_email text;

ALTER TABLE royan_users
    ADD COLUMN IF NOT EXISTS must_change_password    boolean NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS temp_password_expires_at timestamptz,
    ADD COLUMN IF NOT EXISTS password_changed_at      timestamptz,
    ADD COLUMN IF NOT EXISTS credentials_sent_at      timestamptz,
    ADD COLUMN IF NOT EXISTS credentials_sent_to      text;
