# Bring a Synbot database up to date with a NEW Hope dump by loading only what
# changed since the last dump it was loaded from (minutes-to-an-hour instead of
# a full ~8 h ETL). Then finance, data-fix migrations and the client export.
#
#   powershell -ExecutionPolicy Bypass -File data-assimilation\run_delta.ps1 -NewDump db_drmnigeria-2026-12-14.sql.gz
#   ... -Db royan_clean -NoExport
#   ... -From 2      after a failure: carry on from that step (2 also keeps the ETL steps already done)
#
# Put the new dump (and hope_master_nigeria-<date>.sql.gz) in data-dump\ first.
# The database remembers which dump it holds: data-dump\signatures\LOADED_<db>.txt
# names that dump's signature (written by the last full build or delta). A
# delta is made against it, so dumps can be skipped or arrive days apart.
#
# Steps (each stops the script if it fails):
#   1. make_delta_dump.py: checks the new dump is complete, writes
#      data-dump\delta\delta_<old>_to_<new>.sql.gz + its report, and the new
#      dump's signature
#   2. run_etl.ps1 on the delta (same 65 steps; staging volume royan_etl_staging,
#      logs in logs\delta_<new>), waits for it, stops on a FAILED step
#   3. run_etl.ps1 -Finance, replay_migrations.ps1
#   4. export_dump.ps1 -> data-dump\synbot_health_ready_<yyyymmdd>.dump (+ restore check)
#   5. LOADED_<db>.txt -> the new dump
# No [Parameter()] here: it would make -Db clash with PowerShell's own -Debug and the script would not start.
param([string]$NewDump, [string]$Db = 'royan_clean', [int]$Small = 50000, [switch]$NoExport, [int]$From = 1, [string]$StagingVol = 'royan_etl_staging')

$ErrorActionPreference = 'Continue'
$env:Path = [Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [Environment]::GetEnvironmentVariable('Path','User')
$DA   = $PSScriptRoot
$Root = Split-Path $DA -Parent
$DD   = "$Root\data-dump"
function Say($m) { Write-Host "[$(Get-Date -Format HH:mm:ss)] $m" }
function Stem($f) { (Split-Path $f -Leaf) -replace '\.sql\.gz$','' -replace '\.sql$','' }

if (-not $NewDump -or -not (Test-Path "$DD\$NewDump")) { throw "data-dump\$NewDump not found" }
$ptr = "$DD\signatures\LOADED_$Db.txt"
if (-not (Test-Path $ptr)) { throw "$ptr missing: which dump does $Db hold? Write its signature folder name into it (e.g. db_drmnigeria-2026-12-11)." }
$oldSig = (Get-Content $ptr -Raw).Trim()
$new = Stem $NewDump
if ($oldSig -eq $new) { Say "$Db already holds $new - nothing to do"; return }
if (docker ps -q --filter name=^royan-etl$) { throw "royan-etl is running - wait for it first" }
$delta = "delta\delta_$($oldSig -replace '^db_drmnigeria-','')_to_$($new -replace '^db_drmnigeria-','').sql.gz"
$log = "delta_$($new -replace '^db_drmnigeria-','')"

if ($From -le 1) {
Say "1/5 delta $oldSig -> $new"
docker build -q -f "$DA\Dockerfile.etl" -t royan-etl $DA | Out-Null
& docker run --rm --memory 2600m -v "${DA}:/work" -v "${DD}:/data-dump" -w /work royan-etl `
    python scripts/make_delta_dump.py delta --old-sig "/data-dump/signatures/$oldSig" --new "/data-dump/$NewDump" `
    --out "/data-dump/$($delta -replace '\\','/')" --new-sig "/data-dump/signatures/$new" --small $Small
if ($LASTEXITCODE -ne 0) { throw "make_delta_dump failed" }
}

if ($From -le 2) {
Say "2/5 ETL on the delta into $Db (logs\$log)"
if ($From -le 1) { Remove-Item "$DA\logs\$log\status.json" -ErrorAction SilentlyContinue }
& powershell -NoProfile -File "$DA\run_etl.ps1" -Db $Db -StagingVol $StagingVol -DumpFile $delta -LogDir $log -Force
docker wait royan-etl | Out-Null
$st = Get-Content "$DA\logs\$log\status.json" -Raw | ConvertFrom-Json
$failed = @($st.PSObject.Properties | Where-Object { $_.Value.status -eq 'FAILED' } | ForEach-Object Name)
$review = @($st.PSObject.Properties | Where-Object { $_.Value.status -eq 'REVIEW' } | ForEach-Object { "$($_.Name): $($_.Value.review)" })
$review | ForEach-Object { Say "   review $_" }
if ($failed) { throw "ETL steps failed: $($failed -join ', ') - see logs\$log; fix it, then run this again with -From 2" }
}

if ($From -le 3) {
Say "3/5 finance + data-fix migrations"
& powershell -NoProfile -File "$DA\run_etl.ps1" -Db $Db -StagingVol $StagingVol -Finance -LogDir $log | Tee-Object -Variable fin
if (@($fin | Select-String 'exit [1-9]').Count) { throw "a finance step failed - see logs\$log\finance_*.log" }
# Not among the 65 steps: payer prices (before the migrations that copy them), and patients' mobiles, which the
# patients step blanks on every patient it updates.
& powershell -NoProfile -File "$DA\run_etl.ps1" -Db $Db -StagingVol $StagingVol -DumpFile $delta -Cmd "scripts/load_tariff_pricing.py,--execute"
if ($LASTEXITCODE -ne 0) { throw "load_tariff_pricing failed" }
& powershell -NoProfile -File "$DA\replay_migrations.ps1" -Db $Db
docker run --rm -v "${DD}:/d" alpine:3.19 sh -c "zcat /d/$NewDump | grep '^INSERT INTO .persons. ' > /d/hope_persons_tmp.sql"
$pw = ((Select-String -Path "$Root\deploy\.env" -Pattern '^POSTGRES_PASSWORD=').Line -split '=',2)[1]
docker run --rm --memory 2g --network deploy_royan_net -e "DATABASE_URL=postgresql://royan:$pw@db:5432/$Db" -v "$Root\backend\scripts:/s:ro" -v "${DD}:/d:ro" royan-etl python /s/backfill_hope_patient_phones.py /d/hope_persons_tmp.sql
$ok = $LASTEXITCODE -eq 0; Remove-Item "$DD\hope_persons_tmp.sql" -ErrorAction SilentlyContinue
if (-not $ok) { throw "restoring patient phones failed" }
}

if (-not $NoExport) {
    Say "4/5 export"
    & powershell -NoProfile -File "$DA\export_dump.ps1" -Db $Db
}

Set-Content -Path $ptr -Value $new -Encoding ascii
Say "5/5 $Db now holds $new (data-dump\signatures\LOADED_$Db.txt)"
