#!/usr/bin/env bash
# Update the running docker compose stack to one tested commit. Called by .github/workflows/deploy.yml on the
# hospital server's self-hosted runner, from a fresh checkout of that commit:
#
#   bash deploy/ci-deploy.sh <commit sha>
#
#   1. find the live stack (its folder, project name and compose files) and check it is safe to update
#   2. back up the database -> <repo>/data-dump/pre_deploy_<time>_<sha>.dump (the newest 3 are kept)
#   3. fast-forward the live copy to the commit and build the images, while the old containers keep running
#   4. recreate the changed containers (the backend applies new migrations as it starts)
#   5. check the database, the API through nginx, and the pages
#
# The backup comes before any change because the watchdog (DEPLOYMENT.md Step 12) runs "docker compose up -d" every
# minute, and could start a new image, with its migrations, as soon as it is built.
#
# It never writes deploy/.env, never removes a volume, and never installs a new server: for that see DEPLOYMENT.md.
set -Eeuo pipefail

SHA="${1:?usage: bash deploy/ci-deploy.sh <commit sha>}"
SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
KEEP_DUMPS=3
HEALTH_WAIT="${HEALTH_WAIT:-900}"     # seconds; the backend's own start period in docker-compose.yml is 600

say()  { echo "[deploy] $*"; }
warn() { echo "::warning::$*"; }
die()  { echo "::error::$*"; exit 1; }

# ── 1. The live stack ────────────────────────────────────────────────────────
if [ -n "$(docker service ls --filter label=com.docker.stack.namespace=royan -q 2>/dev/null || true)" ]; then
  die "This server runs the 'royan' Docker Swarm stack. This script only updates the docker compose stack; nothing was changed."
fi

label() { docker inspect royan_backend --format "{{index .Config.Labels \"com.docker.compose.$1\"}}" 2>/dev/null || true; }

LIVE="${LIVE_DEPLOY_DIR:-}"
[ -n "$LIVE" ] || LIVE="$(label project.working_dir)"
[ -n "$LIVE" ] || die "No running royan_backend container found. Do the first installation by hand (DEPLOYMENT.md), then deploy again."
[ -f "$LIVE/docker-compose.yml" ] || die "No docker-compose.yml in $LIVE. Set the repository variable LIVE_DEPLOY_DIR to the live deploy folder."
[ -s "$LIVE/.env" ] || die "$LIVE/.env is missing or empty."

for key in POSTGRES_USER POSTGRES_PASSWORD POSTGRES_DB JWT_SECRET; do
  grep -qE "^${key}=.+" "$LIVE/.env" || die "$key is not set in $LIVE/.env"
done
grep -qE '^DEV_TOKEN_ENABLED=("?)0\1[[:space:]]*$' "$LIVE/.env" \
  || warn "DEV_TOKEN_ENABLED is not 0 in $LIVE/.env - it defaults to ON. Set DEV_TOKEN_ENABLED=0 on a live server."

# Same project name and compose files as the running stack, so the same volumes (the database!) are used.
PROJECT="$(label project)"
FILES="$(label project.config_files)"
COMPOSE=(docker compose --project-directory "$LIVE")
[ -z "$PROJECT" ] || COMPOSE+=(-p "$PROJECT")
if [ -n "$FILES" ]; then
  IFS=',' read -ra list <<< "$FILES"
  for f in "${list[@]}"; do COMPOSE+=(-f "$f"); done
else
  COMPOSE+=(-f "$LIVE/docker-compose.yml")
fi
"${COMPOSE[@]}" config --quiet || die "The live compose files are not valid."

ROOT="$(git -C "$LIVE" rev-parse --show-toplevel)" || die "$LIVE is not inside a git clone, so it cannot be updated."
OLD="$(git -C "$ROOT" rev-parse HEAD)"
[ "$(git -C "$SRC" rev-parse HEAD)" = "$SHA" ] || die "This checkout is not at $SHA."
if [ -n "$(git -C "$ROOT" status --porcelain --untracked-files=no)" ]; then
  git -C "$ROOT" status --short --untracked-files=no
  die "Files in $ROOT were edited on the server (listed above). Commit or undo them first; nothing was changed."
fi
git -C "$ROOT" fetch --quiet "$SRC" HEAD
git -C "$ROOT" merge-base --is-ancestor "$OLD" "$SHA" \
  || die "The server is at $OLD, which is not an ancestor of $SHA. An older or unrelated commit is never deployed over it."
say "live stack: $LIVE (project ${PROJECT:-default}), ${OLD:0:8} -> ${SHA:0:8}"

# ── 2. Database backup ───────────────────────────────────────────────────────
DUMPS="$ROOT/data-dump"
mkdir -p "$DUMPS"
DB() { "${COMPOSE[@]}" exec -T db sh -c "$1"; }
db_kb="$(DB 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Atc "SELECT pg_database_size(current_database())/1024"' | tr -d '[:space:]')"
free_kb="$(df -Pk "$DUMPS" | awk 'NR==2 {print $4}')"
[ "$free_kb" -gt "$db_kb" ] || die "Not enough disk space in $DUMPS for a backup: ${free_kb} KB free, the database is ${db_kb} KB."

DUMP="$DUMPS/pre_deploy_$(date +%Y%m%d_%H%M%S)_${SHA:0:8}.dump"
say "backing up the database -> $DUMP"
if ! (umask 077; DB 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc -Z6' > "$DUMP.part"); then
  rm -f "$DUMP.part"
  die "The database backup failed; nothing was changed."
fi
"${COMPOSE[@]}" exec -T db pg_restore -l < "$DUMP.part" > /dev/null \
  || { rm -f "$DUMP.part"; die "The database backup cannot be read back; nothing was changed."; }
mv "$DUMP.part" "$DUMP"
# Only this script's own backups are pruned.
find "$DUMPS" -maxdepth 1 -name 'pre_deploy_*.dump' | sort -r | tail -n +$((KEEP_DUMPS + 1)) | while read -r old; do rm -f -- "$old"; done

# ── 3. New code and images ───────────────────────────────────────────────────
git -C "$ROOT" merge --quiet --ff-only "$SHA"
say "building images"
if ! "${COMPOSE[@]}" build; then
  git -C "$ROOT" reset --quiet --hard "$OLD"      # safe: checked above that nothing was edited here
  die "The build failed. The live copy is back at ${OLD:0:8}."
fi

# ── 4. Update the containers ─────────────────────────────────────────────────
failed() {
  "${COMPOSE[@]}" ps || true
  "${COMPOSE[@]}" logs --tail 60 backend nginx || true
  echo "[deploy] To go back to the previous version, on the server:"
  echo "    git -C $ROOT reset --hard $OLD && ${COMPOSE[*]} up -d --build"
  echo "[deploy] New migrations stay applied. The database as it was before this deploy: $DUMP"
  die "$1"
}

say "updating containers"
# The watchdog may be running the same command at this moment; if the two collide, the second try settles it.
"${COMPOSE[@]}" up -d || { sleep 15; "${COMPOSE[@]}" up -d; } || failed "docker compose up failed."
# These files are mounted one by one, so a running nginx keeps the old ones until its container is recreated.
if ! git -C "$ROOT" diff --quiet "$OLD" "$SHA" -- deploy/nginx; then
  say "nginx settings changed: recreating nginx"
  "${COMPOSE[@]}" up -d --no-deps --force-recreate nginx || failed "nginx could not be recreated."
fi

# ── 5. Checks ────────────────────────────────────────────────────────────────
say "waiting for the backend (up to ${HEALTH_WAIT}s)"
deadline=$((SECONDS + HEALTH_WAIT))
until [ "$(docker inspect royan_backend --format '{{.State.Health.Status}}' 2>/dev/null)" = healthy ]; do
  [ "$SECONDS" -lt "$deadline" ] || failed "The backend is not healthy after ${HEALTH_WAIT}s."
  sleep 5
done

PORT="$("${COMPOSE[@]}" port nginx 443 | sed -n '1s/.*://p')"
BASE="https://localhost:${PORT:-443}"
# -k: on localhost the certificate's name never matches. No -L: a redirect must not count as a pass.
page() { curl -sk --max-time 20 --retry 5 --retry-delay 3 --retry-connrefused -o /dev/null -w '%{http_code}' "$BASE$1" || true; }

# /health answers 200 even when the database is down, so read what it says.
health="$(curl -fsk --max-time 20 --retry 5 --retry-delay 3 --retry-connrefused "$BASE/health" || true)"
grep -qE '"db_connected": *true' <<< "$health" || failed "$BASE/health does not report a working database: ${health:-no answer}"
[ "$(page /)" = 200 ] || failed "The staff app does not open at $BASE/"
if grep -qx patient_portal <<< "$("${COMPOSE[@]}" config --services)"; then
  [ "$(page /portal/)" = 200 ] || failed "The patient portal does not open at $BASE/portal/"
fi

say "done: ${SHA:0:8} is live"
