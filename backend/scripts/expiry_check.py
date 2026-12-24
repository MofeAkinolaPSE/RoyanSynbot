"""Why a drug's expiry date did not change (read-only; changes nothing).

    docker exec -i -w /backend royan_backend python - "<part of the name>" < expiry_check.py
    docker exec -w /backend royan_backend python scripts/expiry_check.py "<part of the name>"   (once the server has this file)

Prints every drug whose name holds the text (two drugs for one thing means a batch went to the copy), each batch with
the pharmacy's expiry and the books' expiry side by side, the last receipts and batch edits, and the department-store
rows of the same name.
"""
import os
import sys

if os.path.isfile(__file__ if "__file__" in globals() else ""):
    sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.getcwd())     # run from /backend
from src.fin.db import q, tx

name = sys.argv[1] if len(sys.argv) > 1 else ""
if not name:
    sys.exit("Give part of the drug's name, e.g. glimepiride")
like = f"%{name}%"
with tx() as c:
    drugs = q(c, """SELECT id, code, generic_name, strength, form, is_active, created_at FROM royan_drug_formulary
                    WHERE generic_name ILIKE %s OR brand_name ILIKE %s ORDER BY generic_name, id""", (like, like))
    print(f"{len(drugs)} drug(s) match '{name}'")
    for d in drugs:
        print(f"\n=== drug {d['id']} {d['generic_name']} {d['strength'] or ''} [{d['code']}] active={d['is_active']} added {str(d['created_at'])[:16]}")
        for b in q(c, """SELECT b.id, b.batch_number, b.quantity_on_hand, b.expiry_date, b.received_at, b.updated_at, b.status,
                                f.id AS fin_id, f.batch_number AS fin_number, f.expiry_date AS fin_expiry, f.ops_batch_id
                           FROM royan_inventory_batches b
                           LEFT JOIN fin_products p ON p.formulary_id = b.formulary_id
                           LEFT JOIN fin_batches f ON f.sku = p.sku AND f.legal_entity_id = p.legal_entity_id
                                                  AND (f.ops_batch_id = b.id OR (f.ops_batch_id IS NULL AND lower(f.batch_number) = lower(b.batch_number)))
                          WHERE b.formulary_id = %s ORDER BY b.id""", (d["id"],)):
            same = "" if str(b["expiry_date"]) == str(b["fin_expiry"]) else "   <-- books differ"
            link = "linked" if b["ops_batch_id"] == b["id"] else ("not linked" if b["fin_id"] else "not in books")
            print(f"  batch {b['id']} '{b['batch_number']}' qty={float(b['quantity_on_hand'] or 0):g} expiry={b['expiry_date']} status={b['status']}"
                  f" received={str(b['received_at'])[:10]} changed={str(b['updated_at'])[:16]} | books '{b['fin_number']}' expiry={b['fin_expiry']} ({link}){same}")
        for a in q(c, """SELECT created_at, event_type, actor_id, details FROM royan_audit_logs
                         WHERE event_type IN ('inventory_batch_received', 'inventory_batch_edited', 'drug_catalog_added', 'inventory_batch_adjusted')
                           AND (details->>'formulary_id' = %s OR (subject_type = 'drug_formulary' AND subject_id = %s)
                                OR (subject_type = 'inventory_batch' AND subject_id IN (SELECT id::text FROM royan_inventory_batches WHERE formulary_id = %s)))
                         ORDER BY created_at DESC LIMIT 12""", (str(d["id"]), str(d["id"]), d["id"])):
            print(f"  {str(a['created_at'])[:16]} {a['event_type']} by {a['actor_id']}: {a['details']}")
    stores = q(c, """SELECT id, department, item_name, batch_number, quantity, expiry_date, fin_batch_id, updated_at FROM royan_department_stock
                     WHERE item_name ILIKE %s ORDER BY department, id""", (like,))
    if stores:
        print("\nDepartment stores:")
        for s in stores:
            print(f"  {s['department']} row {s['id']} {s['item_name']} '{s['batch_number']}' qty={float(s['quantity'] or 0):g} expiry={s['expiry_date']} changed={str(s['updated_at'])[:16]}")
