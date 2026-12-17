"""Text as it was meant to read. Hope stored line breaks as the characters backslash-r-backslash-n, and some of its text
was read in the wrong alphabet once ("â€“" for a dash)."""
from __future__ import annotations

import re


def tidy(value) -> str:
    s = str(value or "")
    if any(c in s for c in "âÃÂ"):
        for bad, good in (("â€“", "–"), ("â€”", "-"), ("â€™", "'"), ("â€˜", "'"), ("â€œ", '"'), ("â€\x9d", '"'), ("â€¦", "…"), ("Â°", "°"), ("Âµ", "µ"), ("Ã—", "×"), ("Â", "")):
            s = s.replace(bad, good)
    s = s.replace("\\r\\n", "\n").replace("\\n", "\n").replace("\\r", "\n").replace("\r\n", "\n").replace("\r", "\n")
    s = "\n".join(" ".join(x.split()) for x in s.split("\n"))
    return re.sub(r"\n{3,}", "\n\n", s).strip()
