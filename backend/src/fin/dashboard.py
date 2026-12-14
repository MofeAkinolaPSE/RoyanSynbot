"""Finance Control Tower - figures come from the same ledger queries as the
reports (never a separate calculation), plus the exceptions that need a person."""
from __future__ import annotations

import datetime as dt
from decimal import Decimal
from typing import Any, Dict

from src.fin import controls, periods, reports
from src.fin.db import ZERO, money, q, q1


def control_tower(conn, entity_id: str, as_of: dt.date) -> Dict[str, Any]:
    month_start = as_of.replace(day=1)
    fy_start = reports._fy_start(conn, entity_id, as_of)
    mtd = reports.income_statement(conn, entity_id, month_start, as_of)
    ytd = reports.income_statement(conn, entity_id, fy_start, as_of)
    cash = q(conn, """SELECT b.id, b.name, b.kind, COALESCE(SUM(g.debit-g.credit),0) AS balance
                      FROM fin_bank_accounts b LEFT JOIN fin_v_general_ledger g ON g.account_id=b.gl_account_id AND g.journal_date<=%s
                      WHERE b.legal_entity_id=%s AND b.status='ACTIVE' GROUP BY b.id ORDER BY balance DESC""", (as_of, entity_id))
    ar = reports.aged_receivables(conn, entity_id, as_of)
    ap = reports.aged_payables(conn, entity_id, as_of)
    # Overdue is net of unapplied receipts / credits (open-item subledger, as in the ageing),
    # so it can never exceed the balance owed.
    overdue_ar = sum((money(i["open_amount"]) for i in reports.ar_open_items(conn, entity_id, as_of) if i["due_date"] < as_of), ZERO)
    overdue_ap = sum((money(i["open_amount"]) for i in reports.ap_open_items(conn, entity_id, as_of) if i["due_date"] < as_of), ZERO)
    inv_value = money(q1(conn, """SELECT COALESCE(SUM(total_cost),0) v FROM fin_inventory_transactions WHERE legal_entity_id=%s
                                  AND txn_type NOT IN ('LOAN_OUT','LOAN_RETURN')""", (entity_id,))["v"])
    # The 12 months of the charts end at the as-of date - or, when the books have nothing that recent (before go-live
    # the latest entries are Sage's), at the books' latest month, so the Control Tower always shows real movement.
    latest = q1(conn, "SELECT MAX(journal_date) d FROM fin_v_ledger WHERE legal_entity_id=%s AND journal_date <= %s",
                (entity_id, as_of))["d"]
    trend_to = as_of
    if latest and latest < as_of - dt.timedelta(days=62):
        trend_to = latest
    trend = q(conn, """SELECT to_char(date_trunc('month', journal_date), 'YYYY-MM') AS month,
                              SUM(CASE WHEN account_type='REVENUE' THEN credit-debit ELSE 0 END) AS revenue,
                              SUM(CASE WHEN subtype='COST_OF_SALES' THEN debit-credit ELSE 0 END) AS cost_of_sales,
                              SUM(CASE WHEN account_type='EXPENSE' AND subtype<>'COST_OF_SALES' THEN debit-credit ELSE 0 END) AS expenses,
                              SUM(CASE WHEN account_type='REVENUE' THEN credit-debit ELSE -(debit-credit) END) AS net_profit
                       FROM fin_v_ledger WHERE legal_entity_id=%s AND account_type IN ('REVENUE','EXPENSE')
                         AND journal_type NOT IN ('CLOSING','OPENING') AND NOT hidden
                         AND journal_date > date_trunc('month', %s::date) - interval '11 months' AND journal_date <= %s
                       GROUP BY 1 ORDER BY 1""", (entity_id, trend_to, trend_to))
    # cash & bank at the end of each of those months, for the Cash card's sparkline
    cash_trend = q(conn, """SELECT to_char(m, 'YYYY-MM') AS month,
                                   (SELECT COALESCE(SUM(g.debit-g.credit),0) FROM fin_v_ledger g WHERE g.legal_entity_id=%s
                                     AND g.subtype='CASH' AND NOT g.hidden AND g.journal_date < m + interval '1 month') AS balance
                            FROM generate_series(date_trunc('month', %s::date) - interval '11 months', date_trunc('month', %s::date),
                                                 interval '1 month') m ORDER BY m""", (entity_id, trend_to, trend_to))
    # the latest transactions in the books: a Roy Books journal, or a Sage transaction (lines sharing source_id)
    recent = q(conn, """
        SELECT COALESCE(g.journal_id::text, 'S:' || g.source_id) AS key, MAX(g.journal_id::text) AS journal_id,
               MAX(g.journal_date) AS date, MAX(g.journal_number) AS number, MAX(g.origin) AS origin, MAX(g.jrnl) AS jrnl,
               MAX(g.source_type) AS source_type,
               COALESCE(MAX(g.journal_description), MAX(g.description)) AS description, SUM(g.debit) AS amount,
               string_agg(DISTINCT g.account_name, ' · ') AS accounts, MAX(g.posted_at) AS posted_at,
               bool_or(g.subtype='CASH' AND g.debit > 0) AS cash_in, bool_or(g.subtype='CASH' AND g.credit > 0) AS cash_out
        FROM fin_v_ledger g
        WHERE g.legal_entity_id=%s AND NOT g.hidden AND g.journal_date <= %s
          AND g.journal_date >= (SELECT MAX(journal_date) FROM fin_v_ledger WHERE legal_entity_id=%s AND journal_date <= %s) - 31
        GROUP BY 1 ORDER BY MAX(g.journal_date) DESC, MAX(g.posted_at) DESC NULLS LAST, 1 DESC LIMIT 12""",
        (entity_id, as_of, entity_id, as_of))
    live = bool(q1(conn, "SELECT 1 FROM fin_settings WHERE legal_entity_id=%s AND cutover_date IS NOT NULL", (entity_id,)))
    top_customers = [{"customer_id": r["customer_id"], "name": r["customer_name"], "balance": r["total"]} for r in ar["rows"][:5]]
    pending = {
        "journals_awaiting_approval": q1(conn, "SELECT COUNT(*) n FROM fin_journals WHERE legal_entity_id=%s AND status='SUBMITTED'", (entity_id,))["n"],
        "draft_journals": q1(conn, "SELECT COUNT(*) n FROM fin_journals WHERE legal_entity_id=%s AND status IN ('DRAFT','REJECTED')", (entity_id,))["n"],
        "draft_adjustments": q1(conn, "SELECT COUNT(*) n FROM fin_stock_adjustments WHERE legal_entity_id=%s AND status='DRAFT'", (entity_id,))["n"],
        "draft_invoices": q1(conn, "SELECT COUNT(*) n FROM fin_sales_invoices WHERE legal_entity_id=%s AND status='DRAFT'", (entity_id,))["n"],
        "failed_operations_postings": (lambda d: len(d["failed"]) + len(d["not_posted"]))(controls._operations(conn, entity_id, as_of)[2]),
        "open_recalls": q1(conn, "SELECT COUNT(*) n FROM fin_recalls WHERE legal_entity_id=%s AND status='OPEN'", (entity_id,))["n"],
        "pharmacy_adjustments": q1(conn, """SELECT COUNT(*) n FROM fin_stock_adjustments WHERE legal_entity_id=%s AND status='DRAFT'
                                             AND source_type='PHARMACY_ADJUST'""", (entity_id,))["n"],
        "open_stock_loans": q1(conn, "SELECT COUNT(*) n FROM fin_stock_loans WHERE legal_entity_id=%s AND status IN ('OPEN','PARTIALLY_RETURNED')", (entity_id,))["n"],
    }
    health = controls.run_checks(conn, entity_id, as_of)
    return {
        "as_of": as_of, "period": periods.current_period(conn, entity_id, as_of),
        "kpis": {
            "cash": sum((money(c["balance"]) for c in cash), ZERO),
            "receivables": ar["total"], "overdue_receivables": overdue_ar,
            "hmo_receivables": sum((r["total"] for r in ar["rows"] if r.get("party_type") == "HMO"), ZERO),
            "payables": ap["total"], "overdue_payables": overdue_ap,
            "inventory_value": inv_value,
            # the pharmacy's shelves at cost - the stock the books open with at go-live, and reconcile to after it
            "shelf_stock_value": reports.stock_position(conn, entity_id)["shelf_value"],
            "revenue_mtd": mtd["revenue"], "revenue_ytd": ytd["revenue"],
            "gross_margin_ytd_pct": ytd["gross_margin_pct"], "net_profit_mtd": mtd["net_profit"],
            "net_profit_ytd": ytd["net_profit"],
        },
        "cash_accounts": cash, "ar_aging": {"buckets": ar["buckets"], "totals": ar["bucket_totals"]},
        "ap_aging": {"buckets": ap["buckets"], "totals": ap["bucket_totals"]},
        "trend": trend, "trend_to": trend_to, "cash_trend": cash_trend, "recent": recent, "latest_entry": latest, "live": live,
        "top_customers": top_customers, "pending": pending, "health": health,
        "health_failures": sum(1 for h in health if h["status"] == "FAIL"),
    }


# ---------------------------------------------------------------------------
# Hospital activity -> the books (finance meeting, 9 Dec 2026): for a period, what the hospital did and what it
# became in the accounts - so finance can see that every bill, payment, dispense, purchase and expense speaks to the
# books, and what has not (with the reason).
# ---------------------------------------------------------------------------

def activity_in_books(conn, entity_id: str, date_from: dt.date, date_to: dt.date) -> Dict[str, Any]:
    from src.fin import integrations
    s = q1(conn, "SELECT cutover_date, auto_post_operations FROM fin_settings WHERE legal_entity_id=%s", (entity_id,)) or {}
    money_rows = q(conn, """
        SELECT g.source_type,
               COUNT(DISTINCT g.journal_id) AS entries,
               COALESCE(SUM(CASE WHEN g.account_type='REVENUE' THEN g.credit - g.debit END), 0) AS revenue,
               COALESCE(SUM(CASE WHEN g.subtype='COST_OF_SALES' THEN g.debit - g.credit END), 0) AS cost_of_sales,
               COALESCE(SUM(CASE WHEN g.account_type='EXPENSE' AND COALESCE(g.subtype,'') <> 'COST_OF_SALES' THEN g.debit - g.credit END), 0) AS expenses,
               COALESCE(SUM(CASE WHEN g.subtype='CASH' THEN g.debit - g.credit END), 0) AS cash,
               COALESCE(SUM(CASE WHEN g.subtype='RECEIVABLE' THEN g.debit - g.credit END), 0) AS receivables,
               COALESCE(SUM(CASE WHEN g.subtype='PAYABLE' THEN g.credit - g.debit END), 0) AS payables,
               COALESCE(SUM(CASE WHEN g.subtype='INVENTORY' THEN g.debit - g.credit END), 0) AS stock
        FROM fin_v_ledger g
        WHERE g.legal_entity_id=%s AND g.journal_date BETWEEN %s AND %s AND g.journal_type <> ALL(%s)
          AND COALESCE(g.source_type, '') <> 'MIGRATION'
        GROUP BY g.source_type ORDER BY 2 DESC""", (entity_id, date_from, date_to, ["OPENING", "CLOSING"]))
    pipeline = q(conn, """SELECT source_type, status, COUNT(*) AS n FROM fin_source_postings
                          WHERE legal_entity_id=%s AND COALESCE(doc_date, updated_at::date) BETWEEN %s AND %s AND COALESCE(document_type,'') <> 'EXCLUDED'
                          GROUP BY 1, 2""", (entity_id, date_from, date_to))
    failed = q(conn, """SELECT source_type, source_id, source_ref, doc_date, message, attempts FROM fin_source_postings
                        WHERE legal_entity_id=%s AND status='FAILED' AND COALESCE(doc_date, updated_at::date) BETWEEN %s AND %s
                        ORDER BY updated_at DESC LIMIT 50""", (entity_id, date_from, date_to))
    waiting = [u for u in integrations.unposted(conn, entity_id) if u.get("doc_date") and date_from <= u["doc_date"] <= date_to]
    by_type: Dict[str, Dict[str, int]] = {}
    for r in pipeline:
        by_type.setdefault(r["source_type"], {})[r["status"]] = r["n"]
    for u in waiting:
        by_type.setdefault(u["source_type"], {})["WAITING"] = by_type.get(u["source_type"], {}).get("WAITING", 0) + 1
    tot = lambda k: sum((Decimal(str(r[k] or 0)) for r in money_rows), Decimal("0"))
    return {"date_from": date_from, "date_to": date_to, "live_since": s.get("cutover_date"),
            "auto_post": s.get("auto_post_operations", True),
            "money": money_rows,
            "totals": {k: tot(k) for k in ("revenue", "cost_of_sales", "expenses", "cash", "receivables", "payables", "stock")},
            "pipeline": [{"source_type": k, **{st.lower(): n for st, n in v.items()}} for k, v in sorted(by_type.items())],
            "failed": failed, "waiting": waiting[:50]}


# ---------------------------------------------------------------------------
# Money movement: the bank and cash accounts, and where their money came from and went (Control Tower, 9 Dec 2026)
# ---------------------------------------------------------------------------

# How the other side of a bank / cash line is named, by its account's subtype. Expenses and payables keep their own
# account name (Diesel, Salaries payable...) so the picture says what the money was spent on.
_SOURCE = {"RECEIVABLE": "Patients & HMOs paying their bills", "SALES": "Paid at the counter",
           "OTHER_INCOME": "Other income", "EQUITY": "Capital", "LONG_TERM_LIABILITY": "Loans received",
           "OTHER_CURRENT_LIABILITY": "Deposits & other money held", "PAYABLE": "Supplier refunds"}
_USE = {"PAYABLE": "Suppliers", "COST_OF_SALES": "Direct costs", "FIXED_ASSET": "Assets bought",
        "INVENTORY": "Stock bought", "RECEIVABLE": "Refunds to patients & HMOs", "LONG_TERM_LIABILITY": "Loan repayments",
        "EQUITY": "Drawings & dividends", "SALES": "Refunds & reversals of sales"}
_NAMED_USES = {"OPERATING_EXPENSE", "OTHER_EXPENSE", "OTHER_CURRENT_LIABILITY"}


def _fold(groups: Dict[str, Decimal], keep: int, other: str):
    """The largest `keep` groups by amount, the rest folded into one `other` line (never a long tail of slivers)."""
    rows = sorted(((k, v) for k, v in groups.items() if v > 0), key=lambda kv: -kv[1])
    out = [{"name": k, "amount": money(v)} for k, v in rows[:keep]]
    rest = sum((v for _, v in rows[keep:]), ZERO)
    if rest > 0:
        out.append({"name": other, "amount": money(rest), "other": True,
                    "parts": [{"name": k, "amount": money(v)} for k, v in rows[keep:]]})
    return out


def money_movement(conn, entity_id: str, date_from: dt.date, date_to: dt.date) -> Dict[str, Any]:
    """How money moved through the bank and cash accounts in a period, from the ledger itself:
      - balance: the total of all bank and cash accounts at the end of each day (or month, over ~3 months)
      - periods: money in and money out of each day / month (transfers between the hospital's own accounts excluded)
      - sources / uses: where the money came from and where it went - the other side of each bank / cash posting,
        named by what it is (patients & HMOs, suppliers, salaries, diesel...). A posting whose other side is mixed is
        split in proportion, so the sources add up exactly to money in and the uses to money out.
      - transfers: money moved between the hospital's own accounts (shown apart: it is neither in nor out)
      - accounts: each bank / cash account's opening, in, out and closing, to open its ledger; its in and out are
        split into outside money (outside_in / outside_out, which add up to money in and money out) and money moved
        from or to the hospital's other accounts (moved_in / moved_out), with the net change of each day or month"""
    monthly = (date_to - date_from).days > 92
    grain = "month" if monthly else "day"
    bucket = "date_trunc('month', g.journal_date)::date" if monthly else "g.journal_date"
    base = "g.legal_entity_id=%s AND g.subtype='CASH' AND NOT g.hidden"
    # one transaction: a Roy Books journal, or a Sage history transaction (its lines share source_id; no journal row)
    tkey = "COALESCE(g.journal_id::text, 'S:' || g.source_id)"
    opening = money(q1(conn, f"SELECT COALESCE(SUM(g.debit-g.credit),0) v FROM fin_v_ledger g WHERE {base} AND g.journal_date < %s",
                       (entity_id, date_from))["v"])
    # cash per journal: a journal whose cash lines net to nil only moved money between own accounts (a transfer)
    per = q(conn, f"""
        WITH cj AS (SELECT {tkey} AS t, MIN(g.journal_date) AS d, SUM(g.debit-g.credit) AS net, SUM(g.debit) AS dr
                    FROM fin_v_ledger g WHERE {base} AND g.journal_date BETWEEN %s AND %s GROUP BY 1)
        SELECT {bucket.replace('g.journal_date', 'cj.d')} AS p,
               COALESCE(SUM(cj.net) FILTER (WHERE cj.net > 0), 0) AS money_in,
               COALESCE(-SUM(cj.net) FILTER (WHERE cj.net < 0), 0) AS money_out,
               COALESCE(SUM(cj.dr) FILTER (WHERE cj.net = 0), 0) AS transfers,
               COUNT(*) FILTER (WHERE cj.net <> 0) AS entries
        FROM cj GROUP BY 1 ORDER BY 1""", (entity_id, date_from, date_to))
    periods, bal = [], opening
    for r in per:
        i, o = money(r["money_in"]), money(r["money_out"])
        bal += i - o
        periods.append({"period": r["p"], "money_in": i, "money_out": o, "net": i - o, "balance": bal,
                        "transfers": money(r["transfers"]), "entries": r["entries"]})
    # the other side of each cash journal, shared out in proportion to the journal's cash in (or out)
    sides = q(conn, f"""
        WITH cj AS (SELECT {tkey} AS t, SUM(g.debit-g.credit) AS net FROM fin_v_ledger g
                    WHERE {base} AND g.journal_date BETWEEN %s AND %s GROUP BY 1 HAVING SUM(g.debit-g.credit) <> 0)
        SELECT cj.t AS journal_id, cj.net, l.subtype, l.account_name, SUM(l.credit - l.debit) AS gives
        FROM fin_v_ledger l JOIN cj ON cj.t = {tkey.replace('g.', 'l.')}
        WHERE l.legal_entity_id=%s AND l.subtype <> 'CASH' AND NOT l.hidden
          AND l.journal_date BETWEEN %s AND %s
        GROUP BY cj.t, cj.net, l.subtype, l.account_name""", (entity_id, date_from, date_to, entity_id, date_from, date_to))
    by_journal: Dict[str, list] = {}
    for s in sides:
        by_journal.setdefault(str(s["journal_id"]), []).append(s)
    src: Dict[str, Decimal] = {}
    use: Dict[str, Decimal] = {}
    # behind each line of the story: the ledger accounts it is made of, and how many transactions
    detail: Dict[str, Dict[str, Decimal]] = {}
    count: Dict[str, set] = {}
    for lines in by_journal.values():
        net = Decimal(str(lines[0]["net"]))
        inflow = net > 0
        # money in: the accounts that gave (credit side); money out: the accounts that took (debit side)
        parts = [(l, Decimal(str(l["gives"])) if inflow else -Decimal(str(l["gives"]))) for l in lines]
        parts = [(l, v) for l, v in parts if v > 0]
        total = sum((v for _, v in parts), ZERO)
        if total <= 0:
            continue
        for l, v in parts:
            share = abs(net) * v / total
            st, nm = l["subtype"], l["account_name"]
            if inflow:
                key = _SOURCE.get(st) or nm
                src[key] = src.get(key, ZERO) + share
            else:
                key = nm if st in _NAMED_USES else (_USE.get(st) or nm)
                use[key] = use.get(key, ZERO) + share
            d = detail.setdefault(("in:" if inflow else "out:") + key, {})
            d[nm] = d.get(nm, ZERO) + share
            count.setdefault(("in:" if inflow else "out:") + key, set()).add(str(l["journal_id"]))
    accounts = q(conn, f"""
        SELECT g.account_id::text AS account_id, g.account_code AS code, g.account_name AS name,
               COALESCE(SUM(g.debit-g.credit) FILTER (WHERE g.journal_date < %s), 0) AS opening,
               COALESCE(SUM(g.debit) FILTER (WHERE g.journal_date BETWEEN %s AND %s), 0) AS money_in,
               COALESCE(SUM(g.credit) FILTER (WHERE g.journal_date BETWEEN %s AND %s), 0) AS money_out,
               COALESCE(SUM(g.debit-g.credit) FILTER (WHERE g.journal_date <= %s), 0) AS closing
        FROM fin_v_ledger g WHERE {base} AND g.journal_date <= %s
        GROUP BY g.account_id, g.account_code, g.account_name
        HAVING COALESCE(SUM(g.debit-g.credit) FILTER (WHERE g.journal_date <= %s), 0) <> 0
            OR COALESCE(SUM(g.debit+g.credit) FILTER (WHERE g.journal_date BETWEEN %s AND %s), 0) <> 0
        ORDER BY 7 DESC""",
        (date_from, date_from, date_to, date_from, date_to, date_to, entity_id, date_to, date_to, date_from, date_to))
    split, steps = _account_split(conn, entity_id, date_from, date_to, bucket, base, tkey)
    for a in accounts:
        for k in ("opening", "money_in", "money_out", "closing"):
            a[k] = money(a[k])
        s = split.get(a["account_id"], {})
        for k in ("outside_in", "outside_out", "moved_in", "moved_out"):
            a[k] = money(s.get(k, ZERO))
        a["steps"] = steps.get(a["account_id"], [])
    money_in = sum((p["money_in"] for p in periods), ZERO)
    money_out = sum((p["money_out"] for p in periods), ZERO)

    def explain(rows, side):
        for r in rows:
            keys = [side + x["name"] for x in r["parts"]] if r.get("other") else [side + r["name"]]
            acc: Dict[str, Decimal] = {}
            n = set()
            for k in keys:
                for nm, v in detail.get(k, {}).items():
                    acc[nm] = acc.get(nm, ZERO) + v
                n |= count.get(k, set())
            r["accounts"] = [{"name": k, "amount": money(v)} for k, v in sorted(acc.items(), key=lambda kv: -kv[1])[:8]]
            r["transactions"] = len(n)
        return rows
    sources = explain(_fold(src, 6, "Everything else in"), "in:")
    uses = explain(_fold(use, 8, "Everything else out"), "out:")
    last = q1(conn, f"SELECT MAX(g.journal_date) d FROM fin_v_ledger g WHERE {base}", (entity_id,))["d"]
    return {"from": date_from, "to": date_to, "grain": grain, "last_activity": last, "opening": opening, "closing": opening + money_in - money_out,
            "money_in": money_in, "money_out": money_out, "transfers": sum((a["moved_in"] for a in accounts), ZERO),
            "periods": periods, "sources": sources, "uses": uses,
            "accounts": accounts, "years": ledger_years(conn, entity_id)}


def _account_split(conn, entity_id: str, date_from: dt.date, date_to: dt.date, bucket: str, base: str, tkey: str):
    """Each bank / cash account's movement, split into outside money and money moved between own accounts. Per
    transaction: what the accounts that rose and the accounts that fell have in common was only moved; the rest came
    from (or went) outside, shared over the accounts on that side in proportion."""
    rows = q(conn, f"""SELECT {tkey} AS t, g.account_id::text AS a, {bucket} AS p, SUM(g.debit-g.credit) AS net
                       FROM fin_v_ledger g WHERE {base} AND g.journal_date BETWEEN %s AND %s
                       GROUP BY 1, 2, 3 HAVING SUM(g.debit-g.credit) <> 0""", (entity_id, date_from, date_to))
    by_t: Dict[str, list] = {}
    split: Dict[str, Dict[str, Decimal]] = {}
    steps: Dict[str, Dict[Any, Decimal]] = {}
    for r in rows:
        r["net"] = Decimal(str(r["net"]))
        by_t.setdefault(r["t"], []).append(r)
        st = steps.setdefault(r["a"], {})
        st[r["p"]] = st.get(r["p"], ZERO) + r["net"]
    for lines in by_t.values():
        up = sum((l["net"] for l in lines if l["net"] > 0), ZERO)
        down = -sum((l["net"] for l in lines if l["net"] < 0), ZERO)
        shared = min(up, down)
        for l in lines:
            s = split.setdefault(l["a"], {k: ZERO for k in ("outside_in", "outside_out", "moved_in", "moved_out")})
            side, size, total = ("in", l["net"], up) if l["net"] > 0 else ("out", -l["net"], down)
            moved = size * shared / total
            s["moved_" + side] += moved
            s["outside_" + side] += size - moved
    return split, {a: [{"period": p, "net": money(v)} for p, v in sorted(d.items())] for a, d in steps.items()}


def ledger_years(conn, entity_id: str) -> list:
    """The years that have entries in the books, latest first (Sage history included) - for the charts' year picker."""
    return [r["y"] for r in q(conn, """SELECT DISTINCT EXTRACT(YEAR FROM journal_date)::int AS y FROM fin_v_ledger
                                       WHERE legal_entity_id=%s AND NOT hidden ORDER BY 1 DESC""", (entity_id,))]


def profit_trend(conn, entity_id: str, date_from: dt.date, date_to: dt.date) -> Dict[str, Any]:
    """Income, costs and profit over a period (by day up to ~3 months, by month beyond), what the income was made of and
    what the costs went on, and the same length of time just before to compare with. The same ledger lines as the
    income statement."""
    monthly = (date_to - date_from).days > 92
    bucket = "date_trunc('month', journal_date)::date" if monthly else "journal_date"
    where = """legal_entity_id=%s AND account_type IN ('REVENUE','EXPENSE') AND journal_type NOT IN ('CLOSING','OPENING')
               AND NOT hidden AND journal_date BETWEEN %s AND %s"""
    sums = """COALESCE(SUM(CASE WHEN account_type='REVENUE' THEN credit-debit END), 0) AS income,
              COALESCE(SUM(CASE WHEN subtype='COST_OF_SALES' THEN debit-credit END), 0) AS cost_of_sales,
              COALESCE(SUM(CASE WHEN account_type='EXPENSE' AND COALESCE(subtype,'')<>'COST_OF_SALES' THEN debit-credit END), 0) AS expenses"""

    def finish(r):
        for k in ("income", "cost_of_sales", "expenses"):
            r[k] = money(r[k])
        r["costs"] = r["cost_of_sales"] + r["expenses"]
        r["profit"] = r["income"] - r["costs"]
        return r
    rows = [finish(r) for r in q(conn, f"SELECT {bucket} AS period, {sums} FROM fin_v_ledger WHERE {where} GROUP BY 1 ORDER BY 1",
                                 (entity_id, date_from, date_to))]
    before_to = date_from - dt.timedelta(days=1)
    before_from = before_to - (date_to - date_from)
    if date_from.day == 1 and date_from.month == 1:  # a year (or the year so far) compares with the same dates last year
        before_from = date_from.replace(year=date_from.year - 1)
        before_to = date_to.replace(year=date_to.year - 1, day=28 if (date_to.month, date_to.day) == (2, 29) else date_to.day)
    before = finish(q1(conn, f"SELECT {sums}, COUNT(*) AS lines FROM fin_v_ledger WHERE {where}", (entity_id, before_from, before_to)))
    accounts = q(conn, f"""SELECT account_id::text AS account_id, account_code AS code, account_name AS name, account_type, subtype,
                                  SUM(CASE WHEN account_type='REVENUE' THEN credit-debit ELSE debit-credit END) AS amount
                           FROM fin_v_ledger WHERE {where} GROUP BY 1,2,3,4,5 HAVING SUM(debit-credit) <> 0 ORDER BY 6 DESC""",
                 (entity_id, date_from, date_to))
    for a in accounts:
        a["amount"] = money(a["amount"])
    total = {k: sum((r[k] for r in rows), ZERO) for k in ("income", "cost_of_sales", "expenses", "costs", "profit")}
    last = q1(conn, "SELECT MAX(journal_date) d FROM fin_v_ledger WHERE legal_entity_id=%s AND account_type='REVENUE' AND NOT hidden", (entity_id,))["d"]
    return {"from": date_from, "to": date_to, "grain": "month" if monthly else "day", "periods": rows, "totals": total,
            "before": {**before, "from": before_from, "to": before_to}, "last_activity": last,
            "income_accounts": [a for a in accounts if a["account_type"] == "REVENUE"],
            "cost_accounts": [a for a in accounts if a["account_type"] == "EXPENSE"],
            "years": ledger_years(conn, entity_id)}
