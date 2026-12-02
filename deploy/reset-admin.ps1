# Apply ADMIN_EMAIL / ADMIN_PASSWORD from deploy/.env to the admin login.
#
# Why this exists: the backend only uses ADMIN_PASSWORD to CREATE the admin the
# first time; editing .env afterwards changes nothing on its own. This script
# recreates the backend (so it picks up the edited .env; a plain restart does
# not) and then sets that account's password to the one in .env.
#   - Same ADMIN_EMAIL as before -> password updated.
#   - New ADMIN_EMAIL            -> backend startup seeds it as a new admin.
#
# Run from anywhere:  powershell -File deploy\reset-admin.ps1

$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot

Write-Host "Recreating backend so it reads the current .env..."
docker compose up -d backend
if ($LASTEXITCODE -ne 0) { throw "docker compose up failed" }

$py = @'
import os, sys, time, psycopg2
from src.auth_utils import hash_password
email = os.environ["ADMIN_EMAIL"].strip().lower()
pwd = os.environ["ADMIN_PASSWORD"]
for attempt in range(30):
    try:
        conn = psycopg2.connect(os.environ["DATABASE_URL"])
        break
    except Exception:
        time.sleep(2)
else:
    sys.exit("Could not connect to the database")
cur = conn.cursor()
cur.execute("UPDATE royan_users SET hashed_password = %s, is_active = true WHERE lower(email) = %s",
            (hash_password(pwd), email))
conn.commit()
if cur.rowcount:
    print(f"Password updated for {email}")
else:
    print(f"No user {email} yet - the backend creates it on startup with the .env password.")
'@

$py | docker compose exec -T backend python -
if ($LASTEXITCODE -ne 0) { throw "password reset failed" }
Write-Host "Log in with ADMIN_EMAIL and ADMIN_PASSWORD from deploy\.env"
