"""/admin/settings: the hospital's own rules (Settings > Hospital rules). Admins only."""
from __future__ import annotations

from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from src.db import audit_event
from src.middleware import require_role
from src.services import hospital_settings as svc

router = APIRouter(prefix="/admin/settings", tags=["Admin - hospital settings"])
_admin = require_role("admin")


def _actor(user: Dict[str, Any]) -> str:
    return str(user.get("email") or user.get("name") or user.get("sub") or "admin")


@router.get("")
def list_settings(_u=Depends(_admin)):
    return svc.listing()


class SettingValue(BaseModel):
    value: str = Field(..., min_length=1, max_length=60)


# ── Hospital identity: the companies and the branding (services/companies.py). Declared before /{key}. ──

@router.get("/identity")
def identity():
    """Open to every screen, the sign-in page included: the assistant's name, the colour, each company's letterhead."""
    from src.services import companies
    return companies.public()


class BrandingBody(BaseModel):
    assistant_name: Optional[str] = Field(None, max_length=24)
    app_colour: Optional[str] = Field(None, max_length=7)
    login_photo: Optional[str] = Field(None, max_length=200)


@router.put("/branding")
def save_branding(body: BrandingBody, user=Depends(_admin)):
    from src.fin.db import tx
    from src.services import companies
    try:
        with tx() as conn:
            saved = companies.update_branding(conn, body.model_dump(exclude_none=True))
    except companies.CompanyError as e:
        raise HTTPException(status_code=422, detail=str(e))
    _log("branding_changed", saved, user, "branding")
    return companies.public()


class CompanyBody(BaseModel):
    name: Optional[str] = Field(None, max_length=160)
    letterhead_name: Optional[str] = Field(None, max_length=160)
    short_name: Optional[str] = Field(None, max_length=40)
    address: Optional[str] = Field(None, max_length=300)
    contacts: Optional[List[str]] = None
    logo: Optional[str] = None
    colour: Optional[str] = Field(None, max_length=7)
    # how it works (377_company_features)
    patient_card: Optional[bool] = None
    follows_hmo_cover: Optional[bool] = None
    cashier_edits: Optional[bool] = None
    hmo_receipt_signature: Optional[bool] = None


@router.put("/companies/{code}")
def save_company(code: str, body: CompanyBody, user=Depends(_admin)):
    from src.fin.db import tx
    from src.services import companies
    try:
        with tx() as conn:
            saved = companies.update_company(conn, code.upper(), body.model_dump(exclude_none=True), _actor(user))
    except companies.CompanyError as e:
        raise HTTPException(status_code=422, detail=str(e))
    _log("company_changed", {k: (v if k != "logo" else "(picture)") for k, v in saved.items()}, user, code.upper())
    return companies.public()


class WorkflowSteps(BaseModel):
    steps: List[Dict[str, Any]] = Field(..., max_length=30)
    name: Optional[str] = Field(None, max_length=60)
    about: Optional[str] = Field(None, max_length=300)


class NewWorkflow(BaseModel):
    name: str = Field(..., min_length=1, max_length=60)
    about: str = Field("", max_length=300)
    copy_from: Optional[str] = Field(None, max_length=60)
    steps: Optional[List[Dict[str, Any]]] = Field(None, max_length=30)


@router.get("/workflows")
def list_workflows(user=Depends(_admin)):
    """The Workflow page: each workflow as steps, the steps it can have, its rules, and what the steps make Roy do."""
    from src.services import workflows
    return workflows.listing()


@router.put("/workflows/{key}")
def save_workflow(key: str, body: WorkflowSteps, user=Depends(_admin)):
    from src.fin.db import tx
    from src.services import workflows
    if not workflows.exists(key):
        raise HTTPException(status_code=404, detail="There is no such workflow.")
    before = workflows.describe(key)
    try:
        with tx() as conn:
            workflows.save(conn, key, body.steps, _actor(user), body.name, body.about)
    except workflows.WorkflowError as e:
        raise HTTPException(status_code=422, detail=str(e))
    _log("process_changed", {"process": key, "before": before, "after": workflows.describe(key)}, user, key)
    return workflows.listing()


@router.post("/workflows/{key}/check")
def check_workflow(key: str, body: WorkflowSteps, user=Depends(_admin)):
    """The steps as they are being moved, before saving: the parts, what each needs and gives, and whether it makes sense."""
    from src.services import workflows
    if not workflows.exists(key):
        raise HTTPException(status_code=404, detail="There is no such workflow.")
    return workflows.check(key, body.steps)


@router.post("/workflows/{key}/reset")
def reset_workflow(key: str, user=Depends(_admin)):
    from src.fin.db import tx
    from src.services import workflows
    if key not in workflows.PROCESSES:
        raise HTTPException(status_code=404, detail="There is no such process.")
    with tx() as conn:
        try:
            workflows.reset(conn, key)
        except workflows.WorkflowError as e:
            raise HTTPException(status_code=422, detail=str(e))
    _log("process_reset", {"process": key, "after": workflows.describe(key)}, user, key)
    return workflows.listing()


@router.post("/workflows")
def create_workflow(body: NewWorkflow, user=Depends(_admin)):
    """A workflow of the hospital's own: blank, or a copy of another to change."""
    from src.fin.db import tx
    from src.services import workflows
    try:
        with tx() as conn:
            key = workflows.create(conn, body.name, body.about, body.copy_from, _actor(user), body.steps)
    except workflows.WorkflowError as e:
        raise HTTPException(status_code=422, detail=str(e))
    _log("workflow_added", {"workflow": key, "name": body.name, "copy_from": body.copy_from}, user, key)
    return {**workflows.listing(), "created": key}


@router.delete("/workflows/{key}")
def delete_workflow(key: str, user=Depends(_admin)):
    from src.fin.db import tx
    from src.services import workflows
    before = workflows.describe(key) if workflows.exists(key) else ""
    try:
        with tx() as conn:
            workflows.delete(conn, key)
    except workflows.WorkflowError as e:
        raise HTTPException(status_code=422, detail=str(e))
    _log("workflow_deleted", {"workflow": key, "before": before}, user, key)
    return workflows.listing()


class PagesOff(BaseModel):
    pages_off: List[str] = Field(default_factory=list, max_length=300)
    page_labels: Optional[Dict[str, str]] = Field(None, max_length=300)


@router.put("/pages")
def save_pages(body: PagesOff, user=Depends(_admin)):
    """Settings › Modules: the pages this hospital does not use, off everyone's menu, and its own names for pages."""
    from src.fin.db import tx
    from src.services import companies
    with tx() as conn:
        before = companies.pages_off()
        saved = companies.update_pages_off(conn, body.pages_off)
        names_before = companies.page_labels()
        names = companies.update_page_labels(conn, body.page_labels) if body.page_labels is not None else names_before
    renamed = {k: names.get(k, "(Roy's name)") for k in set(names) | set(names_before) if names.get(k) != names_before.get(k)}
    _log("modules_changed", {"off": sorted(set(saved) - set(before)), "on": sorted(set(before) - set(saved)), "renamed": renamed}, user, "pages")
    return companies.public()


class NewCompany(BaseModel):
    code: str = Field(..., max_length=20)
    name: str = Field(..., max_length=160)
    short_name: Optional[str] = Field(None, max_length=40)
    letterhead_name: Optional[str] = Field(None, max_length=160)
    kind: str = "clinic"
    letterhead_of: Optional[str] = None          # prints on that company's letterhead; none: its own
    own_books: bool = False                      # its own company in Roy Books, else the main company's books
    books_code: Optional[str] = Field(None, max_length=5)
    bill_prefix: Optional[str] = Field(None, max_length=4)
    receipt_prefix: Optional[str] = Field(None, max_length=4)


@router.post("/companies")
def add_company(body: NewCompany, user=Depends(_admin)):
    """Settings › Hospital identity › Add company: a subsidiary, clinic or department that bills on its own."""
    from src.fin.context import system_context
    from src.fin.db import tx
    from src.fin.errors import FinError
    from src.services import companies
    try:
        with tx() as conn:
            made = companies.create_company(conn, body.model_dump(), _actor(user),
                                            system_context(conn, actor=_actor(user)) if body.own_books else None)
    except companies.CompanyError as e:
        raise HTTPException(status_code=422, detail=str(e))
    except FinError as e:
        raise HTTPException(status_code=422, detail=f"Its books could not be set up: {e}")
    _log("company_added", {**body.model_dump(), "books": bool(made["books"])}, user, made["code"])
    return companies.public()


def _log(event: str, details: Dict[str, Any], user: Dict[str, Any], subject: str) -> None:
    try:
        audit_event(event, details, actor_id=_actor(user), event_class="security", action=event, subject_type="company", subject_id=subject)
    except Exception:
        pass


@router.get("/version")
def app_version(_u=Depends(_admin)):
    """The release this server runs (deploy/update.sh writes it); admins only."""
    from src.services import app_version as av
    return av.current()


# ── Data packs: reference lists that ship with the app (services/packs.py). Declared before /{key}. ──

@router.get("/packs")
def packs_list(_u=Depends(_admin)):
    from src.fin.db import tx
    from src.services import packs
    try:
        with tx() as conn:
            return packs.listing(conn)
    except packs.PackError as e:
        raise HTTPException(status_code=422, detail=str(e))


class PackRun(BaseModel):
    dry_run: bool = False


@router.post("/packs/{key}/install")
def packs_install(key: str, body: PackRun, user=Depends(_admin)):
    from src.fin.db import tx
    from src.services import packs
    try:
        with tx() as conn:
            out = packs.install(conn, key, who=_actor(user), dry_run=body.dry_run)
    except packs.PackError as e:
        raise HTTPException(status_code=422, detail=str(e))
    if not body.dry_run:
        _log("pack_installed", {"pack": key, "version": out["version"], "lists": out["lists"]}, user, "packs")
    return out


# ── A new client's first-login checklist (services/client_setup.py). None on Royan. Declared before /{key}. ──

@router.get("/setup")
def setup_status(_u=Depends(_admin)):
    from src.fin.db import tx
    from src.services import client_setup
    with tx() as conn:
        return client_setup.status(conn)


class SetupStep(BaseModel):
    done: bool


class SetupFinish(BaseModel):
    pending: bool = False


@router.put("/setup/{step}")
def setup_mark(step: str, body: SetupStep, user=Depends(_admin)):
    from src.fin.db import tx
    from src.services import client_setup
    try:
        with tx() as conn:
            out = client_setup.mark(conn, step, body.done)
    except client_setup.SetupError as e:
        raise HTTPException(status_code=422, detail=str(e))
    _log("setup_step", {"step": step, "done": body.done}, user, "setup")
    return out


@router.post("/setup/finish")
def setup_finish(body: SetupFinish, user=Depends(_admin)):
    from src.fin.db import tx
    from src.services import client_setup
    try:
        with tx() as conn:
            out = client_setup.finish(conn, body.pending)
    except client_setup.SetupError as e:
        raise HTTPException(status_code=422, detail=str(e))
    _log("setup_finished" if not body.pending else "setup_reopened", {}, user, "setup")
    return out


@router.put("/{key}")
def save_setting(key: str, body: SettingValue, user=Depends(_admin)):
    from src.fin.db import tx
    try:
        with tx() as conn:
            before = svc.set_value(conn, key, body.value)
    except svc.SettingError as e:
        raise HTTPException(status_code=422, detail=str(e))
    try:
        audit_event("hospital_setting_changed", {"key": key, "before": before, "after": body.value},
                    actor_id=_actor(user), event_class="security", action="hospital_setting",
                    subject_type="setting", subject_id=key)
    except Exception:
        pass
    return svc.listing()
