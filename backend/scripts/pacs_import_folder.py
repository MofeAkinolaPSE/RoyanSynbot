"""Import old X-ray / CT images from a folder of DICOM files into the app's image server (Orthanc).

For history that cannot be fetched over the network: a CD/USB export, or a copy of the old PACS server's image folder.
Every file is sent as it is; Orthanc skips files that are not DICOM and keeps one copy of an image sent twice (it replaces it), so it is
safe to run again on the same folder. Images appear for the patient whose MRN equals the study's Patient ID; studies
with any other ID are listed on Radiology > Image server > "Not matched to a patient".

On the server (from /opt/royan/RoyanSynbot/deploy), with the folder at ../data-dump/old-images:
    docker compose cp ../data-dump/old-images backend:/tmp/old-images
    docker compose exec -w /backend -e PYTHONPATH=/backend backend python scripts/pacs_import_folder.py /tmp/old-images
    docker compose exec backend rm -rf /tmp/old-images
"""
from __future__ import annotations

import os
import sys
import time

import requests

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from src.services.pacs import ORTHANC_URL, _AUTH  # noqa: E402

SKIP = {"DICOMDIR", "AUTORUN.INF", "Thumbs.db", ".DS_Store"}
SKIP_EXT = {".exe", ".dll", ".inf", ".ini", ".htm", ".html", ".txt", ".pdf", ".jpg", ".png", ".xml", ".js", ".css", ".lnk"}


def main(folder: str) -> int:
    if not os.path.isdir(folder):
        print(f"No folder at {folder}")
        return 2
    sent = ok = dup = not_dicom = failed = 0
    started = time.time()
    with requests.Session() as s:
        s.auth = _AUTH
        for root, _dirs, files in os.walk(folder):
            for name in files:
                if name in SKIP or os.path.splitext(name)[1].lower() in SKIP_EXT:
                    continue
                path = os.path.join(root, name)
                sent += 1
                try:
                    with open(path, "rb") as fh:
                        r = s.post(f"{ORTHANC_URL}/instances", data=fh.read(), timeout=120)
                except (OSError, requests.RequestException) as exc:
                    failed += 1
                    print(f"  failed: {path}: {exc}")
                    continue
                if r.status_code == 200:
                    st = (r.json() or {}).get("Status") if r.content else None
                    if st == "AlreadyStored":
                        dup += 1
                    else:
                        ok += 1
                elif r.status_code == 400:
                    not_dicom += 1
                else:
                    failed += 1
                    print(f"  failed ({r.status_code}): {path}")
                if sent % 200 == 0:
                    print(f"  {sent} files: {ok + dup} stored, {not_dicom} not images, {failed} failed")
    took = int(time.time() - started)
    print(f"Done in {took}s: {sent} files - {ok + dup} images stored (an image already there is replaced, never doubled), {not_dicom} not images, {failed} failed")
    return 1 if failed else 0


if __name__ == "__main__":
    if len(sys.argv) != 2:
        print(__doc__)
        sys.exit(2)
    sys.exit(main(sys.argv[1]))
