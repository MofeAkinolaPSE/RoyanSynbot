# Run the full Hope -> Royan ETL inside Docker, next to Postgres.
#
#   powershell -File data-assimilation\run_etl.ps1                 # start/resume the ETL (detached)
#   powershell -File data-assimilation\run_etl.ps1 -Step load_notes      # one step, beside the main run
#   powershell -File data-assimilation\run_etl.ps1 -Force                # restart the main run (kills current step)
#   powershell -File data-assimilation\run_etl.ps1 -Status         # progress
#   powershell -File data-assimilation\run_etl.ps1 -Finance        # Sage + Hope finance/inventory (backend image)
#   -Db <name>          target database (default royan_hospital)
#   -DumpFile <file>    a dump under data-dump\ (e.g. delta\delta_....sql.gz) instead of the newest full one
#   -StagingVol <vol>   staging volume (default royan_etl_staging; another one is never seeded from the host)
#   -LogDir <name>      logs + status under logs\<name> (default etl)
#
# The ETL keeps running if VS Code / this terminal closes (detached container
# "royan-etl"). Logs: data-assimilation\logs\etl\  Live: docker logs -f royan-etl
param([string]$Db = 'royan_hospital', [switch]$Status, [switch]$Finance, [string[]]$EtlArgs = @(), [string]$Step, [switch]$Force, [string[]]$Cmd, [string]$FinanceOnly, [string]$DumpFile, [string]$StagingVol = 'royan_etl_staging', [string]$LogDir = 'etl')

# Not 'Stop': in Windows PowerShell 5.1 any docker stderr line (e.g. the expected
# "no such volume" probe) would abort the script. Failures are caught by the
# exit-code checks in Invoke-Docker instead.
$ErrorActionPreference = 'Continue'
$env:Path = [Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [Environment]::GetEnvironmentVariable('Path','User')
$DA    = $PSScriptRoot
$Root  = Split-Path $DA -Parent
$Net   = 'deploy_royan_net'
$Vol   = $StagingVol
$Mem   = '4g'   # load_billing_archive needs more than 2.6 GB (OOM-killed 2026-12-11)
$pw    = ((Select-String -Path "$Root\deploy\.env" -Pattern '^POSTGRES_PASSWORD=').Line -split '=',2)[1]
$DbUrl = "postgresql://royan:$pw@db:5432/$Db"

function Invoke-Docker { & docker @args; if ($LASTEXITCODE -ne 0) { throw "docker $($args -join ' ') failed ($LASTEXITCODE)" } }

if ($Status) {
    $s = "$DA\logs\$LogDir\status.json"
    if (Test-Path $s) {
        (Get-Content $s -Raw | ConvertFrom-Json).PSObject.Properties |
            ForEach-Object { "{0,-40} {1,-8} {2,6}s" -f $_.Name, $_.Value.status, $_.Value.seconds }
    } else { "no status yet" }
    docker ps --filter name=royan-etl --format "container: {{.Names}} {{.Status}}"
    return
}

docker volume inspect $Vol *> $null
if ($LASTEXITCODE -ne 0) { Invoke-Docker volume create $Vol | Out-Null }

if ($Finance) {
    # Backend image: Sage 50 exports -> Roy Books, then Hope charges/history/stock from staging.
    $docs = "$Root\backend\docs\Financial-engine\sage-exports"
    # Same cap as the ETL: an OOM kills the step (exit 137) instead of freezing the 4 GB WSL VM.
    # --entrypoint python: the image's entrypoint.sh ignores its arguments and
    # starts the API server (a Finance run sat as a 2nd backend for an hour).
    $run = @('run','--rm','--entrypoint','python','--memory',$Mem,'--memory-swap','6g','--network',$Net,'--env-file',"$Root\deploy\.env",'-e',"DATABASE_URL=$DbUrl",'-e',"POSTGRES_DB=$Db",'-e','POSTGRES_HOST=db',
             '-v',"${Vol}:/staging",'-v',"${docs}:/sage:ro",'-v',"$Root\backend\scripts:/backend/scripts:ro",'-v',"$Root\backend\src:/backend/src:ro",'-w','/backend','deploy-backend')
    $steps = @(
        @('python','-m','src.fin.sage_import','--dir','/sage/new-exports','--dir','/sage'),
        @('python','-m','src.fin.hope_history','--staging','/staging/hope_staging.db'),
        @('python','-m','src.fin.hope_charges','--staging','/staging/hope_staging.db'),
        @('python','scripts/load_hope_department_stock.py','/staging/hope_staging.db'),
        @('python','scripts/load_hope_purchases.py','/staging/hope_staging.db'),
        @('python','scripts/link_slot_doctors.py','--staging','/staging/hope_staging.db'),
        @('python','scripts/link_lab_order_doctors.py','--staging','/staging/hope_staging.db')
    )
    # -FinanceOnly <name>: run just that finance step (e.g. link_lab_order_doctors)
    if ($FinanceOnly) { $steps = @($steps | Where-Object { ($_ -join ' ') -match [regex]::Escape($FinanceOnly) }) }
    New-Item -ItemType Directory -Force "$DA\logs\$LogDir" | Out-Null
    foreach ($s in $steps) {
        $name = ($s | Where-Object { $_ -match '^(src\.fin\.|scripts/)' }) -replace '^src\.fin\.','fin_' -replace '^scripts/','' -replace '\.py$',''
        $log = "$DA\logs\$LogDir\finance_$name.log"
        Write-Host "[$(Get-Date -Format HH:mm:ss)] $name -> $log"
        & docker @run @($s | Select-Object -Skip 1) *> $log   # drop leading 'python' (it is the entrypoint)
        Write-Host ("   exit {0} | {1}" -f $LASTEXITCODE, ((Get-Content $log -Tail 2) -join ' / '))
    }
    return
}

# Seed the volume with the staging DB built on the host (patients already staged there).
$seed = "$DA\staging\hope_staging.db"
$has = docker run --rm -v "${Vol}:/staging" alpine:3.19 sh -c "test -f /staging/hope_staging.db && echo yes || echo no"
if ($has -ne 'yes' -and $Vol -eq 'royan_etl_staging' -and (Test-Path $seed)) {
    Write-Host "Seeding staging volume from $seed"
    Invoke-Docker run --rm -v "${Vol}:/staging" -v "$DA\staging:/seed:ro" alpine:3.19 sh -c "cp /seed/hope_staging.db* /staging/"
}

# Reading the 10.85 GB dump line-by-line through the Windows bind mount runs at
# ~5-12 MB/s (vs ~200 MB/s from a Docker volume), and C: has no room for an
# uncompressed copy. So a gzip copy lives in volume royan_dump (make it with:
#   docker run --rm -v "<repo>\data-dump:/src:ro" -v royan_dump:/dump alpine:3.19 sh -c
#     "gzip -1 -c /src/<dump>.sql > /dump/<dump>.sql.gz"
# ) and is used whenever present.
$dumpEnv = @('-e',"ETL_LOG_DIR=/work/logs/$LogDir")
if ($DumpFile) {
    if (-not (Test-Path "$Root\data-dump\$DumpFile")) { throw "no data-dump\$DumpFile" }
    Write-Host "Using dump: data-dump\$DumpFile"
    $dumpEnv += @('-e',("HOPE_DUMP_PATH=/data-dump/" + ($DumpFile -replace '\\','/')))
    $gz = $null
} else {
    $gz = docker run --rm -v royan_dump:/dump alpine:3.19 sh -c "ls /dump/db_drmnigeria-*.sql.gz 2>/dev/null | sort | tail -1"
}
if ($gz) {
    Write-Host "Using compressed dump in volume: $gz"
    $dumpEnv += @('-v','royan_dump:/dumpvol:ro','-e',("HOPE_DUMP_PATH=" + ($gz -replace '^/dump/','/dumpvol/')))
}

Invoke-Docker build -q -f "$DA\Dockerfile.etl" -t royan-etl $DA | Out-Null

# -Step <name>: run ONE step in a throwaway container beside the main run (never touches it).
# -Cmd <args>: run one python command (e.g. scripts/x.py --execute) in the ETL
# image with the same env/volumes. Only when royan-etl is NOT running (memory).
if ($Cmd) {
    if (docker ps -q --filter name=^royan-etl$) { Write-Host "royan-etl is running - wait for it (one ETL container at a time)."; return }
    # `powershell -File` passes a,b,c as one string - split it.
    $Cmd = @($Cmd | ForEach-Object { $_ -split ',' } | Where-Object { $_ })
    & docker run --rm --memory $Mem --memory-swap 6g --network $Net `
        -e "DATABASE_URL=$DbUrl" -e "STAGING_DB_PATH=/staging/hope_staging.db" -e "STAGING_JOURNAL_MODE=WAL" `
        -v "${DA}:/work" -v "$Root\data-dump:/data-dump:ro" -v "${Vol}:/staging" @dumpEnv `
        royan-etl python @Cmd
    return
}
if ($Step) {
    & docker run --rm --memory $Mem --memory-swap 6g --network $Net `
        -e "DATABASE_URL=$DbUrl" -e "STAGING_DB_PATH=/staging/hope_staging.db" -e "STAGING_JOURNAL_MODE=WAL" `
        -v "${DA}:/work" -v "$Root\data-dump:/data-dump:ro" -v "${Vol}:/staging" @dumpEnv `
        royan-etl python run_full_etl.py --only $Step
    return
}

if ((docker ps -q --filter name=^royan-etl$) -and -not $Force) {
    Write-Host "royan-etl is already running - not restarting it (that would kill the current step)."
    Write-Host "Use -Status to watch it, -Step <name> to run one step beside it, or -Force to restart."
    return
}
docker rm -f royan-etl *> $null
Invoke-Docker run -d --name royan-etl --memory $Mem --memory-swap 6g --network $Net `
    -e "DATABASE_URL=$DbUrl" -e "STAGING_DB_PATH=/staging/hope_staging.db" -e "STAGING_JOURNAL_MODE=WAL" `
    -v "${DA}:/work" -v "$Root\data-dump:/data-dump:ro" -v "${Vol}:/staging" @dumpEnv `
    royan-etl python run_full_etl.py @EtlArgs | Out-Null
Write-Host "ETL started in container royan-etl. Follow: docker logs -f royan-etl   Progress: run_etl.ps1 -Status"
