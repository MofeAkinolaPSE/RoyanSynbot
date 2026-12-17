-- Client, 17 Dec 2026: whose books a person may open is given on User Access, company by company.
-- NULL = not decided for this person: Royan's books when their role opens Roy Books, and Scancare's only for admin and management.
ALTER TABLE royan_users ADD COLUMN IF NOT EXISTS books_companies text[];
