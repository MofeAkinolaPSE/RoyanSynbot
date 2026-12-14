-- An emergency goes on the inpatient queue and its panel fills in as things become known; the medical director (or any
-- doctor) can advise the team on it (user, 14 Dec 2026). Two more kinds of line in what has happened. Safe to run again.
ALTER TABLE royan_emergency_events DROP CONSTRAINT IF EXISTS royan_emergency_events_kind_check;
ALTER TABLE royan_emergency_events ADD CONSTRAINT royan_emergency_events_kind_check
    CHECK (kind IN ('opened', 'answer', 'ask', 'note', 'check', 'type', 'identified', 'closed', 'advice', 'details', 'drug'));
