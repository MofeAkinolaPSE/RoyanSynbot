"""Settings > Backups (administrators): the nightly database dump and PACS image copy - see services/backups.py."""
from __future__ import annotations

import os
from typing import Any, Dict, Optional

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

from src.db import audit_event
from src.middleware import require_role
from src.services import backups as svc

router = APIRouter(prefix="/admin/backups", tags=["Admin - backups"])
_admin = require_role("admin")


def _actor(user: Dict[str, Any]) -> str:
    return str(user.get("email") or user.get("name") or user.get("sub") or "admin")


@router.get("")
def backup_summary(_u=Depends(_admin)):
    from src.fin.db import tx
    with tx() as conn:
        return svc.summary(conn)


class BackupSettings(BaseModel):
    db_enabled: bool = True
    pacs_enabled: bool = True
    run_hour: int = Field(21, ge=0, le=23)
    keep_last: int = Field(14, ge=1, le=90)


@router.put("/settings")
def save_settings(body: BackupSettings, user=Depends(_admin)):
    from src.fin.db import ex, tx
    with tx() as conn:
        ex(conn, """UPDATE royan_backup_settings SET db_enabled=%s, pacs_enabled=%s, run_hour=%s, keep_last=%s,
                    updated_by=%s, updated_at=now() WHERE id=1""",
           (body.db_enabled, body.pacs_enabled, body.run_hour, body.keep_last, _actor(user)))
    try:
        audit_event("backup_schedule_changed", body.model_dump(), actor_id=_actor(user), event_class="security",
                    action="backup_schedule", subject_type="database", subject_id="royan")
    except Exception:
        pass
    with tx() as conn:
        return svc.summary(conn)


class RunBody(BaseModel):
    what: str = Field("DATABASE", pattern="^(DATABASE|PACS)$")


@router.post("/run")
def run_now(body: RunBody, user=Depends(_admin)):
    try:
        bid = svc.start(body.what, "MANUAL", _actor(user))
    except ValueError as exc:
        raise HTTPException(400, detail=str(exc))
    if not bid:
        raise HTTPException(409, detail="That backup is already being made - wait for it to finish.")
    return {"id": bid, "status": "RUNNING"}


@router.get("/{backup_id}/download")
def download(backup_id: str, user=Depends(_admin)):
    from src.fin.db import ex, tx
    path: Optional[str] = svc.dump_file(backup_id)
    if not path:
        raise HTTPException(404, detail="That backup is no longer on the server")
    name = os.path.basename(path)
    with tx() as conn:
        ex(conn, """UPDATE royan_backups SET download_count=download_count+1, last_downloaded_at=now(),
                    last_downloaded_by=%s WHERE id::text=%s""", (_actor(user), backup_id))
    try:
        audit_event("admin_backup_downloaded", {"file": name}, actor_id=_actor(user), event_class="security",
                    action="backup_download", subject_type="database", subject_id="royan")
    except Exception:
        pass
    return FileResponse(path, filename=name, media_type="application/octet-stream")
