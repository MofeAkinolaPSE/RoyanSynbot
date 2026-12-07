-- User Access page templates (client request, 7 Dec 2026): a person's roles are the template for the pages they open;
-- the admin can untick pages from that template. Those exceptions are kept here as sidebar hrefs (e.g. /hospital/theatre).
ALTER TABLE public.royan_users ADD COLUMN IF NOT EXISTS hidden_pages text[] NOT NULL DEFAULT '{}';
