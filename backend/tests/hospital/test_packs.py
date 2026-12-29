"""Data packs: the shipped packs are well formed; installing adds, updates only what the hospital has not changed,
never deletes, and a dry run changes nothing."""
import json

import pytest

from src.fin.db import q1
from src.services import packs


def _pack(root, key, version, rows, lists=None):
    d = root / key
    d.mkdir(exist_ok=True)
    (d / "pack.json").write_text(json.dumps({"key": key, "name": "Test pack", "version": version,
                                             "lists": lists or {"qa_checklists": "c.json"}}))
    (d / "c.json").write_text(json.dumps(rows))


def test_the_shipped_packs_are_well_formed(conn):
    shipped = {p["key"]: p for p in packs.available()}
    assert {"clinical-starter", "quality-starter"} <= set(shipped)
    for p in shipped.values():
        for name in p["lists"]:
            rows = packs.rows_of(p, name)
            assert rows and all(set(r) <= set(packs.LISTS[name]["cols"]) for r in rows)
            assert not any("price" in c or "cost" in c for c in packs.LISTS[name]["cols"])     # a pack never carries prices
    listed = {p["key"]: p for p in packs.listing(conn)["packs"]}
    assert listed["clinical-starter"]["lists"][0]["rows"] > 0


def test_a_starter_pack_on_a_fresh_database_finds_its_rows_there(conn):
    out = packs.install(conn, "quality-starter", who="test")
    assert all(c["added"] + c["same"] + c["kept"] == sum(c.values()) for c in out["lists"].values())
    assert q1(conn, "SELECT version FROM royan_packs WHERE key = 'quality-starter'")["version"] == out["version"]


def test_install_update_and_the_hospitals_own_changes(conn, tmp_path, monkeypatch):
    monkeypatch.setattr(packs, "PACKS_DIR", tmp_path)
    row = {"code": "T-PACK-1", "name": "Pack checklist", "area_type": "ward", "description": "v1", "items": ["a", "b"], "active": True}
    _pack(tmp_path, "t-pack", "1", [row])
    before = packs.install(conn, "t-pack", dry_run=True)
    assert before["lists"]["qa_checklists"]["added"] == 1
    assert not q1(conn, "SELECT 1 FROM royan_qa_checklists WHERE code = 'T-PACK-1'")          # the dry run changed nothing
    assert packs.install(conn, "t-pack")["lists"]["qa_checklists"]["added"] == 1
    assert q1(conn, "SELECT items FROM royan_qa_checklists WHERE code = 'T-PACK-1'")["items"] == ["a", "b"]

    _pack(tmp_path, "t-pack", "2", [dict(row, description="v2")])                             # the pack changed it
    assert packs.install(conn, "t-pack")["lists"]["qa_checklists"]["updated"] == 1
    assert q1(conn, "SELECT description FROM royan_qa_checklists WHERE code = 'T-PACK-1'")["description"] == "v2"
    assert packs.install(conn, "t-pack")["lists"]["qa_checklists"]["same"] == 1

    conn.cursor().execute("UPDATE royan_qa_checklists SET description = 'ours' WHERE code = 'T-PACK-1'")   # the hospital's edit
    _pack(tmp_path, "t-pack", "3", [dict(row, description="v3")])
    assert packs.install(conn, "t-pack")["lists"]["qa_checklists"]["kept"] == 1
    assert q1(conn, "SELECT description FROM royan_qa_checklists WHERE code = 'T-PACK-1'")["description"] == "ours"

    _pack(tmp_path, "t-pack", "4", [])                                                        # a pack never deletes
    packs.install(conn, "t-pack")
    assert q1(conn, "SELECT 1 FROM royan_qa_checklists WHERE code = 'T-PACK-1'")


def test_a_row_the_hospital_had_before_the_pack_is_kept(conn, tmp_path, monkeypatch):
    monkeypatch.setattr(packs, "PACKS_DIR", tmp_path)
    q1(conn, "INSERT INTO royan_qa_checklists (code, name, area_type, items) VALUES ('T-PACK-2', 'Ours', 'ward', '[]') RETURNING 1")
    _pack(tmp_path, "t-pack", "1", [{"code": "T-PACK-2", "name": "Theirs", "area_type": "ward", "items": []}])
    assert packs.install(conn, "t-pack")["lists"]["qa_checklists"]["kept"] == 1
    assert q1(conn, "SELECT name FROM royan_qa_checklists WHERE code = 'T-PACK-2'")["name"] == "Ours"


def test_a_bad_pack_is_refused(conn, tmp_path, monkeypatch):
    monkeypatch.setattr(packs, "PACKS_DIR", tmp_path)
    _pack(tmp_path, "t-bad", "1", [], lists={"royan_patients": "c.json"})
    with pytest.raises(packs.PackError, match="not a list"):
        packs.get("t-bad")
    (tmp_path / "t-bad").rename(tmp_path / "t-other")
    with pytest.raises(packs.PackError, match="folder"):
        packs.available()
    with pytest.raises(packs.PackError):
        packs.export(conn, "royan_patients")
    assert packs.export(conn, "qa_checklists") and all("created_by" not in r for r in packs.export(conn, "qa_checklists"))
