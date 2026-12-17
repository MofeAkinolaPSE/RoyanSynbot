"""The inpatient drug chart (services/drug_chart.py).

    GET  /pharmacy/encounters/{id}/drug-chart     one stay
    GET  /pharmacy/medication-round               every patient in a bed with a dose due
    POST /pharmacy/prescriptions/{id}/dose        given, or not given and why
    POST /pharmacy/doses/{id}/undo                pressed by mistake
    POST /pharmacy/encounters/{id}/received       what the pharmacy sent is on the ward
"""
from __future__ import annotations

from datetime import datetime
from typing import Literal, Optional

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field

from src.fin.db import plain
from src.middleware import require_role, verify_jwt
from src.services import drug_chart

router = APIRouter(prefix="/pharmacy", tags=["Drug chart"])
WARD = require_role("nurse", "doctor", "admin")


def _told(encounter_id) -> None:
    from src.cache import invalidate_cache_tags
    from src.services.realtime import realtime_hub
    invalidate_cache_tags("pharmacy", "hospital")
    realtime_hub.publish("encounter_updates", {"event": "dose_recorded", "encounter_id": encounter_id})


class Dose(BaseModel):
    status: Literal["given", "refused", "held", "not_available", "omitted"] = "given"
    units: Optional[float] = Field(None, gt=0, le=1000)
    reason: Optional[str] = Field(None, max_length=300)
    notes: Optional[str] = Field(None, max_length=1000)
    at: Optional[datetime] = None


@router.get("/encounters/{encounter_id}/drug-chart")
def drug_chart_of_stay(encounter_id: int, user=Depends(verify_jwt)):
    return plain(drug_chart.chart(encounter_id))


@router.get("/medication-round")
def medication_round(user=Depends(verify_jwt)):
    return plain(drug_chart.round_())


@router.post("/prescriptions/{prescription_id}/dose", status_code=201)
def record_dose(prescription_id: int, payload: Dose, user=Depends(WARD)):
    from src.routers.requisitions import _name
    p = payload.model_dump()
    if p["at"] and p["at"].tzinfo is None:
        from zoneinfo import ZoneInfo
        p["at"] = p["at"].replace(tzinfo=ZoneInfo("Africa/Lagos"))
    out = drug_chart.give(prescription_id, p, _name(user), user)
    _told(out["drug"]["encounter_id"])
    return plain(out)


@router.post("/doses/{dose_id}/undo")
def undo_dose(dose_id: int, user=Depends(WARD)):
    out = drug_chart.undo(dose_id, user)
    _told(out["encounter_id"])
    return out


@router.post("/encounters/{encounter_id}/received")
def drugs_received(encounter_id: int, user=Depends(WARD)):
    from src.routers.requisitions import _name
    out = drug_chart.receive(encounter_id, _name(user), user)
    _told(encounter_id)
    return out
