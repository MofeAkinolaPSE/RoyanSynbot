-- The sign-in page's background photo is a setting (29 Dec 2026, Settings branding login_photo): Royan keeps its own
-- reception; a new client's blank database (scripts/new_client_db.py) has none.
INSERT INTO royan_billing_settings (key, value) VALUES ('brand_login_photo', '/brand/royan-reception.jpg')
ON CONFLICT (key) DO NOTHING;
