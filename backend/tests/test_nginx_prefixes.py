"""The front web server only passes on the addresses it is told about (deploy/nginx/royan-app.conf). A router whose
address is not listed works in development and fails at the hospital: the Emergency button did (14 Dec 2026)."""
import re
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
CONF, CLIENT = ROOT / "deploy/nginx/royan-app.conf", ROOT / "SynbotUI/client/lib"


@pytest.mark.skipif(not CONF.exists() or not CLIENT.exists(), reason="needs the whole repository")
def test_every_address_the_app_calls_reaches_the_backend():
    conf = CONF.read_text(encoding="utf-8")
    places = [re.compile(m) for m in re.findall(r"^location ~\*? (\^\S+) \{", conf, re.M)]
    places += [re.compile("^" + re.escape(m)) for m in re.findall(r"^location (?:\^~ )?(/(?:api|fin)/) \{", conf, re.M)]
    called = set()
    for f in CLIENT.glob("*.ts"):
        if ".test." not in f.name:
            called |= set(re.findall(r"(?:fetchRaw|sendJson)(?:<.*>)?\(\s*['\"`](/[a-z][a-z_-]*)", f.read_text(encoding="utf-8")))
    assert len(called) > 20      # the pattern still finds the calls
    missing = sorted(c for c in called if not any(p.match(c + "/x") for p in places))
    assert not missing, f"add these to the API list in deploy/nginx/royan-app.conf: {missing}"
