"""Lab and Scancare results as a PDF (item 4.3): the same report the app prints (services/result_reports.py), on the
Royan or Scancare letterhead, for emailing to the patient.
"""
from __future__ import annotations

import io
import os
import re
from typing import Any, Dict, List

from reportlab.lib import colors
from reportlab.lib.enums import TA_CENTER, TA_JUSTIFY, TA_LEFT, TA_RIGHT
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
from reportlab.lib.units import mm
from reportlab.platypus import Image, Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

ASSETS = os.path.join(os.path.dirname(os.path.dirname(__file__)), "assets")


def brand_of(company: Any) -> Dict[str, str]:
    """The letterhead a report prints on, from the companies list (Settings > Hospital identity): name, address, one
    phone, the email and the website on one line, the logo and the colour of the rule under it."""
    from src.services import companies
    c = companies.letterhead(company)
    lines = c.get("contacts") or []
    phone = next((x for x in lines if re.fullmatch(r"[+\d][\d ()-]{6,}", x)), lines[0] if lines else "")
    rest = [x for x in lines if "@" in x or x.lower().startswith(("www.", "http"))]
    return {"logo": c.get("logo") or "", "name": c["name"], "address": c.get("address") or "",
            "contacts": " · ".join(x for x in [phone, *rest] if x), "colour": c.get("colour") or "#0A1F45"}


def _logo(logo: str) -> Any:
    """An uploaded picture (data: URL), or the file of that name in the app's assets."""
    if logo.startswith("data:image/"):
        import base64
        return io.BytesIO(base64.b64decode(logo.split(",", 1)[1]))
    path = os.path.join(ASSETS, os.path.basename(logo)) if logo else ""
    return path if path and os.path.exists(path) else None


_ss = getSampleStyleSheet()
S = {
    "small": ParagraphStyle("small", parent=_ss["Normal"], fontSize=8, leading=10),
    "cell": ParagraphStyle("cell", parent=_ss["Normal"], fontSize=8.5, leading=10.5),
    "cellb": ParagraphStyle("cellb", parent=_ss["Normal"], fontSize=8.5, leading=10.5, fontName="Helvetica-Bold"),
    "head": ParagraphStyle("head", parent=_ss["Normal"], fontSize=11, leading=14, fontName="Helvetica-Bold", alignment=TA_CENTER,
                           spaceBefore=6, spaceAfter=4),
    "test": ParagraphStyle("test", parent=_ss["Normal"], fontSize=9, leading=12, fontName="Helvetica-Bold", spaceBefore=4),
    "body": ParagraphStyle("body", parent=_ss["Normal"], fontSize=9, leading=12.5),
    "label": ParagraphStyle("label", parent=_ss["Normal"], fontSize=9, leading=12, fontName="Helvetica-Bold", spaceBefore=6),
}


def _esc(v: Any) -> str:
    return (str(v) if v is not None else "").replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")


def _para(text: Any, style: str = "body") -> Paragraph:
    return Paragraph(_esc(text).replace("\n", "<br/>"), S[style])


_ALIGN = {"left": TA_LEFT, "center": TA_CENTER, "right": TA_RIGHT, "justify": TA_JUSTIFY}


def _rich_table(rows: List[Any]) -> List[Any]:
    from src.services import rich_text
    n = max((sum(span for _, span in r) for r in rows), default=0)
    if not n:
        return []
    data, style = [], [("GRID", (0, 0), (-1, -1), 0.4, colors.grey), ("VALIGN", (0, 0), (-1, -1), "TOP"),
                       ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#F2F4F7")), ("TOPPADDING", (0, 0), (-1, -1), 2), ("BOTTOMPADDING", (0, 0), (-1, -1), 2)]
    for y, row in enumerate(rows):
        line: List[Any] = []
        for x, (cell, span) in enumerate(row):
            if span > 1:
                style.append(("SPAN", (len(line), y), (len(line) + span - 1, y)))
            line += [_para(rich_text.to_plain(cell), "cellb" if not y or not x else "cell")] + [""] * (span - 1)
        data.append(line + [""] * (n - len(line)))
    first = 40 * mm
    t = Table(data, colWidths=[first] + [(180 * mm - first) / (n - 1)] * (n - 1) if n > 1 else [180 * mm])
    t.setStyle(TableStyle(style))
    return [Spacer(1, 1.5 * mm), t, Spacer(1, 1.5 * mm)]


def _rich_paras(text: Any) -> List[Any]:
    """Report text as written: bold / italic / underline / alignment / lists from the report editor kept; plain text as before."""
    from src.services import rich_text
    if not rich_text.is_rich(str(text or "")):
        return [_para(text)]
    out: List[Any] = []
    tables = rich_text.TABLE.findall(str(text))
    if tables:      # twins, triplets: a column for each baby
        parts = rich_text.TABLE.split(str(text))
        for i, part in enumerate(parts):
            if rich_text.to_plain(part).strip():
                out += _rich_paras(part.strip("\n"))
            if i < len(tables):
                out += _rich_table(rich_text.table_rows(rich_text.sanitize(tables[i]) or ""))
        return out
    for markup, align in rich_text.to_reportlab(str(text)):
        style = ParagraphStyle(f"rich-{align}", parent=S["body"], alignment=_ALIGN.get(align, TA_LEFT))
        try:
            out.append(Paragraph(markup, style))
        except Exception:      # markup ReportLab will not take: the words, unformatted
            out.append(Paragraph(_esc(rich_text.to_plain(markup)).replace("\n", "<br/>"), style))
    return out or [_para(rich_text.to_plain(str(text)))]


def _letterhead(brand: Dict[str, str]) -> List[Any]:
    logo = _logo(brand["logo"])
    left: Any = _para(brand["name"], "cellb")
    if logo is not None:
        try:
            img = Image(logo)
            ratio = img.imageWidth / float(img.imageHeight or 1)
            img.drawHeight = 16 * mm
            img.drawWidth = min(60 * mm, 16 * mm * ratio)
            left = img
        except Exception:
            pass
    t = Table([[left, Paragraph(f"{_esc(brand['address'])}<br/>{_esc(brand['contacts'])}", S["small"])]],
              colWidths=[70 * mm, 110 * mm])
    t.setStyle(TableStyle([("VALIGN", (0, 0), (-1, -1), "MIDDLE"), ("ALIGN", (1, 0), (1, 0), "RIGHT"),
                           ("LINEBELOW", (0, 0), (-1, 0), 2, colors.HexColor(brand["colour"])),
                           ("BOTTOMPADDING", (0, 0), (-1, -1), 6)]))
    return [t, Spacer(1, 4 * mm)]


def _patient(r: Dict[str, Any]) -> Table:
    rows = [
        ("Patient", r.get("patient_name"), "Patient ID", r.get("patient_id")),
        ("Age / Gender", r.get("age_gender"), "Request no.", r.get("request_no")),
        ("Referred by", r.get("ref_by"), "Sample received" if r.get("kind") == "lab" else "Date", r.get("sample_received")),
        ("Diagnosis", r.get("provisional_diagnosis"), "Printed", r.get("printed_at")),
    ]
    data = [[_para(a, "cellb"), _para(b or "-", "cell"), _para(c, "cellb"), _para(d or "-", "cell")] for a, b, c, d in rows]
    t = Table(data, colWidths=[27 * mm, 63 * mm, 30 * mm, 60 * mm])
    t.setStyle(TableStyle([("BOX", (0, 0), (-1, -1), 0.5, colors.grey), ("VALIGN", (0, 0), (-1, -1), "TOP"),
                           ("BACKGROUND", (0, 0), (0, -1), colors.HexColor("#F2F4F7")),
                           ("BACKGROUND", (2, 0), (2, -1), colors.HexColor("#F2F4F7"))]))
    return t


def _lab_body(r: Dict[str, Any]) -> List[Any]:
    out: List[Any] = []
    for sec in r.get("sections") or []:
        out.append(_para(sec["heading"], "head"))
        for t in sec["tests"]:
            out.append(_para(t["test_name"] + (f"  ({str(t['priority']).upper()})" if t.get("priority") else ""), "test"))
            detail = "   ·   ".join(x for x in (
                t.get("specimen") and f"Specimen: {t['specimen']}", t.get("collected_at") and f"Collected: {t['collected_at']}",
                t.get("reported_at") and f"Reported: {t['reported_at']}" + (f" by {t['reported_by']}" if t.get("reported_by") else ""),
                t.get("verified_at") and f"Verified: {t['verified_at']}" + (f" by {t['verified_by']}" if t.get("verified_by") else ""))
                if x)
            if detail:
                out.append(_para(detail, "small"))
            if not t["resulted"]:
                out.append(_para("Result not ready yet.", "small"))
                continue
            data = [[_para("Parameter", "cellb"), _para("Result", "cellb"), _para("Flag", "cellb"), _para("Units", "cellb"),
                     _para("Reference range", "cellb")]]
            flagged, heads = [], []
            prev = None
            for row in t["rows"]:
                if row.get("section") and row["section"] != prev:       # Macroscopy / Microscopy / Culture ...
                    heads.append(len(data))
                    data.append([_para(str(row["section"]).upper(), "cellb"), "", "", "", ""])
                prev = row.get("section")
                flag = {"H": "H", "L": "L", "C": "C", "A": "A"}.get(row.get("flag") or "", "")
                value = _esc(row.get("value"))
                if row.get("comment"):
                    value += f"<br/><i>{_esc(row['comment'])}</i>"
                data.append([_para(row.get("name"), "cell"), Paragraph(value, S["cellb" if flag else "cell"]),
                             _para(flag, "cellb"), _para(row.get("unit"), "cell"), _para(row.get("range"), "cell")])
                if flag:
                    flagged.append(len(data) - 1)
            tb = Table(data, colWidths=[62 * mm, 40 * mm, 12 * mm, 26 * mm, 40 * mm], repeatRows=1)
            style = [("LINEBELOW", (0, 0), (-1, 0), 0.75, colors.black), ("VALIGN", (0, 0), (-1, -1), "TOP"),
                     ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#F2F4F7")),
                     ("LINEBELOW", (0, 1), (-1, -1), 0.25, colors.HexColor("#DDDDDD"))]
            style += [s for i in heads for s in (("SPAN", (0, i), (-1, i)), ("LINEBELOW", (0, i), (-1, i), 0.5, colors.grey))]
            style += [("TEXTCOLOR", (1, i), (2, i), colors.HexColor("#B42318")) for i in flagged]
            tb.setStyle(TableStyle(style))
            out.append(tb)
            if t.get("notes"):
                out.append(_para("Comment: " + " ".join(t["notes"]), "small"))
            if t.get("amended"):
                out.append(_para("This result was amended after verification"
                                 + (f": {t['amendment_reason']}" if t.get("amendment_reason") else "."), "small"))
    out += [Spacer(1, 2 * mm), _para("Flags: H = above the reference range · L = below · A = abnormal finding · C = critical value", "small")]
    if r.get("note"):
        out += [Spacer(1, 3 * mm), _para(r["note"], "small")]
    return out


def _scan_body(r: Dict[str, Any]) -> List[Any]:
    out: List[Any] = [_para(r.get("heading"), "head"), _para(r.get("test_name"), "test")]
    if r.get("clinical_indication"):
        out += [_para("Clinical indication", "label"), _para(r["clinical_indication"])]
    for label, key in (("Report", "report"), ("Findings", "findings"), ("Impression", "impression")):
        if r.get(key):
            out += [_para(label, "label")] + _rich_paras(r[key])
    if r.get("reported_at"):
        out += [Spacer(1, 2 * mm), _para(f"Reported {r['reported_at']}", "small")]
    return out


def render(report: Dict[str, Any]) -> bytes:
    """The report dict from result_reports.lab_report / scan_report -> PDF bytes."""
    brand = brand_of(report.get("company"))
    buf = io.BytesIO()
    doc = SimpleDocTemplate(buf, pagesize=A4, leftMargin=15 * mm, rightMargin=15 * mm, topMargin=12 * mm, bottomMargin=15 * mm,
                            title=f"{brand['name']} report - {report.get('patient_name', '')}", author=brand["name"])
    story: List[Any] = _letterhead(brand) + [_patient(report), Spacer(1, 3 * mm)]
    story += _lab_body(report) if report.get("kind") == "lab" else _scan_body(report)
    sig = report.get("signatories") or []
    if sig:
        cells = [_para(f"{s.get('name', '')}\n{s.get('title') or s.get('role') or ''}".strip(), "small") for s in sig]
        imgs = [_sig_image(s.get("signature")) for s in sig]
        widths = [180 * mm / len(cells)] * len(cells)
        if any(imgs):   # the signer's own signature above the line (walkthrough, 9 Dec 2026)
            t = Table([[i or "" for i in imgs], cells], colWidths=widths)
            t.setStyle(TableStyle([("LINEABOVE", (0, 1), (-1, 1), 0.5, colors.grey), ("TOPPADDING", (0, 0), (-1, -1), 2),
                                   ("VALIGN", (0, 0), (-1, 0), "BOTTOM")]))
            story += [Spacer(1, 6 * mm), t]
        else:
            t = Table([cells], colWidths=widths)
            t.setStyle(TableStyle([("LINEABOVE", (0, 0), (-1, 0), 0.5, colors.grey), ("TOPPADDING", (0, 0), (-1, -1), 4)]))
            story += [Spacer(1, 10 * mm), t]
    doc.build(story)
    return buf.getvalue()


def _sig_image(data_url: Any) -> Any:
    """A signature data URL -> a small left-aligned reportlab image, or None."""
    if not data_url or "," not in str(data_url):
        return None
    try:
        import base64
        from reportlab.lib.utils import ImageReader
        from reportlab.platypus import Image as RLImage
        raw = base64.b64decode(str(data_url).split(",", 1)[1])
        w, h = ImageReader(io.BytesIO(raw)).getSize()
        height = 14 * mm
        img = RLImage(io.BytesIO(raw), width=min(50 * mm, height * (w / h if h else 3)), height=height)
        img.hAlign = "LEFT"
        return img
    except Exception:
        return None
