"""ScanCare images (PACS) - the app's side of the Orthanc image server (deploy/docker-compose.yml, service orthanc).

How images arrive (site visit, 7 Dec 2026): the X-ray PC runs Fujifilm Console Advance and sends each study by DICOM to
a destination given by IP + port + AE title. The CT does the same. That destination is now this server's Orthanc
(AE title PACS_AE_TITLE, port PACS_DICOM_PORT). Every study carries the Patient ID the radiographer entered: the
app's MRN (e.g. RH26-67189). That is how images are matched to patients.

Old images (the client wants history, not only new studies), three ways:
  1. From the console itself: select studies in its "All" list and send them to ROYAN_PACS.
  2. From the old PACS server: register it here as a source (its IP, port, AE title), test it, then fetch a date range
     (C-MOVE, or C-GET if it cannot send back to us).
  3. From files (a CD/USB export or a copy of the old server's disk): scripts/pacs_import_folder.py.

Orthanc's web API is only reachable inside the Docker network and needs ORTHANC_PASSWORD. People never talk to it
directly: the app lists images through these functions, and the viewer goes through the backend (routers/pacs.py),
which checks the person's role first.
"""
from __future__ import annotations

import logging
import os
import re
from typing import Any, Dict, List, Optional

import requests

log = logging.getLogger(__name__)

ORTHANC_URL = os.getenv("PACS_ORTHANC_URL", "http://orthanc:8042").rstrip("/")
_AUTH = ("royan", os.getenv("ORTHANC_PASSWORD") or "royan-pacs-change-me")
TIMEOUT = 15
_NAME_RE = re.compile(r"^[A-Za-z0-9_\-]{1,32}$")
_AET_RE = re.compile(r"^[ -~]{1,16}$")          # DICOM AE title: up to 16 printable characters


class PacsError(Exception):
    def __init__(self, status: int, detail: str):
        super().__init__(detail)
        self.status, self.detail = status, detail


def ae_title() -> str:
    return os.getenv("PACS_AE_TITLE", "ROYAN_PACS")


def _call(method: str, path: str, *, json: Any = None, timeout: int = TIMEOUT) -> Any:
    try:
        r = requests.request(method, f"{ORTHANC_URL}{path}", json=json, auth=_AUTH, timeout=timeout)
    except requests.RequestException as exc:
        raise PacsError(503, f"The image server is not reachable ({exc.__class__.__name__}). Is the orthanc service running?")
    if r.status_code == 401:
        raise PacsError(503, "The image server refused the app's password (ORTHANC_PASSWORD differs between backend and orthanc)")
    if r.status_code >= 400:
        try:
            body = r.json()
            msg = body.get("Details") or body.get("Message") or r.text
        except ValueError:
            msg = r.text
        raise PacsError(502 if r.status_code >= 500 else r.status_code, f"Image server: {str(msg)[:300]}")
    if not r.content:
        return None
    try:
        return r.json()
    except ValueError:
        return r.text


# ── Status ────────────────────────────────────────────────────────────────────

def status() -> Dict[str, Any]:
    """For Radiology > Image server: is it up, and what consoles must be set to."""
    out: Dict[str, Any] = {"ae_title": ae_title(), "dicom_port": int(os.getenv("PACS_DICOM_PORT", "4242")),
                           "server_ip": os.getenv("PACS_SERVER_IP") or None, "online": False}
    try:
        sysinfo = _call("GET", "/system")
        stats = _call("GET", "/statistics")
    except PacsError as exc:
        out["problem"] = exc.detail
        return out
    out.update({"online": True, "version": sysinfo.get("Version"),
                "studies": stats.get("CountStudies"), "patients": stats.get("CountPatients"),
                "images": stats.get("CountInstances"), "disk_mb": stats.get("TotalDiskSizeMB")})
    try:
        last = _call("POST", "/tools/find", json={"Level": "Study", "Query": {}, "Expand": True, "Limit": 1,
                                                   "OrderBy": [{"Type": "Metadata", "Key": "LastUpdate", "Direction": "DESC"}]})
        out["last_received"] = last[0].get("LastUpdate") if last else None
    except PacsError:
        out["last_received"] = None
    return out


# ── A patient's images ────────────────────────────────────────────────────────

def _study(s: Dict[str, Any]) -> Dict[str, Any]:
    t, p = s.get("MainDicomTags") or {}, s.get("PatientMainDicomTags") or {}
    req = s.get("RequestedTags") or {}
    return {"id": s.get("ID"), "study_uid": t.get("StudyInstanceUID"), "date": t.get("StudyDate"), "time": t.get("StudyTime"),
            "description": t.get("StudyDescription") or "", "accession": t.get("AccessionNumber") or "",
            "referrer": t.get("ReferringPhysicianName") or "", "institution": t.get("InstitutionName") or "",
            "modalities": [m for m in (req.get("ModalitiesInStudy") or "").split("\\") if m],
            "images": int(req.get("NumberOfStudyRelatedInstances") or 0) or None,
            "series_count": len(s.get("Series") or []),
            "patient_id": p.get("PatientID"), "patient_name": (p.get("PatientName") or "").replace("^", " ").strip(),
            "patient_birth_date": p.get("PatientBirthDate"), "patient_sex": p.get("PatientSex"),
            "received": s.get("LastUpdate")}


def studies_for_mrn(mrn: str) -> List[Dict[str, Any]]:
    mrn = (mrn or "").strip()
    if not mrn:
        return []
    found = _call("POST", "/tools/find", json={
        "Level": "Study", "Query": {"PatientID": mrn}, "CaseSensitive": False, "Expand": True,
        "RequestedTags": ["ModalitiesInStudy", "NumberOfStudyRelatedInstances"]})
    out = [_study(s) for s in found or []]
    out.sort(key=lambda s: (s["date"] or "", s["time"] or ""), reverse=True)
    return out


def first_instance(study_id: str) -> Optional[str]:
    """An image to show as the study's thumbnail."""
    st = _call("GET", f"/studies/{study_id}")
    for series_id in st.get("Series") or []:
        se = _call("GET", f"/series/{series_id}")
        if se.get("Instances"):
            return se["Instances"][0]
    return None


def recent(limit: int = 300) -> List[Dict[str, Any]]:
    """The latest studies received, newest first, each with the app's patient it belongs to (by MRN) or none."""
    from src.fin.db import q, tx
    found = _call("POST", "/tools/find", json={"Level": "Study", "Query": {}, "Expand": True, "Limit": limit,
                                               "RequestedTags": ["ModalitiesInStudy", "NumberOfStudyRelatedInstances"],
                                               "OrderBy": [{"Type": "Metadata", "Key": "LastUpdate", "Direction": "DESC"}]})
    studies = [_study(s) for s in found or []]
    ids = sorted({(s["patient_id"] or "").strip().upper() for s in studies if s["patient_id"]})
    with tx() as conn:
        # hidden from the list by admin (client, 29 Dec 2026): the images stay on the server
        hidden = {r["study_id"] for r in q(conn, "SELECT study_id FROM royan_hidden_studies")}
        studies = [s for s in studies if s["id"] not in hidden]
        known = {r["m"]: r for r in q(conn, """SELECT upper(trim(mrn)) AS m, id, mrn, trim(concat_ws(' ', first_name, last_name)) AS name
                                               FROM royan_patients WHERE upper(trim(mrn)) = ANY(%s)""", (ids,))} if ids else {}
    for s in studies:
        p = known.get((s["patient_id"] or "").strip().upper())
        s["app_patient"] = {"id": p["id"], "mrn": p["mrn"], "name": p["name"]} if p else None
    _attach_orders(studies)
    studies.sort(key=lambda s: s.get("received") or "", reverse=True)
    return studies


def _attach_orders(studies: List[Dict[str, Any]]) -> None:
    """Scancare's Recent studies (user, 10 Dec 2026): each upload with the scan order it belongs to, so the report can
    be written or read from the same row. The order linked to the study, else the one whose number is the study's
    accession number, else the patient's order nearest the study date (3 days before to 1 day after)."""
    import datetime as _dt
    from src.fin.db import q, tx
    uids = [s["study_uid"] for s in studies if s.get("study_uid")]
    pids = sorted({s["app_patient"]["id"] for s in studies if s.get("app_patient")})
    cols = """id, patient_id, status, test_name, modality, pacs_study_uid, ordered_at, reported_at, verified_at,
              (COALESCE(report, '') <> '' OR COALESCE(findings, '') <> '') AS has_report"""
    with tx() as conn:
        linked = {r["pacs_study_uid"]: r for r in q(conn, f"SELECT {cols} FROM royan_radiology_orders WHERE pacs_study_uid = ANY(%s)", (uids,))} if uids else {}
        mine: Dict[Any, List[Dict[str, Any]]] = {}
        if pids:
            for r in q(conn, f"""SELECT {cols} FROM royan_radiology_orders WHERE patient_id = ANY(%s) AND external_source IS NULL
                                 AND status <> 'cancelled' AND ordered_at > now() - interval '400 days' ORDER BY ordered_at DESC""", (pids,)):
                mine.setdefault(r["patient_id"], []).append(r)
    taken = {r["id"] for r in linked.values()}

    def _day(v: Optional[str]):
        try:
            return _dt.date(int(v[:4]), int(v[4:6]), int(v[6:8])) if v and len(v) >= 8 else None
        except ValueError:
            return None

    for s in studies:
        o = linked.get(s.get("study_uid"))
        cands = mine.get(s["app_patient"]["id"], []) if s.get("app_patient") else []
        if not o and str(s.get("accession") or "").isdigit():
            o = next((r for r in cands if str(r["id"]) == s["accession"]), None)
        if not o and cands:
            d = _day(s.get("date")) or _day(s.get("received"))
            near = [r for r in cands if r["id"] not in taken and d and r["ordered_at"]
                    and -1 <= (d - r["ordered_at"].date()).days <= 3]
            o = min(near, key=lambda r: abs((d - r["ordered_at"].date()).days)) if near else None
        if o:
            taken.add(o["id"])
        s["order"] = ({"id": o["id"], "status": o["status"], "test_name": o["test_name"], "modality": o["modality"],
                       "has_report": o["has_report"], "verified": bool(o["verified_at"]), "linked": bool(o["pacs_study_uid"])}
                      if o else None)


def unmatched(limit: int = 300) -> List[Dict[str, Any]]:
    """Recent studies whose Patient ID is no patient's MRN (mistyped, or an old ID): shown so they can be fixed."""
    return [s for s in recent(limit) if not s["app_patient"]]


def set_patient_id(study_id: str, new_mrn: str) -> Dict[str, Any]:
    """Correct a mistyped Patient ID on a study (Orthanc makes a corrected copy and removes the old one)."""
    new_mrn = (new_mrn or "").strip()
    from src.fin.db import q1, tx
    with tx() as conn:
        p = q1(conn, "SELECT mrn, first_name, last_name, date_of_birth FROM royan_patients WHERE upper(trim(mrn)) = upper(%s)", (new_mrn,))
    if not p:
        raise PacsError(404, f"No patient has the MRN {new_mrn}")
    # If the patient already has images, the corrected study must carry exactly the same patient details as those
    # (Orthanc keeps one patient per ID); otherwise use the app's record.
    existing = _call("POST", "/tools/find", json={"Level": "Patient", "Query": {"PatientID": p["mrn"]}, "Expand": True})
    if existing:
        tags = existing[0].get("MainDicomTags") or {}
        replace = {k: v for k, v in tags.items() if k in ("PatientID", "PatientName", "PatientBirthDate", "PatientSex")}
        replace["PatientID"] = tags.get("PatientID") or p["mrn"]
    else:
        replace = {"PatientID": p["mrn"], "PatientName": f"{(p['last_name'] or '').upper()}^{(p['first_name'] or '').upper()}"}
        if p.get("date_of_birth"):
            replace["PatientBirthDate"] = str(p["date_of_birth"]).replace("-", "")[:8]
    body = {"Replace": replace, "Force": True, "KeepSource": False, "Asynchronous": False}
    out = _call("POST", f"/studies/{study_id}/modify", json=body, timeout=120)
    return {"ok": True, "study_id": (out or {}).get("ID"), "mrn": p["mrn"]}


# ── Sources: machines and old servers we can fetch images from ────────────────

def sources() -> List[Dict[str, Any]]:
    mods = _call("GET", "/modalities?expand") or {}
    return [{"name": k, "ae_title": v.get("AET"), "host": v.get("Host"), "port": v.get("Port"),
             "manufacturer": v.get("Manufacturer")} for k, v in sorted(mods.items())]


def save_source(name: str, ae: str, host: str, port: int) -> Dict[str, Any]:
    name, ae, host = (name or "").strip(), (ae or "").strip(), (host or "").strip()
    if not _NAME_RE.match(name):
        raise PacsError(422, "Name: letters, numbers, - and _ only (e.g. OLD_PACS, XRAY_CONSOLE)")
    if not _AET_RE.match(ae):
        raise PacsError(422, "AE title: up to 16 characters, as shown on the machine")
    if not re.match(r"^[A-Za-z0-9.\-]{1,100}$", host):
        raise PacsError(422, "Address: the machine's IP, e.g. 172.16.1.20")
    if not (1 <= int(port) <= 65535):
        raise PacsError(422, "Port: a number such as 104 or 4242")
    _call("PUT", f"/modalities/{name}", json={"AET": ae, "Host": host, "Port": int(port), "Manufacturer": "Generic",
                                               "AllowEcho": True, "AllowFind": True, "AllowMove": True, "AllowGet": True,
                                               "AllowStore": True})
    return {"ok": True, "name": name}


def delete_source(name: str) -> None:
    if not _NAME_RE.match(name or ""):
        raise PacsError(422, "Unknown source")
    _call("DELETE", f"/modalities/{name}")


def test_source(name: str) -> Dict[str, Any]:
    """DICOM 'echo': can we reach it, and does it accept us?"""
    try:
        _call("POST", f"/modalities/{name}/echo", json={"Timeout": 10}, timeout=20)
        return {"ok": True, "message": "Connected: the machine answered."}
    except PacsError as exc:
        return {"ok": False, "message": "No answer. Check the IP, port and AE title, that the machine knows our AE title "
                                        f"({ae_title()}), and that the network allows it. ({exc.detail})"}


def _study_query(date_from: Optional[str], date_to: Optional[str], patient_id: Optional[str]) -> Dict[str, Any]:
    d = lambda x: (x or "").replace("-", "")[:8]
    rng = f"{d(date_from)}-{d(date_to)}" if (date_from or date_to) else ""
    return {"Level": "Study", "Query": {"StudyDate": rng, "PatientID": (patient_id or "").strip(), "PatientName": "",
                                         "StudyDescription": "", "ModalitiesInStudy": "", "AccessionNumber": "",
                                         "StudyInstanceUID": ""}}


def search_source(name: str, date_from: Optional[str] = None, date_to: Optional[str] = None,
                  patient_id: Optional[str] = None) -> Dict[str, Any]:
    """What the source holds for a date range (or one patient): count and a sample, before fetching."""
    qid = _call("POST", f"/modalities/{name}/query", json=_study_query(date_from, date_to, patient_id), timeout=120)["ID"]
    answers = _call("GET", f"/queries/{qid}/answers?expand&simplify", timeout=60) or []
    sample = [{"patient_id": a.get("PatientID"), "patient_name": (a.get("PatientName") or "").replace("^", " "),
               "date": a.get("StudyDate"), "description": a.get("StudyDescription"), "modalities": a.get("ModalitiesInStudy")}
              for a in answers[:25]]
    return {"query_id": qid, "count": len(answers), "sample": sample}


def fetch_from_source(name: str, date_from: Optional[str] = None, date_to: Optional[str] = None,
                      patient_id: Optional[str] = None, method: str = "C-MOVE") -> Dict[str, Any]:
    """Copy the matching studies into the app's image server, in the background. C-MOVE asks the source to send them
    to our AE title (the source must know us); C-GET pulls them over the same connection."""
    if method not in ("C-MOVE", "C-GET"):
        raise PacsError(422, "Method must be C-MOVE or C-GET")
    q = search_source(name, date_from, date_to, patient_id)
    if not q["count"]:
        return {"ok": True, "count": 0, "job_id": None, "message": "Nothing found for that range."}
    job = _call("POST", f"/queries/{q['query_id']}/retrieve",
                json={"TargetAet": ae_title(), "Asynchronous": True, "RetrieveMethod": method}, timeout=60)
    return {"ok": True, "count": q["count"], "job_id": (job or {}).get("ID")}


def jobs(limit: int = 20) -> List[Dict[str, Any]]:
    """Background fetches of old images, newest first."""
    all_jobs = _call("GET", "/jobs?expand") or []
    keep = [j for j in all_jobs if "Move" in (j.get("Type") or "") or "Get" in (j.get("Type") or "")
            or "Retrieve" in (j.get("Type") or "")]
    keep.sort(key=lambda j: j.get("CreationTime") or "", reverse=True)
    return [{"id": j.get("ID"), "state": j.get("State"), "progress": j.get("Progress"), "type": j.get("Type"),
             "created": j.get("CreationTime"), "finished": j.get("CompletionTime"),
             "error": j.get("ErrorDescription") if j.get("State") == "Failure" else None,
             "details": (j.get("ErrorDetails") or "")[:300] or None} for j in keep[:limit]]


# ── Images in -> awaiting report (11 Dec 2026) ───────────────────────────────
# The radiographer sends the study from the console; it is matched to the patient's open scan order (the linked
# study, the order number as accession number, else the order nearest the study date - as Recent studies shows it),
# linked, and the order moves to in progress with images_received_at set: the worklist reads that as "Awaiting
# report". Run from the worklist fetch at most every 20 seconds; an unreachable image server backs off 5 minutes.
_next_sync = 0.0


def sync_arrivals(min_interval: int = 20) -> int:
    import time
    global _next_sync
    if time.time() < _next_sync:
        return 0
    _next_sync = time.time() + min_interval
    try:
        studies = recent(80)
    except Exception as exc:                       # image server down or not set up: the worklist still loads
        _next_sync = time.time() + 300
        log.info("Image arrivals not checked: %s", exc)
        return 0
    from src.fin.db import ex, tx
    n = 0
    with tx() as conn:
        for s in studies:
            o = s.get("order")
            if not o or o.get("linked") or o.get("status") not in ("ordered", "scheduled", "in_progress") or not s.get("study_uid"):
                continue
            ex(conn, """UPDATE royan_radiology_orders
                           SET pacs_study_uid = %s, images_received_at = coalesce(images_received_at, now()),
                               status = CASE WHEN status IN ('ordered', 'scheduled') THEN 'in_progress' ELSE status END,
                               started_at = coalesce(started_at, now()), updated_at = now()
                         WHERE id = %s AND pacs_study_uid IS NULL""", (s["study_uid"], o["id"]))
            n += 1
    if n:
        log.info("Images arrived for %d scan order(s): now awaiting report", n)
    return n
