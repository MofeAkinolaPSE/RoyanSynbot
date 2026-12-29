"""ScanCare images (PACS): a patient's X-ray / CT images, the browser viewer, and the image-server admin.

  GET    /radiology/images?patient_id= | mrn=          the patient's studies (newest first)
  POST   /radiology/images/link                        tie a study to a radiology order
  POST   /radiology/images/viewer-session              sets the viewer cookie (the viewer opens in its own tab)
  GET    /radiology/viewer/{path}                      the viewer and its images, passed through from Orthanc
  GET    /radiology/image-server                       status: online, AE title / port / IP to set on consoles
  GET    /radiology/image-server/recent                the latest studies received, with their patient
  GET    /radiology/image-server/unmatched             recent studies whose Patient ID is no patient's MRN
  POST   /radiology/image-server/unmatched/{id}        correct a study's Patient ID
  GET|PUT|DELETE /radiology/image-server/sources       machines / old servers to fetch images from
  POST   /radiology/image-server/sources/{name}/test   DICOM echo
  POST   /radiology/image-server/sources/{name}/search what it holds for a date range
  POST   /radiology/image-server/sources/{name}/fetch  copy it into the app's image server (background)
  GET    /radiology/image-server/jobs                  those background fetches

Who sees images: the people who open Scancare (Radiology) or the patient record's clinical side. The admin side is
admin and management. The viewer runs in its own tab, which cannot send the app's sign-in token, so the app first
asks for a short-lived viewer cookie (same checks), and only read requests (GET) go through to Orthanc.
"""
from __future__ import annotations

import datetime as dt
import logging
import re
from typing import Optional

import jwt
from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import HTMLResponse, Response, StreamingResponse
from pydantic import BaseModel, Field
from starlette.concurrency import run_in_threadpool

from src.constants import JWT_SECRET
from src.db import audit_event
from src.middleware import require_role
from src.routers.patient_registration import PatientCreate, register
from src.services import pacs, pacs_register

log = logging.getLogger(__name__)
router = APIRouter(prefix="/radiology", tags=["Radiology images (PACS)"])

VIEW_ROLES = ("admin", "management", "ops", "doctor", "nurse", "radiology", "physiotherapist")
ADMIN_ROLES = ("admin", "management")
COOKIE = "royan_pacs"
COOKIE_PATH = "/radiology/viewer"
VIEWER_HOURS = 8
# Orthanc paths the viewer never needs: configuration, jobs, queries, tools, exports.
_BLOCKED = ("modalities", "jobs", "queries", "tools", "peers", "exports", "changes", "plugins/", "app/", "ui/",
            "orthanc-explorer", "statistics")


def _err(exc: pacs.PacsError):
    raise HTTPException(status_code=exc.status, detail=exc.detail)


async def _run(fn, *a, **kw):
    try:
        return await run_in_threadpool(fn, *a, **kw)
    except pacs.PacsError as exc:
        _err(exc)


# ── A patient's images ────────────────────────────────────────────────────────

@router.get("/images")
async def patient_images(patient_id: Optional[int] = Query(None), mrn: Optional[str] = Query(None, max_length=60),
                         order_id: Optional[int] = Query(None), user=Depends(require_role(*VIEW_ROLES))):
    from src.fin.db import q1, tx
    order = None
    with tx() as conn:
        if order_id:
            order = q1(conn, """SELECT o.id, o.patient_id, o.pacs_study_uid, o.order_date, o.created_at, o.modality, o.test_name
                                FROM royan_radiology_orders o WHERE o.id = %s""", (order_id,))
            if not order:
                raise HTTPException(status_code=404, detail="Order not found")
            patient_id = order["patient_id"]
        if patient_id:
            p = q1(conn, "SELECT id, mrn FROM royan_patients WHERE id = %s", (patient_id,))
            if not p:
                raise HTTPException(status_code=404, detail="Patient not found")
            mrn = p["mrn"]
    if not (mrn or "").strip():
        raise HTTPException(status_code=422, detail="Give patient_id, mrn or order_id")
    studies = await _run(pacs.studies_for_mrn, mrn)
    if order:
        day = str(order.get("order_date") or order.get("created_at") or "")[:10].replace("-", "")
        for s in studies:
            s["this_order"] = bool((order["pacs_study_uid"] and s["study_uid"] == order["pacs_study_uid"])
                                   or (s["accession"] and s["accession"].strip() == str(order["id"])))
            s["same_day"] = bool(day and s["date"] == day)
    return {"mrn": mrn, "studies": studies}


class LinkBody(BaseModel):
    order_id: int
    study_uid: Optional[str] = Field(None, max_length=128)     # None = unlink


@router.post("/images/link")
def link_study(body: LinkBody, user=Depends(require_role("admin", "management", "radiology", "doctor"))):
    from src.fin.db import ex, q1, tx
    with tx() as conn:
        if not q1(conn, "SELECT 1 FROM royan_radiology_orders WHERE id = %s", (body.order_id,)):
            raise HTTPException(status_code=404, detail="Order not found")
        uid = (body.study_uid or "").strip() or None
        if uid:   # the images are in: the order is awaiting its report (11 Dec 2026)
            ex(conn, """UPDATE royan_radiology_orders SET pacs_study_uid = %s, updated_at = now(),
                               images_received_at = coalesce(images_received_at, now()), started_at = coalesce(started_at, now()),
                               status = CASE WHEN status IN ('ordered', 'scheduled') THEN 'in_progress' ELSE status END
                         WHERE id = %s""", (uid, body.order_id))
        else:
            ex(conn, """UPDATE royan_radiology_orders SET pacs_study_uid = NULL, images_received_at = NULL, updated_at = now()
                         WHERE id = %s""", (body.order_id,))
    audit_event("radiology_images_linked", {"order_id": body.order_id, "study_uid": body.study_uid},
                actor_id=user.get("sub"), subject_type="radiology_order", subject_id=str(body.order_id))
    return {"ok": True}


class StudyOrderBody(BaseModel):
    study_uid: str = Field(..., max_length=128)
    patient_id: int
    modalities: list[str] = []
    description: Optional[str] = Field(None, max_length=200)
    study_date: Optional[str] = Field(None, max_length=20)


DICOM_MODALITY = {"CR": "xray", "DX": "xray", "DR": "xray", "RF": "fluoroscopy", "US": "ultrasound", "CT": "ct",
                  "MR": "mri", "MG": "mammography", "ECG": "ecg", "ES": "endoscopy"}


@router.post("/images/order-from-study")
def order_from_study(body: StudyOrderBody, user=Depends(require_role("admin", "management", "radiology", "doctor"))):
    """Write a report on images that came in without a scan order (Scancare, 11 Dec 2026): the radiographer scanned
    a client who was never booked on Synbot. This books the order from the study - its type from the DICOM
    modality, its name from the study description - linked to the images and awaiting its report. With no bill it
    shows under "Not yet billed" so the cashier still charges it."""
    from src.fin.db import q1, tx
    mod = next((DICOM_MODALITY[m.upper()] for m in body.modalities if m.upper() in DICOM_MODALITY), "other")
    with tx() as conn:
        if not q1(conn, "SELECT 1 AS x FROM royan_patients WHERE id = %s", (body.patient_id,)):
            raise HTTPException(status_code=404, detail="Patient not found")
        have = q1(conn, "SELECT id FROM royan_radiology_orders WHERE pacs_study_uid = %s", (body.study_uid,))
        if have:
            return {"ok": True, "order_id": have["id"], "existing": True}
        desc = (body.description or "").strip()
        name = (desc if desc.lower() not in ("", "study", "unknown", "default") else "") or {"xray": "X-RAY", "ultrasound": "ULTRASOUND", "ct": "CT SCAN",
                                                     "mri": "MRI", "mammography": "MAMMOGRAPHY"}.get(mod, "IMAGING STUDY")
        o = q1(conn, """INSERT INTO royan_radiology_orders (patient_id, modality, test_name, status, urgency, ordered_by,
                               ordered_at, started_at, pacs_study_uid, images_received_at, referral_source, notes)
                        VALUES (%s, %s, %s, 'in_progress', 'routine', %s, now(), now(), %s, now(), 'self',
                                'Booked from images received without an order')
                        RETURNING id""", (body.patient_id, mod, name.upper(), user.get("sub"), body.study_uid))
    audit_event("radiology_order_from_images", {"order_id": o["id"], "study_uid": body.study_uid, "modality": mod},
                actor_id=user.get("sub"), subject_type="radiology_order", subject_id=str(o["id"]))
    return {"ok": True, "order_id": o["id"], "existing": False}


# ── The viewer ────────────────────────────────────────────────────────────────

@router.post("/images/viewer-session")
def viewer_session(request: Request, response: Response, user=Depends(require_role(*VIEW_ROLES))):
    exp = dt.datetime.now(dt.timezone.utc) + dt.timedelta(hours=VIEWER_HOURS)
    token = jwt.encode({"sub": user.get("sub"), "typ": "pacs-viewer", "exp": exp}, JWT_SECRET, algorithm="HS256")
    secure = (request.headers.get("x-forwarded-proto") or request.url.scheme) == "https"
    response.set_cookie(COOKIE, token, max_age=VIEWER_HOURS * 3600, path=COOKIE_PATH, httponly=True,
                        secure=secure, samesite="lax")
    return {"ok": True, "viewer_path": f"{COOKIE_PATH}/stone-webviewer/index.html", "expires_in": VIEWER_HOURS * 3600}


def _viewer_user(request: Request) -> Optional[dict]:
    tok = request.cookies.get(COOKIE)
    if not tok:
        return None
    try:
        payload = jwt.decode(tok, JWT_SECRET, algorithms=["HS256"])
    except jwt.PyJWTError:
        return None
    return payload if payload.get("typ") == "pacs-viewer" else None


_NOT_SIGNED_IN = """<!doctype html><meta charset="utf-8"><title>Images</title>
<body style="font-family:system-ui;padding:3rem;max-width:36rem;margin:auto;color:#334">
<h2>Open the images from the app</h2><p>This viewer opens from a patient's record or a Scancare order in the Royan app
(the <b>View images</b> button). Your viewing session may have ended: go back to the app and open the images again.</p>"""


_INSTANCE = re.compile(r"dicom-web/studies/[0-9.]+/series/[0-9.]+/instances/([0-9.]+)")
_PLAIN = ("1.2.840.10008.1.2", "1.2.840.10008.1.2.1", "1.2.840.10008.1.2.2")  # stored with no compression
_JPEG_LS = 'multipart/related; type="application/dicom"; transfer-syntax=1.2.840.10008.1.2.4.80'


async def _is_plain(client, uid: str) -> bool:
    """Is this image stored uncompressed? (One already compressed is sent as it is: recoding could make it bigger.)"""
    import httpx
    try:
        found = (await client.post(f"{pacs.ORTHANC_URL}/tools/lookup", content=uid)).json()
        ids = [x["ID"] for x in found if x.get("Type") == "Instance"]
        if len(ids) != 1:
            return False
        r = await client.get(f"{pacs.ORTHANC_URL}/instances/{ids[0]}/metadata/TransferSyntax")
        return r.status_code == 200 and r.text.strip() in _PLAIN
    except (httpx.HTTPError, ValueError, KeyError, TypeError):
        return False


@router.get("/viewer/{path:path}")
async def viewer_proxy(path: str, request: Request):
    who = _viewer_user(request)
    if not who:
        if path.endswith(".html") or path in ("", "stone-webviewer/"):
            return HTMLResponse(_NOT_SIGNED_IN, status_code=401)
        raise HTTPException(status_code=401, detail="Open the images from the app")
    clean = path.lstrip("/")
    if ".." in clean or clean.startswith(_BLOCKED):
        raise HTTPException(status_code=403, detail="Not available in the viewer")
    import httpx
    from src.services.viewer_look import DRESSED
    url = f"{pacs.ORTHANC_URL}/{clean}"
    if clean in DRESSED:      # larger buttons, marks that can be seen
        dress, kind = DRESSED[clean]
        try:
            async with httpx.AsyncClient(timeout=httpx.Timeout(30.0, connect=5.0), auth=pacs._AUTH) as own:
                r = await own.get(url, params=request.query_params)
        except httpx.HTTPError:
            raise HTTPException(status_code=503, detail="The image server is not reachable")
        return Response(dress(r.content) if r.status_code == 200 else r.content, status_code=r.status_code, media_type=kind,
                        headers={"Cache-Control": "private, max-age=600"})
    fwd = {k: v for k, v in request.headers.items() if k.lower() in ("accept", "range", "if-none-match", "if-modified-since")}
    client = httpx.AsyncClient(timeout=httpx.Timeout(120.0, connect=5.0), auth=pacs._AUTH)
    try:
        # An X-ray is 8 to 20 MB as stored. Sent as JPEG-LS (lossless: every pixel the same) it is about a third of
        # that, so it opens sooner away from the hospital. The stored image is not changed.
        image = _INSTANCE.fullmatch(clean)
        upstream = None
        if image and "transfer-syntax=*" in fwd.get("accept", "") and await _is_plain(client, image.group(1)):
            req = client.build_request("GET", url, params=request.query_params, headers={**fwd, "accept": _JPEG_LS})
            upstream = await client.send(req, stream=True)
            if upstream.status_code != 200:  # cannot be compressed: send it as it is stored
                await upstream.aclose()
                upstream = None
        if upstream is None:
            req = client.build_request("GET", url, params=request.query_params, headers=fwd)
            upstream = await client.send(req, stream=True)
    except httpx.HTTPError:
        await client.aclose()
        raise HTTPException(status_code=503, detail="The image server is not reachable")
    keep = {k: v for k, v in upstream.headers.items()
            if k.lower() in ("content-type", "content-length", "etag", "last-modified", "cache-control", "content-range", "accept-ranges")}
    # the viewer program itself (over 6 MB) is the same for every patient: fetched once a day, not every ten minutes
    program = clean.startswith("stone-webviewer/") and clean.endswith((".js", ".wasm", ".css", ".png", ".woff", ".woff2", ".ttf"))
    keep.setdefault("Cache-Control", "private, max-age=86400" if program and upstream.status_code == 200 else "private, max-age=600")

    async def body():
        try:
            async for chunk in upstream.aiter_raw():
                yield chunk
        finally:
            await upstream.aclose()
            await client.aclose()
    return StreamingResponse(body(), status_code=upstream.status_code, headers=keep)


@router.post("/viewer/tools/lookup")
async def viewer_lookup(request: Request):
    """The viewer's "Download the study" first asks the image server for the study's own number. Only this one question
    is let through, for one study UID, and only studies are answered; every other tool stays blocked."""
    if not _viewer_user(request):
        raise HTTPException(status_code=401, detail="Open the images from the app")
    uid = (await request.body())[:200].decode("ascii", "ignore").strip()
    if not re.fullmatch(r"[0-9.]{1,64}", uid):
        raise HTTPException(status_code=400, detail="Not a study number")
    import httpx
    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(30.0, connect=5.0), auth=pacs._AUTH) as client:
            r = await client.post(f"{pacs.ORTHANC_URL}/tools/lookup", content=uid)
            r.raise_for_status()
            found = r.json()
    except httpx.HTTPError:
        raise HTTPException(status_code=503, detail="The image server is not reachable")
    return [x for x in found if x.get("Type") == "Study"]


# ── Image server admin ────────────────────────────────────────────────────────

@router.get("/image-server")
async def image_server_status(user=Depends(require_role(*VIEW_ROLES))):
    return await run_in_threadpool(pacs.status)


@router.get("/image-server/recent")
async def image_server_recent(limit: int = Query(100, ge=1, le=500), user=Depends(require_role(*ADMIN_ROLES, "radiology"))):
    """The latest studies received, matched to a patient or not, so they can be opened from the Image server page."""
    return {"studies": await _run(pacs.recent, limit)}


class HideBody(BaseModel):
    reason: str = Field(..., min_length=3, max_length=300)


def _hide(study_id: str, reason: str, user: dict) -> dict:
    """Take a study off Recent studies (client, 29 Dec 2026). The images stay on the image server, untouched."""
    from src.fin.db import q1, tx
    try:
        s = pacs._study(pacs._call("GET", f"/studies/{study_id}"))
    except Exception:
        s = {"study_uid": None, "patient_id": None, "patient_name": None, "description": None, "date": None}
    with tx() as conn:
        who = q1(conn, """SELECT COALESCE(NULLIF(TRIM(s.full_name), ''), u.email) AS name FROM royan_users u
                          LEFT JOIN royan_staff s ON s.user_id = u.id WHERE u.id::text = %s""", (str(user.get("sub") or ""),))
        q1(conn, """INSERT INTO royan_hidden_studies (study_id, study_uid, patient_id, patient_name, description, study_date, reason, hidden_by, hidden_by_name)
                    VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s)
                    ON CONFLICT (study_id) DO UPDATE SET reason = EXCLUDED.reason, hidden_by = EXCLUDED.hidden_by,
                        hidden_by_name = EXCLUDED.hidden_by_name, hidden_at = now() RETURNING study_id""",
           (study_id, s.get("study_uid"), s.get("patient_id"), s.get("patient_name"), s.get("description"), s.get("date"), reason.strip(),
            user.get("sub") if re.fullmatch(r"[0-9a-fA-F-]{36}", str(user.get("sub") or "")) else None, (who or {}).get("name")))
    return {"ok": True, "study_id": study_id}


@router.post("/image-server/studies/{study_id}/hide")
async def image_server_hide(study_id: str, body: HideBody, user=Depends(require_role(*ADMIN_ROLES))):
    out = await _run(_hide, study_id, body.reason, user)
    audit_event("radiology_study_hidden", {"study": study_id, "reason": body.reason}, actor_id=user.get("sub"),
                subject_type="pacs_study", subject_id=study_id)
    return out


@router.delete("/image-server/studies/{study_id}/hide")
async def image_server_unhide(study_id: str, user=Depends(require_role(*ADMIN_ROLES))):
    from src.fin.db import ex, tx
    with tx() as conn:
        ex(conn, "DELETE FROM royan_hidden_studies WHERE study_id = %s", (study_id,))
    audit_event("radiology_study_shown_again", {"study": study_id}, actor_id=user.get("sub"), subject_type="pacs_study", subject_id=study_id)
    return {"ok": True}


@router.get("/image-server/hidden")
async def image_server_hidden(user=Depends(require_role(*ADMIN_ROLES))):
    from src.fin.db import q, tx
    with tx() as conn:
        return {"studies": q(conn, "SELECT * FROM royan_hidden_studies ORDER BY hidden_at DESC LIMIT 500")}


@router.get("/image-server/unmatched")
async def image_server_unmatched(user=Depends(require_role(*ADMIN_ROLES, "radiology"))):
    return {"studies": await _run(pacs.unmatched)}


class FixIdBody(BaseModel):
    mrn: str = Field(..., max_length=60)


@router.post("/image-server/unmatched/{study_id}")
async def image_server_fix_id(study_id: str, body: FixIdBody, user=Depends(require_role(*ADMIN_ROLES, "radiology"))):
    out = await _run(pacs.set_patient_id, study_id, body.mrn)
    audit_event("radiology_images_patient_id_fixed", {"study": study_id, "mrn": out["mrn"]}, actor_id=user.get("sub"),
                subject_type="pacs_study", subject_id=study_id)
    return out


@router.get("/image-server/unmatched/{study_id}/who")
async def image_server_who(study_id: str, user=Depends(require_role(*ADMIN_ROLES, "radiology"))):
    """Fix ID (12 Dec 2026): what the console sent, the patients on file it could be, and the number they would get."""
    return await _run(pacs_register.who_is_this, study_id)


class RegisterFromImages(PatientCreate):
    keep_number: bool = True        # register them with the hospital number on the images, when it can be used


def _register_from_images(study_id: str, body: RegisterFromImages, force: bool, user: dict) -> dict:
    from src.fin.db import tx
    s = pacs_register.study(study_id)
    with tx() as conn:
        already = pacs_register.holder(conn, (s["patient_id"] or "").strip())
        number = pacs_register.usable_number(conn, s["patient_id"])[0] if body.keep_number else None
    if already:
        raise HTTPException(status_code=409, detail=f"These images already belong to {already['name']} ({already['mrn']}).")
    out = register(PatientCreate(**body.model_dump(exclude={"keep_number"}, exclude_none=True)), force, user, mrn=number)
    if out.get("duplicate"):
        return out
    try:
        pacs_register.link(study_id, out["mrn"], s["patient_id"])
        out["linked"] = True
    except pacs.PacsError as exc:      # registered all the same: the images can be moved to them afterwards
        out.update(linked=False, link_problem=exc.detail)
    audit_event("patient_registered_from_images", {"study": study_id, "mrn": out["mrn"], "image_patient_id": s["patient_id"],
                                                   "linked": out["linked"]},
                actor_id=user.get("sub"), subject_type="pacs_study", subject_id=study_id)
    return out


@router.post("/image-server/unmatched/{study_id}/register", status_code=201)
async def image_server_register(study_id: str, body: RegisterFromImages, force: bool = Query(False),
                                user=Depends(require_role(*ADMIN_ROLES, "radiology"))):
    """Register the patient in these images and link the images to them."""
    return await _run(_register_from_images, study_id, body, force, user)


class SourceBody(BaseModel):
    name: str = Field(..., max_length=32)
    ae_title: str = Field(..., max_length=16)
    host: str = Field(..., max_length=100)
    port: int = 104


@router.get("/image-server/sources")
async def image_server_sources(user=Depends(require_role(*ADMIN_ROLES))):
    return {"sources": await _run(pacs.sources), "our_ae_title": pacs.ae_title()}


@router.put("/image-server/sources")
async def image_server_save_source(body: SourceBody, user=Depends(require_role(*ADMIN_ROLES))):
    out = await _run(pacs.save_source, body.name, body.ae_title, body.host, body.port)
    audit_event("pacs_source_saved", body.model_dump(), actor_id=user.get("sub"), subject_type="pacs_source", subject_id=body.name)
    return out


@router.delete("/image-server/sources/{name}")
async def image_server_delete_source(name: str, user=Depends(require_role(*ADMIN_ROLES))):
    await _run(pacs.delete_source, name)
    audit_event("pacs_source_deleted", {"name": name}, actor_id=user.get("sub"), subject_type="pacs_source", subject_id=name)
    return {"ok": True}


@router.post("/image-server/sources/{name}/test")
async def image_server_test_source(name: str, user=Depends(require_role(*ADMIN_ROLES))):
    return await _run(pacs.test_source, name)


class FetchBody(BaseModel):
    date_from: Optional[str] = Field(None, max_length=10)     # YYYY-MM-DD
    date_to: Optional[str] = Field(None, max_length=10)
    patient_id: Optional[str] = Field(None, max_length=60)
    method: str = "C-MOVE"


@router.post("/image-server/sources/{name}/search")
async def image_server_search_source(name: str, body: FetchBody, user=Depends(require_role(*ADMIN_ROLES))):
    return await _run(pacs.search_source, name, body.date_from, body.date_to, body.patient_id)


@router.post("/image-server/sources/{name}/fetch")
async def image_server_fetch_source(name: str, body: FetchBody, user=Depends(require_role(*ADMIN_ROLES))):
    out = await _run(pacs.fetch_from_source, name, body.date_from, body.date_to, body.patient_id, body.method)
    audit_event("pacs_history_fetch", {"source": name, **body.model_dump(), "count": out.get("count")},
                actor_id=user.get("sub"), subject_type="pacs_source", subject_id=name)
    return out


@router.get("/image-server/jobs")
async def image_server_jobs(user=Depends(require_role(*ADMIN_ROLES))):
    return {"jobs": await _run(pacs.jobs)}
