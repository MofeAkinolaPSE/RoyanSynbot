"""Scancare's Recent studies (client, 29 Dec 2026): admin takes a study off the list; the images stay on the image server,
the row stays hidden until shown again, and only admin and management may do it."""
from src.fin.db import q1
from src.services import pacs


def _studies(*ids):
    return [{"ID": i, "MainDicomTags": {"StudyInstanceUID": "1.2." + i, "StudyDate": "20261229", "StudyDescription": "XRAY CHEST PA"},
             "PatientMainDicomTags": {"PatientID": "ZZ-" + i, "PatientName": "TEST^" + i}, "RequestedTags": {}, "LastUpdate": "20261229T10000" + str(n)}
            for n, i in enumerate(ids)]


def test_a_hidden_study_leaves_recent_studies_and_comes_back(conn, monkeypatch):
    monkeypatch.setattr(pacs, "_call", lambda *a, **k: _studies("s-one", "s-two"))
    assert {s["id"] for s in pacs.recent(10)} == {"s-one", "s-two"}
    q1(conn, "INSERT INTO royan_hidden_studies (study_id, reason) VALUES ('s-one', 'Sent twice') RETURNING study_id")
    assert [s["id"] for s in pacs.recent(10)] == ["s-two"]
    q1(conn, "DELETE FROM royan_hidden_studies WHERE study_id = 's-one' RETURNING study_id")
    assert {s["id"] for s in pacs.recent(10)} == {"s-one", "s-two"}


def test_only_admin_and_management_hide_a_study():
    from src.routers import pacs as router
    for path in ("/radiology/image-server/studies/{study_id}/hide", "/radiology/image-server/hidden"):
        assert router.ADMIN_ROLES == ("admin", "management")
        assert any(r.path == path for r in router.router.routes)
