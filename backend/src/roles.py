"""The access roles people can be given on User Access - one list, used by account creation and
role changes (ALLOWED_ROLES), the User Access page (what to offer and what each opens) and HR
(the team a new person starts in).

A person can hold several roles (e.g. nurse + receptionist); access is the union of them, so
never invent a combined role. What each role opens is enforced by the sidebar and route guards
(SynbotUI/client/lib/nav-items.ts) and by each API's own role check; `about` describes it for
the admin assigning it. The staff keys must equal constants.STAFF_ROLES (the royan_staff.role
CHECK constraint) - tests/test_role_taxonomy.py and the assertion below keep them in step.
"""
from __future__ import annotations

from typing import Any, Dict, List

from src.constants import STAFF_ROLES

# Roles that are not a member of staff's job, so they are not in constants.STAFF_ROLES (nor on the sign-up form).
SIGNING_TABLET = "signing_tablet"
# An add-on to a person's own role (client, 2 Jan 2027): they may confirm the fixes Roy proposes. Admins have it already.
ROY_FIXER = "roy_fixer"

ROLE_CATALOG: List[Dict[str, Any]] = [
    {"key": "doctor", "label": "Doctor", "team": "Doctors",
     "about": "My Dashboard, patients and the full record, queue, consultations, orders, wards, theatre, specialist clinics, MCH."},
    {"key": "nurse", "label": "Nurse", "team": "Nursing",
     "about": "Nursing Station, triage, vitals and medication rounds, wards & beds, front desk, appointments, immunization."},
    {"key": "pharmacist", "label": "Pharmacist", "team": "Pharmacy",
     "about": "Dispensing, pharmacy inventory and quality control, and stock valuation in Roy Books."},
    {"key": "pharm_tech", "label": "Pharmacy technician", "team": "Pharmacy",
     "about": "Dispensing and the pharmacy's pages like a pharmacist; selling prices, drug details and the HMO brand lists are "
              "the pharmacist's. A lower price for a patient is a discount request an admin approves."},
    {"key": "lab", "label": "Laboratory", "team": "Laboratory",
     "about": "Lab worklist: samples, results and verification. Removes a wrong or repeated test that has no verified result yet."},
    {"key": "lab_senior", "label": "Senior Lab Attendant", "team": "Laboratory",
     "about": "Everything the Laboratory role does, and may remove a test even after its result is verified: the order and its results leave the patient's record "
              "and the charge comes off the bill. Laboratory is ticked with it."},
    {"key": "radiology", "label": "Radiology", "team": "Radiology",
     "about": "Imaging worklist and report entry."},
    {"key": "scancare_marketing", "label": "Scancare Marketing", "team": "Radiology",
     "about": "Scancare's referring doctors and their rebates (details, percentages, what is due), the patients referred, and the "
              "scan worklist to read. Finance or management pays the rebates; takings and Scancare Books are given separately."},
    {"key": "scancare_accounts", "label": "Scancare Accounts", "team": "Radiology",
     "about": "Scancare's own accountant: Scancare Books (ledger, receivables, payables, banking, statements, close), Scancare's "
              "bills and takings, and what the referring doctors are owed. Nothing of the hospital's or Urology's books or bills."},
    {"key": "physiotherapist", "label": "Physiotherapist", "team": "Physiotherapy",
     "about": "Patients, queue, nursing station and wards for therapy sessions."},
    {"key": "receptionist", "label": "Front desk", "team": "Front Desk",
     "about": "Check-in and registration, appointments, patient search."},
    {"key": "finance", "label": "Finance", "team": "Finance",
     "about": "Roy Books (billing & cashier, HMO claims, receivables, payables, banking, statements, close), Executive overview."},
    {"key": "hr", "label": "HR", "team": "HR",
     "about": "HR: staff records, timesheets, shift roster, leave and payroll."},
    {"key": "ops", "label": "Operations", "team": "Operations",
     "about": "Clinical operations views, procurement & suppliers, audits & maintenance, front desk, wards."},
    {"key": "quality_assurance", "label": "Quality (QA)", "team": "Quality",
     "about": "Quality & safety (incidents, infection control, HEFAMAA), audits, pharmacy QC, compliance."},
    {"key": "hmo", "label": "HMO officer", "team": "HMO",
     "about": "HMO Desk (today's HMO patients, claims forms, signatures, verification), HMO & Coverage, HMO bills and receivables, patients and queue."},
    {"key": "cashier", "label": "Billing & cashier", "team": "Billing",
     "about": "Billing & Cashier (bills, receipts, voids, patient accounts), patients and the queue's 'to pay' list."},
    {"key": "store", "label": "Stores", "team": "Stores",
     "about": "Department stores and central store: stock in, issues, counts and adjustments, reorder plan, pharmacy inventory."},
    {"key": "auditor", "label": "Auditor (read-only)", "team": "Audit",
     "about": "Read-only Roy Books: ledgers, statements, receivables, payables, stock, banking and every report; the executive overview."},
    {"key": "management", "label": "Management (MD / CEO)", "team": "Management",
     "about": "Executive overview, admin dashboard, Roy Books, HR and every clinical view - everything except system administration."},
    {"key": "admin", "label": "Admin", "team": "Admin",
     "about": "Everything, including User Access, registrations, workflow, audit log and settings."},
    {"key": "viewer", "label": "Viewer", "team": "Operations",
     "about": "Own workspace (tasks, clock, messages) and the workstation only."},
    {"key": SIGNING_TABLET, "label": "Signing tablet (device)", "team": "Operations",
     "about": "For the tablet patients sign on, not for a person. It opens the signing page only, stays signed in, and cannot "
              "open patients, bills or any other page. It holds no other role."},
    {"key": ROY_FIXER, "label": "Roy fixes (add-on)", "team": "Admin",
     "about": "Add to the person's own role: they may confirm the fixes Roy proposes (Roy fixes page, and in the chat). "
              "Admins have it already."},
]

assert {r["key"] for r in ROLE_CATALOG} == set(STAFF_ROLES) | {"viewer", SIGNING_TABLET, ROY_FIXER}, "ROLE_CATALOG must match constants.STAFF_ROLES"

# accepted for accounts created before the catalogue (not offered for new accounts)
LEGACY_ALIASES = {"sales"}

ALLOWED_ROLES = {r["key"] for r in ROLE_CATALOG} | LEGACY_ALIASES
OFFERED_ROLES = {r["key"] for r in ROLE_CATALOG}


def normalize(roles: List[str] | None, *, allow_legacy: bool = False) -> List[str]:
    """Lower-cased, de-duplicated, validated. Unknown roles are an error - never silently dropped.
    'viewer' only stands alone: alongside a real role it adds nothing."""
    values = {r.strip().lower() for r in (roles or []) if isinstance(r, str) and r.strip()}
    if not values:
        return ["viewer"]
    allowed = ALLOWED_ROLES if allow_legacy else OFFERED_ROLES
    bad = sorted(values - allowed)
    if bad:
        raise ValueError(f"Unknown role{'s' if len(bad) > 1 else ''}: {', '.join(bad)}")
    if "lab_senior" in values:          # holds both, so every place that asks for the laboratory finds them
        values.add("lab")
    if len(values) > 1:
        values.discard("viewer")
    if SIGNING_TABLET in values and len(values) > 1:
        raise ValueError("The signing tablet's account is for the tablet only: give a person their own account")
    return sorted(values)
