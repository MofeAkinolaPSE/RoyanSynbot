#!/usr/bin/env bash
# Move the PACS (Orthanc) scan images to a second disk, so the main drive keeps only the app and its data.
# (The same as move-pacs-images.ps1, for a server where the app runs in Linux / WSL - e.g. /opt/royan/RoyanSynbot.)
#
#   What stays on the main drive: the database, backups, the app, and the PACS index (a small list of what is stored).
#   What moves:                   every image file, to the target folder. In WSL the Windows F: drive is /mnt/f.
#
#   bash deploy/move-pacs-images.sh /mnt/f/RoyanPacs/images                 # copy, switch over, check
#   bash deploy/move-pacs-images.sh /mnt/f/RoyanPacs/images --remove-old    # same, then free the main drive
#
# Safe to run again. The old copies are only removed with --remove-old, after the images were read back from the new
# place. The image server is stopped during the copy (scans sent meanwhile wait at the console): run it out of hours.
# Undo (before --remove-old): delete the PACS_IMAGES_DIR and PACS_STORAGE_DIRECTORY lines from deploy/.env, then
#   docker compose up -d --force-recreate orthanc
set -uo pipefail
cd "$(dirname "$0")"

TARGET=""; REMOVE_OLD=0
for a in "$@"; do
  case "$a" in
    --remove-old) REMOVE_OLD=1 ;;
    *) TARGET="$a" ;;
  esac
done
TARGET="${TARGET:-/mnt/f/RoyanPacs/images}"

say()  { printf '\033[36m==> %s\033[0m\n' "$*"; }
fail() { printf '\033[31mSTOPPED: %s\033[0m\n' "$*"; exit 1; }

# 1. The new place
parent="$(dirname "$TARGET")"
[ -d "$parent" ] || fail "$parent is not there. In WSL the F: drive is /mnt/f - check with: ls /mnt/f  (if it is empty, run 'wsl --shutdown' in Windows and open Ubuntu again)."
mkdir -p "$TARGET" || fail "Cannot create $TARGET (try: sudo mkdir -p $TARGET)"
free_k=$(df -Pk "$TARGET" | awk 'NR==2 {print $4}')
say "$(awk -v k="$free_k" 'BEGIN {printf "%.1f GB", k/1048576}') free at $TARGET"

# 2. Where the images are now
vol=$(docker volume ls -q | grep 'orthanc_storage$' | head -1)
[ -n "$vol" ] || fail "No orthanc_storage volume found. Is the stack deployed from this folder?"
size_k=$(docker run --rm -v "$vol:/from:ro" alpine sh -c 'du -sk /from | cut -f1')
say "Images volume $vol: $(awk -v k="$size_k" 'BEGIN {printf "%.1f GB", k/1048576}')"
[ "$size_k" -lt "$free_k" ] || fail "Not enough space at $TARGET for the images."

# 3. Stop the image server and copy (the 2-character folders are the images; the index files stay)
say "Stopping the image server for the copy"
docker compose stop orthanc >/dev/null
if ! docker run --rm -v "$vol:/from:ro" -v "$TARGET:/to" alpine sh -c \
     "cd /from && find . -mindepth 1 -maxdepth 1 -type d -name '??' -exec cp -R {} /to/ \;"; then
  docker compose up -d orthanc >/dev/null
  fail "The copy failed; nothing was switched. The image server is back as it was."
fi
n_old=$(docker run --rm -v "$vol:/from:ro" alpine sh -c 'find /from -mindepth 2 -type f | wc -l')
n_new=$(docker run --rm -v "$TARGET:/to:ro" alpine sh -c 'find /to -mindepth 2 -type f | wc -l')
say "Files: $n_old in the volume, $n_new in $TARGET"
if [ "$n_new" -lt "$n_old" ]; then
  docker compose up -d orthanc >/dev/null
  fail "Fewer files in the new place than the old; nothing was switched."
fi

# 4. Point the image server at the new place (.env, with a backup copy)
touch .env
cp .env ".env.before-pacs-move"
grep -v -e '^[[:space:]]*PACS_IMAGES_DIR=' -e '^[[:space:]]*PACS_STORAGE_DIRECTORY=' .env.before-pacs-move > .env
printf 'PACS_IMAGES_DIR=%s\nPACS_STORAGE_DIRECTORY=/var/lib/orthanc/images\n' "$TARGET" >> .env
say "Set PACS_IMAGES_DIR=$TARGET in .env (the previous .env is saved as .env.before-pacs-move)"
docker compose up -d --force-recreate orthanc >/dev/null

# 5. Read images back from the new place, through the image server, as the app does
say "Checking the image server reads from $TARGET"
if ! docker compose exec -T backend python - <<'PY'
import os, sys, time, requests
url = os.getenv("PACS_ORTHANC_URL", "http://orthanc:8042"); auth = ("royan", os.getenv("ORTHANC_PASSWORD") or "royan-pacs-change-me")
for _ in range(30):
    try:
        st = requests.get(url + "/statistics", auth=auth, timeout=5).json(); break
    except Exception:
        time.sleep(2)
else:
    print("NOT REACHABLE"); sys.exit(1)
ids = requests.get(url + "/instances?since=0&limit=3", auth=auth, timeout=10).json()
bad = [i for i in ids if requests.get(url + "/instances/" + i + "/file", auth=auth, timeout=60).status_code != 200]
print("studies", st.get("CountStudies"), "images", st.get("CountInstances"), "size_mb", st.get("TotalDiskSizeMB"), "unreadable", len(bad))
sys.exit(1 if bad else 0)
PY
then
  fail "Images could not be read from $TARGET. Undo: cp .env.before-pacs-move .env && docker compose up -d --force-recreate orthanc (the old copies are untouched)."
fi
say "Image server is reading from $TARGET"

# 6. Free the main drive (only when asked, after the check passed)
if [ "$REMOVE_OLD" = 1 ]; then
  say "Removing the old copies from the volume (the index files stay)"
  docker run --rm -v "$vol:/from" alpine sh -c "cd /from && find . -mindepth 1 -maxdepth 1 -type d -name '??' -exec rm -rf {} +"
  say "Done. The main drive's space is free for Docker to reuse."
else
  say "Old copies kept in the volume for now. When you are happy, run again with --remove-old to free the main drive."
fi
