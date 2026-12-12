-- Doctors' clinic hours (12 Dec 2026). Appointments could only be booked into time slots somebody had made one by one,
-- and there were none for any future day. A doctor (or the desk for them) now sets the hours once; the free times come
-- from those, less what is booked, their approved leave and their days off.
CREATE TABLE IF NOT EXISTS royan_doctor_hours (
    id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    doctor_id   uuid NOT NULL REFERENCES royan_staff(id) ON DELETE CASCADE,
    weekday     smallint CHECK (weekday BETWEEN 1 AND 7),   -- 1 = Monday, every week ...
    on_date     date,                                       -- ... or one extra day
    starts      time NOT NULL,
    ends        time NOT NULL,
    visit_mins  smallint NOT NULL DEFAULT 20 CHECK (visit_mins BETWEEN 5 AND 240),
    set_by      text,
    created_at  timestamptz NOT NULL DEFAULT now(),
    CHECK ((weekday IS NULL) <> (on_date IS NULL)),
    CHECK (starts < ends)
);
CREATE INDEX IF NOT EXISTS ix_doctor_hours_doctor ON royan_doctor_hours (doctor_id);

CREATE TABLE IF NOT EXISTS royan_doctor_days_off (
    id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    doctor_id   uuid NOT NULL REFERENCES royan_staff(id) ON DELETE CASCADE,
    day_from    date NOT NULL,
    day_to      date NOT NULL,
    reason      text,
    set_by      text,
    created_at  timestamptz NOT NULL DEFAULT now(),
    CHECK (day_from <= day_to)
);
CREATE INDEX IF NOT EXISTS ix_doctor_days_off_doctor ON royan_doctor_days_off (doctor_id, day_to);

-- A slot made by a booking (not put up by hand) is not a free time again once that booking is cancelled.
ALTER TABLE royan_appointment_slots ADD COLUMN IF NOT EXISTS made_by_booking boolean NOT NULL DEFAULT false;
-- Visits booked together (every week, every month ...).
ALTER TABLE royan_appointments ADD COLUMN IF NOT EXISTS series_id uuid;
CREATE INDEX IF NOT EXISTS ix_appointments_series ON royan_appointments (series_id) WHERE series_id IS NOT NULL;
