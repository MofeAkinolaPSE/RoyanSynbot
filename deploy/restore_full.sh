#!/usr/bin/env bash
# Load the go-live dump on the client server as an EXACT copy, KEEPING every
# sign-in already made on this server. (Replaces DEPLOYMENT.md Step 9B's
# data-only restore, which silently lost data: tables created by the ETL rather
# than migrations, ETL-filled catalogs, radiology events, and Roy Books rows
# that collided with migration seeds.)
#
#   cd /opt/royan/RoyanSynbot/deploy
#   bash restore_full.sh synbot_health_ready_20261202.dump
#
# Put the dump in the folder docker-compose.yml mounts into the db container as
# /dump-inbox. Update the code on this server FIRST (git pull + docker compose
# up -d --build) so the schema matches the machine that made the dump.
#
#   1. stop backend + portal (nothing may hold the database open)
#   2. safety backup of the whole current database  -> pre_restore_<time>.dump
#   3. save this server's logins, staff links, sessions, registrations,
#      preferences and module access                -> keep_accounts_<time>.dump
#   4. drop + recreate the database, full pg_restore of the go-live dump
#   5. post_restore_cleanup.sql: clear the build machine's logins/telemetry
#   6. keep_accounts_merge.sql: put this server's logins back, attached to the
#      matching staff records (same password - nobody has to re-register)
#      keep_work_save/merge.sql do the same for the work entered in Roy since 11 Dec 2026 (patients, scans and reports,
#      lab results, bills, payments), joined with what Hope has so nothing is there twice
#   7. start backend + portal
# Any error stops the script (see the rollback note it prints).
set -euo pipefail

DUMP="${1:?usage: bash restore_full.sh <dump file name in the /dump-inbox folder>}"
cd "$(dirname "$0")"

DB() { docker compose exec -T db sh -c "$1"; }
PUT() { docker compose exec -T db sh -c "cat > /dump-inbox/$1" < "$1"; }

DB "test -f /dump-inbox/$DUMP" || { echo "/dump-inbox/$DUMP not visible in the db container - put the dump in the folder docker-compose.yml mounts as /dump-inbox"; exit 1; }
PUT post_restore_cleanup.sql
PUT keep_accounts_save.sql
PUT keep_accounts_merge.sql
PUT keep_work_save.sql
PUT keep_work_merge.sql

# Only the app services this server actually has (some servers run no portal).
APP=$(docker compose config --services | grep -xE 'backend|portal' | tr '
' ' ')
[ -n "$APP" ] || { echo "no backend service found in docker-compose.yml"; exit 1; }

STAMP=$(date +%Y%m%d_%H%M)
BACKUP="pre_restore_$STAMP.dump"
KEEP="keep_accounts_$STAMP.dump"
WORK="keep_work_$STAMP.dump"
on_error() {
  echo
  echo "!! restore_full.sh stopped at an error (see above). Nothing after that step ran."
  echo "   The database as it was before:   /dump-inbox/$BACKUP"
  echo "   This server's accounts alone:     /dump-inbox/$KEEP"
  echo "   The work entered in Roy alone:    /dump-inbox/$WORK"
  echo "   To go back to before:  docker compose exec -T db sh -c 'dropdb -U \"\$POSTGRES_USER\" \"\$POSTGRES_DB\" && createdb -U \"\$POSTGRES_USER\" \"\$POSTGRES_DB\" && pg_restore -U \"\$POSTGRES_USER\" -d \"\$POSTGRES_DB\" --no-owner --no-acl /dump-inbox/$BACKUP'"
  echo "   then: docker compose start $APP"
}
trap on_error ERR

echo "[1/7] stopping $APP"
docker compose stop $APP

echo "[2/7] safety backup of the current database -> $BACKUP"
DB 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc -Z6 -f /dump-inbox/'"$BACKUP"

echo "[3/7] saving this server's sign-ins -> $KEEP"
DB 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1 -q -f /dump-inbox/keep_accounts_save.sql'
DB 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -n keep_accounts -Fc -f /dump-inbox/'"$KEEP"
echo "      saving the work entered in Roy (patients, scans, lab, bills, payments) -> $WORK"
DB 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1 -q -f /dump-inbox/keep_work_save.sql'
DB 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -n keep_work -Fc -f /dump-inbox/'"$WORK"

echo "[4/7] recreate database and restore $DUMP (10-30 min)"
DB 'psql -U "$POSTGRES_USER" -d postgres -v ON_ERROR_STOP=1 -q \
      -c "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '"'"'$POSTGRES_DB'"'"' AND pid <> pg_backend_pid();" \
      -c "DROP DATABASE \"$POSTGRES_DB\";" -c "CREATE DATABASE \"$POSTGRES_DB\";"'
# Skip one index: the GIN over every archived Hope row's payload (1.2M rows) crashed Postgres while being built
# in two test restores (2026-12-02). Nothing queries inside the payload (the app reads the archive by
# source_table, which keeps its own index), so the data is restored in full without it.
DB 'pg_restore -l /dump-inbox/'"$DUMP"' | grep -v "INDEX public idx_royan_hope_ref_archive_payload " > /tmp/restore_full.list'
# --exit-on-error: a clean restore prints nothing; any error stops here, loudly.
DB 'pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --no-owner --no-acl --exit-on-error -L /tmp/restore_full.list /dump-inbox/'"$DUMP"

echo "[5/7] clear the build machine's logins and telemetry"
DB 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1 -q -f /dump-inbox/post_restore_cleanup.sql'

echo "[6/7] putting this server's sign-ins back"
DB 'pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --no-owner --no-acl --exit-on-error /dump-inbox/'"$KEEP"
DB 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1 -f /dump-inbox/keep_accounts_merge.sql'
DB 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "SELECT email, roles, is_active FROM royan_users ORDER BY created_at;"'
echo "      putting the work entered in Roy back, each thing once"
DB 'pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --no-owner --no-acl --exit-on-error /dump-inbox/'"$WORK"
DB 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1 -f /dump-inbox/keep_work_merge.sql'

echo "[7/7] starting $APP"
docker compose start $APP
trap - ERR

echo
echo "Done. Everyone above signs in with the same email and password as before."
echo "Check: docker compose exec db psql -U \"\$POSTGRES_USER\" -d \"\$POSTGRES_DB\" -c 'SELECT count(*) FROM royan_patients;'"
echo "Keep $BACKUP until the team has confirmed everything; it is the only other copy of what was entered here before today."
