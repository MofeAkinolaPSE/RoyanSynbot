"""When a note is a late entry (client, 2 Jan 2027): a note written today on an outpatient visit of a day gone by, because
the note was not written that day. One rule, read by the note endpoint (which marks the note) and by the visit (so the
note writer says so and sends no orders from it).

Not a late entry, though the visit began before today:
- a ward stay (a bed, admitted, or an inpatient visit): its daily notes are the stay's own;
- a visit that carries on over days for its results (the patient comes back for them, or waits): the doctor goes on
  from where it stopped, with orders."""
from __future__ import annotations

from datetime import date, datetime, timezone
from typing import Any, Dict, Optional
from zoneinfo import ZoneInfo

LAGOS = ZoneInfo("Africa/Lagos")


def lagos_day(value: Any, as_read: bool = False) -> Optional[date]:
    """The calendar day, in Lagos, of a timestamp (a datetime or its ISO text); None when there is none.
    as_read: an imported (Hope) time, stored as it read, so its own day is the UTC one."""
    if not value:
        return None
    try:
        t = value if isinstance(value, datetime) else datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except ValueError:
        return None
    t = t if t.tzinfo else t.replace(tzinfo=timezone.utc)
    return t.astimezone(timezone.utc).date() if as_read else t.astimezone(LAGOS).date()


def today() -> date:
    return datetime.now(LAGOS).date()


def late_for(encounter: Dict[str, Any]) -> Optional[date]:
    """The day of the visit a note written now would be a late entry for, or None."""
    if not encounter:
        return None
    if encounter.get("bed_id") or encounter.get("admitted_at") or str(encounter.get("encounter_type") or "").lower() in ("inpatient", "day_case"):
        return None
    # waiting for its results, or the patient back for them today: the same visit goes on
    if encounter.get("results_plan") or str(encounter.get("status") or "") in ("lab_ordered", "awaiting_results") \
            or lagos_day(encounter.get("results_returned_at")) == today():
        return None
    day = lagos_day(encounter.get("created_at"), as_read=bool(encounter.get("external_source")))
    return day if day and day < today() else None
