from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from typing import Dict, Any, List, Optional
from src.middleware import verify_jwt, require_role
from src.services.intelligence import (
    get_inventory_dashboard,
    get_workforce_dashboard,
    get_active_alerts,
    generate_executive_briefing
)
from src.services.crm import get_crm_stats
from src.services.sage_adapter.service import kpis as finance_kpis
from src.services.hospital_ops import (
    get_patient_flow_kpis,
    get_queue_by_department,
    get_daily_clinical_stats,
    get_patient_flow_by_hour,
)
import logging

router = APIRouter(prefix="/dashboard", tags=["dashboard", "intelligence"])
audit_logger = logging.getLogger("audit")

# --- Dependencies ---

def require_management(request: Request) -> Dict[str, Any]:
    """Roles: admin, management, finance (for specific views)."""
    payload = verify_jwt(request)
    roles = payload.get("roles", [])
    allowed = {"admin", "management", "finance", "ops"} 
    
    if not any(r in allowed for r in roles):
        raise HTTPException(403, "Insufficient privileges for dashboard access")
    return payload

def require_clinical(request: Request) -> Dict[str, Any]:
    """Roles: admin, management, ops, nurse, doctor — for hospital operational data."""
    payload = verify_jwt(request)
    roles = payload.get("roles", [])
    allowed = {"admin", "management", "ops", "nurse", "doctor"}
    if not any(r in allowed for r in roles):
        raise HTTPException(403, "Hospital dashboard access requires clinical or management role")
    return payload

def require_executive(request: Request) -> Dict[str, Any]:
    """Strategic View: Admin, Management only."""
    payload = verify_jwt(request)
    roles = payload.get("roles", [])
    allowed = {"admin", "management"}
    if not any(r in allowed for r in roles):
        raise HTTPException(403, "Executive Briefing is restricted")
    return payload

# --- Endpoints ---

@router.get("/hospital-status")
def hospital_status(response: Response, user: Dict[str, Any] = Depends(verify_jwt)):
    # Counts only (waiting, seen, wait time, per department / hour) - no patient details - so every
    # signed-in member of staff can see the hospital's pulse. It was limited to clinical roles, which
    # left the Front Desk's own KPI cards at zero for receptionists.
    """
    Live hospital operational status: patient flow KPIs, queue by department,
    daily clinical stats, and per-hour encounter distribution for the chart.
    Primary data source for the Hospital Command Center dashboard.
    """
    response.headers["Cache-Control"] = "no-store, no-cache"
    def build():
        return {
            "data": {
                **get_patient_flow_kpis(),
                "queue_by_department": get_queue_by_department(),
                "clinical_today":      get_daily_clinical_stats(),
                "flow_by_hour":        get_patient_flow_by_hour(),
            }
        }
    try:
        # Every page's top bar asks for this; five seconds shared across workers keeps it live
        # while 50 laptops don't each run the four counts.
        from src.cache import shared_response
        return shared_response("dashboard:hospital-status", 5, build)
    except Exception as e:
        logging.error(f"Hospital status dashboard error: {e}")
        raise HTTPException(500, "Failed to load hospital status")


@router.get("/finance")
def dashboard_finance(response: Response, user: Dict[str, Any] = Depends(require_management)):
    """Finance specific dashboard data."""
    if "finance" not in user.get("roles", []) and "admin" not in user.get("roles", []) and "management" not in user.get("roles", []):
         raise HTTPException(403, "Role not authorized for Finance view")
    response.headers["Cache-Control"] = "no-store, no-cache"
    try:
        return {"data": finance_kpis()}
    except Exception as e:
        logging.error(f"Finance dashboard error: {e}")
        raise HTTPException(500, "Failed to load finance metrics")

@router.get("/inventory")
def dashboard_inventory(response: Response, user: Dict[str, Any] = Depends(require_management)):
    """Inventory specific dashboard data."""
    response.headers["Cache-Control"] = "no-store, no-cache"
    return {"data": get_inventory_dashboard()}

@router.get("/workforce")
def dashboard_workforce(response: Response, user: Dict[str, Any] = Depends(require_management)):
    """Workforce specific dashboard data."""
    response.headers["Cache-Control"] = "no-store, no-cache"
    return {"data": get_workforce_dashboard()}

@router.get("/crm")
def dashboard_crm(response: Response, user: Dict[str, Any] = Depends(require_management)):
    """CRM specific dashboard data."""
    response.headers["Cache-Control"] = "no-store, no-cache"
    return {"data": get_crm_stats()}

@router.get("/alerts")
def list_alerts(response: Response, user: Dict[str, Any] = Depends(require_management)):
    """Active system alerts."""
    response.headers["Cache-Control"] = "no-store, no-cache"
    return {"data": get_active_alerts()}

def require_overview(request: Request) -> Dict[str, Any]:
    """Executive overview: admin, management and finance (reportGUide.md s11)."""
    payload = verify_jwt(request)
    if not {"admin", "management", "finance"} & set(payload.get("roles") or []):
        raise HTTPException(403, "The executive overview is for management and finance")
    return payload


@router.get("/executive")
def executive_overview(response: Response, refresh: bool = False, user: Dict[str, Any] = Depends(require_overview)):
    """The hospital on one page, composed from each module's hub service (services/executive.py).
    Cached five minutes; ?refresh=true rebuilds it."""
    from src.cache import shared_response
    from src.services import executive
    response.headers["Cache-Control"] = "no-store, no-cache"
    # one build shared by every worker, not one per worker
    return shared_response("executive:overview", 300, lambda: executive.overview(refresh=refresh), refresh=refresh)


@router.get("/executive-briefing")
def executive_briefing(response: Response, user: Dict[str, Any] = Depends(require_executive)):
    """
    High-value unified report.
    Audited access.
    """
    audit_logger.info({"event": "executive_briefing_access", "user": user.get("sub")})
    response.headers["Cache-Control"] = "no-store, no-cache"
    try:
        return {"data": generate_executive_briefing()}
    except Exception as e:
        logging.error(f"Briefing generation failed: {e}")
        raise HTTPException(500, "Failed to generate briefing")


@router.get("/stock-payers")
def stock_payers(response: Response, refresh: bool = False, user: Dict[str, Any] = Depends(require_overview)):
    """Pharmacy stock in, and which payers it went to - at cost and as charged (services/stock_consumption.py).
    Cached 30 minutes (one build shared by every worker); ?refresh=true rebuilds it."""
    from src.cache import shared_response
    from src.services import stock_consumption
    response.headers["Cache-Control"] = "no-store, no-cache"
    return shared_response("executive:stock-payers", 1800, stock_consumption.summary, refresh=refresh)


def _date_arg(v: Optional[str], name: str):
    import datetime as _dt
    if not v:
        return None
    try:
        return _dt.date.fromisoformat(v)
    except ValueError:
        raise HTTPException(422, f"{name} must be YYYY-MM-DD")


@router.get("/revenue-payers")
def revenue_payers(response: Response, date_from: Optional[str] = Query(None, alias="from"),
                   date_to: Optional[str] = Query(None, alias="to"), user: Dict[str, Any] = Depends(require_overview)):
    """Revenue by department x payer (6.6; services/revenue_by_payer.py): billed per department, split Private, HMO,
    Corporate, Staff (RHS), Paid by Royan - by the payer each charge was billed to. Default: the last twelve months."""
    from src.services import revenue_by_payer
    response.headers["Cache-Control"] = "no-store, no-cache"
    try:
        return revenue_by_payer.summary(_date_arg(date_from, "from"), _date_arg(date_to, "to"))
    except ValueError as e:
        raise HTTPException(400, str(e))


@router.get("/revenue-payers/detail")
def revenue_payers_detail(response: Response, department: str = Query(..., max_length=80), group: Optional[str] = None,
                          date_from: Optional[str] = Query(None, alias="from"), date_to: Optional[str] = Query(None, alias="to"),
                          user: Dict[str, Any] = Depends(require_overview)):
    """One department: its services by payer, the HMOs and companies behind it, month by month."""
    from src.services import revenue_by_payer
    response.headers["Cache-Control"] = "no-store, no-cache"
    try:
        return revenue_by_payer.detail(department, _date_arg(date_from, "from"), _date_arg(date_to, "to"), group)
    except ValueError as e:
        raise HTTPException(400, str(e))


@router.get("/stock-departments")
def stock_departments(response: Response, refresh: bool = False, user: Dict[str, Any] = Depends(require_overview)):
    """Stock spend by department at cost, and what is left on the shelf (6.7 parts 2 and 3; services/stock_departments.py).
    Cached 30 minutes, one build shared by every worker; ?refresh=true rebuilds it."""
    from src.cache import shared_response
    from src.services import stock_departments
    response.headers["Cache-Control"] = "no-store, no-cache"
    return shared_response("executive:stock-departments", 1800, stock_departments.overview, refresh=refresh)


@router.get("/stock-departments/detail")
def stock_departments_detail(response: Response, department: str = Query(..., max_length=80),
                             user: Dict[str, Any] = Depends(require_overview)):
    """One department: the drugs and consumables behind its figure, by payer, and its store's movements."""
    from src.services import stock_departments
    response.headers["Cache-Control"] = "no-store, no-cache"
    return stock_departments.department_items(department)


@router.get("/stock-payers/detail")
def stock_payers_detail(response: Response, month: Optional[str] = None, payer: Optional[str] = None,
                        formulary_id: Optional[int] = None, user: Dict[str, Any] = Depends(require_overview)):
    """The click-through behind one bar, payer or drug: the drugs, the HMOs, the patients and the month's deliveries."""
    from src.services import stock_consumption
    response.headers["Cache-Control"] = "no-store, no-cache"
    try:
        return stock_consumption.detail(month=month, payer=payer, formulary_id=formulary_id)
    except ValueError as e:
        raise HTTPException(400, str(e))
