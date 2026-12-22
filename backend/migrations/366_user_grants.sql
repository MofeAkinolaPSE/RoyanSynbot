-- Admin features given to a person, whatever their roles (client, 22 Dec 2026): "assign the admin features to whatever
-- user he wants", starting with changing prices. An admin has every one; anybody else only those listed here, switched
-- on and off on User Access with a reason kept in the audit log.
--
-- The first time: finance and management keep changing prices, as they did (an admin turns it off for anyone).
-- After that a new login starts with none: the column defaults to empty, so re-running this never gives it again.
ALTER TABLE royan_users ADD COLUMN IF NOT EXISTS grants text[];

UPDATE royan_users SET grants = ARRAY['prices']
 WHERE grants IS NULL AND roles && ARRAY['finance', 'management']::text[];

UPDATE royan_users SET grants = '{}' WHERE grants IS NULL;

ALTER TABLE royan_users ALTER COLUMN grants SET DEFAULT '{}';
