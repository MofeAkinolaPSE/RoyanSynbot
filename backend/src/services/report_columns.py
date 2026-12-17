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

_SAC = r"(?:(?:GESTATIONAL|GEST|AMNIOTIC)\s+)?SAC"
_BABY = rf"(?:TWIN|TRIPLET|QUADRUPLET|BABY|FETUS|FOETUS|{_SAC})\s*[A-D1-4]\b"
_HEAD = re.compile(rf"^\s*(?:{_BABY}|{_SAC})[.:]?(?:\s{{3,}}{_BABY}[.:]?){{1,3}}\s*$", re.I)      # "SAC    SAC B    SAC C": the first is A
_ONE = re.compile(rf"^\s*({_BABY})\s*[:;.]?\s*$", re.I)
_IS = r"(?::|=|[-\u2013\u2014]{2,}|[\u2013\u2014])"
_ROW = re.compile(rf"^\s*([A-Z][A-Za-z /&()]{{0,30}}?)\s*{_IS}\s*(.*)$")
_MEASURES = (r"EFW|PLACENTA|FHR|HRT|FHB|GENDER|SEX|EGA|GA|EDD(?:\s*\((?:LMP|AUA|US|USS)\))?|LIQUOR(?: VOLUME)?|AFI|LMP|AUA|GSD|MSD|BPD|OFD|HC/AC|HC|AC|FL/AC|FL|CRL|CI"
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
    heads = [re.sub(r"\s+", " ", h).strip(" .:") for h in re.split(r"\s{3,}|\t+", lines[i].strip())]
    if not re.search(r"\s[A-D1-4]$", heads[0], re.I):
        heads[0] += " 1" if heads[1][-1].isdigit() else " A"
    n, rows, j, end = len(heads), [], i + 1, i + 1
    while j < len(lines):
        if not lines[j].strip():            # a gap between two of its lines
            j += 1
            continue
        m = _ROW.match(lines[j])
        if not m:
            bare = _KNOWN.match(lines[j])   # "GSD     16.7MM     12.2MM"
            if not (bare and len(re.split(r"\s{3,}|\t+", bare.group(2).strip())) == n):
                break
            m = bare
        label, rest = m.group(1), m.group(2).strip()
        if j > end and not _KNOWN.match(label + ":"):      # after a gap only a measurement still belongs
            break
        again = re.split(rf"\s+{re.escape(label)}\s*{_IS}\s*", rest)      # "GA--20W    GA--21W": the label said each time
        cells = again if len(again) > 1 else re.split(r"\s{3,}|\t+", rest)
        if len(cells) > n or (len(cells) == 1 and not _KNOWN.match(label + ":")):
            break
        if len(cells) == 1 and "___" in cells[0]:      # a blank written once is filled in for each baby
            cells = cells * n
        other = [_KNOWN.match(c) for c in cells[1:]] if len(again) == 1 else []
        if any(other):                     # "CRL--10.3MM     GSD--51.9MM": each keeps its own name
            cells = [f"{label} {cells[0]}"] + [f"{o.group(1)} " + re.sub(rf"^{_IS}\s*", "", o.group(2)) if o else c for o, c in zip(other, cells[1:])]
            label = " / ".join(dict.fromkeys([label.upper()] + [o.group(1).upper() for o in other if o]))
        rows.append((label, cells))
        j += 1
        end = j
    return (_table(heads, rows), end) if rows else None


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


_BREAK = re.compile(r"(\n|<br\s*/?>|</?(?:div|p)\b[^>]*>)", re.I)


def _tidy_typed(text: str) -> str:
    """The same for a report typed with bold or underline. Only the babies' lines are replaced, and only when the tags
    around them stay in pairs."""
    if re.search(r"<(table|ul|ol)\b", text, re.I):
        return text
    parts = _BREAK.split(text)
    words = [html.unescape(re.sub(r"<[^>]+>", "", p)).replace("\xa0", " ") for p in parts[0::2]]
    i = 0
    while i < len(words):
        made = _side_by_side(words, i) if _HEAD.match(words[i]) else _one_after_another(words, i) if _ONE.match(words[i]) else None
        if made:
            gone = "".join(parts[2 * i:2 * made[1] - 1])
            open_, pairs = [], all(len(re.findall(rf"<{t}\b", gone, re.I)) == len(re.findall(rf"</{t}>", gone, re.I)) for t in ("div", "p"))
            for close, tag in re.findall(r"<(/?)(\w+)[^>]*>", gone):
                if tag.lower() in ("br", "div", "p"):       # one line ends, the next begins
                    continue
                if not close:
                    open_.append(tag.lower())
                elif not open_ or open_.pop() != tag.lower():
                    pairs = False
                    break
            if pairs and not open_:
                return "".join(parts[:2 * i]) + made[0] + "".join(parts[2 * made[1] - 1:])
        i += 1
    return text


def tidy(text: Optional[str]) -> Optional[str]:
    """The report with its babies in a table. Anything else comes back exactly as it is."""
    if not text or not re.search(_BABY, html.unescape(text).replace("\xa0", " "), re.I):
        return text
    if is_rich(text):
        return _tidy_typed(text)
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
