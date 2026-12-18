"""The antenatal register from the old system (client, 18 Dec 2026: "the antenatal register says no record found").

Hope had no antenatal page, so nothing came across as an antenatal record. The pregnancies are all there in writing: the
gynaecologists' booking form ("Antenatal Clinic Initial Visit"), their clinic notes (EGA, SFH, lie, fetal heart), the
labour-ward notes, the booking and delivery bills and the lab results. This reads them and builds, for every mother, one
record per pregnancy, its visits and its delivery, and puts the baby beside the mother where the evidence is enough.

- Nothing is guessed: a value is taken only where it is written, a date only where it makes sense for that visit. What is
  not written stays empty, for the clinic to fill in.
- Every row made here carries external_source='hope' and says where it came from; staff can change any of it, and a
  record that staff have changed is never written over.
- Runs once after the update, in the background (run_once); it can be run again safely.
"""
from __future__ import annotations

import logging
import re
from datetime import date, timedelta
from typing import Any, Iterable, Optional

logger = logging.getLogger(__name__)

TERM = timedelta(days=280)
_MONTHS = {m: i + 1 for i, m in enumerate("jan feb mar apr may jun jul aug sep oct nov dec".split())}


# ---------------------------------------------------------------------------
# Reading what the doctors wrote
# ---------------------------------------------------------------------------

def plain(text: Optional[str]) -> str:
    t = re.sub(r"<br\s*/?>", "\n", text or "", flags=re.I)
    t = t.replace("\\r\\n", "\n").replace("\\n", "\n").replace("\\r", "\n").replace("\r", "\n")
    t = re.sub(r"<[^>]{1,200}>", " ", t).replace("&nbsp;", " ").replace("&amp;", "&").replace("\\'", "'")
    t = re.sub(r"[ \t\xa0]+", " ", t)
    return re.sub(r"\s*\n\s*", "\n", t).strip()


_DATE = re.compile(r"(\d{1,2})(?:st|nd|rd|th)?\s*[/.,\-\s]{1,4}\s*(\d{1,2}|[a-z]{3,9})\s*[/.,\-\s]{1,4}\s*(\d{4}|\d{2})(?!\d)", re.I)
_DATE_MD = re.compile(r"([a-z]{3,9})\s+(\d{1,2})(?:st|nd|rd|th)?\s*[,\s]\s*(\d{4}|\d{2})(?!\d)", re.I)


def read_date(text: str) -> Optional[date]:
    """The first date in the text, day first as the hospital writes it (17/12/26, 9/OCT/2026, jan 29th 2020)."""
    for rx, order in ((_DATE, "dmy"), (_DATE_MD, "mdy")):
        m = rx.search(text or "")
        if not m:
            continue
        a, b, y = m.groups()
        day, mon = (a, b) if order == "dmy" else (b, a)
        month = int(mon) if mon.isdigit() else _MONTHS.get(mon[:3].lower())
        year = int(y) + (2000 if len(y) == 2 else 0)
        try:
            return date(year, month or 0, int(day))
        except ValueError:
            continue
    return None


def _after(label: str, text: str, width: int = 34) -> Iterable[str]:
    for m in re.finditer(label, text, re.I):
        yield text[m.end():m.end() + width].split("\n")[0]


_EGA = re.compile(r"\b(?:E\.?G\.?A|G\.?A)\b(?:\s*(?:at|of|today|is|from|by|uss|dates?|booking|now|=|-|:|\?|~))*\s*\(?(\d{1,2})\s*(\+(?!\s*\d))?\s*(?:/\s*52|w(?:ee)?ks?|w)?"
                  r"\s*(?:[+,&]|and)?\s*(-)?\s*(?:(\d)\s*(?:/\s*7|d(?:ays?)?\b)?)?", re.I)
_WEEKS = re.compile(r"\b(\d{1,2})\s*(?:\+\s*(\d)\s*)?(?:w(?:ee)?ks?|/52)\s*(?:\+?\s*(\d)\s*(?:d(?:ays?)?|/7))?\s*(?:of\s+)?(?:gestation|pregnan|cyesis|EGA|GA\b)", re.I)


def read_ega(text: str) -> Optional[int]:
    """How far the pregnancy was, in days, as written: 'EGA = 35W-1D', 'GA 14/52', 'EGA of 38weeks + 6days'."""
    for m in _EGA.finditer(text):
        weeks, days = int(m.group(1)), int(m.group(4) or 0)
        if 4 <= weeks <= 43 and days <= 6:
            return weeks * 7 + (-days if m.group(3) else days)
    for m in _WEEKS.finditer(text):
        weeks, days = int(m.group(1)), int(m.group(2) or m.group(3) or 0)
        if 4 <= weeks <= 43 and days <= 6:
            return weeks * 7 + days
    return None


def read_dates(text: str, seen: date) -> dict:
    """LMP, EDD and the weeks written on the day, each kept only where it fits a pregnancy seen on that day."""
    out: dict[str, Any] = {}
    for s in _after(r"\bL\.?\s?M\.?\s?P\b\.?", text, 24):
        d = read_date(s)
        if d and 14 <= (seen - d).days <= 305:
            out["lmp"] = d
            break
    for s in _after(r"\bE\.?\s?D\.?\s?D\b\.?", text, 40):
        d = read_date(s)
        if d and -25 <= (d - seen).days <= 266:
            out["edd"] = d
            break
    # a due date that cannot go with the last period written beside it is a slip of the pen: the last period stands
    if out.get("lmp") and out.get("edd") and abs((out["lmp"] + TERM - out["edd"]).days) > 60:
        del out["edd"]
    ega = read_ega(text)
    if ega:
        out["ega"] = ega
    return out


def due_date(d: dict, seen: date) -> tuple[Optional[date], Optional[str]]:
    if d.get("edd"):
        return d["edd"], "written by the doctor"
    if d.get("lmp"):
        return d["lmp"] + TERM, "from the last period"
    if d.get("ega"):
        return seen + TERM - timedelta(days=d["ega"]), "from the weeks written on " + seen.strftime("%d/%m/%Y")
    return None, None


def read_parity(text: str) -> dict:
    m = re.search(r"\bG(?:ravida)?\s*\.?(\d{1,2})\s*,?\s*P(?:ara)?\s*\.?\s*(\d{1,2})\s*(?:\+\s*(\d{1,2}))?", text, re.I)
    if m:
        g, p = int(m.group(1)), int(m.group(2))
        return {"gravida": g, "para": p} if g <= 20 and p <= g else {}
    if re.search(r"\bprimi(?:p?gravid|p\b)", text, re.I):
        return {"gravida": 1, "para": 0}
    m = re.search(r"\bPara\s*:?\s*P?(?:ara)?\s*(\d{1,2})\s*(?:\+\s*(\d{1,2}))?", text, re.I)
    if m:
        p, lost = int(m.group(1)), int(m.group(2) or 0)
        return {"gravida": p + lost + 1, "para": p} if p + lost <= 18 else {}
    return {}


def read_blood(text: str) -> dict:
    out = {}
    m = re.search(r"\b(?:blood\s+)?group\s*(?:&|and)?\s*:?[)\s?]*(AB|A|B|O|0)\b\s*(?:RH\w*\s*)?(?:'?D'?\s*)?(\+|-|pos|neg)?", text, re.I)
    if m:
        out["blood_group"] = m.group(1).upper().replace("0", "O")
        if m.group(2):
            out["rhesus"] = "positive" if m.group(2).lower() in ("+", "pos") else "negative"
    m = re.search(r"\bgenotype\s*[:\-]*\s*(?:HB\s*)?(AA|AS|SS|AC|SC|CC)\b", text, re.I)
    if m:
        out["genotype"] = m.group(1).upper()
    return out


def _result(text: str) -> Optional[str]:
    t = text.lower()
    if re.search(r"\bneg|non[\s-]*reactive|not\s+detected|\bnr\b", t):
        return "negative"
    if re.search(r"\bpos|reactive|detected", t):
        return "positive"
    return None


def read_screening(text: str) -> dict:
    out = {}
    for key, label in (("hiv_status", r"\b(?:HIV|RVS|RVD|retroviral)\b(?:\s*1\s*(?:&|and|/)\s*(?:2|II))?(?:\s*screening)?"),
                       ("hbsag", r"\b(?:HBs?\s?Ag|hepatitis\s*B(?:\s*surface\s*antigen)?)\b"), ("syphilis", r"\b(?:VDRL|syphilis)\b")):
        for s in _after(label, text, 22):
            r = _result(s)
            if r:
                out[key] = r
                break
    return out


def _line(label: str, text: str) -> Optional[str]:
    m = re.search(label + r"\s*[:\-]+\s*([^\n]*)", text, re.I)
    v = (m.group(1).strip(" .-:?") if m else "")
    return v if v and not re.fullmatch(r"(?:nil|none|no|nad|nill|n/a|nil of note|not known)", v, re.I) else None


BOOKING = re.compile(r"antenatal clinic initial", re.I)


def read_booking(text: str) -> dict:
    """The gynaecologists' booking form."""
    out = {"medical_history": _line(r"past medical history", text), "surgical_history": _line(r"past surgical history", text),
           "family_history": _line(r"FMHx", text)}
    m = re.search(r"PREVIOUS OBST\w*\s*HIST\w*\s*:?(.*?)(?:MENSTRUAL HIST|PREVIOUS GENERAL|FIRST EXAM|Objective:|$)", text, re.I | re.S)
    if m:
        lines = [ln.strip() for ln in m.group(1).split("\n") if ln.strip(" :.-")]
        out["obstetric_history"] = "\n".join(lines)[:1500] or None
    scans = [ln.strip() for ln in re.findall(r"IMAGING[^\n]*", text, re.I)]
    out["first_scan"] = re.sub(r"\s{2,}", " ", scans[0])[:300] if scans and re.search(r"\d", scans[0]) else None
    return {k: v for k, v in out.items() if v}


_SAID_NO = re.compile(r"(?:\bnil\b|\bno\b|\bnill\b|\bnot\b|\bdenies\b|\bwithout\b|\bneg\w*|\br/o\b|\brule out\b|\?)[^.\n;]{0,40}$", re.I)
_RISKS = [
    ("Previous caesarean", r"previous\s+(?:\d\s+|one\s+|two\s+)?(?:lscs|c/?s\b|caesarean|cesarean|scar|uterine scar)|\d\s*(?:x\s*)?previous\s+(?:c/?s|scar)"),
    ("Twins", r"\btwin\s+(?:pregnan|gestation|cyesis|[12]\b)|\b(?:DCDA|MCDA)\b"), ("Triplets", r"\btriplet"),
    ("High blood pressure in pregnancy", r"\bPIH\b|pre[\s-]?e?clampsia|gestational hypertension|pregnancy[\s-]induced hypertension"),
    ("Known hypertensive", r"known\s+(?:chronic\s+)?hypertensi|chronic hypertension"),
    ("Diabetes", r"\bGDM\b|gestational\s+(?:dm|diabetes)|known\s+(?:diabetic|DM\b)|\bDM\s+(?:patient|in\s+(?:pregnancy|cyesis))"),
    ("Fibroids", r"fibroid|uterine myoma"), ("IVF pregnancy", r"\bIVF[\s-]*(?:conceived|conception|pregnan|cyesis|gestation|baby|twin|triplet|ET\b|/\s*ET\b|cycle)|(?:conceived|conception|pregnan\w*|cyesis)[^.\n]{0,25}\b(?:by|via|through|from|post|following|after)?\s*\bIVF\b(?!\s*\d)|\bET\s*(?:date|LMP|L\.M|EDD)"), ("Cervical cerclage", r"cerclage"),
    ("Low-lying placenta", r"pl?acenta\s+pr(?:a)?evia|low[\s-]lying placenta"), ("Growth-restricted baby", r"\bIUGR\b|\bFGR\b"),
]


def read_risks(text: str) -> list[str]:
    out = []
    for name, rx in _RISKS:
        for m in re.finditer(rx, text, re.I):
            if not _SAID_NO.search(text[max(0, m.start() - 45):m.start()]):
                out.append(name)
                break
    return out


_ANC_VISIT = re.compile(r"\bS\.?F\.?H\b|fundal\s*height|\bFH{0,2}\s?(?:R|T|S|&\s?R)\b|\bFHH", re.I)


def read_visit(text: str, seen: date) -> dict:
    """What a clinic note says of the mother and baby on the day."""
    out: dict[str, Any] = {}
    m = re.search(r"(?:\bS\.?F\.?H\b|fundal\s*height)[\s:;=\-~?]*(\d{2})(?:\.\d)?\s*(?:cm|/\s*52|w|\b)", text, re.I)
    if m and 10 <= int(m.group(1)) <= 60:
        out["fundal_height_cm"] = int(m.group(1))
    m = re.search(r"\bFH{0,2}\s?[RT]\b[^\d\n]{0,14}(\d{3})(?!\d)", text, re.I)
    if m and 90 <= int(m.group(1)) <= 200:
        out["fetal_heart_rate"] = int(m.group(1))
    m = re.search(r"\b(?:B\.?\s?P)\b[^\d\n]{0,8}(\d{2,3})\s*/\s*(\d{2,3})", text, re.I)
    if m and 70 <= int(m.group(1)) <= 240 and 35 <= int(m.group(2)) <= 150:
        out["bp_systolic"], out["bp_diastolic"] = int(m.group(1)), int(m.group(2))
    m = re.search(r"\b(?:patient\s+)?(?:weight|wt)\b\s*[:=\-]*\s*(\d{2,3}(?:\.\d)?)\s*kg", text, re.I)
    if m and 35 <= float(m.group(1)) <= 220:
        out["weight_kg"] = float(m.group(1))
    if re.search(r"\bbreech\b|/\s*BR\b", text, re.I):
        out["presentation"] = "breech"
    elif re.search(r"\btransverse\b", text, re.I):
        out["presentation"] = "transverse"
    elif re.search(r"\bceph", text, re.I):
        out["presentation"] = "cephalic"
    m = re.search(r"\bo?edema\s*[:\-]*\s*([^\n]{0,14})", text, re.I)
    if m and re.match(r"\s*(?:\+|pos|yes|present|mild|moderate|bilateral)", m.group(1), re.I):
        out["oedema"] = True
    m = re.search(r"\b(?:albuminuria|proteinuria|protein)\s*[:\-]*\s*([^\n]{0,14})", text, re.I)
    if m and re.match(r"\s*(?:\+|pos|yes|present|trace)", m.group(1), re.I):
        out["proteinuria"] = True
    m = re.search(r"(?:see|next visit|review|tca|f/?u)\b[^\n\d]{0,14}(\d{1,2})\s*(?:/\s*(52|7)|\s?(w(?:ee)?ks?|w|days?|d)\b)", text, re.I)
    if m:
        n = int(m.group(1)) * (7 if m.group(2) == "52" or (m.group(3) or "").lower().startswith("w") else 1)
        if 1 <= n <= 70:
            out["next_visit_date"] = seen + timedelta(days=n)
    ega = read_ega(text)
    if ega:
        out["ega"] = ega
    return out


_BORN = re.compile(r"(?:delivered\s+(?:of\s+)?(?:an?\s+|the\s+)?|delivery\s+of\s+(?:an?\s+)?|(?:baby|neonate|infant|female|male|boy|girl)[^.\n]{0,50}\bwas\s+delivered\b)"
                   r"[^.\n]{0,60}", re.I)


def read_delivery(text: str) -> Optional[dict]:
    """A labour-ward or theatre note that records a birth that day."""
    for m in _BORN.finditer(text):
        around = text[max(0, m.start() - 60):m.end() + 60]
        if not re.search(r"\b(?:baby|neonate|neonlate|infant|male|female|boy|girl|LMN|LFN|still\s*birth|FSB|MSB|twin)\b", m.group(0) + text[m.end():m.end() + 30], re.I):
            continue
        if re.search(r"\b(?:ago|years?|last\s+(?:week|month)|previous|prior to)\b", around, re.I):
            continue
        out: dict[str, Any] = {}
        whole = text
        if re.search(r"\bvacuum|\bforceps|\bkiwi\b", whole, re.I):
            out["mode"] = "assisted"
        elif re.search(r"\btheat(?:re|er)\b|\bEM?L?L?SCS\b|\bC/?S\b|caesar|cesar", whole, re.I):
            out["mode"] = "cs"
        elif re.search(r"\bSVD\b|labou?r\s*(?:ward|room)|delivery room|fully dilated|full dilat|bear down|CCT|episiotomy|\bepis\b|perine", whole, re.I):
            out["mode"] = "svd"
        near = text[m.start():m.end() + 260]
        s = re.search(r"\b(female|girl|LFN|male|boy|LMN)\b", near, re.I)
        if s:
            out["sex"] = "female" if s.group(1).lower() in ("female", "girl", "lfn") else "male"
        w = re.search(r"\b(\d(?:\.\d{1,3})?)\s*kg", near, re.I)
        if w and 0.5 <= float(w.group(1)) <= 6.5:
            out["weight"] = float(w.group(1))
        t = re.search(r"\b(?:at|@|by)\s*(?:abt|about)?\s*(\d{1,2})\s*[:.;,]\s*(\d{2})\s*([ap])\.?m", near, re.I)
        if t and 1 <= int(t.group(1)) <= 12 and int(t.group(2)) < 60:
            out["time"] = f"{int(t.group(1)) % 12 + (12 if t.group(3).lower() == 'p' else 0):02d}:{t.group(2)}"
        if re.search(r"still\s*birth|\bFSB\b|\bMSB\b|macerated", near, re.I):
            out["stillbirth"] = True
        if re.search(r"\btwins?\b|\btwin\s*[12]\b", whole, re.I):
            out["twins"] = True
        out["episiotomy"] = bool(re.search(r"\bepis(?:iotomy)?\b", whole, re.I)) and not re.search(r"no epis", whole, re.I)
        b = re.search(r"(?:blood loss|EBL)[^\d\n]{0,14}(\d{2,4})\s*ml", whole, re.I)
        if b:
            out["blood_loss"] = int(b.group(1))
        return out
    return None


# ---------------------------------------------------------------------------
# One mother: her pregnancies
# ---------------------------------------------------------------------------

def delivery_mode(service: str) -> Optional[str]:
    s = (service or "").upper()
    if "CAESERIAN" in s or "CAESAREAN" in s:
        return "cs"
    if "VACUUM" in s:
        return "assisted"
    if "DELIVERY" in s:
        return "svd"
    return None


def pregnancies(notes: list[dict], charges: list[dict], babies: list[dict], today: date) -> list[dict]:
    """notes: {id, encounter_id, day, kind, text, author}; charges: {day, service}; babies: {id, dob}. One mother's."""
    sightings: list[dict] = []
    births: list[dict] = []
    losses: list[date] = []
    for c in charges:
        mode = delivery_mode(c["service"])
        if mode:
            births.append({"day": c["day"], "mode": mode, "from": "bill", "twins": "TWIN" in c["service"].upper()})
        elif "ANTENATAL" in c["service"].upper():
            sightings.append({"day": c["day"], "booked": True, "dates": {}})
        elif "EVACUATION" in c["service"].upper():
            losses.append(c["day"])
    for n in notes:
        t = n["text"]
        born = read_delivery(t) if n["kind"] in ("nursing", "progress") else None
        if born:
            births.append({"day": n["day"], "from": "note", **born})
        booking = bool(BOOKING.search(t))
        visit = n["kind"] in ("soap", "progress") and bool(_ANC_VISIT.search(t) or booking)
        dates = read_dates(t, n["day"])
        if not (booking or visit or dates.get("edd") or (dates.get("ega") and n["kind"] != "nursing")):
            continue
        if born and not booking:
            continue
        sightings.append({"day": n["day"], "booked": booking, "form": booking, "visit": visit, "dates": dates, "note": n})

    found: list[dict] = []
    for s in sorted(sightings, key=lambda x: (x["day"], not x["booked"])):
        edd, how = due_date(s["dates"], s["day"])
        home = None
        for p in reversed(found):
            over = min((b["day"] for b in births if b["day"] >= p["first"]), default=None)
            if over and s["day"] > over + timedelta(days=2):
                break                                                       # that pregnancy ended before this visit
            if p["edd"]:
                if p["edd"] - TERM - timedelta(days=20) <= s["day"] <= p["edd"] + timedelta(days=25) and \
                        (edd is None or abs((edd - p["edd"]).days) <= 75):
                    home = p
            elif (s["day"] - p["first"]).days <= (285 if edd is None else 285) and (edd is None or edd - TERM - timedelta(days=20) <= p["first"]):
                home = p
            break
        if home is None:
            home = {"first": s["day"], "edd": None, "how": None, "rank": 0, "seen": [], "form": None, "booked": None}
            found.append(home)
        home["seen"].append(s)
        home["last"] = s["day"]
        if s["booked"] and not home["booked"]:
            home["booked"] = s["day"]
        if s.get("form") and not home["form"]:
            home["form"] = s["note"]
        rank = (3 if s["dates"].get("edd") else 2 if s["dates"].get("lmp") else 1) + (3 if s.get("form") else 0) if edd else 0
        if rank > home["rank"]:
            home.update(edd=edd, how=how, rank=rank)
        if s["dates"].get("lmp") and not home.get("lmp"):
            home["lmp"] = s["dates"]["lmp"]

    out: list[dict] = []
    for i, p in enumerate(found):
        visits = [s for s in p["seen"] if s.get("visit")]
        # one mention of weeks or a due date is not antenatal care here; a booking or a clinic visit is
        if not p["booked"] and not visits:
            continue
        following = found[i + 1]["first"] if i + 1 < len(found) else None
        until = min(x for x in (p["edd"] + timedelta(days=30) if p["edd"] else p["first"] + timedelta(days=300), following) if x)
        mine = sorted((b for b in births if p["first"] - timedelta(days=1) <= b["day"] <= until
                       and (not p["edd"] or b["day"] >= p["edd"] - timedelta(days=120))), key=lambda b: (b["day"], b["from"] == "bill"))
        kids = [b for b in babies if b["dob"] and p["first"] <= b["dob"] <= until and (not p["edd"] or b["dob"] >= p["edd"] - timedelta(days=120))]
        delivery = None
        if mine or kids:
            note = next((b for b in mine if b["from"] == "note"), None)
            bill = next((b for b in mine if b["from"] == "bill"), None)
            day = note["day"] if note else kids[0]["dob"] if kids else bill["day"]
            delivery = {**(note or {}), "day": day, "mode": (bill or {}).get("mode") or (note or {}).get("mode"),
                        "twins": any(b.get("twins") for b in mine), "babies": [k["id"] for k in kids],
                        "source": "the labour-ward note" if note else "the baby's date of birth" if kids else "the delivery bill (date of the bill)"}
        lost = next((d for d in losses if p["first"] <= d <= until and (not p["edd"] or d <= p["edd"] - timedelta(days=100))), None)
        # no sign of her for three months, early on: not counted as still coming
        over = (p["edd"] or p["first"] + timedelta(days=240)) + timedelta(days=21)
        status = "delivered" if delivery else "miscarriage" if lost else "active" if over >= today else "closed"
        texts = [s["note"]["text"] for s in p["seen"] if s.get("note")]
        info: dict[str, Any] = {}
        for t in ([p["form"]["text"]] if p["form"] else []) + texts:
            for part in (read_parity(t), read_blood(t), read_screening(t)):
                for k, v in part.items():
                    if k == "para" and "para" not in info and info.get("gravida") not in (None, part.get("gravida")):
                        continue
                    info.setdefault(k, v)
        risks: list[str] = []
        for t in texts:
            risks += [r for r in read_risks(t) if r not in risks]
        if "Triplets" in risks and "Twins" in risks:
            risks.remove("Twins")
        if info.get("rhesus") == "negative":
            risks.append("Rhesus negative")
        if info.get("genotype") in ("SS", "SC"):
            risks.append("Sickle cell disease")
        by_day: dict[date, dict] = {}
        for s in visits:
            v = read_visit(s["note"]["text"], s["day"])
            have = by_day.setdefault(s["day"], {"note_id": s["note"]["id"], "encounter_id": s["note"]["encounter_id"], "author": s["note"].get("author"), "texts": []})
            have["texts"].append(s["note"]["text"])
            for k, x in v.items():
                have.setdefault(k, x)
        for day, v in by_day.items():
            ega = v.pop("ega", None)
            weeks = ega // 7 if ega else (280 - (p["edd"] - day).days) // 7 if p["edd"] else None
            v["weeks"] = weeks if weeks and 3 <= weeks <= 44 else None
        out.append({
            "first": p["booked"] or p["first"], "last": p["last"], "edd": p["edd"], "edd_from": p["how"], "lmp": p.get("lmp"),
            "status": status, "ended": delivery["day"] if delivery else lost if status == "miscarriage" else None,
            "booked_here": bool(p["booked"]), "encounter_id": (p["form"] or {}).get("encounter_id"),
            "ref": f"anc:{(p['booked'] or p['first']).isoformat()}", "info": info, "risks": risks,
            "form": read_booking(p["form"]["text"]) if p["form"] else {}, "visits": sorted(by_day.items()), "delivery": delivery, "until": until,
        })
    # born here without antenatal care here: the delivery still belongs in the register
    last = None
    for b in sorted(births, key=lambda b: (b["day"], b["from"] == "bill")):
        sure = b["from"] == "bill" or (b.get("mode") and b.get("sex"))
        if not sure or (last and (b["day"] - last).days < 200) or any(o["first"] - timedelta(days=1) <= b["day"] <= o["until"] + timedelta(days=90) for o in out):
            continue
        last = b["day"]
        same = [x for x in births if 0 <= (x["day"] - b["day"]).days <= 10]
        bill = next((x for x in same if x["from"] == "bill"), None)
        out.append({
            "first": b["day"], "last": b["day"], "edd": None, "edd_from": None, "lmp": None, "status": "delivered", "ended": b["day"], "booked_here": False,
            "unbooked": True, "encounter_id": None, "ref": f"anc:{b['day'].isoformat()}", "info": {}, "risks": [], "form": {}, "visits": [], "until": b["day"],
            "delivery": {**b, "mode": (bill or b).get("mode") or b.get("mode"), "twins": any(x.get("twins") for x in same), "babies": [],
                         "source": "the labour-ward note" if b["from"] == "note" else "the delivery bill (date of the bill)"}})
    return out


# ---------------------------------------------------------------------------
# The whole hospital
# ---------------------------------------------------------------------------

_WORDS = r"antenatal clinic|\ySFH\y|fundal|\yFH{0,2} ?[RT]\y|\yFHH|\yE\.?D\.?D\y|\yE\.?G\.?A\y|\yG\.?A\y|delivered|delivery of"


def _save(conn, pid: int, found: list[dict]) -> dict:
    """One mother's pregnancies, with their visits and deliveries."""
    from src.fin.db import ex, q1
    made = {"mothers": 1 if found else 0, "pregnancies": 0, "visits": 0, "deliveries": 0}
    for p in found:
        f = p["form"]
        note = "\n".join(x for x in (f.get("first_scan"), "Delivered here; no antenatal visit in the old system." if p.get("unbooked") else
                                        None if p["booked_here"] else "No booking in the old system: built from her clinic notes.") if x)
        mine = q1(conn, """SELECT id FROM royan_anc_records WHERE patient_id = %s AND external_source IS NULL AND booked_on BETWEEN %s AND %s
                           ORDER BY id DESC LIMIT 1""", (pid, p["first"] - timedelta(days=7), p["until"]))
        # the clinic has already booked this pregnancy on Roy: its earlier visits go under that record
        row = mine or q1(conn, """
            INSERT INTO royan_anc_records (patient_id, encounter_id, gravida, para, lmp, edd, edd_from, blood_group, rhesus, genotype, hiv_status,
                hbsag, syphilis, risk_factors, obstetric_history, medical_history, surgical_history, family_history, notes, registered_by,
                status, booked_on, ended_on, created_at, external_source, external_id)
            VALUES (%(pid)s, %(enc)s, %(gravida)s, %(para)s, %(lmp)s, %(edd)s, %(edd_from)s, %(blood_group)s, %(rhesus)s, %(genotype)s, %(hiv_status)s,
                %(hbsag)s, %(syphilis)s, %(risks)s, %(obs)s, %(med)s, %(surg)s, %(fam)s, %(note)s, 'old system',
                %(status)s, %(first)s, %(ended)s, %(first)s, 'hope', %(ref)s)
            ON CONFLICT (patient_id, external_id) WHERE external_source = 'hope' DO NOTHING RETURNING id""",
                 {"pid": pid, "enc": p["encounter_id"], "lmp": p["lmp"], "edd": p["edd"], "edd_from": p["edd_from"], "risks": "; ".join(p["risks"]) or None,
                  "obs": f.get("obstetric_history"), "med": f.get("medical_history"), "surg": f.get("surgical_history"), "fam": f.get("family_history"),
                  "note": note or None, "status": p["status"], "first": p["first"], "ended": p["ended"], "ref": p["ref"],
                  **{k: p["info"].get(k) for k in ("gravida", "para", "blood_group", "rhesus", "genotype", "hiv_status", "hbsag", "syphilis")}})
        if not row:
            continue                                                    # already brought in (and perhaps changed since)
        made["pregnancies"] += 1
        for day, v in p["visits"]:
            ex(conn, """
                INSERT INTO royan_anc_visits (anc_id, patient_id, visit_date, gestational_age_weeks, weight_kg, bp_systolic, bp_diastolic, fundal_height_cm,
                    fetal_heart_rate, presentation, oedema, proteinuria, next_visit_date, notes, clinician_id, recorded_by, encounter_id, created_at, external_source, external_id)
                VALUES (%(a)s, %(p)s, %(d)s, %(weeks)s, %(weight_kg)s, %(bp_systolic)s, %(bp_diastolic)s, %(fundal_height_cm)s, %(fetal_heart_rate)s,
                    %(presentation)s, COALESCE(%(oedema)s, false), COALESCE(%(proteinuria)s, false), %(next_visit_date)s, %(notes)s, %(author)s, 'old system', %(enc)s, %(d)s, 'hope', %(ref)s)
                ON CONFLICT (external_source, external_id) DO NOTHING""",
               {"a": row["id"], "p": pid, "d": day, "enc": v["encounter_id"], "ref": str(v["note_id"]), "author": v.get("author"), "notes": "\n\n".join(v["texts"])[:6000],
                **{k: v.get(k) for k in ("weeks", "weight_kg", "bp_systolic", "bp_diastolic", "fundal_height_cm", "fetal_heart_rate", "presentation", "oedema",
                                         "proteinuria", "next_visit_date")}})
            made["visits"] += 1
        d = p["delivery"]
        if d:
            baby = " ".join(x for x in ("Twins." if d.get("twins") else None, "Stillbirth." if d.get("stillbirth") else None,
                                        f"{d['sex'].capitalize()} baby." if d.get("sex") else None, f"Birth weight {d['weight']} kg." if d.get("weight") else None,
                                        f"Taken from {d['source']}.") if x)
            ex(conn, """INSERT INTO royan_delivery_records (anc_id, patient_id, delivery_date, delivery_time, mode_of_delivery, blood_loss_ml, placenta_complete, episiotomy,
                                                            notes, recorded_by, created_at, external_source)
                        VALUES (%s, %s, %s, %s, %s, %s, NULL, %s, %s, 'old system', %s, 'hope') ON CONFLICT (anc_id) DO NOTHING""",
               (row["id"], pid, d["day"], d.get("time"), d["mode"], d.get("blood_loss"), bool(d.get("episiotomy")), baby, d["day"]))
            made["deliveries"] += 1
    return made


def build(conn, only_patient: Optional[int] = None) -> dict:
    from src.fin.db import ex, q, q1
    today = q1(conn, "SELECT (now() AT TIME ZONE 'Africa/Lagos')::date AS d")["d"]
    one = "AND patient_id = %(p)s" if only_patient else ""
    args = {"p": only_patient, "w": _WORDS}
    women: dict[int, dict] = {}

    def of(pid: int) -> dict:
        return women.setdefault(pid, {"notes": [], "charges": [], "babies": []})

    if q1(conn, "SELECT to_regclass('public.fin_hope_charges') AS t")["t"]:
        for c in q(conn, f"""SELECT patient_id, charge_date AS day, service FROM fin_hope_charges
                             WHERE patient_id IS NOT NULL {one}
                               AND (service ILIKE 'ANTENATAL CONSULT%%' OR service ILIKE 'CAESERIAN SECTION%%' OR service ILIKE '%%UTERINE EVACUATION%%'
                                    OR service IN ('NORMAL DELIVERY', 'VACUUM DELIVERY', 'TWIN DELIVERY', 'TWIN DELIVERY (CAESERIAN SECTION)')
                                    OR service ILIKE 'TRIPLET%%')""", args):
            of(c["patient_id"])["charges"].append(c)
    for n in q(conn, f"""SELECT n.id, n.patient_id, n.encounter_id, (n.created_at AT TIME ZONE 'Africa/Lagos')::date AS day, n.note_type AS kind,
                                n.content, n.author_name AS author
                         FROM royan_encounter_notes n JOIN royan_patients p ON p.id = n.patient_id
                         WHERE COALESCE(n.external_source, 'hope') = 'hope' {one.replace('patient_id', 'n.patient_id')}
                           AND n.note_type IN ('soap', 'progress', 'nursing') AND n.content ~* %(w)s
                           AND COALESCE(lower(p.gender), '') NOT LIKE 'm%%'
                           AND (p.date_of_birth IS NULL OR p.date_of_birth < n.created_at::date - 12 * 365)
                         ORDER BY n.created_at, n.id""", args):
        of(n["patient_id"])["notes"].append({**n, "text": plain(n.pop("content"))})
    for b in q(conn, f"""SELECT id, mother_patient_id, date_of_birth AS dob FROM royan_patients
                         WHERE mother_patient_id IS NOT NULL {one.replace('patient_id', 'mother_patient_id')}""", args):
        if b["mother_patient_id"] in women:
            of(b["mother_patient_id"])["babies"].append(b)

    made = {"mothers": 0, "pregnancies": 0, "visits": 0, "deliveries": 0}
    # The tables start empty, and the database settles how it checks each new row (does that pregnancy exist?) at the first one:
    # on an empty table it reads the whole table, and then does so for every row as the table fills. Keep it on the indexes.
    ex(conn, "SET LOCAL enable_seqscan = off")
    for t in ("royan_anc_records", "royan_anc_visits", "royan_delivery_records"):
        ex(conn, f"ANALYZE {t}")                                            # also drops any way of checking settled before
    for pid, w in women.items():
        ex(conn, "SAVEPOINT one_mother")
        try:
            got = _save(conn, pid, pregnancies(w["notes"], w["charges"], w["babies"], today))
        except Exception:                                                   # one mother's odd record never holds up the others
            logger.exception("antenatal history: patient %s was skipped", pid)
            ex(conn, "ROLLBACK TO SAVEPOINT one_mother")
            continue
        ex(conn, "RELEASE SAVEPOINT one_mother")
        for k, n in got.items():
            made[k] += n
    ex(conn, "SET LOCAL enable_seqscan = on")
    for t in ("royan_anc_records", "royan_anc_visits", "royan_delivery_records"):
        ex(conn, f"ANALYZE {t}")
    _from_vitals(conn, only_patient)
    _from_lab(conn, only_patient)
    made["babies"] = _link_babies(conn) if not only_patient else 0
    return made


def _from_vitals(conn, only_patient: Optional[int]) -> None:
    """The nurse's weight and blood pressure of the same day, where the doctor's note does not repeat them. Matched here, not in
    one SQL join: on tables filled a moment ago the database can choose a plan that runs for many minutes."""
    from src.fin.db import ex, q
    want = q(conn, f"""SELECT id, patient_id, visit_date, weight_kg, bp_systolic FROM royan_anc_visits
                       WHERE external_source = 'hope' AND (weight_kg IS NULL OR bp_systolic IS NULL) {'AND patient_id = %s' if only_patient else ''}""",
             (only_patient,) if only_patient else ())
    ids = sorted({v["patient_id"] for v in want})
    weight: dict[tuple, Any] = {}
    pressure: dict[tuple, tuple] = {}
    for i in range(0, len(ids), 300):
        for r in q(conn, """SELECT patient_id, (recorded_at AT TIME ZONE 'Africa/Lagos')::date AS day, weight, bp_systolic AS s, bp_diastolic AS d
                            FROM royan_vitals WHERE patient_id = ANY(%s) ORDER BY recorded_at""", (ids[i:i + 300],)):
            key = (r["patient_id"], r["day"])
            if r["weight"] and 35 <= r["weight"] <= 220:
                weight.setdefault(key, r["weight"])
            if r["s"] and r["d"] and 70 <= r["s"] <= 240 and 35 <= r["d"] <= 150:
                pressure.setdefault(key, (r["s"], r["d"]))
    new = []
    for v in want:
        key = (v["patient_id"], v["visit_date"])
        w, bp = weight.get(key) if v["weight_kg"] is None else None, pressure.get(key) if v["bp_systolic"] is None else None
        if w or bp:
            new.append((v["id"], w, *(bp or (None, None))))
    for i in range(0, len(new), 500):
        part = new[i:i + 500]
        ex(conn, "UPDATE royan_anc_visits v SET weight_kg = COALESCE(v.weight_kg, x.w), bp_systolic = COALESCE(v.bp_systolic, x.s), bp_diastolic = COALESCE(v.bp_diastolic, x.d) "
                 "FROM (VALUES " + ", ".join(["(%s::bigint, %s::numeric, %s::int, %s::int)"] * len(part)) + ") AS x(id, w, s, d) WHERE v.id = x.id",
           tuple(n for row in part for n in row))


_LAB_SQL = """
    SELECT o.patient_id, upper(o.test_name) AS test, (COALESCE(o.ordered_at, r.resulted_at) AT TIME ZONE 'Africa/Lagos')::date AS day,
           COALESCE(r.result_summary, '') || ' ' || COALESCE(r.result_data::text, '') AS result
    FROM royan_lab_orders o JOIN royan_lab_results r ON r.lab_order_id = o.id
    WHERE o.patient_id = ANY(%s) AND o.test_name ~* '^HIV 1|ELISA HIV|HEPATITIS B SURFACE|^VDRL|BLOOD GROUP|GENOTYPE'
    ORDER BY COALESCE(o.ordered_at, r.resulted_at) DESC"""


def lab_facts(rows: list[dict]) -> dict:
    """Blood group, rhesus, genotype and the screening results, newest first, from lab result rows."""
    out: dict[str, str] = {}
    for r in rows:
        text, test = r["result"], r["test"]
        if "GROUP" in test or "GENOTYPE" in test:
            m = re.search(r"blood group[^A-Za-z0-9]{1,30}(?:result[^A-Za-z0-9]{1,10})?\W*(AB|A|B|O|0)\b\W{0,6}(?:RH\w*)?\W{0,6}(?:D\W{0,4})?(pos|neg|\+|-)?", text, re.I)
            if m:
                out.setdefault("blood_group", m.group(1).upper().replace("0", "O"))
                sign = m.group(2) or (re.search(r"rh\w*\W{0,6}(?:'?D'?)?\W{0,10}(pos|neg)", text, re.I) or [None, None])[1]
                if sign:
                    out.setdefault("rhesus", "positive" if sign.lower() in ("pos", "+") else "negative")
            m = re.search(r"genotype[^A-Za-z]{1,20}(?:HB\s*)?(AA|AS|SS|AC|SC|CC)\b(?!/)", text, re.I)
            if m:
                out.setdefault("genotype", m.group(1).upper())
        else:
            key = "hiv_status" if "HIV" in test else "hbsag" if "HEPATITIS" in test else "syphilis"
            res = None if re.search(r"not auth|pending|not done|manual", text, re.I) else _result(text)
            if res:
                out.setdefault(key, res)
    return out


def _from_lab(conn, only_patient: Optional[int]) -> None:
    """Blood group, genotype, HIV, HBsAg and VDRL from the laboratory, for what the notes do not say. Blood group and
    genotype hold for life; the screening tests only within the pregnancy."""
    from src.fin.db import ex, q
    recs = q(conn, f"""SELECT id, patient_id, booked_on, COALESCE(ended_on, edd, booked_on + 280) AS until, risk_factors, blood_group, rhesus, genotype, hiv_status, hbsag, syphilis
                       FROM royan_anc_records WHERE external_source = 'hope' AND updated_by IS NULL {'AND patient_id = %s' if only_patient else ''}""",
             (only_patient,) if only_patient else ())
    by: dict[int, list[dict]] = {}
    ids = list({r["patient_id"] for r in recs})
    for i in range(0, len(ids), 500):
        for r in q(conn, _LAB_SQL, (ids[i:i + 500],)):
            by.setdefault(r["patient_id"], []).append(r)
    for r in recs:
        rows = by.get(r["patient_id"], [])
        facts = lab_facts([x for x in rows if "GROUP" in x["test"] or "GENOTYPE" in x["test"]])
        facts.update(lab_facts([x for x in rows if not ("GROUP" in x["test"] or "GENOTYPE" in x["test"]) and r["booked_on"] - timedelta(days=60) <= x["day"] <= r["until"]]))
        new: dict[str, Any] = {k: v for k, v in facts.items() if not r[k]}
        for k in ("hiv_status", "hbsag", "syphilis"):
            if r[k] and facts.get(k) and facts[k] != r[k]:
                new[k] = None                                               # the note and the laboratory disagree: for the clinic to settle
        if "rhesus" in new and r["blood_group"] and facts.get("blood_group") != r["blood_group"]:
            del new["rhesus"]
        risks = [x for x in (r["risk_factors"] or "").split("; ") if x]
        for flag, on in (("Rhesus negative", new.get("rhesus") == "negative"), ("Sickle cell disease", new.get("genotype") in ("SS", "SC")),
                         ("Hepatitis B positive", (new.get("hbsag") or r["hbsag"]) == "positive")):
            if on and flag not in risks:
                risks.append(flag)
        if "; ".join(risks) != (r["risk_factors"] or ""):
            new["risk_factors"] = "; ".join(risks)
        if new:
            ex(conn, "UPDATE royan_anc_records SET " + ", ".join(f"{k}=%s" for k in new) + " WHERE id=%s", (*new.values(), r["id"]))


def _link_babies(conn) -> int:
    """A baby beside its mother: registered here with her surname, born on the day of her delivery, and nobody else of that surname
    delivered that day. The same evidence rule as migration 218, with the delivery day now known."""
    from src.fin.db import ex, q
    mothers: dict[tuple, set] = {}
    twins: set = set()
    for d in q(conn, """SELECT r.patient_id, r.delivery_date AS day, lower(trim(p.last_name)) AS surname, r.notes LIKE 'Twins%%' AS twins
                        FROM royan_delivery_records r JOIN royan_patients p ON p.id = r.patient_id
                        WHERE r.external_source = 'hope' AND r.delivery_date IS NOT NULL AND length(trim(p.last_name)) > 2""", ()):
        for off in (-1, 0, 1):
            mothers.setdefault((d["surname"], d["day"] + timedelta(days=off)), set()).add(d["patient_id"])
        if d["twins"]:
            twins.add(d["patient_id"])
    found: dict[tuple, list[int]] = {}
    for b in q(conn, """SELECT id, lower(trim(last_name)) AS surname, date_of_birth AS dob FROM royan_patients
                        WHERE mother_patient_id IS NULL AND date_of_birth > DATE '2015-01-01'""", ()):
        who = mothers.get((b["surname"], b["dob"]), set()) - {b["id"]}
        if len(who) == 1:
            found.setdefault((next(iter(who)), b["dob"].year), []).append(b["id"])
    linked = 0
    for (mother, _), kids in found.items():
        if len(kids) > (3 if mother in twins else 1):
            continue
        for kid in kids:
            ex(conn, "UPDATE royan_patients SET mother_patient_id = %s, mother_link_basis = 'inferred_delivery_day' WHERE id = %s AND mother_patient_id IS NULL", (mother, kid))
            linked += 1
    return linked


def run_once() -> Optional[dict]:
    """Bring the old system's antenatal records in, once. Safe in several processes: the job row is taken first."""
    from src.fin.db import ex, q1, tx
    with tx() as conn:
        if not q1(conn, "SELECT to_regclass('public.royan_anc_import') AS t")["t"]:
            return None
        job = q1(conn, "SELECT finished_at FROM royan_anc_import WHERE id = 1 FOR UPDATE")
        if not job or job["finished_at"]:
            return None
        made = build(conn)
        ex(conn, "UPDATE royan_anc_import SET finished_at = now(), mothers = %s, pregnancies = %s, visits = %s, deliveries = %s, babies = %s WHERE id = 1",
           (made["mothers"], made["pregnancies"], made["visits"], made["deliveries"], made["babies"]))
    logger.info("antenatal records from the old system: %s", made)
    return made
