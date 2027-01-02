#!/usr/bin/env bash
# Bring the old system's referral rebates into Roy (client, 2 Jan 2027), so Scancare's rebate reports cover any period.
# The file (dr_info_rebates.csv) is made from the old system's last copy; it holds bank details, so it is never put in git.
# Update the code first (bash update.sh: it adds migration 402), then:
#     bash load_old_rebates.sh /path/to/dr_info_rebates.csv            (rebates before 1 Dec 2026 were paid outside Roy)
#     bash load_old_rebates.sh /path/to/dr_info_rebates.csv 2026-11-01 (another day)
# Safe to run again. Nothing is paid or posted: finance pays from the Referring doctors page as before.
set -euo pipefail
cd "$(dirname "$0")"
FILE="${1:?usage: bash load_old_rebates.sh <dr_info_rebates.csv> [paid-before day, default 2026-12-01]}"
BEFORE="${2:-2026-12-01}"
[[ -f "$FILE" ]] || { echo "$FILE not found"; exit 1; }
[[ "$BEFORE" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}$ ]] || { echo "The day must look like 2026-12-01"; exit 1; }
head -1 "$FILE" | grep -q '^hope_order_id,doctor_id,' || { echo "$FILE is not the old system's rebate file"; exit 1; }
docker compose exec -T db sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -tAc "SELECT 1 FROM information_schema.columns WHERE table_name = '\''royan_radiology_orders'\'' AND column_name = '\''old_paid'\''"' \
  | grep -q 1 || { echo "Run bash update.sh first (it adds what this needs)."; exit 1; }
{ sed '/^COPY old_rebate FROM STDIN/q' load_old_rebates.sql; tr -d '\r' < "$FILE"; printf '\\.\n'; sed '1,/^COPY old_rebate FROM STDIN/d' load_old_rebates.sql; } \
  | docker compose exec -T db sh -c "psql -U \"\$POSTGRES_USER\" -d \"\$POSTGRES_DB\" -v ON_ERROR_STOP=1 -q -v before=$BEFORE"
echo "Done. Open Scancare > Referring doctors and pick any period."
