-- The companies that bill under this Roy (stage 3, 28 Dec 2026): who this hospital is, as data instead of code.
--
-- One row per company that has its own bills. code is what operational records carry (royan_billing.entity,
-- registered_entity); books_code is its company in Roy Books (fin_legal_entities.code). is_main marks the hospital
-- itself: a record with no company belongs to it. letterhead_of says whose letterhead its papers print on.
-- A new client with one company has one row. Royan's three rows are seeded exactly as the code had them.
BEGIN;

CREATE TABLE IF NOT EXISTS royan_companies (
    code             text PRIMARY KEY CHECK (code ~ '^[A-Z][A-Z0-9_]{1,19}$'),
    books_code       text UNIQUE,
    name             text NOT NULL,                 -- as written in sentences: "Royan Hospital"
    letterhead_name  text NOT NULL,                 -- across the top of its papers: "ROYAN HOSPITAL"
    short_name       text NOT NULL,                 -- in lists and badges: "Royan"
    kind             text NOT NULL DEFAULT 'hospital' CHECK (kind IN ('hospital', 'diagnostics', 'clinic', 'pharmacy', 'other')),
    is_main          boolean NOT NULL DEFAULT false,
    letterhead_of    text REFERENCES royan_companies(code),
    bill_prefix      text,
    address          text NOT NULL DEFAULT '',
    contacts         text[] NOT NULL DEFAULT '{}', -- one per line on the letterhead: phones, email, website
    logo             text,                          -- a file under the app (/royan-logo.png) or an uploaded image (data: URL)
    colour           text,                          -- the colour of its printed headings, #rrggbb
    sort_order       int NOT NULL DEFAULT 0,
    active           boolean NOT NULL DEFAULT true,
    updated_by       text,
    updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS royan_companies_one_main ON royan_companies (is_main) WHERE is_main;

INSERT INTO royan_companies (code, books_code, name, letterhead_name, short_name, kind, is_main, bill_prefix, address, contacts, logo, colour, sort_order)
VALUES
  ('ROYAN', 'RHL', 'Royan Hospital', 'ROYAN HOSPITAL', 'Royan', 'hospital', true, 'RHB',
   '72, Aina Street, Ojodu, Lagos',
   ARRAY['+234 700 DIAL ROYAN', '+234 700 342 76926', '+234 813 240 49706', '+234 1 342 2834', 'info@royanhospital.com', 'www.royanhospital.com'],
   '/royan-logo.png', '#0A1F45', 1),
  ('SCANCARE', 'SCN', 'Scancare Diagnostic Centre', 'SCANCARE DIAGNOSTIC CENTRE', 'Scancare', 'diagnostics', false, 'SCB',
   '74, Aina Street, off Ogunnisi Road, Ojodu Berger, Lagos',
   ARRAY['+234 700 722 62273', '+234 700 SCANCARE', 'info@scancarenigeria.com', 'www.scancarenigeria.com'],
   '/scancare-logo.png', '#0B5394', 2),
  ('UROLOGY', 'CLF', 'Urology', 'UROLOGY', 'Urology', 'clinic', false, 'URB', '', '{}', NULL, NULL, 3)
ON CONFLICT (code) DO NOTHING;
UPDATE royan_companies SET letterhead_of = 'ROYAN' WHERE code = 'UROLOGY' AND letterhead_of IS NULL;

COMMIT;
