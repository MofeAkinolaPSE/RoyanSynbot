"""Word (.docx) documents that keep their layout (tracker 7.2; staff meeting 1: "I exported one of our Word documents...
it was mumbled, it's just a straight line of text").

Why the old export broke: every report ends with the facts and tables it was written from, as markdown pipe tables,
and the old builder had no tables - each row came out as a line of "| a | b | c |". Here:
  * markdown pipe tables become real Word tables (header row shaded and repeated on every page, numbers right-aligned);
  * headings use Word's heading styles (so the navigation pane and a table of contents work), lists are real lists,
    a paragraph's wrapped lines stay one paragraph, block quotes are indented, **bold** / *italic* / _italic_ render;
  * every page has the hospital's letterhead and "Page n of m".

`markdown_docx` renders a report's text; `Doc` builds a document directly (the activity report, with no AI writing).
"""
from __future__ import annotations
from src.constants import client_name

import datetime as dt
import io
import re
from typing import Any, Iterable, List, Optional, Sequence

from docx import Document
from docx.enum.table import WD_TABLE_ALIGNMENT
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Cm, Pt, RGBColor

HOSPITAL = "Royan Hospital"     # fallback only: the papers print client_name()
INK = RGBColor(0x1F, 0x2A, 0x37)
ACCENT = RGBColor(0x1E, 0x3A, 0x5F)
GREEN = RGBColor(0x2D, 0x6A, 0x4F)
MUTED = RGBColor(0x6B, 0x72, 0x80)
HEAD_FILL = "DCE6F0"
BAND_FILL = "F5F7FA"
_NUM = re.compile(r"^[\s(₦$£€-]*[-+]?[\d,]+(\.\d+)?\s*(%|[kKmMbB])?\)?\s*$")


# ---------------------------------------------------------------------------
# Low-level helpers
# ---------------------------------------------------------------------------

def _shade(cell, fill: str) -> None:
    tc_pr = cell._tc.get_or_add_tcPr()
    shd = OxmlElement("w:shd")
    shd.set(qn("w:val"), "clear")
    shd.set(qn("w:color"), "auto")
    shd.set(qn("w:fill"), fill)
    tc_pr.append(shd)


def _repeat_header(row) -> None:
    tr_pr = row._tr.get_or_add_trPr()
    el = OxmlElement("w:tblHeader")
    el.set(qn("w:val"), "true")
    tr_pr.append(el)


def _no_split(row) -> None:
    tr_pr = row._tr.get_or_add_trPr()
    el = OxmlElement("w:cantSplit")
    el.set(qn("w:val"), "true")
    tr_pr.append(el)


def _widths(tbl, emus: Sequence[int]) -> None:
    """Fixed column widths that Word and LibreOffice both honour: fixed layout, the grid, and every cell."""
    tbl.autofit = False
    tbl_pr = tbl._tbl.tblPr
    layout = OxmlElement("w:tblLayout")
    layout.set(qn("w:type"), "fixed")
    tbl_pr.append(layout)
    for gc, w in zip(tbl._tbl.tblGrid.findall(qn("w:gridCol")), emus):
        gc.set(qn("w:w"), str(int(w / 635)))     # EMU -> twentieths of a point
    for row in tbl.rows:
        for cell, w in zip(row.cells, emus):
            cell.width = w


def _field(paragraph, code: str) -> None:
    """A Word field (PAGE, NUMPAGES) that Word fills in when the document is opened or printed."""
    run = paragraph.add_run()
    for kind, text in (("begin", None), (None, code), ("end", None)):
        if kind:
            el = OxmlElement("w:fldChar")
            el.set(qn("w:fldCharType"), kind)
        else:
            el = OxmlElement("w:instrText")
            el.set(qn("xml:space"), "preserve")
            el.text = f" {text} "
        run._r.append(el)
    run.font.size = Pt(8)
    run.font.color.rgb = MUTED


_INLINE = re.compile(r"(\*\*[^*]+?\*\*|__[^_]+?__|\*[^*\s][^*]*?\*|(?<![\w])_[^_\s][^_]*?_(?![\w])|`[^`]+?`)")


def runs(paragraph, text: str, size: float = 10.5, color: Optional[RGBColor] = None, bold: bool = False) -> None:
    """Inline markdown (**bold**, *italic*, _italic_, `code`) as Word runs."""
    text = re.sub(r"<br\s*/?>", "\n", str(text or ""))
    for part in _INLINE.split(text):
        if not part:
            continue
        b, i, t = bold, False, part
        if (part.startswith("**") and part.endswith("**")) or (part.startswith("__") and part.endswith("__")):
            b, t = True, part[2:-2]
        elif (part.startswith("*") and part.endswith("*")) or (part.startswith("_") and part.endswith("_")):
            i, t = True, part[1:-1]
        elif part.startswith("`") and part.endswith("`"):
            t = part[1:-1]
        r = paragraph.add_run(t)
        r.bold, r.italic = b or None, i or None
        r.font.size = Pt(size)
        if color is not None:
            r.font.color.rgb = color


# ---------------------------------------------------------------------------
# The document
# ---------------------------------------------------------------------------

class Doc:
    """A hospital document: A4, letterhead on every page, page numbers, real headings, lists and tables."""

    def __init__(self, title: str, subtitle: Optional[str] = None, kind: Optional[str] = None, landscape: bool = False):
        self.doc = Document()
        s = self.doc.sections[0]
        s.page_width, s.page_height = (Cm(29.7), Cm(21.0)) if landscape else (Cm(21.0), Cm(29.7))
        if landscape:
            from docx.enum.section import WD_ORIENT
            s.orientation = WD_ORIENT.LANDSCAPE
        s.left_margin = s.right_margin = Cm(2.0)
        s.top_margin, s.bottom_margin = Cm(2.2), Cm(2.0)
        s.header_distance = s.footer_distance = Cm(1.0)
        self.width = s.page_width - s.left_margin - s.right_margin

        st = self.doc.styles
        normal = st["Normal"]
        normal.font.name = "Calibri"
        normal.element.rPr.rFonts.set(qn("w:eastAsia"), "Calibri")
        normal.font.size = Pt(10.5)
        normal.font.color.rgb = INK
        normal.paragraph_format.space_after = Pt(6)
        normal.paragraph_format.line_spacing = 1.15
        for name, size, color in (("Title", 20, ACCENT), ("Heading 1", 15, ACCENT), ("Heading 2", 12.5, GREEN),
                                  ("Heading 3", 11, ACCENT), ("Heading 4", 10.5, INK)):
            h = st[name]
            h.font.name = "Calibri"
            h.font.size = Pt(size)
            h.font.color.rgb = color
            h.font.bold = True
            h.paragraph_format.space_before = Pt(12 if name != "Title" else 0)
            h.paragraph_format.space_after = Pt(4)
            h.paragraph_format.keep_with_next = True

        # letterhead and page numbers on every page
        hp = s.header.paragraphs[0]
        hp.text = ""
        runs(hp, client_name().upper(), size=9, color=ACCENT, bold=True)
        if kind:
            runs(hp, f"   ·   {kind}", size=8, color=MUTED)
        self._rule(hp)
        self.doc.styles["Footer"].font.size = Pt(8)
        self.doc.styles["Footer"].font.color.rgb = MUTED
        fp = s.footer.paragraphs[0]
        fp.alignment = WD_ALIGN_PARAGRAPH.CENTER
        runs(fp, f"{client_name()} · {title} · Page ", size=8, color=MUTED)
        _field(fp, "PAGE")
        runs(fp, " of ", size=8, color=MUTED)
        _field(fp, "NUMPAGES")

        t = self.doc.add_paragraph(style="Title")
        runs(t, title, size=20, color=ACCENT, bold=True)
        if subtitle:
            p = self.doc.add_paragraph()
            runs(p, subtitle, size=10, color=MUTED)
        p = self.doc.add_paragraph()
        runs(p, f"Prepared {dt.datetime.now():%d %B %Y}", size=8.5, color=MUTED)

    @staticmethod
    def _rule(paragraph) -> None:
        p_pr = paragraph._p.get_or_add_pPr()
        bdr = OxmlElement("w:pBdr")
        bottom = OxmlElement("w:bottom")
        for k, v in (("w:val", "single"), ("w:sz", "6"), ("w:space", "4"), ("w:color", "9CA3AF")):
            bottom.set(qn(k), v)
        bdr.append(bottom)
        p_pr.append(bdr)

    # blocks ---------------------------------------------------------------
    def heading(self, text: str, level: int = 1) -> None:
        self.doc.add_heading(re.sub(r"[*_`]", "", text).strip(), level=min(max(level, 1), 4))

    def paragraph(self, text: str, size: float = 10.5, color: Optional[RGBColor] = None, italic: bool = False) -> None:
        p = self.doc.add_paragraph()
        runs(p, f"_{text}_" if italic and text else text, size=size, color=color)

    def note(self, text: str) -> None:
        self.paragraph(text, size=8.5, color=MUTED)

    def bullet(self, text: str, numbered: bool = False, level: int = 0) -> None:
        style = "List Number" if numbered else "List Bullet"
        if level:
            style += f" {min(level + 1, 3)}"
        p = self.doc.add_paragraph(style=style)
        p.paragraph_format.space_after = Pt(2)
        runs(p, text)

    def quote(self, text: str) -> None:
        p = self.doc.add_paragraph()
        p.paragraph_format.left_indent = Cm(0.8)
        runs(p, text, color=MUTED)

    def rule(self) -> None:
        self._rule(self.doc.add_paragraph())

    def facts(self, pairs: Iterable[Sequence[Any]], columns: int = 2) -> None:
        """Label / value pairs as a borderless grid (two pairs per row)."""
        pairs = [(str(a), "" if b is None else str(b)) for a, b in pairs]
        if not pairs:
            return
        rows = (len(pairs) + columns - 1) // columns
        tbl = self.doc.add_table(rows=rows, cols=columns * 2)
        tbl.alignment = WD_TABLE_ALIGNMENT.CENTER
        for i, (label, value) in enumerate(pairs):
            r, c = divmod(i, columns)
            lc, vc = tbl.cell(r, c * 2), tbl.cell(r, c * 2 + 1)
            lc.text = vc.text = ""
            runs(lc.paragraphs[0], label, size=9, color=MUTED)
            runs(vc.paragraphs[0], value, size=10, bold=True)
            for cell in (lc, vc):
                cell.paragraphs[0].paragraph_format.space_after = Pt(1)
        self.doc.add_paragraph()

    def table(self, columns: Sequence[str], rows: Sequence[Sequence[Any]], title: Optional[str] = None,
              widths: Optional[Sequence[float]] = None, total_row: bool = False, size: float = 9) -> None:
        """A real Word table: shaded header repeated on each page, numbers right-aligned, light banding."""
        if title:
            self.heading(title, 3)
        cols = list(columns)
        if not cols:
            return
        def cell_of(r, i):
            return str(r[i] if i < len(r) and r[i] is not None else "").strip()
        # a column is numeric when every filled cell is a number ("-" / blank mean none and don't count either way)
        numeric = []
        for i in range(len(cols)):
            vals = [cell_of(r, i) for r in rows]
            vals = [v for v in vals if v not in ("", "-", "—", "–")]
            numeric.append(bool(vals) and all(_NUM.match(v) for v in vals))
        if not widths:   # text columns get room, number columns stay narrow
            widths = [1.0 if numeric[i] else min(3.5, max(1.6, max((len(cell_of(r, i)) for r in rows), default=8) / 9))
                      for i in range(len(cols))]
        tbl = self.doc.add_table(rows=1, cols=len(cols))
        tbl.style = "Table Grid"
        tbl.alignment = WD_TABLE_ALIGNMENT.CENTER
        hdr = tbl.rows[0]
        _repeat_header(hdr)
        for i, c in enumerate(cols):
            cell = hdr.cells[i]
            cell.text = ""
            _shade(cell, HEAD_FILL)
            p = cell.paragraphs[0]
            p.alignment = WD_ALIGN_PARAGRAPH.RIGHT if numeric[i] and i else WD_ALIGN_PARAGRAPH.LEFT
            runs(p, c, size=size, bold=True, color=ACCENT)
        for n, r in enumerate(rows):
            row = tbl.add_row()
            _no_split(row)
            last = total_row and n == len(rows) - 1
            for i in range(len(cols)):
                v = r[i] if i < len(r) else ""
                cell = row.cells[i]
                cell.text = ""
                if n % 2 == 1 and not last:
                    _shade(cell, BAND_FILL)
                p = cell.paragraphs[0]
                p.paragraph_format.space_after = Pt(0)
                p.alignment = WD_ALIGN_PARAGRAPH.RIGHT if numeric[i] and i else WD_ALIGN_PARAGRAPH.LEFT
                runs(p, "" if v is None else str(v), size=size, bold=last)
        _widths(tbl, [int(self.width * w / sum(widths[:len(cols)])) for w in widths[:len(cols)]])
        self.doc.add_paragraph().paragraph_format.space_after = Pt(2)

    def page_break(self) -> None:
        self.doc.add_page_break()

    # markdown ---------------------------------------------------------------
    def markdown(self, md: str, skip_title: Optional[str] = None) -> None:
        """Render a report's markdown: headings, paragraphs, lists, quotes, rules and pipe tables."""
        lines = (md or "").replace("\r\n", "\n").split("\n")
        i, para = 0, []

        def flush():
            if para:
                self.paragraph(" ".join(x.strip() for x in para))
                para.clear()

        while i < len(lines):
            raw = lines[i]
            s = raw.strip()
            if not s:
                flush(); i += 1; continue
            if s.startswith("|"):
                flush()
                block = []
                while i < len(lines) and lines[i].strip().startswith("|"):
                    block.append(lines[i].strip()); i += 1
                cells = [[c.strip() for c in b.strip("|").split("|")] for b in block]
                cells = [c for c in cells if not all(re.fullmatch(r":?-{2,}:?", x or "-") for x in c)]
                if cells:
                    self.table(cells[0], cells[1:])
                continue
            m = re.match(r"^(#{1,6})\s+(.*)$", s)
            if m:
                flush()
                level = len(m.group(1))
                if not (level == 1 and skip_title and m.group(2).strip() == skip_title.strip()):
                    self.heading(m.group(2), level)
                i += 1; continue
            if re.fullmatch(r"(-{3,}|\*{3,}|_{3,})", s):
                flush(); self.rule(); i += 1; continue
            if s.startswith(">"):
                flush()
                q = []
                while i < len(lines) and lines[i].strip().startswith(">"):
                    q.append(lines[i].strip().lstrip(">").strip()); i += 1
                self.quote(" ".join(q)); continue
            m = re.match(r"^(\s*)([-*•+]|\d+[.)])\s+(.*)$", raw)
            if m:
                flush()
                level = len(m.group(1).replace("\t", "  ")) // 2
                self.bullet(m.group(3), numbered=m.group(2)[0].isdigit(), level=level)
                i += 1; continue
            para.append(s); i += 1
        flush()

    def bytes(self) -> bytes:
        buf = io.BytesIO()
        self.doc.save(buf)
        return buf.getvalue()


def markdown_docx(md: str, title: str, subtitle: Optional[str] = None, kind: Optional[str] = None) -> bytes:
    """A report's markdown as a laid-out Word document (the first "# title" line becomes the document title)."""
    d = Doc(title, subtitle=subtitle, kind=kind)
    d.markdown(md, skip_title=title)
    return d.bytes()
