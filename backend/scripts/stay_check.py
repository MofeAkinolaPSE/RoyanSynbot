"""Why a patient in a bed cannot be discharged (read-only; changes nothing).

    docker exec -i -w /backend royan_backend python - <MRN> < stay_check.py
    docker exec -w /backend royan_backend python scripts/stay_check.py <MRN>      (once the server has this file)

Without an MRN: every patient in a bed. Prints the visit's bills (status, total, the patient's part, paid and how,
discount), what the cashier took off, the discharge steps, and every line still counted as not on a bill.
"""
import os
import sys

if os.path.isfile(__file__ if "__file__" in globals() else ""):
    sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.getcwd())     # run from /backend
from src.fin.db import q, q1, tx
from src.services.ward_drugs import discharge_steps
from src.services.stay_billing import running_bill
arg = sys.argv[1] if len(sys.argv) > 1 else ""
with tx() as c:
    if arg:
        rows = q(c, """SELECT e.id FROM royan_encounters e JOIN royan_patients p ON p.id = e.patient_id
                       WHERE upper(p.mrn) = upper(%s) ORDER BY e.id DESC LIMIT 1""", (arg,))
    else:
        rows = q(c, "SELECT current_encounter_id AS id FROM royan_beds WHERE current_encounter_id IS NOT NULL")
for r in rows:
    e = int(r["id"])
    with tx() as c:
        enc = q1(c, "SELECT e.status, e.encounter_type, e.payer_type, p.mrn FROM royan_encounters e JOIN royan_patients p ON p.id=e.patient_id WHERE e.id=%s", (e,))
        bills = q(c, """SELECT b.id, b.bill_number, b.status, b.entity, b.subtotal, b.patient_balance, b.discount, b.discount_status, b.released_at IS NOT NULL AS released,
                        (SELECT COALESCE(SUM(amount),0) FROM royan_payments p WHERE p.billing_id=b.id AND COALESCE(p.status,'posted')<>'void') AS paid,
                        (SELECT string_agg(DISTINCT COALESCE(payment_method,'?'), ',') FROM royan_payments p WHERE p.billing_id=b.id AND COALESCE(p.status,'posted')<>'void') AS how
                        FROM royan_billing b WHERE b.encounter_id=%s ORDER BY b.id""", (e,))
        off = q(c, "SELECT source, source_key, quantity, amount, description FROM royan_bill_left_off WHERE encounter_id=%s", (e,))
    print(f"=== visit {e} {enc['mrn']} status={enc['status']} type={enc['encounter_type']} payer={enc['payer_type']}")
    for b in bills:
        print(f"  bill {b['bill_number']} {b['status']} {b['entity']} total={float(b["subtotal"] or 0):,.0f} patient={float(b['patient_balance'] or 0):,.0f} paid={float(b['paid']):,.0f} ({b['how']}) discount={float(b['discount'] or 0):,.0f}/{b['discount_status']} released={b['released']}")
    for o in off:
        print(f"  left off: {o['description']} x{o['quantity']} {float(o['amount'] or 0):,.0f} [{o['source']} {o['source_key']}]")
    s = discharge_steps(e)
    print("  steps:", [(x['key'], x['done'], x.get('detail')) for x in s['steps']])
    rb = running_bill(e)
    for g in rb["groups"]:
        for l in g["lines"]:
            if l.get("state") == "open":
                print(f"  NOT BILLED: {l['description']} x{l['quantity']} {l['total']:,.0f}")
