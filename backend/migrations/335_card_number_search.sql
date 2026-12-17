-- The card number is searched like the hospital number (client, 17 Dec 2026). The patient search joins its conditions with
-- OR, so each column needs its own index or the whole list is read every time.
CREATE INDEX IF NOT EXISTS ix_patients_card_trgm ON royan_patients USING gin (card_number gin_trgm_ops);
