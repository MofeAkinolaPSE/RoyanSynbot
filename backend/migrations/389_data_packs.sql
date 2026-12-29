-- Data packs (29 Dec 2026, src/services/packs.py): reference lists that ship with the app (lab tests, diagnoses, drugs,
-- HMOs, quality checklists ...), installed from Settings > Data packs. A pack adds and updates by each row's code and
-- never deletes; royan_pack_rows keeps what the pack last wrote, so an update leaves alone any row the hospital changed.
CREATE TABLE IF NOT EXISTS royan_packs (
    key           text PRIMARY KEY,
    name          text NOT NULL,
    version       text NOT NULL,
    installed_at  timestamptz NOT NULL DEFAULT now(),
    installed_by  text,
    result        jsonb NOT NULL DEFAULT '{}'::jsonb
);
CREATE TABLE IF NOT EXISTS royan_pack_rows (
    pack        text NOT NULL,
    list        text NOT NULL,
    row_key     text NOT NULL,
    hash        text NOT NULL,
    updated_at  timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (pack, list, row_key)
);
