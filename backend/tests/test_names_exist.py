"""Every name the backend uses is defined somewhere (18 Dec 2026: a removed setting was still used by the Workstation's
counts, so the page said 0 on the queue while patients were waiting). Reads the source only; no database needed."""
import builtins
import symtable
from pathlib import Path

SRC = Path(__file__).resolve().parents[1] / "src"
KNOWN = set(dir(builtins)) | {"__file__", "__name__", "__doc__", "__path__", "__package__", "__spec__", "__class__", "__annotations__"}


def missing_names(path: Path):
    text = path.read_text(encoding="utf-8-sig")
    if "import *" in text:
        return set()
    top = symtable.symtable(text, str(path), "exec")
    defined = {s.get_name() for s in top.get_symbols() if s.is_assigned() or s.is_imported() or s.is_namespace()}
    used = set()

    def walk(table):
        for s in table.get_symbols():
            if s.is_global() and s.is_declared_global() and s.is_assigned():
                defined.add(s.get_name())
            if s.is_referenced() and (s.is_global() or table is top):
                used.add(s.get_name())
        for child in table.get_children():
            walk(child)

    walk(top)
    return {n for n in used if n not in defined and n not in KNOWN}


def test_every_name_used_is_defined():
    found = {str(p.relative_to(SRC)): sorted(m) for p in SRC.rglob("*.py") if (m := missing_names(p))}
    assert not found, found
