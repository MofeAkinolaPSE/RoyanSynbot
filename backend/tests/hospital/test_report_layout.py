"""Reports laid out as standard reports (client, 29 Dec 2026): the letterhead with the logo on every page, months written
out and thousands with commas in the tables, key figures as boxes, charts as pictures."""
import io

import docx

from src.services.report_charts import stacked_bars
from src.services.word_export import Doc, markdown_docx, tidy_cell


def test_figures_read_as_a_reader_expects():
    assert tidy_cell("2026-01") == "Jan 2026"
    assert tidy_cell("3295") == "3,295"
    assert tidy_cell("2026", "Year") == "2026"
    assert tidy_cell("₦84,951,233.00") == "₦84,951,233.00"
    assert tidy_cell("12") == "12"


def test_a_report_has_the_letterhead_and_tidy_tables():
    md = "# Annual report\n\n## Billing\n\n| Month | Total billed | Patients seen |\n|---|---|---|\n| 2026-01 | ₦10.00 | 2303 |\n| Total | ₦10.00 | 2303 |\n"
    d = docx.Document(io.BytesIO(markdown_docx(md, "Annual report", kind="Annual")))
    header = d.sections[0].header
    words = " ".join(p.text for t in header.tables for c in t.rows[0].cells for p in c.paragraphs)
    assert "Annual" in words and words.strip()
    assert len(header._element.xpath(".//a:blip")) == 1            # the logo
    body = d.tables[0]
    assert [c.text for c in body.rows[1].cells] == ["Jan 2026", "₦10.00", "2,303"]
    assert any(r.bold for r in body.rows[-1].cells[0].paragraphs[0].runs)     # the total row stands out


def test_key_figures_and_a_chart():
    d = Doc("Activity", kind="Activity report")
    d.tiles([("Visits", "3,295", "2,303 patients seen"), ("Deliveries", "44")])
    png = stacked_bars(["Jan 26", "Feb 26"], [("Private", "#2563EB", [10, 20]), ("HMO", "#F97316", [5, 0])], "Visits", totals=[14, 20])
    assert png[:8] == b"\x89PNG\r\n\x1a\n"
    d.image(png, 16)
    out = docx.Document(io.BytesIO(d.bytes()))
    assert "3,295" in out.tables[0].rows[0].cells[0].text and len(out.inline_shapes) == 1
