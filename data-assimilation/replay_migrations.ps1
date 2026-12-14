# Re-apply the backend migrations AFTER the ETL has loaded data.
#
#   powershell -File data-assimilation\replay_migrations.ps1 -Db replay_test   # rehearse on a copy
#   powershell -File data-assimilation\replay_migrations.ps1 -Db royan_hospital
#   powershell -File data-assimilation\replay_migrations.ps1 -CloneTo replay_test  # make the copy first
#
# WHY: about 70 migrations (188-258: service catalog from tariffs, per-payer
# prices, HMO cleanup, real rooms, lab template links, MRN sequence, Roy Books
# seeding ...) TRANSFORM loaded data. They were written against a database
# that already held the Hope load. On a fresh volume initdb runs them against
# an empty database, where they do nothing - so they must run again after the
# ETL (2026-12-02: royan_service_catalog had 5 rows instead of ~1,600).
#
# Each file runs in ONE transaction (its own BEGIN/COMMIT lines stripped), so it
# either applies whole or not at all. Files that fail are normally pure DDL that
# already exists; the report lists them with the error so any that also carry
# data changes can be applied by hand. Report: logs\etl\migration_replay_<db>.md
param([string]$Db = 'royan_hospital', [string]$CloneTo, [int]$From = 1)

$ErrorActionPreference = 'Continue'
$env:Path = [Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [Environment]::GetEnvironmentVariable('Path','User')
$Root    = Split-Path $PSScriptRoot -Parent
$Compose = @('compose','-f',"$Root\deploy\docker-compose.yml")

function Invoke-Db([string]$script) {
    $name = "_etl_$([guid]::NewGuid().ToString('N')).sh"
    $path = Join-Path "$Root\data-dump" $name
    [IO.File]::WriteAllText($path, ($script -replace "`r", ''), (New-Object System.Text.UTF8Encoding $false))
    try { & docker @Compose exec -T db sh "/dump-inbox/$name" } finally { Remove-Item $path -ErrorAction SilentlyContinue }
}

if ($CloneTo) {
    # CREATE DATABASE ... TEMPLATE needs no other sessions on the source:
    # stop the backend (and any ETL) first.
    Invoke-Db @"
psql -U "`$POSTGRES_USER" -d postgres -c "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname='`$POSTGRES_DB' AND pid <> pg_backend_pid()" >/dev/null
psql -U "`$POSTGRES_USER" -d postgres -c 'DROP DATABASE IF EXISTS $CloneTo' -c "CREATE DATABASE $CloneTo TEMPLATE `$POSTGRES_DB"
"@
    return
}

$out = Invoke-Db @"
for f in /docker-entrypoint-initdb.d/*.sql; do
  n=`$(basename "`$f"); num=`$(echo "`$n" | sed -E 's/^([0-9]+).*/\1/'); num=`$(expr "`$num" + 0 2>/dev/null || echo 0)
  [ "`$num" -lt $From ] && continue
  # 209 seeds rooms from old ward stays; once 270 has loaded Hope's real rooms, replaying it adds rooms that do not exist.
  [ "`$num" = 209 ] && [ "`$(psql -X -U "`$POSTGRES_USER" -d $Db -tAc 'select count(*) from royan_rooms')" -gt 0 ] && continue
  sed -E '/^[[:space:]]*(BEGIN|COMMIT)[[:space:]]*;[[:space:]]*(--.*)?$/Id' "`$f" > /tmp/replay.sql
  if psql -X -U "`$POSTGRES_USER" -d $Db -1 -v ON_ERROR_STOP=1 -f /tmp/replay.sql > /tmp/replay.out 2> /tmp/replay.err; then
    changes=`$(grep -E '^(INSERT 0 [1-9]|UPDATE [1-9]|DELETE [1-9])' /tmp/replay.out | awk '{t[`$1]+=`$NF} END {for (k in t) printf "%s %d ", k, t[k]}')
    echo "OK|`$n|`$changes"
  else
    echo "FAIL|`$n|`$(grep -m1 ERROR /tmp/replay.err | cut -c1-200)"
  fi
done
"@

$rows = @($out | Where-Object { $_ -match '^(OK|FAIL)\|' })
$changed = $rows | Where-Object { $_ -match '^OK\|[^|]+\|\S' }
$failed  = $rows | Where-Object { $_ -match '^FAIL' }
$report  = "$PSScriptRoot\logs\etl\migration_replay_$Db.md"
$lines = @("# Migration replay on $Db  ($(Get-Date -Format 'yyyy-MM-dd HH:mm'))", "",
           "- files: $($rows.Count)   applied with row changes: $(@($changed).Count)   failed (rolled back): $(@($failed).Count)", "",
           "## Applied and changed rows", "") +
         ($changed | ForEach-Object { $p = $_ -split '\|'; "- $($p[1]): $($p[2])" }) +
         @("", "## Failed - rolled back whole (check none of these carry needed data changes)", "") +
         ($failed | ForEach-Object { $p = $_ -split '\|'; "- $($p[1]): $($p[2])" })
$lines | Set-Content -Path $report -Encoding utf8
Write-Host "report: $report"
$lines | Select-Object -First 12 | ForEach-Object { Write-Host $_ }
