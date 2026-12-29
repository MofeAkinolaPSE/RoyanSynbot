"""Charts for the Word reports (client, 29 Dec 2026: "make it look like a standard report"), drawn with Pillow so the
server needs nothing more. A stacked bar chart, month by month, one colour per payer; drawn at twice the size it prints
so it stays sharp."""
from __future__ import annotations

import io
from typing import List, Optional, Sequence, Tuple

from PIL import Image, ImageDraw, ImageFont

# the payer colours of the screens (StockPayersPanel): private, HMO, corporate, staff, not recorded
PAYER_COLOURS = {"PRIVATE": "#2563EB", "HMO": "#F97316", "CORPORATE": "#10B981", "STAFF": "#EAB308", "OTHER": "#9CA3AF"}


def _font(size: int):
    try:
        return ImageFont.load_default(size=size)
    except TypeError:                                   # Pillow before 10.1: the small bitmap font
        return ImageFont.load_default()


def _nice(top: float) -> Tuple[float, float]:
    """A round axis top and step for the largest value."""
    if top <= 0:
        return 1, 1
    import math
    raw = top / 4
    mag = 10 ** math.floor(math.log10(raw))
    step = next(m * mag for m in (1, 2, 2.5, 5, 10) if m * mag >= raw)
    return step * math.ceil(top / step), step


def stacked_bars(labels: Sequence[str], series: Sequence[Tuple[str, str, Sequence[float]]], title: Optional[str] = None,
                 width_px: int = 1600, height_px: int = 620, totals: Optional[Sequence[float]] = None) -> bytes:
    """labels: one per bar (months); series: (name, colour, values) stacked from the bottom. A PNG. totals: the figure
    printed on each bar when it is not the sum of the parts (a patient seen under two payers counts in both)."""
    s = 2
    img = Image.new("RGB", (width_px, height_px), "white")
    d = ImageDraw.Draw(img)
    f_small, f_mid, f_title = _font(11 * s), _font(12 * s), _font(14 * s)
    left, right, top, bottom = 70 * s // 1, 20 * s, (34 if title else 14) * s, 70 * s
    if title:
        d.text((left, 8 * s), title, fill="#1F2A37", font=f_title)
    stack = [sum(float(v[i] or 0) for _, _, v in series) for i in range(len(labels))]
    shown = list(totals) if totals is not None else stack
    axis_top, step = _nice(max(stack + [float(x or 0) for x in shown] or [0]))
    ph, pw = height_px - top - bottom, width_px - left - right
    # grid and axis numbers
    k = 0.0
    while k <= axis_top + 1e-9:
        y = top + ph - ph * k / axis_top
        d.line([(left, y), (left + pw, y)], fill="#E5E7EB", width=1)
        t = f"{int(k):,}"
        d.text((left - 8 * s - d.textlength(t, font=f_small), y - 7 * s), t, fill="#6B7280", font=f_small)
        k += step
    n = max(len(labels), 1)
    slot = pw / n
    bw = min(slot * 0.62, 70 * s)
    for i, lab in enumerate(labels):
        x0 = left + slot * i + (slot - bw) / 2
        y = top + ph
        for _, colour, vals in series:
            v = float(vals[i] or 0)
            if v <= 0:
                continue
            h = ph * v / axis_top
            d.rectangle([x0, y - h, x0 + bw, y], fill=colour, outline="white", width=1)
            y -= h
        if shown[i]:
            t = f"{int(shown[i]):,}"
            d.text((x0 + bw / 2 - d.textlength(t, font=f_small) / 2, y - 16 * s), t, fill="#374151", font=f_small)
        d.text((x0 + bw / 2 - d.textlength(lab, font=f_small) / 2, top + ph + 6 * s), lab, fill="#374151", font=f_small)
    # legend, centred under the axis
    items = [(nm, c) for nm, c, vals in series if any(float(v or 0) > 0 for v in vals)]
    widths = [14 * s + 6 * s + d.textlength(nm, font=f_mid) + 18 * s for nm, _ in items]
    x = left + (pw - sum(widths)) / 2
    ly = height_px - 28 * s
    for (nm, c), w in zip(items, widths):
        d.rectangle([x, ly, x + 14 * s, ly + 14 * s], fill=c)
        d.text((x + 20 * s, ly - 1 * s), nm, fill="#374151", font=f_mid)
        x += w
    buf = io.BytesIO()
    img.save(buf, "PNG", optimize=True)
    return buf.getvalue()
