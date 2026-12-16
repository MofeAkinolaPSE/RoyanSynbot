# Go-live night: Hope to Synbot

Load on **Monday 14 Dec 2026, evening**. Staff start in Synbot on **Tuesday 15 Dec, morning**. Hope is never switched off.

The clean database (`royan_clean`) is not opened, tested on or loaded anywhere else: Monday's dump is merged on top of it. Try things on a copy.

## Before going (by Monday afternoon)
- [ ] The code is committed and pushed, and the hospital server is updated to it and starts (this must come before the data). On the server:
  ```bash
  git pull && cd deploy && docker compose up -d --build && docker compose restart nginx
  curl -sk -o /dev/null -w '%{http_code}\n' https://localhost/emergency/types
  ```
  The last line must print **401**. The nginx restart is needed: without it the Emergency button fails with "Request failed for POST /emergency" (200 in the check above means the old settings are still running).
- [ ] The medical director's sign-in has the doctor role, or the management role with the job title "Medical Director" (HR): that is what lets them change, stop and advise on medicines.
- [ ] Doctors have set their clinic hours on the hospital server: Doctor dashboard > "Set your clinic hours", or the desk does it under Appointments > Doctors' clinic hours. The rota is filled in the same way, under Appointments > Doctors' rota. The rota, hours, days off, signatures, sign-ins and personal templates set before the load are kept.
- [ ] The medical director has read the first steps, tests and scans suggested for each kind of emergency (Emergencies page, at the bottom, as admin or management) and agreed or changed them.
- [ ] The laptop is charged, has its charger, and Docker is running. At least 40 GB free.
- [ ] Test sign-ins exist on the hospital server for a nurse, a doctor, a pharmacist and a cashier.
- [ ] Agreed with the MD: from which minute new work goes into Synbot only. Suggested: the minute the dump starts. Anyone seen between the dump and the end of step 5 goes on a paper list (name, MRN, what was done, what was paid) and is typed into Synbot once it is up; after step 5 the night shift works in Synbot.

## 1. Dump Hope (about 10 min), on the Hope server 172.16.0.6
Start **after 18:35**: Hope adds the day's room charges at 18:30, and they should be in the dump.
Leaves out only the tables the import never reads (63% of the size). It reads a snapshot and does not lock Hope.

```bash
D=$(date +%F); DB=db_drmnigeria; SKIP=""
for t in hl7_messages inboxes outboxes audits snomed_masters snomed_mapping_masters drug_dosageform_routes pharmacy_masters session_permissions; do SKIP="$SKIP --ignore-table=$DB.$t"; done
nohup bash -c "set -o pipefail; mysqldump --single-transaction --quick --routines --triggers $SKIP $DB | gzip > ~/$DB-$D.sql.gz && echo FINISHED || echo FAILED" > ~/dump.log 2>&1 &
mysqldump --single-transaction --quick hope_master_nigeria | gzip > ~/hope_master_nigeria-$D.sql.gz
```

Check: `cat ~/dump.log` says FINISHED, and `zcat ~/db_drmnigeria-$D.sql.gz | tail -1` says "Dump completed" with tonight's time.

## 2. Copy both files to the laptop, into `data-dump\` (about 5 min)

## 3. Load what changed (about 1 h 30, laptop)
Rehearsed on 12 Dec with ten days of changes: 25 min to find them, 37 min to load, 8 min for finance and fixes, then the dump file. The result matched a full load of the same Hope dump. "Review" lines for patient_insurance (pipeline), theatre, operations and purchase_batches are normal.
```powershell
powershell -ExecutionPolicy Bypass -File data-assimilation\run_delta.ps1 -NewDump db_drmnigeria-2026-12-14.sql.gz
```
It stops by itself if anything fails and says at which step (1 to 5). Once that is fixed, add `-From <step>` to the same command to carry on from there instead of starting again. It ends by writing `data-dump\synbot_health_ready_<date>.dump` after a test restore.

## 4. Put it on the hospital server 172.16.0.26 (about 20 min)
Copy the dump into the dump-inbox folder, then from `deploy/`:
```bash
bash restore_full.sh synbot_health_ready_20261216.dump
```
It backs up what is there first and keeps the sign-ins, and the work entered in Roy since 11 December (Scancare's patients, scans, reports, lab results, bills and payments): each thing once, joined with what Hope has. The list it prints at the end says what was carried, and names anyone the front desk should check for a second record. If it stops, it prints how to go back.

## 5. Check (about 15 min)
- [ ] Patients: the same number as Hope. One patient registered today opens, with today's visit and bill.
- [ ] Wards & Beds shows "On the ward in Hope" with the same patients as Hope's ward list.
- [ ] A drug price and a lab price match Hope.

- [ ] A nurse, a doctor and the desk sign in with their own password, and the doctor's name, signature and clinic hours are there.

## 6. Start (the night shift first, everyone on Tuesday morning)
- [ ] The paper list is typed in.
- [ ] The nurses open each patient on "On the ward in Hope", check the bedside and press Confirm (or "No longer here").
- [ ] They take a fresh set of vitals: ward vitals are on paper, not in Hope.
- [ ] The doctor prescribes again what should continue. Drugs are carried over for reading, not as orders.
- [ ] Each confirmed patient is discharged in Hope **before 18:30 on Tuesday**: Hope adds a night's room charge at 18:30, and Synbot charges the room from the moment of confirming.
- [ ] What is owed in Hope up to then is collected against Hope's bill; Synbot's bill starts from confirming.
- [ ] An administrator (the finance role is not allowed to) opens Roy Books > Setup > **Go live now** and changes the date from 1 December to **17 December**: Hope's bills up to the 16th are already in as history. It loads the opening stock and opens Scancare's books; bills made before it is pressed are posted then.

## Rules after that
- **Never restore a dump over the hospital server again.** It replaces everything the staff entered in Synbot.
- Anything entered in Hope after the dump in step 1 is not in Synbot and has to be typed in.
- Keep Hope's server, and one full dump including the tables left out above, as the archive.

## If it goes wrong
Hope was never stopped: staff carry on in Hope and the load is tried another night.
