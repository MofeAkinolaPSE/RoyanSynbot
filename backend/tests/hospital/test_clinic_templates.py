"""Specialist Clinics > Clinic templates: a hospital adds a specialty template from Roy's library, copies it, changes
anything and can go back to the library's version; the fields it can hold are checked."""
import pytest

from src.services import clinic_library as lib
from src.services import clinic_templates as ct


def test_every_library_template_is_a_complete_template():
    keys = [t["key"] for t in lib.library()]
    assert len(keys) >= 20 and len(set(keys)) == len(keys) and "urology" in keys and "haematology" in keys
    for t in lib.library():
        fields = ct.clean_fields(t["fields"])                        # the library keeps its own rules
        assert len(fields) == len(t["fields"]) and len(fields) >= 25, t["key"]
        assert {f["key"] for f in fields} == {f["key"] for f in t["fields"]}
        assert t["diagnoses"] and t["order_sets"] and all(d["code"] and d["label"] for d in t["diagnoses"])
    uro = {f["key"]: f for f in lib.get("urology")["fields"]}
    assert uro["psa"] == {"key": "psa", "label": "PSA", "type": "number", "unit": "ng/mL", "normal_low": 0.0, "normal_high": 4.0}
    assert uro["loin_pain"]["type"] == "side" and uro["sec_examination"]["type"] == "section"
    assert "Hard" in uro["prostate_consistency"]["options"]


def test_a_hospital_adds_copies_changes_and_resets_a_clinic_template(conn):
    t = ct.from_library(conn, "urology", "Urology and stones", None)
    assert t["template_name"] == "Urology and stones" and t["source"] == "urology" and t["specialty"] == "urology"
    assert len(t["fields"]) == len(lib.get("urology")["fields"]) and t["follow_up_weeks"] == 6
    with pytest.raises(ct.TemplateError, match="already a template"):
        ct.from_library(conn, "urology", "urology AND stones", None)
    fields = t["fields"] + [{"label": "Stone size", "type": "number", "unit": "mm", "normal_low": "", "normal_high": ""},
                            {"label": "Stone side", "type": "side"}, {"label": "Lithotripsy offered", "type": "boolean"}]
    t2 = ct.update(conn, t["id"], {"fields": fields, "diagnoses": [{"code": "n20.0", "label": "Kidney stone"}], "follow_up_weeks": 2})
    assert t2["fields"][-3] == {"key": "stone_size", "label": "Stone size", "type": "number", "unit": "mm"}
    assert t2["fields"][-1]["type"] == "yes_no" and t2["diagnoses"] == [{"code": "N20.0", "label": "Kidney stone"}]
    copy = ct.copy(conn, t["id"], "Stone clinic", None)
    assert copy["id"] != t["id"] and copy["fields"] == t2["fields"] and copy["source"] == "urology"
    back = ct.reset(conn, t["id"])
    assert back["template_name"] == "Urology and stones" and len(back["fields"]) == len(lib.get("urology")["fields"]) and back["follow_up_weeks"] == 6
    ct.delete(conn, copy["id"])
    assert copy["id"] not in [r["id"] for r in ct.rows(conn)]


def test_a_blank_template_and_what_a_field_must_have(conn):
    t = ct.create(conn, {"template_name": "Wound care clinic", "fields": [{"label": "Wound", "type": "section"},
                         {"label": "Wound site"}, {"label": "Wound site"}, {"label": "Pain", "type": "scale", "required": True}]}, None)
    assert t["specialty"] == "wound_care_clinic" and [f["key"] for f in t["fields"]] == ["sec_wound", "wound_site", "wound_site_2", "pain"]
    assert t["fields"][3]["required"] is True and t["source"] is None
    with pytest.raises(ct.TemplateError, match="did not come from the library"):
        ct.reset(conn, t["id"])
    for bad, why in (("x", "must be a list"), (["x"], "needs a name"), ([{"label": "A", "type": "teleport"}], "Unknown kind"), ([{"label": "", "type": "text"}], "needs a name"),
                     ([{"label": "Grade", "type": "choice"}], "add the choices"), ([{"label": "Only a heading", "type": "section"}], "at least one field"),
                     ([{"label": "Hb", "type": "number", "normal_low": 16, "normal_high": 12}], "low is above")):
        with pytest.raises(ct.TemplateError, match=why):
            ct.clean_fields(bad)
    with pytest.raises(ct.TemplateError, match="3 letters"):
        ct.create(conn, {"template_name": "AB", "fields": [{"label": "A"}]}, None)
