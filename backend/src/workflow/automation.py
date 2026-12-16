"""
Automated Workflow Scheduler
Implements scheduled triggers for workflow automation loops.
Runs periodic checks and triggers appropriate workflows.
"""
from __future__ import annotations

import asyncio
import logging
from datetime import datetime, timedelta
from typing import Any, Dict, List, Optional

from src.db import db
from src.fin.db import q, tx
from src.workflow.credit_risk import apply_credit_action, is_customer_flagged

logger = logging.getLogger(__name__)

# Configuration for automation thresholds
AUTOMATION_CONFIG = {
    "low_stock_threshold": 10,  # Trigger replenishment below this qty
    "expiry_warning_days": 30,  # Create promotion if expiring within X days
    "auto_promotion_discount": 15.0,  # Default discount % for expiry promotions
    "ar_aging_critical_days": 90,  # Flag customer if AR > X days
    "ar_aging_warning_days": 60,  # Warn if AR > X days
    "scheduler_interval_minutes": 5,  # How often to run checks
}


class WorkflowAutomation:
    """
    Automated workflow triggers that detect conditions and initiate actions.
    """

    def __init__(self):
        self._running = False
        self._task: Optional[asyncio.Task] = None

    async def start(self):
        """Start the automation scheduler."""
        if self._running:
            return
        self._running = True
        self._task = asyncio.create_task(self._run_loop())
        logger.info("Workflow automation scheduler started")

    async def stop(self):
        """Stop the automation scheduler."""
        self._running = False
        if self._task:
            self._task.cancel()
            try:
                await self._task
            except asyncio.CancelledError:
                pass
        logger.info("Workflow automation scheduler stopped")

    async def _run_loop(self):
        """Main scheduler loop."""
        interval = AUTOMATION_CONFIG["scheduler_interval_minutes"] * 60
        while self._running:
            try:
                await asyncio.to_thread(self._run_all_checks)
            except Exception as e:
                logger.exception(f"Automation check failed: {e}")
            await asyncio.sleep(interval)

    def _run_all_checks(self):
        """Run all automation checks (synchronous — offloaded to a thread by the caller)."""
        logger.debug("Running workflow automation checks...")

        # 1. Check for low stock and trigger replenishment
        self._check_low_stock()

        # (A third check, discounting near-expiry drugs, was removed on 16 Dec 2026: it read 590,000 records every five
        # minutes, never recognised a date, and wrote to a table that does not exist. Pharmacy's Expiring Soon card does this.)
        # 2. Check for AR aging and flag credit risks
        self._check_credit_risk()

        logger.debug("Workflow automation checks completed")

    def _check_low_stock(self):
        """
        Check for low stock items and trigger replenishment.
        Creates replenishment orders for items below threshold.

        Batched: 1 query to list candidates + 1 query to check existing
        replenishment requests + 1 bulk insert, regardless of how many
        prescriptions are pending — instead of 2 queries per item.
        """
        try:
            threshold = AUTOMATION_CONFIG["low_stock_threshold"]

            # Query pharmacy prescriptions pending dispensing
            # One row per drug, picked by the database. This check runs every five minutes and used to read every pending
            # prescription ever imported (about 289,000) into the app, which slowed everyone down (16 Dec 2026).
            with tx() as conn:
                items = q(conn, """SELECT DISTINCT ON (COALESCE(NULLIF(drug_code, ''), drug_name))
                                          id, drug_name, drug_code, quantity::float8 AS quantity, unit
                                   FROM royan_prescriptions WHERE status = 'pending'
                                   ORDER BY COALESCE(NULLIF(drug_code, ''), drug_name), id""")
            if not items:
                return

            # Dedupe by SKU — only one replenishment request per SKU per cycle
            # (first occurrence wins, matching the old per-row behavior where
            # the first insert for a SKU made every later row see it as "already pending").
            candidates: Dict[str, Dict[str, Any]] = {}
            for item in items:
                sku = item.get("drug_code") or item.get("drug_name")
                if sku and sku not in candidates:
                    candidates[sku] = item

            if not candidates:
                return

            # One query for every SKU that already has a pending replenishment request
            existing = db.table("replenishment_requests").select("sku").eq(
                "status", "recommended"
            ).in_("sku", list(candidates.keys())).execute()
            existing_skus = {row.get("sku") for row in (existing.data or [])}

            new_requests = []
            for sku, item in candidates.items():
                if sku in existing_skus:
                    continue
                current = 0  # prescription is pending — treat as 0 stock consumed
                safety = item.get("quantity", threshold * 2)
                reorder_qty = max(safety - current, threshold * 2)
                new_requests.append({
                    "sku": sku,
                    "requested_qty": reorder_qty,
                    "status": "recommended",
                    "created_by": "auto_low_stock",
                    "notes": f"Auto-generated: stock {current} below threshold {threshold}",
                })

            if new_requests:
                db.table("replenishment_requests").insert(new_requests).execute()
                for req in new_requests:
                    logger.info(f"Auto-replenishment created: {req['sku']} qty={req['requested_qty']}")

        except Exception as e:
            logger.error(f"Low stock check failed: {e}")

    def _check_credit_risk(self):
        """
        Check AR aging and flag credit risk customers.
        Automatically adjusts credit limits for risky customers.
        """
        try:
            critical_days = AUTOMATION_CONFIG["ar_aging_critical_days"]
            warning_days = AUTOMATION_CONFIG["ar_aging_warning_days"]
            
            # Query hospital billing for outstanding patient balances
            # Synbot's own bills only: the 247,000 imported from Hope are left in the database, not read and then skipped
            with tx() as conn:
                rows = q(conn, """SELECT patient_id, bill_number, patient_balance::float8 AS patient_balance, billed_at, external_source
                                  FROM royan_billing WHERE patient_balance > 0 AND external_source IS DISTINCT FROM 'hope'""")

            # Group by patient
            customer_ar: Dict[str, Dict[str, Any]] = {}
            for row in rows:
                if row.get("external_source") == "hope":
                    continue
                cid = str(row.get("patient_id", ""))
                if not cid:
                    continue
                if cid not in customer_ar:
                    customer_ar[cid] = {
                        "name": f"Patient #{cid}",
                        "total_ar": 0,
                        "oldest_invoice": None,
                        "overdue_days": 0,
                    }
                
                amount = float(row.get("patient_balance", 0))
                customer_ar[cid]["total_ar"] += amount
                
                inv_date = row.get("billed_at")
                if inv_date:
                    try:
                        inv_dt = datetime.fromisoformat(str(inv_date).replace("Z", "+00:00"))
                        days_old = (datetime.utcnow().replace(tzinfo=inv_dt.tzinfo) - inv_dt).days
                        if days_old > customer_ar[cid]["overdue_days"]:
                            customer_ar[cid]["overdue_days"] = days_old
                            customer_ar[cid]["oldest_invoice"] = inv_date
                    except:
                        pass
            
            # Check each customer
            for cid, data in customer_ar.items():
                days = data["overdue_days"]
                
                if days >= critical_days:
                    # Critical - flag customer
                    if not is_customer_flagged(cid):
                        apply_credit_action(cid, "flagged", {
                            "reason": f"AR overdue {days} days",
                            "ar_amount": data["total_ar"],
                            "oldest_invoice": data["oldest_invoice"],
                            "trigger": "auto_ar_critical",
                        })
                        logger.warning(f"Customer {cid} flagged: AR overdue {days} days")
                        
                elif days >= warning_days:
                    # Warning - reduce credit limit
                    apply_credit_action(cid, "limit_reduce", {
                        "reason": f"AR overdue {days} days (warning)",
                        "ar_amount": data["total_ar"],
                        "trigger": "auto_ar_warning",
                    })
                    logger.info(f"Customer {cid} credit reduced: AR overdue {days} days")
                    
        except Exception as e:
            logger.error(f"Credit risk check failed: {e}")


# Singleton instance
_automation: Optional[WorkflowAutomation] = None


def get_workflow_automation() -> WorkflowAutomation:
    """Get or create the workflow automation singleton."""
    global _automation
    if _automation is None:
        _automation = WorkflowAutomation()
    return _automation


async def start_workflow_automation():
    """Start the workflow automation scheduler."""
    automation = get_workflow_automation()
    await automation.start()


async def stop_workflow_automation():
    """Stop the workflow automation scheduler."""
    automation = get_workflow_automation()
    await automation.stop()


# Manual trigger for testing
async def run_automation_checks_once():
    """Run all automation checks once (for testing/manual trigger)."""
    automation = get_workflow_automation()
    await asyncio.to_thread(automation._run_all_checks)
