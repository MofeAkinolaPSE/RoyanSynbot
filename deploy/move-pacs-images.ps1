<#
Move the PACS (Orthanc) scan images to a second disk, so the main drive keeps only the app and its data.

  What stays on the main drive: the database, backups, the app, and the PACS index (a small list of what is stored).
  What moves:                   every image file, to -Target (default F:\RoyanPACS\images).

Run on the server, in PowerShell as Administrator, from the deploy folder:

    .\move-pacs-images.ps1                         # copy, switch over, check
    .\move-pacs-images.ps1 -RemoveOld              # same, then free the space on the main drive once the check passes
    .\move-pacs-images.ps1 -Target G:\PACS\images  # another drive or folder

Safe to run again: files already copied are kept, and the old copies are only removed with -RemoveOld after the
images have been read back from the new place. Scans sent while it runs wait at the console and are resent (the
image server is stopped for the copy - minutes for a few GB, longer for a large archive; run it out of hours).

The images drive must be there whenever the server runs: an internal disk or partition is best. On a USB drive, turn
off USB selective suspend (Power Options) and give it a fixed letter (Disk Management), or scans cannot be saved.

Giving the freed space back to Windows: Docker Desktop keeps everything in one disk file (docker_data.vhdx) that grows
but never shrinks by itself. After -RemoveOld: quit Docker Desktop, run `wsl --shutdown`, then in an Administrator
PowerShell `Optimize-VHD -Path "$env:LOCALAPPDATA\Docker\wsl\disk\docker_data.vhdx" -Mode Full` (needs Hyper-V tools;
otherwise diskpart: select vdisk file="<that path>", attach vdisk readonly, compact vdisk, detach vdisk). Start Docker.
#>
param(
    [string]$Target = "F:\RoyanPACS\images",
    [switch]$RemoveOld
)
$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot

function Say($m) { Write-Host "==> $m" -ForegroundColor Cyan }
function Fail($m) { Write-Host "STOPPED: $m" -ForegroundColor Red; exit 1 }

# 1. The new place
$drive = Split-Path -Qualifier $Target
if (-not (Test-Path "$drive\")) { Fail "Drive $drive is not there. Attach and format the disk first (Disk Management)." }
New-Item -ItemType Directory -Force -Path $Target | Out-Null
$targetFwd = ($Target -replace '\\', '/')
$free = (Get-PSDrive ($drive.TrimEnd(':'))).Free
Say ("{0} free on {1}" -f ("{0:N1} GB" -f ($free / 1GB)), $drive)

# 2. Where the images are now
$vol = docker volume ls -q | Where-Object { $_ -like "*orthanc_storage" } | Select-Object -First 1
if (-not $vol) { Fail "No orthanc_storage volume found. Is the stack deployed from this folder?" }
$size = docker run --rm -v "${vol}:/from:ro" alpine sh -c "du -sk /from | cut -f1"
Say ("Images volume {0}: {1:N1} GB" -f $vol, ([double]$size / 1MB))
if ([double]$size * 1KB -gt $free) { Fail "Not enough space on $drive for the images." }

# 3. Stop the image server and copy (the 2-character folders are the images; the index files stay)
Say "Stopping the image server for the copy"
docker compose stop orthanc | Out-Null
docker run --rm -v "${vol}:/from:ro" -v "${targetFwd}:/to" alpine sh -c `
  "cd /from && find . -mindepth 1 -maxdepth 1 -type d -name '??' -exec cp -a {} /to/ \;"
if ($LASTEXITCODE -ne 0) { docker compose up -d orthanc | Out-Null; Fail "The copy failed; nothing was switched. The image server is back as it was." }
$countOld = docker run --rm -v "${vol}:/from:ro" alpine sh -c "find /from -mindepth 2 -type f | wc -l"
$countNew = docker run --rm -v "${targetFwd}:/to:ro" alpine sh -c "find /to -mindepth 2 -type f | wc -l"
Say "Files: $countOld in the volume, $countNew in $Target"
if ([int]$countNew -lt [int]$countOld) { docker compose up -d orthanc | Out-Null; Fail "Fewer files in the new place than the old; nothing was switched." }

# 4. Point the image server at the new place (.env)
$envFile = Join-Path $PSScriptRoot ".env"
$lines = if (Test-Path $envFile) { Get-Content $envFile } else { @() }
$lines = $lines | Where-Object { $_ -notmatch '^\s*PACS_IMAGES_DIR=' -and $_ -notmatch '^\s*PACS_STORAGE_DIRECTORY=' }
$lines += "PACS_IMAGES_DIR=$targetFwd"
$lines += "PACS_STORAGE_DIRECTORY=/var/lib/orthanc/images"
Set-Content -Path $envFile -Value $lines -Encoding ascii
Say "Set PACS_IMAGES_DIR=$targetFwd in .env"
docker compose up -d --force-recreate orthanc | Out-Null

# 5. Read an image back from the new place, through the image server, as the app does
Say "Checking the image server reads from $Target"
$check = @'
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
'@
$check | docker compose exec -T backend python -
if ($LASTEXITCODE -ne 0) {
    Fail "Images could not be read from $Target. Undo: remove the two PACS_ lines from .env and run 'docker compose up -d --force-recreate orthanc' (the old copies are untouched)."
}
Say "Image server is reading from $Target"

# 6. Free the main drive (only when asked, after the check passed)
if ($RemoveOld) {
    Say "Removing the old copies from the volume (the index files stay)"
    docker run --rm -v "${vol}:/from" alpine sh -c "cd /from && find . -mindepth 1 -maxdepth 1 -type d -name '??' -exec rm -rf {} +"
    Say "Done. The space is free inside Docker's disk file; to hand it back to Windows, compact that file (see the notes at the top of this script)."
} else {
    Say "Old copies kept in the volume for now. When you are happy, run again with -RemoveOld to free the main drive."
}
