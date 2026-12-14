# Export the loaded database as the client dump, then PROVE it restores.
#
#   powershell -File data-assimilation\export_dump.ps1
#
# 1. pg_dump -Fc of royan_hospital -> data-dump\synbot_health_ready_<yyyymmdd>.dump
# 2. Build a scratch DB "restore_test" from the migrations alone (what the client
#    server has after Step 8 of DEPLOYMENT.md), then run DEPLOYMENT.md Step 9B
#    exactly: pg_restore --list, strip EXCLUDE_TABLES, data-only restore.
# 3. Compare every table's row count: source vs restored. A table that differs
#    is reported - including the reference tables Step 9B skips on the
#    assumption that the migrations already seed them identically (the Hope
#    lab and diagnosis catalogs are loaded by the ETL, so that assumption is
#    checked here, not trusted).
# 4. Drop restore_test.  Report: data-dump\restore_check_<yyyymmdd>.md
param([string]$Db = '', [string]$Stamp = (Get-Date -Format yyyyMMdd), [switch]$KeepTestDb, [switch]$VerifyOnly)
# -Db <name>: export that database instead of the container default ($POSTGRES_DB).
$SrcDb = if ($Db) { $Db } else { '$POSTGRES_DB' }

$ErrorActionPreference = 'Continue'
# Windows PowerShell pipes text to native programs with a BOM by default; sh would
# then see "ï»¿psql". Pipe plain UTF-8.
$OutputEncoding = New-Object System.Text.UTF8Encoding $false
$env:Path = [Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [Environment]::GetEnvironmentVariable('Path','User')
$Root    = Split-Path $PSScriptRoot -Parent
$Compose = @('compose','-f',"$Root\deploy\docker-compose.yml")
$Dump    = "synbot_health_ready_$Stamp.dump"
$Report  = "$Root\data-dump\restore_check_$Stamp.md"

function Invoke-Db([string]$script) {
    # Run a sh script inside the db container. Piping via stdin from Windows
    # PowerShell prepends a BOM here, so write the script (UTF-8, no BOM, LF
    # endings) into data-dump/ - mounted in the db container as /dump-inbox.
    $name = "_etl_$([guid]::NewGuid().ToString('N')).sh"
    $path = Join-Path "$Root\data-dump" $name
    [IO.File]::WriteAllText($path, ($script -replace "`r", ''), (New-Object System.Text.UTF8Encoding $false))
    try { & docker @Compose exec -T db sh "/dump-inbox/$name" } finally { Remove-Item $path -ErrorAction SilentlyContinue }
}

# Tables deploy/post_restore_cleanup.sql empties on purpose (+ royan_users, and
# royan_staff loses the build machine's ADMIN-0001 row) - keep the two in step.
$Exclude = 'royan_staff|royan_users|royan_refresh_tokens|royan_capability_status_history|royan_capability_proposals|royan_capability_signals|royan_capability_status_history|royan_twin_nodes|royan_twin_dependency_edges|royan_twin_state_history|royan_twin_anomaly_events|royan_alerts|royan_remediation_actions|royan_incident_log|royan_audit_logs|royan_audit_logs_p_2024|royan_audit_logs_p_2025|royan_audit_logs_p_2026|royan_audit_logs_p_default|royan_hope_sync_runs|royan_gold_etl_runs|royan_ingest_dlq|royan_ingest_watermarks|royan_import_jobs|royan_kpi_snapshots|royan_kpi_promotions|royan_executive_briefings|royan_notification_logs|agent_registry|royan_chat_history|synbot_memory|simulation_cache'

$counts = @'
SELECT table_name || '|' || (xpath('/row/c/text()', query_to_xml(format('SELECT count(*) AS c FROM public.%I', table_name), false, true, '')))[1]::text
FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE' ORDER BY 1;
'@

if (-not $VerifyOnly) {
Write-Host "[$(Get-Date -Format HH:mm:ss)] 1/4 pg_dump -> data-dump\$Dump"
Invoke-Db @"
set -e
pg_dump -U "`$POSTGRES_USER" -d "$SrcDb" -Fc -Z6 -f /tmp/$Dump
cp /tmp/$Dump /dump-inbox/$Dump && rm /tmp/$Dump
ls -la /dump-inbox/$Dump
"@
}

# 2-3: exactly what deploy/restore_full.sh does on the client server (full
# restore into an empty database, then post_restore_cleanup.sql). Step 9B's
# data-only restore onto a migrated database lost data (2026-12-02 check).
Write-Host "[$(Get-Date -Format HH:mm:ss)] 2/4 empty restore_test"
Invoke-Db "psql -U `"`$POSTGRES_USER`" -d postgres -qc 'DROP DATABASE IF EXISTS restore_test' -c 'CREATE DATABASE restore_test'"

Write-Host "[$(Get-Date -Format HH:mm:ss)] 3/4 full restore + post_restore_cleanup.sql (deploy/restore_full.sh)"
Copy-Item "$Root\deploy\post_restore_cleanup.sql" "$Root\data-dump\post_restore_cleanup.sql" -Force
$restoreOut = Invoke-Db @"
pg_restore -U "`$POSTGRES_USER" -d restore_test --no-owner --no-acl --exit-on-error /dump-inbox/$Dump 2>&1 | tail -40
echo "restore exit: `$?"
psql -U "`$POSTGRES_USER" -d restore_test -v ON_ERROR_STOP=1 -q -f /dump-inbox/post_restore_cleanup.sql 2>&1 | tail -20
echo "cleanup done"
"@
$restoreOut | ForEach-Object { Write-Host "   $_" }

Write-Host "[$(Get-Date -Format HH:mm:ss)] 4/4 compare row counts"
$src = Invoke-Db "psql -U `"`$POSTGRES_USER`" -d `"$SrcDb`" -tAc `"$($counts -replace '"','\"')`""
$dst = Invoke-Db "psql -U `"`$POSTGRES_USER`" -d restore_test -tAc `"$($counts -replace '"','\"')`""
$S = @{}; foreach ($l in $src) { if ($l -match '^(.+)\|(\d+)$') { $S[$matches[1]] = [int64]$matches[2] } }
$D = @{}; foreach ($l in $dst) { if ($l -match '^(.+)\|(\d+)$') { $D[$matches[1]] = [int64]$matches[2] } }
$excl = $Exclude -split '\|'
$diff = @(); $same = 0
foreach ($t in ($S.Keys | Sort-Object)) {
    $a = $S[$t]; $b = if ($D.ContainsKey($t)) { $D[$t] } else { -1 }
    if ($a -eq $b) { $same++; continue }
    $why = if ($excl -contains $t) { 'cleared on purpose by post_restore_cleanup.sql' } elseif ($b -eq -1) { 'table missing after restore' } else { 'ROW COUNT DIFFERS' }
    $diff += "| $t | $('{0:N0}' -f $a) | $(if ($b -ge 0) { '{0:N0}' -f $b } else { '-' }) | $why |"
}
$errs = ($restoreOut | Select-String -Pattern 'error|ERROR' | ForEach-Object { "- " + $_.Line.Trim() }) | Select-Object -First 40
$lines = @("# Restore check $Stamp", "", "Dump: data-dump\$Dump", "",
           "- tables identical after deploy/restore_full.sh: $same",
           "- tables that differ: $($diff.Count)", "",
           "## Restore errors", "") + $(if ($errs) { $errs } else { @('none') }) + @("",
           "## Tables that differ (source vs restored)", "", "| table | source rows | restored rows | why |", "|---|---:|---:|---|") + $diff
$lines | Set-Content -Path $Report -Encoding utf8
Write-Host "report: $Report  (identical: $same, differ: $($diff.Count))"

if (-not $KeepTestDb) { Invoke-Db "psql -U `"`$POSTGRES_USER`" -d postgres -qc 'DROP DATABASE IF EXISTS restore_test'" | Out-Null }

