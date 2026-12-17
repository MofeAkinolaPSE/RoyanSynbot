"""Twins, triplets: one column for each baby (client, 17 Dec 2026).

Scancare's reports for more than one baby lined the babies up with runs of spaces, which never line up on screen or on
paper. Here those lines become a real table, when a template is opened and when a report is shown or printed; what is
stored from before is not rewritten. Two ways they were written:

    TWIN A          TWIN B                      TWIN A
    EFW: 800g       810g                        BPD = 5CM    20 WEEKS      FHR = 140BPM
    GA:  20 WEEKS   20 WEEKS                    TWIN B
                                                BPD = 5CM ...
"""
from __future__ import annotations

import html
import re
from typing import List, Optional, Tuple

from src.services.rich_text import is_rich

_BABY = r"(?:TWIN|TRIPLET|QUADRUPLET|BABY|FETUS|FOETUS)\s*[A-D1-4]"
_HEAD = re.compile(rf"^\s*{_BABY}(?:\s{{3,}}{_BABY}){{1,3}}\s*:?\s*$", re.I)
_ONE = re.compile(rf"^\s*({_BABY})\s*[:;]?\s*$", re.I)
_ROW = re.compile(r"^\s*([A-Z][A-Za-z /&()]{0,30}?)\s*(?::|=|-{2,})\s*(.*)$")
_MEASURES = (r"EFW|PLACENTA|FHR|HRT|FHB|GENDER|SEX|EGA|GA|EDD(?:\s*\((?:LMP|AUA|US|USS)\))?|LIQUOR(?: VOLUME)?|AFI|LMP|AUA|BPD|OFD|HC/AC|HC|AC|FL/AC|FL|CRL|CI"
             r"|PRESENTATION|LIE|POSITION|WEIGHT")
_KNOWN = re.compile(rf"^\s*({_MEASURES})(?![A-Za-z])\s*[:=]?\s*(.*)$", re.I)


def _table(heads: List[str], rows: List[Tuple[str, List[str]]]) -> str:
    esc = lambda s: html.escape(re.sub(r"\s{2,}", ", ", s.strip()), quote=False)
    out = "<tr><th></th>" + "".join(f"<th>{esc(h.upper())}</th>" for h in heads) + "</tr>"
    for label, cells in rows:
        if len(cells) == 1 and len(heads) > 1:
            body = f'<td colspan="{len(heads)}">{esc(cells[0])}</td>'
        else:
            body = "".join(f"<td>{esc(c)}</td>" for c in (cells + [""] * len(heads))[:len(heads)])
        out += f"<tr><th>{esc(label.upper())}</th>{body}</tr>"
    return f"<table><tbody>{out}</tbody></table>"


def _side_by_side(lines: List[str], i: int) -> Optional[Tuple[str, int]]:
    heads = [re.sub(r"\s+", " ", h) for h in re.findall(_BABY, lines[i], re.I)]
    n, rows, j = len(heads), [], i + 1
    while j < len(lines) and lines[j].strip():
        m = _ROW.match(lines[j])
        if not m:
            break
        label, rest = m.group(1), m.group(2).strip()
        again = re.split(rf"\s+{re.escape(label)}\s*(?::|=|-{{2,}})\s*", rest)      # "GA--20W    GA--21W": the label said each time
        cells = again if len(again) > 1 else re.split(r"\s{3,}|\t+", rest)
        if len(cells) > n or (len(cells) == 1 and not _KNOWN.match(label + ":")):
            break
        if len(cells) == 1 and "___" in cells[0]:      # a blank written once is filled in for each baby
            cells = cells * n
        rows.append((label, cells))
        j += 1
    return (_table(heads, rows), j) if rows else None


def _one_after_another(lines: List[str], i: int) -> Optional[Tuple[str, int]]:
    heads: List[str] = []
    found: List[dict] = []
    order: List[str] = []
    j = end = i
    while j < len(lines):
        m = _ONE.match(lines[j])
        if m:
            heads.append(re.sub(r"\s+", " ", m.group(1)))
            found.append({})
            j += 1
            continue
        parts = re.split(rf"\s{{2,}}(?=(?:{_MEASURES})(?![A-Za-z]))", lines[j].strip(), flags=re.I) if lines[j].strip() else []
        pairs = [_KNOWN.match(p) for p in parts]
        if not parts:
            if any(_ONE.match(x) for x in lines[j + 1:j + 2]):
                j += 1
                continue
            break
        if not heads or not all(pairs):
            break
        for p in pairs:
            label = re.sub(r"\s+", " ", p.group(1)).upper()
            before = found[-1].get(label)
            found[-1][label] = f"{before} {p.group(0).strip()}" if before else p.group(2)      # said twice: both are kept
            if label not in order:
                order.append(label)
        j += 1
        end = j
    if len(heads) < 2 or not all(found):
        return None
    return _table(heads, [(k, [f.get(k, "") for f in found]) for k in order]), end


def tidy(text: Optional[str]) -> Optional[str]:
    """The report with its babies in a table. Anything else comes back exactly as it is."""
    if not text or is_rich(text) or not re.search(_BABY, text, re.I):
        return text
    lines = text.replace("\r\n", "\n").split("\n")
    out, i, changed = [], 0, False
    while i < len(lines):
        made = _side_by_side(lines, i) if _HEAD.match(lines[i]) else _one_after_another(lines, i) if _ONE.match(lines[i]) else None
        if made:
            out.append(made[0])
            i, changed = made[1], True
        else:
            out.append(html.escape(html.unescape(lines[i]), quote=False))
            i += 1
    return "\n".join(out) if changed else text
