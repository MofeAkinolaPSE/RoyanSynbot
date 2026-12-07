"""Reports router — agent-powered intelligence report endpoints.

Endpoints:
  POST /reports/generate         — Run ReportGenerationAgent, return JSON narrative
  POST /reports/generate/docx    — Run ReportGenerationAgent, return .docx file
  GET  /reports/history          — List past stored reports from royan_report_memory
  GET  /reports/history/{id}     — Full report detail
"""
from __future__ import annotations

import io
import logging
from datetime import datetime
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field

from src.db import db
from src.middleware import verify_jwt

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/reports", tags=["reports"])


# ── Request / Response models ────────────────────────────────────────────────

class ReportRequest(BaseModel):
    report_type: Optional[str] = Field(
        None,
        description=(
            "Optional report type override. One of: deviation, maintenance, compliance, "
            "audit, financial, inventory, executive, sales, payroll, pl, ar_aging, frontdesk"
        ),
    )
    intent_text: Optional[str] = Field(
        None,
        description="Natural-language description of what report is needed. Used when report_type is absent.",
    )
    entity_id: Optional[str] = Field(
        None,
        description="Optional record id to scope the report to a single row instead of an aggregate "
                     "across recent rows — only honored by report_type entries that define id_column "
                     "(currently facility_audit, equipment_maintenance).",
    )


class ReportResponse(BaseModel):
    report_type: str
    section_title: str
    full_report: str
    findings: List[str]
    recommendations: List[str]
    quality_score: float
    rag_hits: int
    data_rows: int
    status: str


# ── DOCX builder ─────────────────────────────────────────────────────────────

def _build_report_docx(full_report: str, section_title: str, report_type: str) -> bytes:
    """A report's markdown as a laid-out Word document (services/word_export.py, 7.2): real tables, headings, lists,
    letterhead and page numbers. Every Word download goes through here."""
    try:
        from src.services.word_export import markdown_docx
    except ImportError:
        raise RuntimeError("python-docx is not installed on the server")
    return markdown_docx(full_report, section_title or "Report", kind=(report_type or "report").replace("_", " ").title())


# ── Endpoints ────────────────────────────────────────────────────────────────

@router.post("/generate", response_model=ReportResponse)
def generate_report(
    body: ReportRequest,
    _user: Dict[str, Any] = Depends(verify_jwt),
) -> ReportResponse:
    """
    Run the ReportGenerationAgent to produce a full narrative intelligence report.
    The agent auto-detects the report type from `intent_text` when `report_type`
    is not supplied.  Results are persisted to `royan_report_memory` if
    quality_score >= 7.
    """
    intent_text = body.intent_text or (
        f"generate {body.report_type} report" if body.report_type else "generate executive report"
    )

    try:
        from src.agent_registry import get_agent
        agent = get_agent("report_generation_agent", context={
            "intent_text": intent_text,
            "report_type": body.report_type,
            "entity_id": body.entity_id,
            "actor_id": "api_reports",
            "simulation": False,
            "enable_memory": True,
        })
        if agent is None:
            raise HTTPException(status_code=503, detail="ReportGenerationAgent not available")

        insight = agent.run()
    except HTTPException:
        raise
    except Exception as exc:
        logger.error(f"report generation failed: {exc}", exc_info=True)
        raise HTTPException(status_code=500, detail=f"Report generation failed: {exc}")

    metrics = insight.metrics or {}
    full_report: str = metrics.get("full_report", "")
    if not full_report and insight.findings:
        full_report = "\n".join(insight.findings)

    return ReportResponse(
        report_type=metrics.get("report_type", body.report_type or "executive"),
        section_title=metrics.get("section_title", "Intelligence Report"),
        full_report=full_report,
        findings=insight.findings or [],
        recommendations=insight.recommendations or [],
        quality_score=float(metrics.get("quality_score", 0.0)),
        rag_hits=int(metrics.get("rag_hits", 0)),
        data_rows=int(metrics.get("data_rows", 0)),
        status="success",
    )


def _run_agent(body: ReportRequest) -> tuple[str, str, str]:
    """Shared logic: run the agent, return (full_report, section_title, report_type)."""
    intent_text = body.intent_text or (
        f"generate {body.report_type} report" if body.report_type else "generate executive report"
    )
    try:
        from src.agent_registry import get_agent
        agent = get_agent("report_generation_agent", context={
            "intent_text": intent_text,
            "report_type": body.report_type,
            "entity_id": body.entity_id,
            "actor_id": "api_reports",
            "simulation": False,
            "enable_memory": True,
        })
        if agent is None:
            raise HTTPException(status_code=503, detail="ReportGenerationAgent not available")
        insight = agent.run()
    except HTTPException:
        raise
    except Exception as exc:
        logger.error(f"report agent failed: {exc}", exc_info=True)
        raise HTTPException(status_code=500, detail=f"Report generation failed: {exc}")

    metrics = insight.metrics or {}
    full_report: str = metrics.get("full_report", "") or "\n".join(insight.findings or [])
    section_title: str = metrics.get("section_title", "Intelligence Report")
    resolved_type: str = metrics.get("report_type", body.report_type or "executive")
    return full_report, section_title, resolved_type


@router.post("/generate/docx")
def generate_report_docx(
    body: ReportRequest,
    _user: Dict[str, Any] = Depends(verify_jwt),
) -> StreamingResponse:
    """
    Run the ReportGenerationAgent and return the result as a branded Word (.docx) document.
    The file is streamed for direct browser download.
    """
    full_report, section_title, report_type = _run_agent(body)

    try:
        docx_bytes = _build_report_docx(full_report, section_title, report_type)
    except RuntimeError as exc:
        raise HTTPException(status_code=501, detail=str(exc))

    filename = f"royan_{report_type}_report_{datetime.utcnow().strftime('%Y%m%d_%H%M')}.docx"
    return StreamingResponse(
        io.BytesIO(docx_bytes),
        media_type="application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


@router.get("/history/{report_id}/docx")
def report_detail_docx(
    report_id: str,
    _user: Dict[str, Any] = Depends(verify_jwt),
) -> StreamingResponse:
    """Download a previously stored report as a .docx file."""
    try:
        res = (
            db.table("royan_report_memory")
            .select("report_type, full_report, summary")
            .eq("id", report_id)
            .single()
            .execute()
        )
        if not res.data:
            raise HTTPException(status_code=404, detail="Report not found")
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Failed to fetch report: {exc}")

    row = res.data
    full_report: str = row.get("full_report") or row.get("summary", "No content available.")
    report_type: str = row.get("report_type", "report")
    section_title = report_type.replace("_", " ").title() + " Report"

    try:
        docx_bytes = _build_report_docx(full_report, section_title, report_type)
    except RuntimeError as exc:
        raise HTTPException(status_code=501, detail=str(exc))

    filename = f"royan_{report_type}_report_{report_id[:8]}.docx"
    return StreamingResponse(
        io.BytesIO(docx_bytes),
        media_type="application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


async def report_history(
    report_type: Optional[str] = Query(None, description="Filter by report type"),
    limit: int = Query(10, ge=1, le=100),
    _user: Dict[str, Any] = Depends(verify_jwt),
) -> Dict[str, Any]:
    """
    Return the most recent stored reports from royan_report_memory,
    ordered by quality score descending.
    """
    try:
        q = (
            db.table("royan_report_memory")
            .select("id, report_type, summary, quality_score, created_at")
            .order("created_at", desc=True)
            .limit(limit)
        )
        if report_type:
            q = q.eq("report_type", report_type)
        res = q.execute()
        return {"reports": res.data or []}
    except Exception as exc:
        logger.error(f"report history fetch failed: {exc}", exc_info=True)
        raise HTTPException(status_code=500, detail=f"Failed to fetch report history: {exc}")


@router.get("/history/{report_id}")
def report_detail(
    report_id: str,
    _user: Dict[str, Any] = Depends(verify_jwt),
) -> Dict[str, Any]:
    """Return the full narrative of a single stored report."""
    try:
        res = (
            db.table("royan_report_memory")
            .select("*")
            .eq("id", report_id)
            .single()
            .execute()
        )
        if not res.data:
            raise HTTPException(status_code=404, detail="Report not found")
        return res.data
    except HTTPException:
        raise
    except Exception as exc:
        logger.error(f"report detail fetch failed: {exc}", exc_info=True)
        raise HTTPException(status_code=500, detail=f"Failed to fetch report: {exc}")
