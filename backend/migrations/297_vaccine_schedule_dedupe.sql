-- The vaccination schedule showed every vaccine three times (BCG, HepB, Polio at birth x3 ...: walkthrough, 9 Dec 2026).
-- The seed (158, 159) says ON CONFLICT DO NOTHING but the table had no unique key, so each re-run added another copy.
-- Keep the first copy of each line and add the key, so the seed can never duplicate it again.
-- Nothing references royan_vaccine_schedule.id (doses are matched to the schedule by vaccine name, in order).

DELETE FROM royan_vaccine_schedule s
USING royan_vaccine_schedule k
WHERE k.age_days = s.age_days
  AND lower(trim(k.vaccine_name)) = lower(trim(s.vaccine_name))
  AND k.dose_number IS NOT DISTINCT FROM s.dose_number
  AND k.id < s.id;

CREATE UNIQUE INDEX IF NOT EXISTS uq_vaccine_schedule_line
    ON royan_vaccine_schedule (age_days, lower(trim(vaccine_name)), COALESCE(dose_number, 0));
