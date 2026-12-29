#!/usr/bin/env bash
# One command to update the hospital to the latest code (admin, 28 Dec 2026). From the deploy folder:
#
#   bash update.sh
#
# In order, stopping at the first problem:
#   1. checks nobody edited files on the server, and that there is room for a backup
#   2. backs up the database -> ../data-dump/pre_update_<time>.dump (the newest 3 are kept), but only when the new
#      code changes the database (new files in backend/migrations); otherwise the nightly backup is enough
#   3. pulls the latest code and builds the new images, while the running app keeps serving
#      (a failed build puts the code back and changes nothing)
#   4. starts the new backend, staff app and patient portal (the backend applies new migrations as it starts)
#   5. recreates nginx, so it picks up its settings and the new containers
#   6. waits until the backend is healthy, then checks the database, the staff app and the portal through nginx
#
# bash update.sh --no-pull     rebuilds what is in the folder without pulling (to go back a version).
# bash update.sh --version=v2026.12.1   installs exactly that release (made on the laptop with release.sh), not
#                              whatever is newest on main; also the way back to an earlier release.
# bash update.sh --latest-release       installs the newest release.
# Plain bash update.sh still takes the newest main; after a release it first goes back onto the branch.
# bash update.sh --backup      backs up the database first even when the update does not change it.
# bash update.sh --no-backup   never backs up first (the nightly backup still runs).
#
# The app is down only for the seconds the containers take to swap. It never writes .env and never removes a volume.
set -Eeuo pipefail
# Read whole before running: git pull below may rewrite this very file.
{
cd "$(dirname "${BASH_SOURCE[0]}")"
PULL=1; BACKUP=auto; TAG=""; LATEST=0
for a in "$@"; do
  case "$a" in
    --no-pull) PULL=0 ;;        # rebuild what is here (used to go back a version)
    --backup) BACKUP=yes ;;
    --no-backup) BACKUP=no ;;
    --version=*) TAG="${a#--version=}" ;;     # a release: a v* tag made by release.sh
    --latest-release) LATEST=1 ;;
    *) echo "Unknown option: $a (use --no-pull, --backup, --no-backup, --version=vYYYY.MM.N or --latest-release)" >&2; exit 2 ;;
  esac
done

APP_SERVICES=(backend frontend patient_portal log_watcher)   # log_watcher: the Reliability Console's findings (28 Dec 2026)
KEEP_DUMPS=3
HEALTH_WAIT="${HEALTH_WAIT:-900}"   # seconds; the backend's own start period in docker-compose.yml is 600

say() { echo -e "\033[0;36m[update]\033[0m $*"; }
# Plain progress lines: the live progress view redraws itself and, on some terminals, prints every redraw again.
DC=(docker compose); docker compose --progress plain version >/dev/null 2>&1 && DC=(docker compose --progress plain)
die() { echo -e "\033[0;31m[update] $*\033[0m" >&2; exit 1; }

# ── 1. Safe to start? ─────────────────────────────────────────────────────────
[ -s .env ] || die ".env is missing or empty here ($(pwd)). Run this from the live deploy folder."
docker compose config --quiet || die "docker-compose.yml is not valid; nothing was changed."
ROOT="$(git rev-parse --show-toplevel)"
if [ -n "$(git -C "$ROOT" status --porcelain --untracked-files=no)" ]; then
  git -C "$ROOT" status --short --untracked-files=no
  die "Files were edited on this server (listed above). Undo them first (git checkout -- <file>); nothing was changed."
fi
OLD="$(git -C "$ROOT" rev-parse HEAD)"

# What this update moves to: a release (a tag), or the newest code on the branch (as before releases existed).
if [ -n "$TAG" ] || [ "$LATEST" = 1 ]; then
  [ "$PULL" = 1 ] || die "--version / --latest-release and --no-pull do not go together; nothing was changed."
  git -C "$ROOT" fetch --quiet --tags || die "git fetch failed; nothing was changed."
  if [ "$LATEST" = 1 ]; then
    TAG="$(git -C "$ROOT" tag -l 'v*' --sort=-v:refname | head -1)"
    [ -n "$TAG" ] || die "There is no release yet (make one on the laptop with release.sh); nothing was changed."
  fi
  git -C "$ROOT" rev-parse -q --verify "refs/tags/$TAG^{commit}" > /dev/null || die "There is no release $TAG; nothing was changed."
  TARGET="refs/tags/$TAG^{commit}"
else
  BRANCH="$(git -C "$ROOT" symbolic-ref -q --short HEAD || echo main)"   # after a release HEAD is on the tag, not a branch
  TARGET="$BRANCH@{u}"
fi

# ── 2. Database backup, when the update changes the database ─────────────────
DUMPS="$ROOT/data-dump"; mkdir -p "$DUMPS"
DUMP=""
if [ "$BACKUP" = auto ]; then
  BACKUP=no
  if [ "$PULL" = 1 ]; then
    git -C "$ROOT" fetch --quiet || die "git fetch failed; nothing was changed."
    NEW_MIGRATIONS="$(git -C "$ROOT" diff --name-only --diff-filter=A "$OLD" "$TARGET" -- backend/migrations || true)"
    if [ -n "$NEW_MIGRATIONS" ]; then
      BACKUP=yes
      say "this update changes the database:"; echo "$NEW_MIGRATIONS" | sed 's/^/    /'
    else
      say "this update does not change the database: no backup needed (the nightly backup in Settings › Backups still runs)"
    fi
  fi
fi
if [ "$BACKUP" = yes ]; then
DB() { docker compose exec -T db sh -c "$1"; }
db_kb="$(DB 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Atc "SELECT pg_database_size(current_database())/1024"' | tr -d '[:space:]')" \
  || die "Cannot reach the database to back it up; nothing was changed."
free_kb="$(df -Pk "$DUMPS" | awk 'NR==2 {print $4}')"
[ "$free_kb" -gt "$db_kb" ] || die "Not enough disk space for a backup: ${free_kb} KB free, the database is ${db_kb} KB. Nothing was changed."
DUMP="$DUMPS/pre_update_$(date +%Y%m%d_%H%M%S).dump"
say "backing up the database -> $DUMP"
if ! (umask 077; DB 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc -Z1' > "$DUMP.part"); then   # light compression: much faster
  rm -f "$DUMP.part"; die "The database backup failed; nothing was changed."
fi
docker compose exec -T db pg_restore -l < "$DUMP.part" > /dev/null \
  || { rm -f "$DUMP.part"; die "The backup cannot be read back; nothing was changed."; }
mv "$DUMP.part" "$DUMP"
find "$DUMPS" -maxdepth 1 -name 'pre_update_*.dump' | sort -r | tail -n +$((KEEP_DUMPS + 1)) | while read -r f; do rm -f -- "$f"; done
fi

# ── 3. New code and images (the running app is untouched) ────────────────────
if [ "$PULL" = 1 ] && [ -n "$TAG" ]; then
  say "moving to release $TAG"
  git -C "$ROOT" checkout --quiet --detach "refs/tags/$TAG" || die "Could not move to $TAG; nothing was changed."
elif [ "$PULL" = 1 ]; then
  if ! git -C "$ROOT" symbolic-ref -q HEAD > /dev/null; then
    say "going back onto $BRANCH (the last update installed a release)"
    git -C "$ROOT" checkout --quiet "$BRANCH" || die "Could not go back onto $BRANCH; nothing was changed."
  fi
  say "pulling the latest code"
  git -C "$ROOT" pull --ff-only || die "git pull failed; nothing was changed."
fi
NEW="$(git -C "$ROOT" rev-parse HEAD)"
# The version this server runs, for Settings (a release name, or the release plus commits since and the commit).
VERSION_NOW="$(git -C "$ROOT" describe --tags --match 'v*' --always 2>/dev/null || echo "${NEW:0:8}")"
mkdir -p "$ROOT/backend/src" && echo "$VERSION_NOW" > "$ROOT/backend/src/VERSION" || say "could not write backend/src/VERSION (Settings will not show the version)"
[ "$NEW" != "$OLD" ] || say "already up to date (${OLD:0:8}); restarting anyway"
say "building images (the app keeps running meanwhile)"
if ! "${DC[@]}" build "${APP_SERVICES[@]}"; then
  git -C "$ROOT" reset --quiet --hard "$OLD"
  die "The build failed. The code is back at ${OLD:0:8} and the running app was not touched."
fi

# ── 4 and 5. Swap the containers, then nginx ─────────────────────────────────
failed() {
  docker compose ps || true
  docker compose logs --tail 60 backend nginx || true
  echo "[update] To go back to the previous version:"
  echo "    git -C $ROOT reset --hard $OLD && bash update.sh --no-pull     (or: bash update.sh --version=<the release before>)"
  if [ -n "$DUMP" ]; then echo "[update] The database as it was before this update: $DUMP"
  else echo "[update] This update made no backup (it did not change the database); the nightly backups are listed in Settings › Backups."; fi
  die "$1"
}
say "starting the new backend, staff app and patient portal"
# --no-build: the images were built above, while the old containers kept serving; up only swaps them (seconds each).
"${DC[@]}" up -d --no-build "${APP_SERVICES[@]}" || { sleep 15; "${DC[@]}" up -d --no-build "${APP_SERVICES[@]}"; } || failed "docker compose up failed."
say "recreating nginx"
"${DC[@]}" up -d --no-deps --no-build --force-recreate nginx || failed "nginx could not be recreated."

# ── 6. Checks ────────────────────────────────────────────────────────────────
say "waiting for the backend to be healthy (up to ${HEALTH_WAIT}s)"
deadline=$((SECONDS + HEALTH_WAIT))
until [ "$(docker inspect royan_backend --format '{{.State.Health.Status}}' 2>/dev/null)" = healthy ]; do
  [ "$SECONDS" -lt "$deadline" ] || failed "The backend is not healthy after ${HEALTH_WAIT}s."
  sleep 5
done
BASE="https://localhost"
page() { curl -sk --max-time 20 --retry 5 --retry-delay 3 --retry-connrefused -o /dev/null -w '%{http_code}' "$BASE$1" || true; }
health="$(curl -fsk --max-time 20 --retry 5 --retry-delay 3 --retry-connrefused "$BASE/health" || true)"
grep -qE '"db_connected": *true' <<< "$health" || failed "/health does not report a working database: ${health:-no answer}"
[ "$(page /)" = 200 ] || failed "The staff app does not open."
[ "$(page /portal/)" = 200 ] || failed "The patient portal does not open."

say "done: $VERSION_NOW (${NEW:0:8}) is live. Press Ctrl+F5 in the browser."
exit 0
}
