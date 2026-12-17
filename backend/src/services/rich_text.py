"""Formatted report text (11 Dec 2026) - the server side of SynbotUI's lib/rich-text.ts.

A report section with no formatting is plain text; one with bold / italic / underline / alignment / lists is a small
piece of HTML. In formatted text a raw newline is a line break (sections are joined with "\n", e.g. "FINDINGS:").
Here: tell the two apart, clean what is saved (formatting tags only), turn it into plain text for readers that want
words (discharge summary, AI context, templates) and into ReportLab markup for the PDF.
"""
from __future__ import annotations

import html
import re
from html.parser import HTMLParser
from typing import List, Optional, Tuple

_RICH = re.compile(r"</?(b|strong|i|em|u|s|strike|p|div|br|ul|ol|li|span|font|h[1-4]|blockquote|sub|sup|table|tbody|tr|td|th)\b[^>]*>", re.I)
_ALLOWED = {"b", "strong", "i", "em", "u", "s", "strike", "p", "div", "br", "ul", "ol", "li", "span", "font",
            "h1", "h2", "h3", "h4", "blockquote", "sub", "sup", "table", "tbody", "tr", "td", "th"}
_DROP = {"script", "style", "iframe", "object", "embed", "template", "head", "title", "meta", "link", "xml"}
_STYLE_OK = {
    "text-align": re.compile(r"^(left|right|center|justify)$"),
    "font-weight": re.compile(r"^(bold|bolder|normal|[1-9]00)$"),
    "font-style": re.compile(r"^(italic|normal)$"),
    "text-decoration": re.compile(r"^(underline|line-through|none)(\s+(underline|line-through))?$"),
    "text-decoration-line": re.compile(r"^(underline|line-through|none)(\s+(underline|line-through))?$"),
    "font-size": re.compile(r"^(\d{1,2}(\.\d)?(px|pt|em|rem)|x-small|small|medium|large|x-large)$"),
    "margin-left": re.compile(r"^\d{1,3}px$"),
    "padding-left": re.compile(r"^\d{1,3}px$"),
}
_VOID = {"br"}


def is_rich(s: Optional[str]) -> bool:
    return bool(s) and bool(_RICH.search(s))


def _clean_attrs(tag: str, attrs) -> str:
    out = []
    for k, v in attrs:
        k = (k or "").lower()
        v = v or ""
        if k == "style":
            decls = []
            for d in v.split(";"):
                if ":" in d:
                    p, val = (x.strip().lower() for x in d.split(":", 1))
                    if p in _STYLE_OK and _STYLE_OK[p].match(val):
                        decls.append(f"{p}: {val}")
            if decls:
                out.append(f'style="{html.escape("; ".join(decls))}"')
        elif k == "colspan" and tag in ("td", "th") and re.fullmatch(r"[1-9]", v):
            out.append(f'colspan="{v}"')
        elif k == "align" and v.lower() in ("left", "right", "center", "justify"):
            out.append(f'align="{v.lower()}"')
        elif k == "size" and tag == "font" and re.fullmatch(r"[1-7]", v):
            out.append(f'size="{v}"')
    return (" " + " ".join(out)) if out else ""


class _Sanitizer(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=False)
        self.out: List[str] = []
        self.drop = 0
        self.open: List[str] = []

    def handle_starttag(self, tag, attrs):
        if tag in _DROP:
            self.drop += 1
            return
        if self.drop or tag not in _ALLOWED:
            return
        self.out.append(f"<{tag}{_clean_attrs(tag, attrs)}>")
        if tag not in _VOID:
            self.open.append(tag)

    def handle_startendtag(self, tag, attrs):
        if not self.drop and tag in _VOID:
            self.out.append("<br>")

    def handle_endtag(self, tag):
        if tag in _DROP:
            self.drop = max(0, self.drop - 1)
            return
        if self.drop or tag not in _ALLOWED or tag in _VOID or tag not in self.open:
            return
        while self.open:                      # close anything left open inside it
            t = self.open.pop()
            self.out.append(f"</{t}>")
            if t == tag:
                break

    def handle_data(self, data):
        if not self.drop:
            self.out.append(html.escape(data, quote=False))

    def handle_entityref(self, name):
        if not self.drop:
            self.out.append(f"&{name};")

    def handle_charref(self, name):
        if not self.drop:
            self.out.append(f"&#{name};")


def sanitize(s: Optional[str]) -> Optional[str]:
    """Saved report text: plain text untouched; formatted text keeps formatting tags and safe styles only."""
    if not s or not is_rich(s):
        return s
    p = _Sanitizer()
    p.feed(s)
    p.close()
    return "".join(p.out) + "".join(f"</{t}>" for t in reversed(p.open))


TABLE = re.compile(r"<table\b.*?</table>", re.I | re.S)


def table_rows(markup: str) -> List[List[Tuple[str, int]]]:
    """A table as rows of (cell markup, columns it spans)."""
    return [[(c.group(2).strip(), int((re.search(r'colspan="(\d)"', c.group(1)) or [0, 1])[1]))
             for c in re.finditer(r"<t[dh]\b([^>]*)>(.*?)</t[dh]>", row, re.I | re.S)]
            for row in re.findall(r"<tr\b[^>]*>(.*?)</tr>", markup, re.I | re.S)]


def _table_words(markup: str) -> str:
    words = lambda c: re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", c)).strip()
    out = []
    for row in table_rows(markup):
        cells = [words(c) for c, _ in row]
        if cells:
            out.append((f"{cells[0]}: " if cells[0] else "") + (" " * 8).join(cells[1:]))
    return "\n".join(out)


def to_plain(s: Optional[str]) -> str:
    """The words, with line breaks for paragraphs and bullets for list items."""
    t = s or ""
    if not is_rich(t):
        return html.unescape(t)
    t = TABLE.sub(lambda m: "\n" + _table_words(m.group(0)) + "\n", t)
    t = t.replace("\n", "<br>")
    t = re.sub(r"<br\s*/?>", "\n", t, flags=re.I)
    t = re.sub(r"<li\b[^>]*>", "\n• ", t, flags=re.I)
    t = re.sub(r"</(p|div|h[1-4]|blockquote|li|ul|ol)>", "\n", t, flags=re.I)
    t = html.unescape(re.sub(r"<[^>]+>", "", t))
    return re.sub(r"\n{3,}", "\n\n", t).strip()


_RL_TAGS = {"b": "b", "strong": "b", "i": "i", "em": "i", "u": "u", "s": "strike", "strike": "strike", "sub": "sub", "sup": "super"}
_FONT_SIZE = {"1": 7, "2": 8, "3": 9, "4": 11, "5": 13, "6": 16, "7": 20}


class _ToReportLab(HTMLParser):
    """Formatted text -> [(paragraph markup, alignment)] for ReportLab: one paragraph per block, inline tags mapped."""

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.blocks: List[Tuple[str, str]] = []
        self.cur: List[str] = []
        self.align: List[str] = ["left"]
        self.inline: List[Optional[str]] = []
        self.lists: List[List] = []           # [kind, counter]

    def _flush(self):
        text = "".join(self.cur).strip()
        if text and text not in ("<br/>",):
            self.blocks.append((text, self.align[-1]))
        self.cur = []

    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        if tag in ("p", "div", "h1", "h2", "h3", "h4", "blockquote", "li", "ul", "ol"):
            self._flush()
            m = re.search(r"text-align:\s*(left|right|center|justify)", a.get("style") or "")
            self.align.append((m.group(1) if m else (a.get("align") or "")).lower() or self.align[-1])
            if tag in ("ul", "ol"):
                self.lists.append([tag, 0])
            elif tag == "li" and self.lists:
                self.lists[-1][1] += 1
                lead = "&nbsp;" * 4 * (len(self.lists) - 1)
                self.cur.append(lead + ("• " if self.lists[-1][0] == "ul" else f"{self.lists[-1][1]}. "))
            elif tag.startswith("h"):
                self.cur.append("<b>")
            return
        if tag == "br":
            self.cur.append("<br/>")
            return
        rl = _RL_TAGS.get(tag)
        style = a.get("style") or ""
        if not rl and tag == "span":
            rl = "b" if re.search(r"font-weight:\s*(bold|[6-9]00)", style) else "i" if "italic" in style \
                else "u" if "underline" in style else None
        if not rl and tag == "font" and a.get("size") in _FONT_SIZE:
            self.cur.append(f'<font size="{_FONT_SIZE[a["size"]]}">')
            self.inline.append("font")
            return
        if rl:
            self.cur.append(f"<{rl}>")
        self.inline.append(rl)

    def handle_endtag(self, tag):
        if tag in ("p", "div", "h1", "h2", "h3", "h4", "blockquote", "li", "ul", "ol"):
            if tag.startswith("h"):
                self.cur.append("</b>")
            self._flush()
            if len(self.align) > 1:
                self.align.pop()
            if tag in ("ul", "ol") and self.lists:
                self.lists.pop()
            return
        if tag in _ALLOWED and tag not in _VOID and self.inline:
            rl = self.inline.pop()
            if rl:
                self.cur.append(f"</{rl}>")

    def handle_data(self, data):
        self.cur.append(html.escape(data, quote=False))


def to_reportlab(s: str) -> List[Tuple[str, str]]:
    """[(ReportLab paragraph markup, 'left' | 'center' | 'right' | 'justify')] for a formatted section."""
    p = _ToReportLab()
    p.feed(sanitize(s.replace("\r\n", "\n").replace("\n", "<br>")) or "")
    p.close()
    while p.inline:
        rl = p.inline.pop()
        if rl:
            p.cur.append(f"</{rl}>")
    p._flush()
    return p.blocks
