# Roy Feature Guide

This file is Roy's map of the RoyanHealth app. Roy reads it at chat time to tell
staff exactly where a page, tab or button is, and to say honestly when the
system does not have something. If it is not in here, Roy will say he cannot
find it, so keep this file current.

How to maintain it:
- One `## ` section per page or task. The lines directly under the heading are
  metadata (`id`, `menu`, `route`, `roles`, `keywords`), then a blank line, then
  the body.
- `menu` is the sidebar path exactly as the user sees it, using ` > ` for groups.
- `route` must match the URL in SynbotUI/client/App.tsx. Several routes are
  comma-separated. `tests/test_roy_guide.py` fails if a sidebar page in
  SynbotUI/client/lib/nav-items.ts has no section here.
- `roles` copies the roles in nav-items.ts. `everyone` means no restriction.
- `keywords` are the words staff actually use when they ask. Add the phrase a
  confused colleague used, not the official name.
- Write the body as directions: page, then tab, then button, using the labels
  exactly as they appear on screen. Mark anything irreversible.

## What Roy can and cannot do from chat
id: roy-capabilities
menu: Ask Synbot (or the chat bubble on any page)
route: /synbot
roles: everyone
keywords: roy, what can you do, can you, chat, ask synbot, synbot, assistant, email, whatsapp, meeting, task, reminder, report, replenish, do it for me, help me

Roy can do these from chat:
- Send an email to an internal department. Roy shows a draft first; reply "send it" to send or tell him what to change.
- Send a WhatsApp message.
- Schedule a meeting.
- Create a task.
- Generate a structured report.
- Trigger stock replenishment.
- Answer questions about your own appointments, recent patients and open tasks, and look up hospital data your role can see.
- Explain where anything is in the system and how to do it.

Roy cannot do these from chat (do them on the page; Roy will give you the steps):
- Prescribe, order labs or imaging, or book surgery. Use the consultation workspace.
- Discharge, admit, triage or call a patient. Use Queue & Flow or Wards & Beds.
- Book, arrive or cancel appointments. Use Diary > Appointments.
- Generate a bill, take a payment or submit an HMO claim. Use Roy Books > Billing & Cashier, or Generate Bill on the queue.
- Sign or modify clinical notes.

## Finding your way around
id: navigation
menu: Sidebar (left side of every page)
route: none
roles: everyone
keywords: menu, sidebar, navigate, navigation, lost, can't find, cannot find, missing page, don't see, not on my menu, home, tour, take the tour, onboarding, sign out, log out, logout, dark mode, light mode, theme, show me how, help button, training, walkthrough, guide, folder, folders, where did it go, moved, new menu

- **ROY Workstation** is home, at the top. Below it the folders are A to Z; click one to open it. The main ones:
  - **Billing, Cashier & HMO**: Billing & Cashier, HMO Desk & Coverage, Patient Relations.
  - **Clinical Services**: Lab & Diagnostics, Surgical Theatre, Specialist Clinics, MCH / OB-GYN, Immunization. **Scancare (Radiology)** is its own entry.
  - **Department Stores**: Overview, Laboratory, Immunization, Urology, Ward, Theatre, Physiotherapy, Central stores.
  - **Finance**: Roy Books (Royan Hospital), Scancare Books, Receivables, Credit Control, Purchases & Payables, Stock & Pharmacy Valuation, Banking, Journals & Ledger, Financial Statements, Report Center, Fixed Assets, Close & Controls, Fee Schedule, Payment Gateway, Setup, Requests from departments.
  - **Scancare**: Scans & worklist, Patients referred, Referring doctors & rebates, Billing & cashier, **Scancare Books**.
  - **HR**.
  - **Management**: Executive Overview, Admin Dashboard, Clinical Data Explorer. **Hospital Calendar** is its own entry.
  - **My Workspace**: doctors see **My Dashboard**, nurses **Nursing Station**, everyone else **Tasks, inbox & messages**; plus **Requests to finance**, **Appointments** and **My Schedule**.
  - **Patients & Ward**: Front Desk, Patients (PCE), Queue & Flow, Wards & Beds.
  - **Pharmacy**: Dispensing, Inventory, Quality Control, Pharmacy procurement, Supplier records.
  - **Quality & Compliance**: QA Dashboard, Inspections, Monitoring, Corrective actions, Quality audits, Training records, Policies & SOPs, Quality & Safety, Audits & Maintenance, Compliance (NDPA / HEFAMAA), Digital Engagement.
  - **Reports**: Write a report, Report library, Hospital activity, Analytics.
  - **Users & Access** (User Access, Staff Registrations, Audit Log) and **System**.
- Your sidebar only shows what your role opens. If a page a colleague mentions is missing, your role does not include it. Ask an administrator to change your access in **Users & Access > User Access**.
- **Show me how** is on every page, and inside the patient panels that slide in from the right (pharmacy, bed, consultation, nursing, lab, cashier, imaging). One press explains the page or panel you are on, part by part, opening each tab as it goes. The arrow beside it lists the step-by-step guides for each task. Steps that would change a real record only point at the button; a guide never saves anything.
- To replay the introduction tour of your day: click the **⋮** button next to "Roy" at the bottom of the sidebar, then **Take the tour again**.
- The same **⋮** menu has **Settings** (admins), **Light mode / Dark mode** and **Sign out**.

## ROY Workstation (home page)
id: workstation
menu: ROY Workstation
route: /
roles: everyone
keywords: workstation, home, home page, start page, landing page, main page, dashboard, live queue

- Your home page. The panels show what is happening across the hospital now.
- **Live Queue** jumps to the live patient queue. **Open** on any panel opens its full page.
- Click **Refresh** to reload the figures.
- **Training**: the first time you sign in, a short tour walks you through a typical day in your role (management and admin see the whole hospital). Replay it any time: the **⋮** next to Roy at the bottom of the menu, then **Take the tour again**. **Show me how** in the top bar of every page walks you through a task on the real page.

## My Workspace (your day, tasks, messages, leave, your details)
id: my-workspace
menu: My Workspace > Tasks, inbox & messages (doctors: My Dashboard; nurses: Nursing Station)
route: /workspace
roles: everyone
keywords: my workspace, workspace, my day, my work, tasks, task, to do, todo, reminder, reminders, note, inbox, requests, messages, message a colleague, chat with colleague, team, progress, work clock, clock in, clock out, time tracker, leave, apply for leave, request leave, staff dashboard, collaboration, my details, my profile, update my phone, change my address, next of kin, personal email, my information, hr details

Your own day: **My Day**, **My Work**, **Inbox**, **Messages**, **Team**, **Progress**.
- Doctors and nurses do not have a separate page: these tabs are built into **My Dashboard** (doctors) and **Nursing Station** (nurses). Everyone else opens **My Workspace > Tasks, inbox & messages**.
- Add something: click **Task**, **Reminder** or **Note** at the top. Ask a colleague for something: **Ask** (it lands in their Inbox). **Message** opens a conversation. **Leave** requests leave.
- Work for your role (patients waiting, results to review, stock to act on, HMO follow-ups, requests to finance you raised) appears under **My Day**. **Take it** turns one into your task; it closes by itself when the record is dealt with.
- Time worked is on the **Progress** tab. The work clock (Start work / Break / End work) is on My Day. Clock out before you leave: after the hours the hospital sets (Settings > Hospital rules > Staff and HR, 8 hours unless changed) Roy shows a reminder on every page and in notifications (**Still working** asks again in 2 hours); signing out while clocked in asks to clock out first; a clock left running over 16 hours asks for the time you really finished.
- **My details**: your phone number (and a second phone), personal email, home address, date of birth, gender and next of kin. Fill in what is missing and save - it updates your HR record directly. Your sign-in email, role and department are set by IT/HR, not here.
- Need something paid for (a repair, equipment, supplies)? **My Workspace > Requests to finance** (see that section).

## Admin Dashboard
id: admin-dashboard
menu: Management > Admin Dashboard
route: /hospital/admin-dashboard
roles: admin, management
keywords: admin dashboard, hospital overview, at a glance, how is the hospital, waiting times, bed occupancy, alerts, pending registrations

- The whole hospital at a glance: patients waiting, average wait, bed occupancy, pending labs and prescriptions, and alerts.
- **Open Staff Registrations** takes you to staff waiting for approval.

## My Dashboard (doctors)
id: doctor-dashboard
menu: My Workspace > My Dashboard
route: /hospital/doctor
roles: doctor, admin, management
keywords: my dashboard, doctor dashboard, my patients, patients waiting for me, my appointments, today's appointments, results to review, lab results to review, image results, begin consultation, telemedicine, video call, join call, virtual consult, my investigations, what i ordered, outstanding results, critical result, critical alert, red alert, popup, prompt, nurse prompted me

My Dashboard is a doctor's whole day on one page. The first tab, **My patients**, is the clinical view; the other tabs are your workspace (**My Day**, **My Work**, **Inbox**, **Messages**, **Team**, **Progress**).
- Doctors land on **My Dashboard** when they sign in. **My patients** opens with your queue: **OPD · Outpatients** or **IPD · Inpatients** (big buttons at the top; Roy remembers your choice).
- Outpatients: **My clinic** chooses the clinic (General Practice, or a specialist clinic such as Gynaecology, which includes antenatal); **My clinic's patients** shows that clinic only, **All patients** everyone. Red rows are not seen yet, green rows are seen. The tiles count **Ready for you**, **Results to read**, **Not seen yet** and **Seen today**. **Begin**, **Call in**, **Continue** and **Review results** work on the row, so the doctor never has to go to Queue & Flow.
- Inpatients: everyone on the wards; **Ward round note** opens the patient's bed straight at the note.
- Below: **Results back** and **Requested today**. Appointments, your open visits, tests still out and video or specialist consults are under **More for today**.
- A doctor's dashboard has no **Ask** button, and **Requests to finance** is not in a doctor's menu (the nurses and the pharmacy ask for equipment and items); the page still opens at /requests.
- **My investigations**: everything you ordered - still out, or back - so nothing is missed.
- Start a consultation: click **Begin** next to the patient. Telemedicine: **Join** next to the video appointment. A private outpatient must pay the consultation at the cashier before you can call them in (the queue shows **Pay first at cashier**).
- **Critical results**: when the lab saves a critical value (or presses **Critical - alert the doctor & nurse**), a red pop-up appears for the ordering doctor at once, on any page. Open it and acknowledge it; the lab sees who has seen it.
- **Prompts**: a nurse can **Prompt** you about a waiting patient, an urgent result or a patient needing attention; it pops up the same way.
- A patient appears here when the front desk checks them in to you, or when they are assigned to you at **Start Consultation** on the queue.
- **The doctor who sees the patient is the visit's doctor**: when you open an outpatient another doctor was given, the visit moves to you (you see "This patient is now with you") and leaves their list, so it is known who saw the patient and whose note is unsigned. The switch is in the audit log. It does not move when a nurse opens the patient, for an admitted patient, or when the doctor it is with has already signed a note on it.
- Your appointments and schedule are in the same folder: **My Workspace > Appointments / My Schedule**.

## Nursing Station
id: nursing-station
menu: My Workspace > Nursing Station
route: /hospital/nurse, /hospital/nursing
roles: nurse, admin, ops, doctor, management, physiotherapist
keywords: nursing station, nurse station, nurse dashboard, ward round, handover, admission requests, critical flags, inpatients, waiting for nurse, bedside, vitals, nursing notes, flowsheet, observation chart, fluid balance, care plan, mar, medication administration, choose ward, choose bed, critical result, critical alert, prompt the doctor, day sheet, add entry

The Nursing Station is a nurse's whole day on one page. The first tab, **Nursing station**, is the ward; the other tabs are your workspace (**My Day**, **My Work**, **Inbox**, **Messages**, **Team**, **Progress**).
- The ward tab shows admission requests waiting on you, **Waiting for Nurse**, **Inpatients**, **Beds Available** and **Critical Flags**.
- An admission request: **Choose ward & bed**, then confirm the admission.
- Record vitals quickly: click **Vitals** on the patient, fill in, then **Save & Confirm Vitals**.
- Critical lab results for an admitted patient pop up in red for the ward's nurses as well as the doctor. Open and acknowledge them.
- Need the doctor? **Prompt** on the queue alerts them: patient waiting, urgent result, needs attention.
- Need something from the pharmacy? Open the patient's bed and press **Ask the pharmacy**. A medicine goes on that patient's prescriptions and onto their bill; gloves, gauze and other ward items go to the pharmacy as a requisition with your name on it.
- Open a patient for their nursing record: **Detail**, **Notes**, **Vitals**, **Flowsheet**, **Fluid Balance**, **Care Plans**, **Drug chart** (when each dose is due, given or missed) and **Charges**. Nursing notes are free text; you are never forced through a diagnosis. On the **Notes** tab every note has its buttons at its right: **Edit** and **Sign** on a note you saved without signing, **Add addendum** on a signed one, and **Print**.
- Guided walkthrough: **Show me how** in the top bar.
- **Flowsheet**: one sheet for the day with vitals, fluids in and out, medicines given and other observations, each with its time and who recorded it. **Add entry** writes a new line.
- Patients who were on the ward before the switch from Hope are listed under **On the ward in Hope**, here and on **Queue & Flow > IPD**. Open each one, choose the bed and press **Confirm**: they then join the IPD list.

## Front Desk: checking a patient in
id: front-desk
menu: Patients & Ward > Front Desk
route: /hospital/front-desk, /hospital/display
roles: admin, ops, receptionist, management, nurse
keywords: card renewal, renew card, card expired, new card number, registration expired, dressing, wound dressing, change hmo, change who pays, wrong hmo, shows private, monthly billing, front desk, reception, check in, check-in, checkin, register visit, register encounter, issue ticket, ticket, queue number, walk-in, walk in, arrival, arrived, new visit, display board, queue display, tv screen, doctor on seat, which doctor, assign room, consulting room, room board, pharmacy approval, approve drug, priority, assign a doctor, doctor to a room, doctors today, on seat, visit type, purpose of visit, specialist clinic, antenatal, immunisation visit, procedure, circumcision, lab test only, scan only, rhs, staff patient, royan staff, staff scheme, consultation fee, how much, registration fee, complaint, log a complaint, patient complaint, unhappy patient, emergency, emergency button, accident patient, booked today, appointment patient arrived, other visit, no charge, free visit, card number, back for result, results returning, immunization

1. Search for the patient by name, phone or MRN. Try more than one spelling before deciding they are new; **New patient** at the top opens registration.
2. Pick the patient, then the **visit type**: General consultation, **Specialist clinic** (choose the clinic, so its own fee applies), **Antenatal: first visit** or **Antenatal: follow-up** (each has its own price), **Immunization**, **Dressing** (choose major or minor), **Procedure** (e.g. circumcision - booked on today's theatre list, already billed), **Lab test only** or **Scan only**. The fee for that visit is shown before you issue the ticket; new patients also pay registration where the visit type says so (set by Finance on the Fee Schedule).
3. Choose the **Payer**: **Private**, **Monthly billing** (nothing to pay today; one bill at the end of the month), **HMO / Insurance** (the membership number is filled from their record), or **RHS (Staff)** for Royan Hospital staff - billed to the staff scheme, never paid at the till.
4. **Doctor** (optional): doctors on seat today with their room and how many are waiting. Choosing a doctor fills in their consulting room. Leave it empty to send the patient to triage first.
5. Set the **Priority** (**Normal**, **Urgent** or **Emergency**) and the chief complaint, then **Register Encounter & Issue Ticket**.
- **Emergency**: the red **Emergency** button, then **Call the team now**. The patient does not have to be known or registered. See the emergency section.
- **Remove the registration fee**: when it is on the bill for the visit, tick **Do not charge the registration fee** under the bill, before the ticket is issued. The total drops, the consultation stays, and who ticked it is in the audit log. It is also in **Open Encounter** on the queue and on the patient's page. Already billed: the cashier takes it off with **Edit bill**.
- **Booked today** lists patients with an appointment who are not in yet: **Check in** opens the visit with their doctor and bills the consultation.
- **Who pays when**: a private outpatient pays the consultation at the cashier after vitals and before the doctor (the queue shows **Pay first at cashier**), then pays for what the doctor ordered afterwards.
- **Lab test only / Scan only**: the patient goes straight to the lab or Scancare, who add the tests and send them to the cashier.
- **Antenatal / Immunization**: the patient appears on that clinic's queue for today (MCH / OB-GYN, Immunization).
- **Log a complaint**: takes down a patient's complaint for Quality & Safety - patient, how they complained, department and what happened. You see only the reference number afterwards; the register is confidential.
- **Consultation** is a search box: type the specialty (e.g. Physician) to find its first-visit and follow-up fee. It also finds **circumcision** and **dressings** with their prices; choosing one changes the visit type. The prices are kept on the Fee Schedule. The physician's fee is our own price for any patient who pays it themselves, HMO patients too; when the HMO pays, it is that HMO's agreed price.
- Only doctors are offered as doctors. If someone who is not a doctor is listed, an administrator, management or HR uses **Edit doctors** and **Not a doctor** (**Put back** undoes it).
- **Consulting rooms today** (right): as each doctor arrives, click **Assign a doctor** next to a room and type their name. The cross frees the room.
- **Pharmacy approvals waiting** is always on the right: tick to approve, cross to reject.
- If the button says **Already on the queue**, the patient already has an open visit. Do not register them twice.
- **Display board** opens the waiting-room screen.
- Guided walkthroughs: **Show me how** in the top bar (Find or register a patient, A patient's journey).
- **Other visit (no charge)**: under **Visit**, for a patient who comes in for something with no consultation fee. Nothing is charged for coming in; tests and medicines the doctor orders are billed as usual.
- **Card renewal**: a card lasts 3 years for patients who pay for themselves. When it is out, or within 60 days of it, Roy says **Card expired** or **Card due for renewal** under the patient's name on Front Desk and on their chart. Press **Renew card**, type the new card number, press **Renew and bill**: the fee joins the visit's bill for the cashier, and the old card numbers stay beside the new one. If the card was already paid for, choose **Already paid, set the date** and type the day it was given: nothing is charged.
- **Who is due**: Patient Registry, **Card renewals**: here or booked today, running out soon, expired and seen this past year. **Download** gives the list with phone numbers. The card's date comes from the last registration fee, or the year on the card (G504/26 is 2026). HMO patients are not asked. The fee is **Patient Card Renewal** on the Fee Schedule.
- **Card number**: the number on the patient's hospital card. Type it when registering or on **Edit Patient Info**. If it is missing, Roy asks for it when the patient arrives. It shows beside the MRN everywhere, and you can search by it.
- **Who pays shows everywhere**: the payer chosen here is what the lab, Scancare, pharmacy, queue and clinics show, with the HMO's name. An HMO patient who pays for this visit themselves still shows the HMO, with **paying privately** beside it. A patient with several HMOs on file shows the main one: **Change who pays** picks the right one, and what is billed from then follows.
- **Back for a result**: a patient who went home to wait for a result and comes back goes on with the same visit, not a new one, and pays the result review fee.
- **Recheck vitals** (Queue & Flow): shown for a patient whose visit has been open since an earlier day, or who is back for a result. Press it, type the new vitals, save. The last vitals are shown above the form. The doctor sees the new ones at once, the patient stays at the same step and nothing is charged. The button is green until the vitals are taken that day.

## PCE / Patients: finding or registering a patient
id: patients
menu: Patients & Ward > Patients (PCE)
route: /hospital/patients
roles: admin, ops, nurse, doctor, receptionist, management, physiotherapist
keywords: patients, pce, patient list, find patient, search patient, look up patient, new patient, register patient, create patient, add patient, duplicate, mrn, patient record

- Search by name, phone or MRN, then click the patient to open their chart.
- New patient: click **Register Patient**, fill in the form, and save. Search first: about 60,000 patients from the old system are already here, and a duplicate splits their history.
- Registering a patient does not put them on the queue. Check them in at **Front Desk** for today's visit.

## The patient chart (PCE)
id: patient-chart
menu: PCE / Patients > click a patient
route: /hospital/patients/:mrn
roles: admin, ops, nurse, doctor, receptionist, management, physiotherapist
keywords: patient chart, chart, patient record, full record, history, past visits, previous visits, old results, old lab results, previous results, past results, lab history, result history, trend, cover sheet, problems, problem list, meds, medications list, orders, notes, old notes, previous notes, labs, surgery, consent, specialist, allergy, add allergy, upload document, documents, referral letter, letter, follow-up, edit patient, patient details, demographics, immunisation record, new encounter, card number, scanned note, upload note, paper note, past medicines, immunization

Open it from **PCE / Patients** (search, then click the patient), or **PCE** / **Open Full Chart** from the queue or consultation.
Tabs across the top: **Cover Sheet**, **Problems**, **Meds**, **Orders**, **Notes**, **Labs**, **Surgery**, **Consent**, **Specialist**.
- Everything back to 2016 is on the chart, including records migrated from the old system.
- Past and current lab results, with trends: the **Labs** tab. Past notes: the **Notes** tab. Past operations: the **Surgery** tab. Earlier visits: the **Cover Sheet**.
- Add an allergy: **Add Allergy**. Add a problem: **Add Problem**.
- Prescribe: **Write Prescription** / **Prescribe**. Order a lab: **Add Lab Order**.
- Start a visit from the chart: **New Encounter**.
- Letters: **Referral Letter** or **Generate Letter**. Follow-up: **Book Follow-up**.
- Consent: **New consent form**, then print it for signing.
- **Edit Patient Info** corrects phone, email, address, genotype and the rest. First name, last name, gender and date of birth lock once they are filled in: only an administrator can change them. If one is empty, anyone who edits patients can fill it in.
- On a laptop, tablet or phone the summary folds into one line (**Contact and more** opens it). **Menu** at the top hides or shows the side menu for a wider page.
- Documents: **Upload Document**.
- Lab and scan results: **View report** (on the Orders tables, the visit timeline and each result) opens the printable Scancare report.
- Change phone, address or other details: **Edit Patient Info**, then **Save Changes**. A wrong name, gender or date of birth: ask an administrator.
- Bills for this patient: **View Billing**.
- Uploaded files (scans, PDFs) migrated from the old system are listed but cannot be opened. Only the list came across. This applies to document files only. Migrated notes, lab results and imaging reports open normally.
- **Scanned notes**: press **Upload doctor's note** and choose the scanned page from the computer (picture or PDF, up to 5 MB). It opens from the visit story, the stay and **Documents**. Only the person who added it, or an admin, can remove it.
- **Several at once**: when prescribing or ordering tests, press **Add another** to make a list, then send them together.
- **Consent form**: choose the type, the procedure and the witness, say who signed the paper form and whether they agreed or refused, and save. Risks and alternatives are optional.

## Queue & Flow: moving a patient through the visit
id: queue
menu: Patients & Ward > Queue & Flow
route: /hospital/queue
roles: admin, ops, nurse, doctor, management, physiotherapist
keywords: fresh queue, yesterday's patients, old patients on queue, number starts, left open, waiting for results, returns for results, diagnosis, opd, ipd, queue, queue and flow, patient flow, waiting list, triage, triage level, vitals, call patient, call into room, consulting room, start consultation, assign doctor, consult, workspace, generate bill, discharge, discharge patient, send home, open encounter, results ready, billing pending, pay first, when does the patient pay, pay before, to pay, prompt, prompt the doctor, remind the doctor

Each patient row shows the next action for their current stage:
- **Awaiting triage**: click **Triage**, choose the level, then **Confirm Triage**.
- **Triaged**: click **Vitals** to record vitals (**Save & Confirm Vitals**), or **Consult** to send them to a doctor.
- **Pay first at cashier**: a private outpatient has not paid the consultation yet. The button opens Billing; the doctor cannot call them in until it is paid.
- **Nurse assessment**: click **Call**, pick the room, then **Call into [room]**.
- **Called**: click **Start**. In the **Start Consultation** dialog, pick the doctor.
- **Consulting, lab or pharmacy**: click **Workspace** to reopen the consultation.
- **Billing pending**: click **Generate Bill**, or **Discharge** to choose the destination and **Confirm Discharge**. A patient in a bed can be discharged from any step once nothing is owed, and the bed is freed at the same time.
- **Prompt** (bell) alerts the patient's doctor: patient waiting, urgent result, needs attention. It pops up on the doctor's screen.
- Open a visit for someone not yet on the queue: **Open Encounter** at the top.
- When the patient pays: a private outpatient pays the **consultation after vitals, before the doctor**, then pays for what was ordered after the doctor; lab, Scancare and pharmacy wait for that payment before they take the sample, start the scan or dispense. HMO, RHS (staff), admitted and emergency patients are not held at the till.
- **A new day, a fresh queue**: the list and the numbers start again at midnight. Patients who came after 6 pm stay on it past midnight. Visits from earlier days clear themselves. One that waits for a test result, or for the doctor to read it, moves to **Coming back for results**; press **Patient is back** when they arrive and they go on where they stopped. All the others close by themselves, and what is owed stays with the cashier. A visit in Coming back for results closes after 30 days.
- **Leaving the queue**: when the doctor presses **End consultation** and nothing is left to give or pay, the patient leaves at once. Otherwise they leave when the pharmacy or the cashier is done. An HMO form not signed yet does not hold the queue; it stays on the HMO Desk.
- **Waiting for results**: these patients are not on the list. A line says how many there are, with **Show all**. They come back by themselves when the results are out.
- **A visit still open from before**: opening a visit for such a patient, on the Front Desk, the queue or the patient's page, asks **Continue that visit** or **Close it and start a new visit**. Tests still out go on either way.
- **Dx** under the name is the diagnosis. Press the row: the side panel shows it, with the earlier ones, and **Open the notes and continue** goes into the consultation.
- Specialist-clinic patients show here too, with a badge (e.g. **Specialist: Urology**); their clinic has its own queue on Specialist Clinics.

## The consultation workspace
id: consultation
menu: Queue & Flow > Start / Workspace, or My Dashboard > Begin
route: /hospital/queue
roles: doctor, admin, management
keywords: resume consultation, waits for results, returns for results, end without a note, send orders, send now, consultation, consult, consultation workspace, encounter, see patient, order lab, order lab test, lab request, order imaging, x-ray, scan request, radiology request, prescription, write prescription, prescribe, book surgery, theatre booking, request admission, admit patient, referral, referral letter, end consultation, finish consultation, pause, save note, save vitals, open full chart

Open it from **Queue & Flow** (**Start** or **Workspace** on the patient) or **My Dashboard** (**Begin**).
- Notes: write the SOAP note (see the SOAP note section) or click **Save Note**.
- Vitals: **Save Vitals**.
- Orders tab: **Order Lab Test**, **Order Radiology**, **Order Medication** (the same prescription form as the Prescribe tab), **Book Surgery**.
- Admit: **Request Admission**. The request goes to the Nursing Station and Wards & Beds.
- Referral: **Generate Referral Letter**.
- **Pause** and **Resume** hold a consultation. **Call Patient** recalls them.
- **Open Full Chart** opens the patient's chart.
- Tests still out: **Waits for results** (the patient stays and keeps their place) or **Returns for results** (they go home and come back; another day the result review is charged). The line above the buttons says how many are back. **Resume consultation** carries on with the same visit.
- Finish: **End consultation**. With nothing left to give or pay, the patient leaves the queue at once; otherwise they go to the pharmacy or cashier first. It can be ended without a note: Roy asks first.

## Emergency
id: emergency
menu: Patients & Ward > Emergencies
route: /hospital/emergency
keywords: emergency, emergency button, accident, unknown patient, unidentified patient, unconscious, call the team, call doctors, urgent blood, oxygen, iv, resuscitation, collapse, ambulance, emergency board, on my way

1. Click the red **Emergency** button (Front Desk, Nursing Station, Emergencies page, or the patient's record), then **Call the team now**. Nothing else has to be filled in. With no name, a record is opened as UNKNOWN with the time. The patient goes on the **inpatient queue** at once (Queue & Flow > IPD, waiting for a bed) and their side panel opens. Open it again from the red bar or the queue. What happened, where they are and about how old can be typed in as they become known.
2. Every doctor on seat (in a consulting room, on the clock, signed in or on the roster today, and not on leave) and every team signed in or clocked in gets a card with a sound, on whatever page they are: **On my way** or **I can't**. The message after opening says if nobody is in from a team, so they can be phoned. A doctor on seat who is not signed in is listed with a phone number.
3. On the board, **What is needed** calls one team: a doctor, more nurses, IV line and fluids, medicine, oxygen, blood, vaccine, lab, urgent scan, theatre, a bed, ambulance, the family. They answer **On it**, then **Done**.
4. **Kind of emergency** can be chosen or changed at any time. It shows first steps to tick and the usual tests and scans, ordered as urgent with one press. They are suggestions only; the doctor decides.
5. Give medicines first and write them after: **Prescribe**, **Drug given**, or **Items from the pharmacy**.
6. **Say who this is**: find the patient if they have been here before (everything done moves to their record), or type a new patient's details. The visit is billed then.
7. **End the emergency**: choose how it ended. The visit carries on in the queue. **To fill in when it settles** lists what is still missing; it never stops anybody.
- The **medical director** and the doctors see every medicine prescribed, with the dose and who wrote it. **Edit** and **Stop** (**Remove** when none was given yet) ask for a reason; the first order is kept and the pharmacy and the team are told. **Advise** puts advice on top of the panel and rings the people treating. The same buttons are on a ward patient's drugs and wherever a doctor prescribes.
- The medical director needs the doctor role, or the management role with the job title Medical Director (or Chief Medical Director). Other managers see the emergency but cannot change medicines.
- An emergency is never held for payment.
- Admin and management change the kinds and suggestions at the bottom of the Emergencies page, with the medical director's approval.

## Writing a SOAP note
id: soap-note
menu: Consultation workspace > note
route: /hospital/queue
roles: doctor, admin, management
keywords: soap, soap note, clinical note, consultation note, write note, chief complaint, history of presenting complaint, review of systems, examination, findings, assessment, diagnosis, add diagnosis, icd, icd-10, icd code, plan, locked section, section locked, can't open plan, plan locked, objective locked, sign note, signing, template, templates, smart phrase, all systems negative, order bar

Write the sections in order: Subjective, Objective, Assessment, Plan. A section stays open while you type; when it has what it needs, **Continue to <next section>** moves you on (or click a section in the bar at the top).
1. **Subjective**: fill in **Chief Complaint**. This unlocks Objective. History of Presenting Complaint and Review of Systems are optional.
2. **Objective**: general examination first, then systems. The **Findings** button has templates by organ system, including **All systems Negative**.
3. **Assessment**: click **Add diagnosis** and search in words (for example "malaria"). The ICD-10 code fills itself. You never type a code. This unlocks Plan.
4. **Plan**: write the plan and use the order bar: **Medication**, **Allergy**, **Immunization**, **Lab**, **Radiology**, **Procedure**. Orders go out when you sign, or at once with **Send now**.
5. Click **Sign note**. The note saves first, then the orders go out. You can still change your own note afterwards (**Modify this note**).
- **Wrong medicine?** Before it is sent, the pencil edits it and the X takes it off. After it is sent it is listed under the order bar (and on the **Prescribe** tab, the **Orders** tab and the patient page's **Prescribe** window) with **Edit** and **Remove**: the pharmacy is told and the bill follows. Once some was given, it is **Stop** instead, and the pharmacy records what comes back.
- From the keyboard: **Enter** starts a new line in the same box. The **`** key (above Tab) goes to the next section: Subjective, Objective, Assessment, Plan, then Sign note. **Tab** goes to the next box and on into the next section, **Shift+Tab** back; **Alt+down arrow** stays inside the section. **Alt+1** to **Alt+4** jump to a section; **Alt+M** medicine, **Alt+L** lab, **Alt+R** scan, **Alt+G** diagnosis, **Alt+T** templates.
- Every section has a **Template** button. Your own templates are listed first. To make one, click **New template** in that window.
- If Objective or Plan is locked, the section says why: no chief complaint, or no diagnosis yet.
- Guided walkthrough: the **Help** button on the note.

## Sending a patient to another clinic on the same visit
id: send-to-clinic
menu: Queue & Flow
route: /hospital/queue
roles: doctor, nurse, receptionist, pharmacist, cashier, admin, management, ops
keywords: send to clinic, send to another clinic, refer to physician, internal referral, see another doctor, second encounter, already on the queue, cannot register, physician

**The patient has to see another clinic today** (the GP refers to the physician):
1. On **Queue & Flow** press **Send to clinic** on the patient's row, or **Send to another clinic** in the consultation or at the **Front Desk**.
2. Choose the clinic, and the doctor and the reason if you want. The clinic's consultation is added to the visit's charges; untick it if there is none.
3. Press **Send**. The patient keeps their number and waits on that clinic's queue. Do not end the visit or register them again.
- What the first doctor ordered stays with the lab and the pharmacy. Sending them back to a clinic they already saw on this visit charges nothing.
- A patient in a bed is not sent: add the specialist's visit from the bed panel.

## Doctors who write on paper (Upload note)
id: paper-notes
menu: Queue & Flow
route: /hospital/queue
roles: doctor, nurse, receptionist, pharmacist, cashier, admin, management, ops
keywords: upload note, uploaded notes, view uploaded note, see the uploaded note, upload document, upload doctor's note, doctor's sheet, continuation sheet, physician writes on paper, paper prescription, enter prescription, scanned note, scan

**The doctor wrote on paper** (a continuation sheet):
- **Upload the page**: press **Upload note** on the patient's queue row, or **Upload doctor's note** in the consultation or the visit's record. The computer's folders open: choose the scanned page (picture or PDF, up to 5 MB), check the doctor and the date, then press **Upload**. It is kept on that visit, and the pharmacy can open it.
- **Read an uploaded page**: open the patient in **Patients (PCE)**. **Uploaded notes** is at the top of the **Cover Sheet** and of the **Notes** tab, and under **Notes** in the consultation. Press one to read it; **Enlarge** makes it bigger, **Newer** and **Older** move between pages.
- **Enter the prescription**: **Dispensing** lists **Physician and specialist patients today**. Press **Open the sheet** to read it, then **Enter prescription**: the doctor, then each drug with its quantity. Dispense as usual; a private patient pays and an HMO patient signs. For a patient on admission, use **Paper prescription**.
- **No drugs prescribed**: when uploading the sheet from the queue, tick that the doctor has finished, and the visit moves on.

## Changing a signed note (Modify this note)
id: note-addendum
menu: Patient chart > Notes, or the consultation workspace
route: /hospital/patients/:mrn
roles: doctor, nurse, physiotherapist, admin, management
keywords: unfinished note, incomplete note, finish note, complete note, unsigned note, notes to finish, finish later, sign later, add addendum, addendum to another doctor's note, hope note, modify note, modify this note, save not active, edit note, edit signed note, change note, correct note, correction, mistake in note, wrong note, delete note, undo sign, unsign, amend, amendment, addendum, late entry, late note, note for an earlier visit, forgot to write the note, note for yesterday, add note to past visit

The person who wrote a note can change it after signing:
1. Open the note (your last note is at the top of the consultation's **Notes**; every note is in the chart under **Notes**) and press **Modify this note**.
2. Change as much or as little as you need, even one line of one section. The reason is optional.
3. Press **Save and sign**.
- The note is marked **modified**, with your name and the time, and what it said before can still be read.
- **Who can modify a note:** the person who wrote it, and any doctor, on any note, also one marked **From Hope**; a nurse on any nurses' note. Whoever modifies it becomes its signer, and what it said before is kept with the name and time. No note can be deleted, by administrators either.

**To add to a note (Add addendum).** Any doctor, nurse or physiotherapist can, on any note: their own, another person's, an earlier visit's, or one from Hope. Press **Add addendum** beside the note (in the consultation, **Past visits**, the patient's **Notes** tab or the bed panel), write it, then **Save and sign**. It goes under the note with your name and the time; the note's own words do not change.

**A visit with no note written that day (a late entry).** Three ways, for a doctor, nurse or physiotherapist: (1) a doctor's own patients seen in the last 14 days with no note are listed under **Notes to finish** (the yellow box at the top of **My Dashboard** and **Queue & Flow**): press **Open the list**, then **Write the note (late entry)**; (2) any earlier visit: open the patient's record, go to the **Visits** tab and press **Add note** on that day's row (a visit with no note says **No note written** in yellow); (3) in the consultation, the **Past visits** tab, **Add a note to this visit**. The note is written and signed as usual and goes on that visit, with a line under it: Late entry, written on (today) for the visit of (that day). No orders are sent from it, since they would be billed on that old visit: send them from today's visit. The old visit is not put back on any queue. A ward stay's daily notes, and a visit still waiting for its results (the patient comes back for them), are not late entries: they are written on the bed or the visit as usual.

**To finish a note that is not signed yet (Notes to finish).**
1. A note is saved as you write it. Press **Finish later**, or close the panel: nothing is lost.
2. **Notes to finish**, at the top of **Queue & Flow** and of **My Dashboard**, counts your unsigned notes, and your visits of the last 14 days with no note. Press **Open the list**.
3. Press **Finish the note** (or **Write the note**). It opens where you left it, on any computer, also when the patient has gone home. Then press **Sign note**.
- Another doctor on the same visit sees your unsigned note at the top of their SOAP note: they press the line to read it, and **Carry on this note** to add the plan and the prescription (for example after the results) and sign it. It then leaves your list, and the signed note says who began it. Nurses and others see only that you have one.
- **Copy forward** lists notes not signed yet too (yours on other visits, and colleagues'), marked **not signed**, as well as signed notes.
- A note marked unsigned in the record has **Edit** and **Sign** for the person who wrote it.
- Guided walkthrough: **Show me how** in the top bar.

## Creating your own note templates
id: personal-templates
menu: Consultation workspace > SOAP note > Template > New template
route: /hospital/queue
roles: doctor, admin
keywords: my template, my templates, personal template, own template, create template, new template, make a template, build a template, save template, save as template, edit template, change template, delete template, share template, shared template, reuse text, phrases, type the same thing, typing the same, keep typing, same every time, retyping, smart phrases

Create one:
1. In the SOAP note, click **Template** on the section you are writing. On Subjective and Objective it is a menu: choose **Note templates**.
2. Click **New template** (bottom left of the template window).
3. Type a **Template name**.
4. Write phrases in the **Subjective**, **Objective**, **Assessment** and **Plan** boxes, one phrase per line. Fill only the boxes you need. Type **??** where a detail changes per patient (for example "Pain in the ?? knee for ?? days").
5. Optional: **Use what I've written in this section** copies in what you already typed in that section of the note.
6. Leave **Share with other doctors** off to keep it private, or turn it on so every doctor can use it. Only you can change it either way.
7. Click **Save template**.
Using and changing it:
- Your templates are listed first in the template window, marked **Yours**. Colleagues' shared ones are marked **shared**.
- Select one of yours, then **Edit** (then **Save changes**) or **Delete**. Notes already written with it do not change.
- Hospital (system) templates cannot be edited.
- Only doctors can create templates. **New template** always shows; if saving says the login is not linked to a staff record, an administrator has to link it.
- Guided walkthrough: the **Help** button on the note > "Creating your own template".

## Appointments
id: appointments
menu: My Workspace > Appointments
route: /hospital/appointments
roles: admin, ops, nurse, doctor, receptionist, management
keywords: appointment, appointments, book appointment, booking, make an appointment, reschedule, cancel appointment, no show, mark arrived, arrived, slots, slot management, clinic diary, doctor availability, available slot, next slot, clinic hours, my clinic hours, set my schedule, doctor schedule, when is the doctor available, day off, repeat appointment, recurring visits, follow-up, check in appointment, rota, roster, doctors' rota, duty, shift, night duty, two days on two days off, pick my days, who is on duty

- A doctor sees **My appointments**: only the patients booked into their own slots. The front desk, nurses, operations and management see every doctor's appointments.
- **Doctors' rota**: the month as a map, with every doctor's duties and the number of patients booked each day. Front desk, HR, operations and management make it: **Fill the rota** (days on, days off, taking turns) or press one day. **Duty times** sets the hours and how many doctors each duty needs. A doctor presses a day on their own row to take it; a day that already has its doctors is closed. In a month where the hospital has put a doctor on the rota, patients are booked only on their days there. A doctor's next duties show on their dashboard.
- When a doctor can be booked: **My clinic hours** (a doctor, their own) or **Doctors' clinic hours** (front desk, nurses, management, anyone's). Add the days and times once, choose one patient every how many minutes, **Save hours**. **Start from these** uses the days the doctor usually worked in Hope. **Days off** closes days and lists patients already booked, to be called. Approved leave closes days by itself.
- Book: **Book**, choose the patient, the doctor and a free time. **How often** repeats the visit every week, 2 weeks or 4 weeks. **Another time, agreed with the doctor** books outside their hours; a doctor with no hours yet is booked by typing the time. The same window is **Book appointment** on the patient's record and **Book follow-up** in the consultation. The doctor is notified.
- When the patient comes in: **Check in**, on the appointment or on **Booked today** at Front Desk. It opens the visit with their doctor and room and bills the consultation.
- Cancel, no-show and complete are on each appointment.
- The whole hospital's diary (every doctor, theatre, audits, leave) is the **Hospital Calendar**.

## My Schedule
id: my-schedule
menu: My Workspace > My Schedule
route: /calendar/tasks
roles: admin, ops, nurse, doctor, management
keywords: my schedule, my calendar, schedule task, schedule a task, my diary, calendar tasks

Your own diary - nobody else's:
- the appointments booked to see you (doctors),
- the tasks assigned to you or that you created,
- the events you are invited to or created.
Add a task or event from the page; a task you create without choosing someone is yours. The whole hospital's diary is the **Hospital Calendar** (management and operations).

## Hospital Calendar
id: hospital-calendar
menu: Hospital Calendar
route: /calendar
roles: admin, management, ops, quality_assurance, hr, finance
keywords: hospital calendar, calendar, theatre calendar, audits calendar, equipment servicing, expiring drugs, staff leave calendar, deliveries, hmo follow-ups, move event, reschedule, add event, public holiday, who is on duty, on duty, admissions today, babies due, due dates, week view, show appointments

What is happening across the hospital, by **Month** or **Week**: hospital events, who is **on duty**, theatre, admissions, discharges, babies due, audits, equipment servicing, maintenance, drugs expiring, stock deliveries, staff leave and HMO follow-ups. You see the kinds your role opens; click a kind to show or hide it, and your choice is remembered.
- **Appointments are hidden at first** (there can be over a hundred a day): press **Show appointments**. They are bookings, not visits: a patient who has come is marked as arrived on the Appointments page.
- **Click a day** for everything on it. Click an entry for its details, then use the arrows to go to the next one. **Open the record** opens that exact appointment, theatre case, audit or stay; **Patient's record** opens the patient.
- **Add an event** (HR, operations, quality, management, admin): a meeting, inspection, drill or public holiday that all staff see.
- Drag an event, audit, service, maintenance job, delivery or follow-up to another day and the record moves with it. For your own day use **My Workspace > My Schedule**.

## Lab & Diagnostics
id: lab
menu: Clinical Services > Lab & Diagnostics
route: /hospital/lab
roles: admin, ops, nurse, doctor, lab, management
keywords: pending tests, 174 pending, pending card, old tests, tests never done, close as not done, not done, patient did not come back, clean up pending, reopen test, closed recently, processing card, remove test, delete test, delete lab test, remove lab test, senior lab attendant, order several tests, add more tests, multiple tests, order tests, search by date, date range, lab history, opd or ipd, lab, laboratory, lab worklist, worklist, lab orders, order queue, sample, specimen, collect specimen, receive specimen, reject specimen, result, enter result, record result, verify, verify result, authenticate, release result, amend result, send out, reference range, test catalogue, turnaround, tat, critical value, critical result, critical alert, alert the doctor, stat, result template, view report, lab report, print result, print lab result, result sheet, upload report, email result, send result to patient, email to patient, lab only, walk-in lab, sent from the front desk, lab stock, change range, change normal range, edit template, change unit, tests and items, cartridge, reagent used, stock used for patients, lab stock report, consumption, arrow keys, next value

Tabs: **Order Queue**, **History**, **Turnaround & Critical**, **Test Catalogue**, **Result templates**, **Tests and items**, **Critical limits**.
Doctors' orders land on **Order Queue** immediately. STAT and urgent sort to the top.
- Each row shows **OPD** or **IPD** (with the ward and bed) and who pays, with the HMO's name.
- **Pending and Processing cards**: click one to see every open test behind the number, from every day, in sections: visit already ended, waiting for payment, on the ward from earlier days, outpatients from earlier days, today. Tick the tests never done and press **Close as not done** with the reason: an unpaid charge comes off the bill; a paid one stays on the bill and the patient may be owed a refund (tell the cashier). A test with a result is not closed. **Closed recently** puts one back if the patient returns (not one whose charge came off the bill: order it again).
- **Find a test**: the search box looks through every patient and every day. **From** and **To** show every test of those days, finished ones too. **History** goes back ten years.
- **Sent from the front desk**: patients checked in for **Lab test only**. **Add test** for what they ask for, then **Send to cashier** - the tests go on the Royan bill; after payment take the sample from the normal worklist.
Open an order, then:
1. **Collect Specimen**, then **Receive Specimen** (or **Reject Specimen** with a reason). A private patient's test is locked until it is paid: the queue shows **Awaiting payment**, and opening the specimen, the result, a send-out or an upload shows the payment pop-up. HMO, staff, admitted and emergency patients are not held.
   - **Order tests**: the lab raises tests itself. Choose the patient, add every test to the numbered list, then order them all together. It opens a lab visit if the patient has none, and they go on one bill to pay at the cashier.
2. **Record Result**. The test's lines are already there - investigation, units and normal range. Type only the observed values. **Edit lines** unlocks them for an exception, **Add line** adds one. Values outside the range turn red with H or L.
3. **Critical values**: a value beyond the critical limits (set on **Critical limits**) alerts the ordering doctor - and the ward nurses if the patient is admitted - with a red pop-up at once. **Critical - alert the doctor & nurse** raises it yourself for anything else. **Turnaround & Critical** shows who was alerted and who has seen it; after 15 minutes unseen it turns red - phone the ward or the doctor.
4. **Verify & Authenticate**. This releases the result to the doctor, who cannot see it until you verify.
- **View report** shows the result on the letterhead with **Print**. **Email to patient** (beside Print) sends a verified result as a PDF to the patient's email; type one in if there is none and it is saved for next time. Doctors, nurses, lab, radiology, physio, front desk, ops, management and admin can send results.
- Wrong verified result: **Amend Result**. It keeps the original on record.
- **Remove test** (everyone in the laboratory, admin, management): for a wrong test or one ordered twice. Open the test, press **Remove test** beside the order number, choose why. The test and its results leave the patient's record, the lab's lists and the reports, and an unpaid charge comes off the bill and out of the books. If the bill is paid, the cashier voids the receipt first. Once its result is verified, only the **Senior Lab Attendant**, admin or management removes it. An admin can put it back. Admin gives the senior role on **User Access**: tick **Senior Lab Attendant**.
- Sending a test to an outside lab: **Send Out**.
- **Result templates** (lab, management, admin): every test with the lines its result form opens with. Search by the test's name, a line, or its short name: **TFT** finds THYROID FUNCTION TEST (T3,T4 AND TSH), **E/U/Cr**, **EUCR** or **U&E** finds ELECTROLYTES/UREA/CREATININE. Click a test to change its units, normal ranges, lines or the answers to choose from, then **Save**. **Please check** marks a test the lab should confirm. **Back to the original lines** undoes the lab's changes. A changed normal range also reaches the results already written, verified ones too: each shows the new range, with H or L to match. The value, the comment and the verification stay as they were, and each result keeps a note of its old range. Results brought over from the old system keep their ranges. While entering a result, **Change this test's template** opens the same screen.
- **Typing a result**: the **down** and **up** arrow keys move between the observed values. On a line with a list of answers, Enter opens the list.
- **Stock used for patients** (button at the top): every item the tests used, how many, for which patient and test, its cost and what is left. Choose the days, press an item to see only that one, or save it to Excel. It is the lab store's **Who it was used for**.
- **Tests and items**: what each test uses from the lab store. **Agree** to a suggestion (or **Agree to all**), press the item to change how much it uses, **Add item** for one that is missing, x if the test does not use it. Once agreed, saving a test's result takes the item off the shelf and records the patient, the test and the day. Nothing comes off for a suggestion nobody has agreed to.
- **Lab stock** opens the Laboratory's department store (reagents, strips, consumables).
- Guided walkthrough: **Show me how** in the top bar.

## Pharmacy: dispensing
id: pharmacy-dispensing
menu: Pharmacy > Dispensing
route: /hospital/pharmacy
roles: admin, ops, nurse, doctor, pharmacist, management
keywords: wrong drug given, dispensed wrong drug, change after dispensing, modify dispensed drug, direct sale, walk-in customer, customer from outside, over the counter, sell drugs, pharmacist prescribe, broken bottle, broken, wasted, spilled, add another drug, pharmacy, dispense, dispensing, prescription queue, prescriptions, pending dispense, partially dispensed, given in part, nothing more to give, ward drugs, paper prescription, cannot discharge, override, allergy warning, drug interaction, return, returns, drug return, discount, request discount, signature, administer, all drugs, every drug on the visit, other drugs, change what was given, wrong medicine given, amend dispensed, correct dispensing, patient vitals, weight

Tabs: **Prescriptions** and **Returns**.
- Prescriptions arrive automatically when a doctor signs the note or prescribes. Open one: it opens on **Dispense** with the quantity the doctor prescribed and the drug's unit price filled in.
- **Drugs on this visit** is one folded line at the top: how many to give, given in part, given and cancelled. **Show all** opens the list with the dose, quantity and status of each; click a line to switch to that drug. A drug prescribed several times is one line with the total issued (what came back is taken off); press it to see each time: how many, when and which nurse collected it. Tablets and infusions of one medicine stay on separate lines. **Next drug** goes to the next one waiting, and giving a drug moves on by itself.
- **Admitted patients**: a drug written on the ward, or entered from a paper prescription, joins the same stay. Each issue names the nurse collecting it and goes on the bill. When the full quantity is issued the drug shows as given; more can still be issued if the doctor continues it. The **On the ward** filter lists every drug of the patients in beds.
- **The patient is going home and some drugs were only given in part**: press **Nothing more to give**. What was issued stays on the bill and nothing is added. A drug never given is given or marked **Not given**. "Given in part" does not stop the bill or the discharge; only money owed does.
- **Direct sale or prescription** (top of Dispensing): for somebody who comes to the pharmacy itself. Press **Customer from outside** and type the name (phone if they give it), or search for a patient of the hospital. Pick the medicines and quantities; the dose is optional. A private customer pays at the cashier, an HMO or staff patient's bill goes to their payer, and a patient already on a visit gets it on that visit. Then dispense it from **To Dispense** as usual, so the stock and the books follow.
- **Admitted**, **Waiting for a bed** and **Emergency** beside a patient: Admitted means the patient is in a bed. A visit opened as Inpatient with no bed shows **Waiting for a bed** (a nurse gives the bed) or, with no admission request, **Not admitted** with the amber button **Make outpatient**: give the reason and the visit becomes outpatient, its orders go to the cashier, and you dispense as usual.
- **Paper prescription**: for a doctor who wrote on paper, for patients on admission only. Choose the patient from the list of those in a bed, the doctor, then each drug with its quantity; **Add another drug** for the next one.
- **Broken or wasted stock**: Pharmacy Inventory, open the drug, take the quantity out of its batch with the reason **Broken**.
- Check, choose the batch (Auto FEFO is recommended), tick **Counselling given**, and click **Dispense**. Change the quantity for a part supply. A batch under recall is never offered.
- If an allergy or interaction warning appears, **Override & Dispense** records your reason.
- Return: **Record Return**. Price reduction: **Request Discount** (sent for approval). **Capture Signature** records the collector's signature.
- Allergy lists start empty for migrated patients. Empty means never recorded, not "no allergies". Ask the patient.
- **Inventory Workspace** opens stock.
- Guided walkthrough: **Show me how** in the top bar.
- **Vitals**: the patient's most recent vitals, with weight, are on the prescription's **Detail** tab.
- **A mistake after it was given** (wrong drug, wrong strength, wrong amount): open the prescription and press **Wrong drug or amount? Change what was given**. Choose the right medicine or quantity, or tick **It should not have been given at all**, and give the reason. Say whether what came back goes on the shelf. For a ward drug, press **Wrong drug or amount?** on the issue that was wrong. An unpaid bill changes by itself. If it was paid, the extra goes on a new bill, or the cashier is told what to refund. The doctor who wrote it is told, and what was given first is kept on record.

## Pharmacy: sales returns
id: pharmacy-sales-returns
menu: Pharmacy > Sales returns
route: /hospital/pharmacy/returns
roles: admin, pharmacist, management, ops, store
keywords: sales return, sales returns, drug brought back, returned drug, patient returned drug, confirm it came back, return register, returns list, back on the shelf, return value

- **Pharmacy > Sales returns** lists every drug a patient brought back: the patient, the drug, how much, its value, whether it went back on the shelf, why, who recorded it and what happened to the bill. The cards at the top give the returns and their value for the dates chosen, what did not go back on the shelf, and what is still awaiting a check.
- **New sales return**: type the patient's name, MRN or the drug, pick what came back, enter how many and why, and say whether it can be sold again. There is no need to open the prescription. The stock, the bill and Roy Books follow by themselves.
- **Confirm it came back**: the pharmacist or an admin checks the drug is really back (on the shelf, or set aside) and presses **Confirm it came back**, on their own return too. A pharmacy technician's return waits for one of them. Who checked is kept.
- **The bill**: if it was not yet paid, it is reduced. If it was already paid, the cashier refunds it or keeps it as credit.
- The **Returns** tab on Pharmacy > Dispensing opens this page.

## Pharmacy: inventory and stock
id: pharmacy-inventory
menu: Pharmacy > Inventory
route: /hospital/pharmacy/inventory
roles: admin, ops, nurse, doctor, pharmacist, management
keywords: inventory, stock, stock level, drug stock, out of stock, low stock, expired, expiry, expiring, batch, batches, consumables, consumable, gloves, syringes, cannula, confirm prices, confirm all, below cost, replenishment, reorder, trending, stock report, stock value, pricing, margin, cost price, sale price, refill, receive stock, delivery, supplier invoice, invoice photo, free stock, free drugs, donation, donated, trial stock, sample, archive stock, archive free stock, year end stock, unit cost, selling price, value cost, top up batch, same batch

Tabs: **Stock**, **Consumables**, **Trending**, **Stock orders**, **Expired & expiring**, **Unit costs**, **Free stock**, **Report**.
- **Expired & expiring** lists every batch that expires in the next 30 days (the **Warning / expiring soon** card opens it), anything running low, then stock already past its date, which is written off with **Dispose**. Click a row to open the drug and its batches.
- **Only stock that can be sold is listed**: on the shelf and in date. **Expired or finished** holds the rest; press **Receive** there when new stock comes. If a drug is listed as expired but the pack has a later date, open it, **Stock**, **Edit** and correct the date.
- **Nothing out of stock is given out**: a medicine with none on the shelf in date cannot be sold over the counter, dispensed or issued to a ward. Searches name it under **Not in stock**. A doctor prescribing finds only what the pharmacy has (26 Dec 2026), drugs and consumables alike: anything out of stock does not come up in the search at all, and the server refuses it if it is sent another way. A drug prescribed that the pharmacy has none of is not billed: the patient never pays for a drug they cannot get. It reaches the bill once the pharmacy receives it, or once it is given. If it is on the shelf, **Receive** it or correct its count and expiry date here, then try again.
- **Checking the price before payment** (private patients): open the prescription and press **To give** beside the drug under **Drugs on this visit**. It shows the selling price, what the patient pays, the cost, the stock and the bill. Press **Price is right**, or type another price and press **Save price and continue**: the drug goes to the cashier at that price, a bill already made follows it, and it becomes the drug's price from then on. A pharmacy technician can confirm but not change it. **To give** then becomes **Submitted for payment** (blue), and **Paid, give it** (green) when the cashier has the money.
- **Whose price**: when the HMO pays, its own price for the drug; when the patient pays for the visit themselves, even an HMO member, Royan's selling price.
- **Selling price**: open the drug and press **Change price**, or type **Selling price, for one** when receiving stock. On **Price**, **Use this price** takes one from an earlier batch in date. New bills charge the new price.
- **Missing expiry dates**: on that tab press **Add the dates**, type the date on the pack and **Save**. To change an expiry date open the drug: the **Detail** tab lists **Expiry dates** for every batch on the shelf; press **Change expiry** beside it (28 Dec 2026). To correct anything else on a batch (date made, batch number, shelf) open **Stock**, then **Edit** on the batch. **Take out** removes stock that was given away, returned to the supplier, expired or damaged, with the reason. Pharmacists and admin only.
- **Report > Download CSV** gives every batch on the shelf with its expiry, value and whether it was ever dispensed.
- **Consumables** lists every consumable the pharmacy keeps, including those that have run out: how many are on the shelf, the cost, the selling price and the next expiry. **Add consumable**, **Receive**, **Adjust**, **Edit** or remove one. An item with stock on the shelf cannot be removed until the stock is used or adjusted.
- **Confirm all** (Unit costs): confirms every price waiting for review in one press. Prices below cost are left out and must be looked at one by one.
- **Sales return**: a patient brings a drug back. Open the prescription and press **Sales return** (pharmacist): how many, whether it can be sold again, and why. It goes back on its batch; the bill is reduced, or the cashier is told what to refund when it was paid; Roy Books follows. A ward drug is corrected on its issue with **Wrong drug or amount?**.
- **Free stock** (a trial or a donation): when receiving, under **How it came in** choose **Free stock** instead of Supplier's invoice. No invoice, no cost; it is its own batch marked FREE and sells at the drug's selling price. **Inventory > Free stock** lists what is left; **Archive the rest** (with a reason) takes it off the shelf and out of the books at your cut-off (e.g. 1 January) or at expiry. Only free stock can be archived; paid stock leaves through an adjustment Finance approves. In December the page reminds you.
- **Same batch, new delivery:** receiving the same batch number again adds to that batch; a different price makes the batch's unit cost the average of the two.
- **Unit costs** tab: each batch's unit cost (what we paid) beside the drug's selling price (what we charge), with the margin; type a new figure and Save. See Roy Books > Stock for what each does in the books.
- The cards at the top are shortcuts: Critical, Warning / expiring soon and Pending Reorders open what they count.
- **Add Drug** registers a new drug with its first batch. **Refill** on a drug's card opens **Receive Stock** for a delivery: batch, quantity, dates; **Fill from last delivery** copies the supplier and price.
- If the drug is already on the list under a slightly different name (Glimepiride 2mg and GLIMEPIRIDE 2MG TAB, or a small spelling slip), Add Drug stops and asks: **OK** puts the stock into the drug already on the list; **Cancel** then asks whether it really is a new drug. A different strength is a different drug. A new expiry typed when receiving reaches the pharmacy's batch, the department store and Roy Books.
- **Two expiry dates on a card**: a new delivery is its own batch with its own date. If an older batch is still on the shelf, the card shows its date first with how many carry it (**8 exp 2026-12-31**) and the new one beside it (**Latest delivery exp**). The old batch sells first and leaves the shelf on its expiry date; the new one stays on sale. Not really on the shelf: on the drug's **Stock** tab type the minus figure in the **+/-** box of that batch. Wrong date: **Change expiry** under **Expiry dates** on the drug's Detail tab. Walkthrough: **Expiry dates: read them and put them right**.
- **Supplier's invoice** on a delivery: pick the supplier, or press **Add a new supplier** under the box when they are not on the list, invoice number, date and amount, and attach a photo or scan (PDF, JPG, PNG, up to 10 MB). It goes to Finance (Purchases & Payables > From the stores) so the supplier is paid for what arrived.
- Batches and expiry dates are on each item. Per-batch cost, sale price and margin are on the drug's **Pricing** tab; demand over 30 days, 90 days or a year on **Trend**.
- What to reorder: **Pharmacy > Pharmacy procurement**. What was requested and where it has got to: the **Stock orders** tab. When it arrives press **Record arrival**; receiving it closes the order.
- Vaccines are counted in the Immunization department store, not here.

## Pharmacy: quality control
id: quality-control
menu: Pharmacy > Quality Control
route: /quality-control
roles: admin, ops, pharmacist, management, quality_assurance
keywords: quality control, qc, deviation, batch release, register batch, recall, open a recall, initiate recall, drug recall, nafdac recall, recalled batch, cold chain, temperature log, log reading, approve batch, reject batch, escalate, expired batch, dispose, disposal, missing expiry, medication error, medication incident, report medication incident

Tabs: **Expired stock**, **Expiring soon**, **Missing expiry / cost**, **Medication incidents**, **Recalls**.
- **Expired stock**: batches past expiry still on the shelf. Dispose of them here (quantity and reason are recorded for NAFDAC).
- **Expiring soon**: everything that expires in the next 90 days, soonest first.
- **Missing expiry / cost**: batches with no expiry date or no unit cost. Correct them on Pharmacy > Inventory.
- **Report medication incident**: a wrong drug, dose or patient, a near miss, a reaction. It goes on **Medication incidents** and counts on the QA Dashboard.
- **Recalls > Open a recall**: from the batch (search batch number or drug), or from a patient's invoice (search the invoice number, name, MRN or phone, pick the drug). Give the source (manufacturer, NAFDAC, supplier, internal, complaint) and class (I serious, II reversible, III unlikely to harm). The batch is **frozen at once** - it can no longer be dispensed - and every patient who received it is traced with their invoice.
- Work the recall: mark each patient contacted, returned, unreachable or not needed. A return credits the patient's hospital bill and puts the stock back into the frozen batch; an old Hope sale (SB-) becomes a refund or credit for Finance. Send stock back to the supplier, then close the recall. A recall opened by mistake can be voided (releasing the batch) until something has been credited or returned.
- Guided walkthrough: **Show me how** > Recalls, incidents and expiry checks.

## Radiology
id: radiology
menu: Scancare (Radiology)
route: /hospital/radiology
roles: admin, ops, nurse, doctor, radiology, management
keywords: radiology, imaging, x-ray, xray, ultrasound, scan, ct, mri, echo, ecg, radiology worklist, radiology report, submit report, verify report, finalize report, amend report, start scan, schedule scan, modality, print scan, scan report, view report, scancare report, walk-in study, scan only, sent from the front desk, email scan report, email to patient

Tabs: **Dashboard**, **Billing & cashier**, **Prices**, **Worklist**, **Not yet billed**, **TAT & Volume**.
- **Prices**: Scancare's own prices for scans and lab tests. Change them here and Scancare's bills use them from then on; the hospital's own prices do not change. **Add a scan** adds one that is not listed.
- **Special test** (walk-in): a test that is on no list. Type its name and price. A special lab test goes to the lab's queue, a special scan to the worklist.
- Doctors' requests are on **Worklist**, each marked **OPD** or **IPD** (with the ward and bed) and who pays. **Walk-in study** registers a patient who comes straight to Scancare.
- **Sent from the front desk**: patients checked in for **Scan only**. **Add scan**, then **Send to cashier** - they go on the Scancare bill.
- Open a request, then **Schedule**, **Start Scan**, **Submit Report**, and **Verify & Finalize**. Unpaid private studies are held until the patient pays.
- The report form opens already written: Scancare's standard report for that study with this order's indication. Every measurement is blanked to **___** - fill them in and change whatever differs. **Common phrases for this study** adds a phrase with one click.
- Change a finalized report: **Amend Report**.
- **View report (print)** shows Scancare's printed report with **Print**; **Email to patient** sends it as a PDF once verified.
- Guided walkthrough: **Show me how** in the top bar.
- **Referral rebates** (Referring doctors): each doctor's line shows the clients they sent, what those clients were charged and paid for scans and lab tests, the **Total rebate**, what is **To pay now** (the client's bill is settled) and what comes **When clients pay**. Press the doctor to see every client behind the figure. Five clients at ₦40,000 each at 5% make ₦10,000. **Mark paid** (finance, management) pays only what is to pay now.

## Scancare: billing, clients sent and referring doctors
id: scancare-desk
menu: Scancare > Billing & cashier, Patients referred, Referring doctors & rebates
route: /hospital/scancare-billing, /hospital/scancare/referrals, /hospital/scancare/doctors
roles: admin, ops, radiology, scancare_marketing, management, cashier, finance, auditor, nurse, doctor
keywords: date of birth, same name, search by date of birth, scancare marketing, marketing role, scancare billing, scancare cashier, scancare bill, new bill for a client, bill study, daily sales report, scancare sales, patients referred, clients sent, who sent the patient, referring doctor, referring doctors, rebate, rebates, commission, pay the doctor

- **Scancare Billing & Cashier** is the hospital's cashier page for Scancare's own bills and money: **Bills**, **HMO Claims**, **Patient Account**, **Awaiting Generation**, **Daily sales report** and **End of day**.
- **New bill for a client**: choose the scans or lab tests and who sent them; the payment opens by itself. **Receive** takes a payment: choose Cash, POS or Transfer.
- **Awaiting Generation**: scans with no Scancare bill. **Bill study**, or **Choose and bill** when the order does not say which study was done.
- **Daily sales report**: each client, service, payer and who sent them for a day or a range, with cash, POS and transfer totals. **Print** or download for Excel.
- **Patients referred**: the clients sent to Scancare and by whom. The doctor earns the rebate only when they are entered here or at registration. A wrong or repeated line: admin or management presses **Remove** at the end of it and says why; its unpaid charge comes off the bill. If money was received, the cashier voids the receipt first, or the bill is left as it is. A line whose rebate was paid to the doctor stays. It can be put back from the patient's record.
- **Part cash, part POS or transfer** (Scancare and the hospital's cashier): Receive, then **Paid in more than one way** under Payment Method. Choose each way and type the amounts; the last line is the rest. One receipt prints, and the end of day counts each part under its own method.
- **Referring doctors & rebates**: what each doctor's clients were charged and paid, the total rebate, what is to pay now and what comes when clients pay. Press a doctor to see every client behind the figure.
- **Patients with the same name**: in the walk-in registration, fill **Date of birth** beside the name. Every match shows its date of birth. In any patient search the date can be typed too, day first: `Ade Bola 12/05/1990`.
- **Scancare Marketing** is an access role on **User Access** for the people in charge of the doctors' rebates: they keep the referring doctors and their percentages, see the patients referred and what is due, and read the worklist. Finance or management marks a rebate paid.

## Surgical Theatre
id: theatre
menu: Clinical Services > Surgical Theatre
route: /hospital/theatre
roles: admin, ops, nurse, doctor, management
keywords: theatre, surgery, operation, surgical list, theatre schedule, theatre queue, theatre board, today's theatre, book surgery, pre-op, checklist, who checklist, anaesthetic record, operative notes, op note, recovery, post-op, post op, send home, day case, back to the ward, procedure, circumcision

**Today's theatre queue** is a board with five columns: **Waiting**, **Pre-op**, **In theatre**, **Recovery**, **Done today**. It holds today's cases, earlier cases not yet done (flagged with their date), anything in progress and today's finished cases; emergencies and urgent cases first.
- Each card: patient, procedure, surgeon, arrived or **Not arrived**, amount owed, **Admitted** or day case, and the wait or time in theatre.
- One button moves the case on: **Start pre-op**, **Into theatre**, **To recovery**, **Completed**. If a record is needed first the button opens it: **Pre-op checklist** before theatre, **Operative notes** before recovery, **Post-op record** before completion. Into theatre is refused without the checklist.
- A **Procedure** check-in at the front desk (e.g. circumcision) books the case for today, already billed there.
- Day case: **Send home** needs the case completed, the post-op record saying discharge criteria are met, and nothing owed. Admitted patients show **Back to the ward**.
- Book a case from the consultation (**Book Surgery**). **Verify Operative Notes** locks them; change them afterwards with **Amend Operative Notes**.
- Guided walkthrough: **Show me how** > Running today's theatre list.

## Specialist Clinics
id: specialist-clinics
menu: Clinical Services > Specialist Clinics
route: /hospital/specialist
roles: admin, ops, nurse, doctor, management
keywords: specialist clinic, specialist note, specialty template, cardiology clinic, urology clinic, specialist consultation, clinic template, clinic queue, clinic dashboard, who is waiting in the clinic

Tabs: **Clinic dashboard & queue**, **History**, **Clinic templates**, **Clinic notes**.
- Clinics with patients today are tabs with their count; any other clinic is in **Another clinic…**. The front desk sends patients here by choosing **Specialist clinic** and the clinic.
- Six numbers: waiting, with the doctor, after the doctor (results, pharmacy, cashier), seen today, longest wait (with the average) and owed now.
- Each row shows ticket, stage, doctor and room, time waiting and amount owed, with the **Next step** done here: **Vitals**, **Doctor**, **Review results**, **At cashier**, **Discharge**.
- The patient is also on Queue & Flow, with a badge (e.g. **Specialist: Urology**).
- **Clinic templates**: each clinic's note form. **Write note** on a template, choose the patient and visit, fill in the sections (numbers outside the normal range show H or L), press the common diagnoses to add their ICD-10 codes, and **Save Note**; fields marked * must be filled in. The usual tests and scans are listed to order from the consultation.
- **Add a clinic template** (doctors, management, admin): from Roy's library of 22 specialties (urology, general surgery, physician, cardiology, kidney, gastroenterology, diabetes and endocrine, chest, neurology, mental health, paediatrics, gynaecology, fertility, orthopaedics, ENT, eye, skin, dental, physiotherapy, oncology, sickle cell and haematology, general practice), a copy of one the hospital has, or blank. **Change template**: rename it, say what it is for and the usual follow-up, drag fields into order, change a field's kind (short text, paragraph, number with unit and normal range, yes/no, one or any of a list, date, 0-10 scale, right/left, section heading), mark it must be filled in, add a hint, bring in a whole section from another template, list the usual tests and scans and the common diagnoses, and **Preview the form**. **Back to the library's version** undoes the changes of one added from the library. Notes already written keep what they recorded.

## MCH / OB-GYN (antenatal, delivery, newborn)
id: mch
menu: Clinical Services > MCH / OB-GYN
route: /hospital/mch
roles: admin, ops, nurse, doctor, management
keywords: mch, maternity, antenatal, anc, anc visit, anc queue, antenatal queue, book anc, booking, booking visit, booking fee, pregnancy, pregnant, edd, lmp, delivery, record delivery, labour, birth, newborn, baby, newborn assessment, miscarriage, obstetrics, gynaecology, ob-gyn

- **Today's antenatal queue**: every mother checked in for Antenatal, and a pregnant patient of the gynaecologist - weeks pregnant today, due date, G/P, risks, today's BP and her last visit. The same visit is on the **main queue** (Clinical Queue) and on the **Gynaecology** clinic's queue. **Doctor** opens the notes, orders and prescribing.
  - **Not booked for ANC yet**: **Book ANC** opens the booking form filled in with her and this visit, then her panel. Enter the LMP and the EDD is worked out. The booking fee is charged once per pregnancy at check-in.
  - Booked: **Open ANC record** opens her panel for this visit; press **Record visit**. The weeks and the nurse's weight and BP are already in it.
  - **Finish** needs today's ANC visit recorded, nothing owed and no medicine or test still waiting; weeks, BP and the next visit date become the visit summary.
- Four lists to press: **Pregnant now**, **Due in 4 weeks**, **Visit overdue** (call them in) and **At risk**.
- Tabs: **Antenatal register** (every pregnancy; search by name, hospital number or phone; **Delivered** and **Every pregnancy** show the older ones) and **Deliveries** (by year, normal / caesarean / assisted).
- The old system's pregnancies are in the register. They were read from its booking forms, clinic and labour-ward notes, bills and lab results, so a value nobody wrote is empty. Nothing was guessed; **Edit** fills in or corrects it.
- Her panel: **Pregnancy**, **Visits** (Read shows the doctor's words, the pencil corrects the visit), **Tests and scans**, **Medicines**, **Delivery and baby**, **Other pregnancies**. Buttons: **Record visit**, **Doctor's note**, **Prescribe**, **Order tests and scans** (these three need her checked in at the front desk), **Edit**, **Full chart**.
- To change a due date, blood group, risk, history, delivery plan or status: **Edit**. Status **Ended, outcome not written** means the due date passed and the old system does not say what happened.
- Delivery: on **Delivery and baby**, **Record delivery**, then **Add the baby** and **Save Assessment** (again for a twin). **Edit delivery** corrects it. Registering the baby creates their own patient record linked to the mother.
- Other outcomes: **Edit**, then Status: **Pregnancy lost** or **Referred out**.

## Immunization
id: immunization
menu: Clinical Services > Immunization
route: /hospital/immunisation, /hospital/immunisation/:patientId
roles: admin, ops, nurse, doctor, management
keywords: immunisation, immunization, vaccine, vaccination, vaccines due, overdue vaccines, baby vaccines, record dose, register baby, vaccination schedule, epi, immunisation queue, vaccine price, vaccine prices, how much is the vaccine, billed as, finish visit

- **Today's immunization queue**: everyone checked in for Immunization, with their last dose, the dose due next (or the oldest missed), doses given today and the amount owed.
  - **Open record** opens the child's card for this visit. The dose pop-up ticks only what is due now (overdue up to 90 days or due within 14 days).
  - **Vaccines given together are charged as one**: the newborn's three as **BCG-HBV-OPV**, the 6, 10 and 14 week ones as **PENTA-PCV-IPV** (Rotavirus apart), the 9 month ones as the **Meningococcal A-Yellow fever-Measles** item. The front desk sees the vaccines due under **Vaccines today**, and can take one off or add another before billing. A child already on another visit gets the vaccines on that visit.
  - **Order of work**: the cashier takes the payment for the vaccine (**Make a bill**), the queue then says **paid, give it**, and the nurse records **Given now**. The dose is tied to that payment.
  - Each dose is **Given now**, **Given here before** (put the date; Roy looks for the payment, and if there is none it goes to the cashier) or **Given elsewhere** (for the card only, nothing to pay). The **Dose Log** shows paid or to pay for every dose, with **Send to cashier** and **No charge** for older ones.
  - A vaccine the store has none of on its list is still given and recorded; Roy then asks **How many are left?** **Later** leaves it on the page as a reminder.
  - Each dose has **Billed as**, filled in from the vaccine's usual price item, or **Free, nothing to pay**. Recording bills the doses on the visit (HMO and RHS cover apply) and takes each dose off the Immunization store.
  - A private patient pays before the dose: the first **Record** raises the bill and shows what to pay; once the cashier has taken it, record the dose again. **Finish** needs a dose recorded and nothing owed.
- **Vaccine prices**: each vaccine with what it is billed as and its price, unpriced first. A new price applies to every patient from then on (bills already raised keep theirs); **Bill as…** links a vaccine to an existing price item. Every change is logged.
- Filters: **All**, **Due Soon**, **Overdue**, **On Schedule**, **Complete**, **No record**. New child: **New Baby**, then **Register Baby**. Off-schedule vaccines: **Add Other Vaccine**.
- Guided walkthrough: **Show me how** > Running the immunization clinic.

## Roy fixes
id: roy-fixes
menu: Roy fixes
route: /admin/roy-fixes
roles: admin
keywords: roy fixes, problems roy found, any problems, check now, roy checks, morning check, fix it, fix this, can roy fix, let roy fix, roy fix, confirm fix, undo fix, fix history, proposed fix, fixes waiting, make outpatient fix, one-off prescription fix, cancel admission request, open financial year, roy fixes right, suggest only

Roy fixes problems he finds in the records, but only when an admin (or someone given the **Roy fixes (add-on)** right on User Access) confirms. In the chat, ask about the patient or the problem; when a fix applies, a card under Roy's answer shows exactly what will change, with **Confirm** and **Not now**. Nothing changes until Confirm, and if the record changed since the preview it stops and shows the new one.
- The fixes so far: **Make the visit outpatient** (opened as Inpatient with no bed), **Make the drug a one-off prescription** (a ward prescription for a patient not on a ward), **Cancel the admission request** (nobody acting on it for a day, or the visit closed), **Open the next financial year** (Roy Books).
- Roy also checks the records himself every 30 minutes: **Problems Roy found** on the Roy fixes page lists what he found, each with its fix ready to confirm, or **Open the page** where it is fixed by hand. **Check now** runs the checks at once. The admins are told of new problems, and get a morning summary from 07:30. In the chat, ask "any problems today?".
- The **Roy fixes** page lists the fixes waiting for a decision and every fix done, who confirmed it and what changed. **Undo** is there for 24 hours for the fixes that can be undone.
- An admin can set Roy fixes to **On**, **Suggest only** (Roy prepares fixes, nobody can run them) or **Off**.
- Roy never prescribes, discharges, takes or refunds payments, changes amounts, deletes anything or changes who has access.

## Shows admitted but is not in a bed
id: shows-admitted-not-in-bed
menu: Patients & Ward > Wards & Beds
route: /hospital/wards
roles: admin, ops, nurse, doctor, pharmacist, management, matron, receptionist
keywords: showing admitted, shows admitted, not admitted, says admitted, admitted at pharmacy, admitted but not in bed, not on the ward, no bed, wrong status, marked inpatient, opened as inpatient, inpatient by mistake, make outpatient, back to outpatient, change to outpatient, waiting for a bed

Admitted means the patient is in a bed. A patient who shows as admitted but is not on the ward had the visit opened with the care setting Inpatient (or Maternity, Surgical) at the front desk, the queue or the patient's record, and no bed was given.
- If a doctor asked for admission, it shows **Waiting for a bed**: the nurse gives the bed from **Admission requests** on Wards & Beds.
- If nobody asked for a bed, the patient is not admitted. Press **Make outpatient** (the amber button on the pharmacy row, or under **Admission requests** > **Marked inpatient, no bed**) and give the reason. The visit becomes outpatient, its orders go to the cashier, and the pharmacy dispenses as usual. Nothing needs discharging, because there was no stay.
- Whoever opens a visit as Inpatient or Emergency is warned in amber and told afterwards, and it is written to the audit log.

## Wards & Beds
id: wards-beds
menu: Patients & Ward > Wards & Beds
route: /hospital/wards
roles: admin, ops, nurse, doctor, management, physiotherapist
keywords: ward, wards, bed, beds, free bed, empty bed, bed availability, available beds, occupancy, admit, admission, confirm admission, choose ward, choose bed, transfer, move patient, change bed, bill the stay, ward bill, room charge, nights, inpatient, nursing fee, oxygen, meals, feeding, breakfast, lunch, dinner, specialist visit, consultant fee, consumables, bed maintenance, reserve bed, add ward, add bed, discharge summary

Tabs: **Ward Overview** and **Bed Detail**.
- Admitting: the doctor clicks **Request Admission** in the consultation. The nurse chooses the ward and bed (**Choose ward & bed** on the Nursing Station, or a free bed here) and confirms the admission.
- Bed status: **Mark Available**, **Mark Maintenance**, **Mark Reserved**. Sending the patient home and emptying the bed is one step: **Discharge patient** on the bed.
- **Marked inpatient, no bed** (under **Admission requests**): visits opened as Inpatient, Maternity or Surgical that have no bed and no request. They are not admitted. **Ask for a bed** if the patient is staying; **Make outpatient** (with the reason) if the visit was opened that way by mistake. There is nothing to discharge.
- Billing the stay: on the occupied bed, **Bill for this stay so far** lists the nights, the daily nursing fee, drugs issued, tests, scans and what the ward added, and **Not billed yet** shows what is on no bill so far. **Generate bill** puts it on a bill for the cashier, or for the HMO; do it daily or whenever the family wants to pay. **Discharge patient** bills whatever is left by itself, and waits until the patient's part is paid.
- A doctor who opens a bed sees only the doctor's buttons (blue); the nurses' buttons (pink), the bill and the bill reminders are not shown to them. A nurse sees only the nurses' buttons (pink), with **Specialist's visit** among them. An admin, or someone who is both doctor and nurse, sees both. Below the buttons are folders that open and shut: **Vitals** (charts of temperature, pulse, blood pressure and SpO2 for the stay; **Show the last 6 readings** for the numbers), **Doctors' notes** (one line each, **View more** to read the whole note), **Nursing notes** (read only for doctors), **Drugs** (**Drug administration record**), **Running bill** (not for doctors), **Discharge** and **Bed**.
- On the bed, the doctor has **Ward round note** (write today's note, earlier notes are under it), **Prescribe**, **Order lab**, **Order scan**, **Results** and **Surgery** (search the operation, book it, and the theatre case opens). The activity page shows the whole stay: vitals, notes, drugs, tests and charges.
- **The room** is charged from the moment the patient is in the bed, and a new night is added at every 12 noon after that day.
- **Changing a price**: when adding oxygen, a specialist's visit, a meal or a service, change **Price for this patient**. Afterwards press the pencil beside the line under **Bill for this stay so far**, until it is on a bill; then the cashier uses **Edit bill**. Meals are added only when somebody chooses them.
- **Nursing fee** (ward rounds, nursing, giving medicines): charged by itself, the day the patient came in and again at every 12 midnight, at the price of NURSING FEE (PER DAY) on the Fee Schedule or the payer's agreed price. An HMO with no agreed price for it pays it inside the room, so it is not added. The cashier, finance or admin presses **Stop it** or **Charge it** for one stay.
- **Oxygen**: press it on the patient's bed panel, type how long (hours or days) and who asked for it. The price is per day: part of a day is charged as one day, and the hours are written on the bill.
- **Specialist's visit**: a consultant who comes to see an admitted patient. Choose the specialty, first visit or follow-up, and type the name, also when they are from outside. The fee goes on the bill of the stay.
- **Meals** (breakfast, lunch, dinner, liquid diet) and **Service or item** (suctioning, nebulisation, dressing, catheter and anything on the price list). Drugs, gloves, syringes and drips are asked with **Ask the pharmacy**.
- A yellow question on the patient's page means a note says oxygen was given, or names a specialist, and the bill has nothing for it. Add it, or press **Not used** or **Did not come**.
- A wrong line that is not on a bill yet is taken off with the X beside it on **Bill for this stay so far**.
- Moving a patient: **Move to another bed** on the occupied bed, then choose a free bed in any ward. The visit, notes and drugs go on. The nights so far are charged at the old bed's rate, the next ones at the new bed's.
- From an occupied bed: **Vitals**, **Notes**, **Nursing record**, **Full record**, and the **Discharge summary** (written by the doctor, printed for the patient).
- New wards and beds: **Add Ward** and **Add Bed**.

## Billing & Cashier
id: billing
menu: Billing, Cashier & HMO > Billing & Cashier
route: /hospital/billing, /hospital/billing/:billId/invoice, /finance/books/billing
roles: admin, auditor, cashier, finance, hmo
keywords: monthly billing, monthly bill, running tab, wrong payment method, transfer shows as cash, change payment method, one bill, join bills, patient card, load card, top up, prices to set, bill, billing, generate bill, create bill, invoice, print invoice, receipt, payment, take payment, record payment, cashier, pay, outstanding, balance, waive, write off, hmo claim, submit claim, claims, disputed bill, partial payment, release services, end of day, close my day, cash count, count the drawer, balance the till, cashier report, daily takings, reconcile cash, pos, transfer, mark reviewed, query count, consultation fee, pay first

Tabs: **Bills**, **HMO Claims**, **Patient Account**, **Awaiting Generation**, **Monthly billing**, **End of day**, **Prices to set**.
- **Bills** is what patients pay. **HMO Claims** is what the HMOs pay, outpatient or inpatient: **Not signed yet**, **Signed**, **All**, and **Claims sent**, with the total the HMO owes. The search works on both tabs.
- **Find a patient**: the search box takes a name, hospital number, card number, phone, ticket or bill number, and looks in every bill, paid ones too. Beside it, choose a clinic (specialist, immunization, antenatal).
- **What each bill shows**: the clinic, what is on it with a tick for what the patient has been given, what is owed and paid, and whether the HMO claims form is **Signed** or **Not signed**.
- **Scancare Billing & Cashier** (/hospital/scancare-billing, in the same menu) is the same page for Scancare's own bills and payments. Scancare's and the hospital's money stay apart.
- **Specialist clinics**: the clinic presses **Services** beside the patient, chooses from the price list, and it is at the cashier straight away.
- **Admitted patient going home**: nurse **Confirm what was given**, pharmacist **Nothing more to give**, **Generate bill**, payment, then **Discharge patient**. The bed panel lists these under **Going home: the steps**.
- **Two visits to the cashier**: a private outpatient pays the consultation after vitals (the doctor cannot call them in before), and pays for the tests, scans and drugs ordered after the doctor. HMO and RHS (staff) patients pay only what is not covered. Royan and Scancare bills are separate.
- **One visit, one row**: a visit billed in parts is one row on Bills. **Receive** joins the unpaid parts into one bill; **Invoice** prints the whole visit.
- Take payment: press **Receive** (the amount owed is filled in), choose Cash, POS, Transfer, Cheque or Card - nothing is chosen for you - then **Receipt** or **Print Invoice**.
- **Cheque**: choose Cheque, type the **Cheque number** (needed) and the **Bank on the cheque**. It is counted under Cheque at the end of the day and goes into the bank set for cheques in Roy Books (Setup > Where the cashier's money lands; if none, the transfer bank). One cheque can pay several bills of the same patient; for a second patient Roy asks you to confirm. If the cheque bounces, void the receipt with the reason "cheque bounced": the bill is owed again. A cheque can also load the patient card, or be one part of Paid in more than one way.
- **Pays after care** (cashier, finance, admin): for a private outpatient who pays for everything at the end, open any bill of the visit and press **Pays after care**, with the reason. The lab, pharmacy, scans and the doctor serve the patient without waiting for payment; the queue, the cashier's lists and the pharmacy show **Pays after care**. Every bill stays open and the visit cannot be discharged while anything is owed. **Pay at each step again** turns it off. Not for HMO or staff visits or a patient in a bed (they already pay at the end). On the running bill, services added by hand (Service or item, e.g. a blood transfusion per pint) are under **Other services**; Surgery and procedures is what was booked in theatre.
- **Saved under the wrong method** (a transfer showing as cash): press **Change** beside the payment, on **End of day** or on the patient's card, and choose the right one. The day's totals and the books follow. A cashier corrects their own; accounts correct anybody's. If the day was already reviewed, accounts reopen it first.
- **Monthly billing** tab: patients seen all month without paying. The figures at the top, then each patient. Press one to see every visit, the bills made and what was paid; **Generate the bill** puts it all on one bill.
- **Patient card**: load money on the card (choose how it was paid), then pay bills from it. Loads and payments have receipts.
- **Prices to set**: services with no price on file. Type the price and **Save**; they cannot be charged until then.
- Part payment: **Release services** lets lab, scan and pharmacy go ahead; the balance stays on the account.
- Patients on admission are listed under **On admission now** with what is not billed yet. Their charges collect there through the stay, so one bill is made instead of one for each drug or test.
- HMO patients: **What the HMO covers** on the bill; a not-covered service is the patient's to pay, or **Request HMO approval**. **Submit HMO Claim** sends the claim. It works on any bill, also when the patient paid part privately and the HMO pays the rest: type the HMO (part of its name is enough, e.g. Leadway) and the amount. That amount moves from what the patient owes to the HMO, the bill shows it as the HMO's share, and the claim appears on the Coverage page for that HMO and in the month-end claims. A claim cannot be larger than what the patient still owes plus what the HMO already carries: money already paid is refunded, not claimed.
- Corrections: a discount is requested and approved by an administrator; a wrong bill is voided with a reason. **Waive** / **Write Off** need authority.
- **End of day** (cashier): what you took today split into **Cash**, **POS** and **Transfer**, with every receipt. Count your drawer, enter each count and **Submit my count**; a difference needs a note. **Previous day / Next day** step through days; **Print** gives a sheet for your book.
- **End of day** (finance, management): **All cashiers** for the day with the hospital's totals (Royan and Scancare separately). **Mark reviewed**, or **Query** it back to the cashier with a note; a queried cashier submits a recount. A reviewed day is locked until reopened.
- **How the count works, step by step**: (1) the cashier, logged in as themself, opens **End of day > My day**, counts the cash in the drawer, adds up the POS slips and checks transfers in the bank app, types each figure and presses **Submit my count** (a difference needs a note); (2) the cashier's line changes from **Not counted** to **Counted, waiting for accounts**, showing Balanced or the amount short/over; (3) finance or admin opens that cashier in **All cashiers** and presses **Mark reviewed** to confirm it, or **Query it** with a note to send it back for a recount; (4) **Reviewed by accounts** is final for the day unless reopened. **Not counted** means the cashier has not submitted yet - accounts cannot count for them. The panel has a **How the end-of-day count works** guide.
- **Receipts on End of day**: every receipt the cashier issued that day is listed; click a receipt number to open the printed receipt. Receipt numbers carry the month and restart each month: **RHR-2026-12-0001** (Scancare **SCR-2026-12-0001**); earlier receipts keep their old numbers.
- **Receipts in Roy Books**: Roy Books > Sales > **Receipts** lists Sage's receipts, Roy Books' own, and the cashiers' receipts (tagged **Cashier**) that are not yet posted to the books; a Cashier receipt opens the printed receipt.
- Doctors and nurses do not see this page.
- Guided walkthrough: **Show me how** > Serving a patient at the cashier.

## HMO & Coverage
id: hmo
menu: Roy Books > HMO & Coverage
route: /hospital/hmo
roles: admin, auditor, finance, hmo, management
keywords: hmo, insurance, coverage, cover, plan, hmo plan, tariff, hmo tariff, pre-authorisation, preauthorization, approval, hmo rules, nhis, hmo desk, not covered, covered, hmo approval, request approval, authorisation code, authorization code, claims form, claim form, services check, hmo declined, hmo approved, hmo price, hmo terms, hmo code, what does the hmo pay, hmo own name, month-end claims, month end claims, end of month claims, monthly claims, submit claims, send claims to hmo, claims schedule, claims list, hmo bills for the month, mark as sent, take back claims

- **Once the patient signs, the claim is settled.** Nobody confirms it again: the visit moves to **Signed** on the HMO Desk with what was billed and what the HMO owes.
- **Earlier visits not signed for**: when the patient signs, those visits are listed with a tick on each. The same signature goes on the ones left ticked.
- **HMO Desk** (first tab): four boxes, each opening its list: **On the queue now**, **Still to sign** (earlier days too), **Signed**, **Approvals to answer**. Open a patient to see the bill, the patient's signature, the services and the claims form.
- **Patients** tab: pick dates in **Attended from** to list the HMO patients attended to in that period, latest first; leave them empty for everyone under cover. A patient who came privately that day is not listed as an HMO visit.
- Open a patient on the HMO Desk: one row for each visit, whatever was done (consultation, tests, scans, drugs). Click a visit to see everything, with **one claims form for the whole visit**. What the patient paid privately is kept off it.
- **Claims history** on the HMO Desk searches by name, MRN or card number, by date of birth, and by visit date (**Visit from**, **Visit to**).
- **Claims forms** tab: every HMO visit's claims form for **Today**, **Yesterday** or any dates, by HMO, with whether the patient has signed and the pharmacist has confirmed. **Print** prints all those ticked, one to a page; **Open** shows one. One patient's older visits: HMO Desk > **Claims history**.
- **Signing the claims form (pharmacy)**: after the last drug is given, or on the prescription's **Patient's signature** tab, the claims form goes to the signing tablet by itself. The patient reads it, taps **Tap to sign**, signs and presses **Save**. The signature appears on the form in the pharmacy, then the pharmacist presses **Confirm the drugs were given as listed**. The claim is settled at once. No tablet: **Sign on this screen instead**. If the bill changes after the patient signed, the form says so and can still show what the patient signed.
- **The signing tablet**: give it its own account on User Access with the role **Signing tablet (device)** only. Signed in with it, the tablet opens the signing page and nothing else, stays signed in, and waits for the next form; choose **Pharmacy** or **Cashier** at the bottom. On an iPad set Auto-Lock to Never.
- **The signing tablet and the Wi-Fi**: the tablet talks only to the hospital's own server over the hospital's Wi-Fi; nothing goes over the internet. A dot shows the link: green **Connected**, amber **Slow Wi-Fi**, red **Reconnecting**. **Connection** at the bottom of the waiting screen shows the server address (it should be the hospital's own) and **Test the connection** sends five checks and says what to do. If the Wi-Fi drops, the tablet asks again as soon as it is back and reloads itself when stuck for a minute, so nobody needs to close and reopen it. A signature saved while the Wi-Fi is down is kept on the tablet and sent by itself when the link returns; the patient does not sign again. If it keeps happening at one desk, the Wi-Fi signal there is weak: move the tablet nearer the Wi-Fi point or add one near the desk.
- **Services are covered without marking them.** What is on the HMO's list is covered. What is not shows **Ring the HMO desk first**: the lab, pharmacy or scan desk rings, and if the answer is yes, giving it or entering the result counts as covered. If no, **Patient pays** (or **Not covered** for the HMO team) moves it to the patient, who pays before it is given, and it stays off the claims form.
- A needed service the HMO does not cover: the doctor, cashier or HMO team clicks **Request HMO approval** and gives the reason; the service is held. The HMO team asks the HMO, then records **HMO approved** (with the HMO's authorisation code - it goes back on the HMO's bill and the claims form) or **HMO declined** (the patient pays). The patient can pay instead of waiting.
- Doctors see the same panel on the consultation's **Orders** tab (**HMO cover for this visit**).
- Set up HMO plans: **Add Plan**, then **Create Plan**. Coverage rules: **Add Rule**. Prices per HMO: **Tariff**.
- Filter by HMO and see its patients, admissions, appointments, billing, lab results and pharmacy.
- To check one patient's cover, look on their chart.
- **One HMO's terms**: HMO administration > **Service Catalog** > **Whose terms**, then choose the HMO. You see what it pays for each service and test beside our list price, the name and code it uses, and whether it covers it. The pencil changes them; the arrow puts our list price back; **Add a service** puts a new service on the list with this HMO's charge (admin, finance, HMO, management).
- **One service, HMO by HMO**: on the Service Catalog press **HMO rates** (or the service's name). **Add an HMO** with its charge, change one, or take one off.
- **HMO bills use the HMO's agreed price** for consultations, procedures, lab tests and rooms; with no agreed price, our list price. Drugs are at the pharmacy's price and scans at Scancare's. **Not covered** in the terms: the patient pays, at our list price, and it stays off the claim.
- **What the HMO covers** for one patient: the front desk form (HMO / Insurance), the doctor's **Orders** tab, the HMO Desk and the patient's HMO page. It lists what is not covered; type a service to see its price.
- **Only the patient signs the claims form.** The pharmacist's confirmation is a click: who and when is kept on record, and nothing of theirs prints on the form.
- **Month-end claims** (HMO Desk & Coverage > **Month-end claims**): choose the month and the company (Royan, Scancare or Urology) to see every HMO's patients, visits and what it owes. Open an HMO for its list: date, patient, card number, diagnosis, services, bill, authorisation code and amount. **Print the list** (on the letterhead, with a total and signature lines), **Download for Excel**, **Print the claims forms**, then **Mark as sent** (only visits the patient signed for, unless you tick the others too). The claims then follow under Billing & Cashier > HMO Claims > **Claims sent** (approved, paid). **Take back** undoes Mark as sent while the HMO has not answered. **Not sent from earlier months** lists what is left from before. A visit counts in the month the patient came.

## Quality & Safety
id: quality-safety
menu: Quality & Compliance > Quality & Safety
route: /hospital/quality
roles: admin, ops, nurse, doctor, management, quality_assurance
keywords: incident, report incident, incident report, near miss, adverse event, fall, medication error, infection, infection control, hai, isolation, hefamaa, hefamaa checklist, patient safety, safety report

Tabs: **Incidents**, **Infection Control**, **HEFAMAA**.
- Report an incident: **Report Incident**, fill in date, time, department and description, then **Submit Report**.
- Infection: **Log Infection**.
- HEFAMAA checklist: open the **HEFAMAA** tab and click **Submit Checklist**.
- Report through this page rather than informally. The record protects the hospital and the staff involved.

## Reports
id: reports
menu: Reports > Write a report / Report library / Hospital activity / Analytics
route: /reports/new, /reports/library, /reports/activity, /hospital/reports
roles: admin, management, finance, quality_assurance, doctor, nurse, pharmacist, ops, receptionist, auditor, store, cashier, hmo
keywords: report, write a report, write report, create report, report library, saved reports, download report, word document, analytics, encounter report, incident report write-up, hmo account report, monthly report, hospital activity, activity report, monthly activity, yearly activity, annual report, statistics, how many patients, figures, download the figures, qa report, quality report, daily qa report, weekly qa report, monthly qa report, complaints report, medical records returns, medical records report, monthly returns, local government returns, number of deliveries, number of caesarean sections, number of new patients, outpatient attendance, month by month figures, print attendance, attendance csv

- **Write a report** (/reports/new): pick the report type and the one record it is about (an incident, an audit, an HMO, a drug, an encounter, a month). Review what was gathered, then generate; read and edit every section. **Download Word** saves it. **Download the figures (Word)** gives just the figures, laid out, to write it yourself. Reports already written on the same subject are listed.
- **QA reports**: the daily, weekly and monthly quality reports and the reports on complaints, incidents, inspections, audits, training and corrective actions. Pick them here, or from **QA reports** on the QA Dashboard.
- **Hospital activity** (/reports/activity): choose a month, a whole year or any dates, and All payers or one payer. At the top, the key figures (visits and patients seen, new patients, consultations, admissions, deliveries with caesarean sections, antenatal bookings, surgeries, immunized) and a chart of visits month by month by payer. Then boxes that fold open: **Month by month: the key figures** (each figure each month: the monthly returns the medical records office files, also to the local government), and **Attendance**, **Patients by department**, **Diagnoses**, **Maternity**, **Surgeries**, **Immunizations**. Press a box to open it (**Open all** opens every one); each has its own **Print** and **CSV**, so Attendance alone can be printed or put in a spreadsheet. Click a row for its twelve months; that panel has Print and CSV too. **Print** at the top prints the whole report laid out on the hospital's letterhead (logo, address, key figures, chart, every table); **CSV** every table; **Word** the same report as a Word document already laid out (letterhead with the logo, headings, tables, months written out, numbers with commas), nothing to make bold. **Write up the month** (or year) opens Write a report with these figures; reports from Write a report download in Word on the same letterhead.
- **Where are the medical records figures (new patients, outpatients, deliveries, caesarean sections) for the month or the year?** Reports > Hospital activity, the **Month by month** box: choose the year (or a month for its year to date), open the box, then Print or CSV.
- **Report library**: reports already written. Open one or **Download Word**.
- **Analytics** (admin, management, finance, quality assurance): hospital-wide charts.
- The server decides which record types your role can report on.

## Digital Engagement (bulk messages, replies, patient feedback)
id: engagement
menu: Quality & Compliance > Digital Engagement
route: /hospital/engagement
roles: admin, ops, management, quality_assurance
keywords: sms, bulk sms, bulk message, bulk email, text message, reminder, send reminders, campaign, message template, telemedicine session, schedule session, video consult, patient communication, message logs, replies, patient replied, inbox, feedback, feedback form, patient feedback, survey, rating, satisfaction, opt out, unsubscribe

Tabs: **Bulk messages**, **Replies**, **Feedback**, **Message Logs**, **Templates**, **Telemedicine**.
- **Bulk messages**: 1. Who gets it - filter by gender, age, last visit (e.g. seen in the last 3 months, not seen for over a year) and payer (self-pay, any HMO); the count shows as you filter. 2. The message - name the campaign, start from a template or write it, choose SMS, email or both, and optionally **Attach a feedback form**. **Send a test to yourself first**, then start it. Opted-out patients are left out; a campaign can be paused and resumed.
- One patient: **Send Message** on their chart, or **Notify patient** on many pages. Everything sent is on **Message Logs**.
- **Replies**: patients' email replies, matched to the patient. Answer from there; the tab shows the unread count.
- **Feedback**: Quality & Safety sends a short feedback link by SMS or email - to one patient or with a bulk campaign. The patient answers a few questions on their phone with no sign-in; each link works once and expires after 30 days. Answers arrive here with scores and comments. A rating of 2 or below shows on the QA Dashboard as poor feedback to follow up.
- Telemedicine: **New Session** or **Schedule Session**. Doctors join from **My Dashboard** with **Join**.
- Guided walkthrough: **Show me how** > Message patients and read their feedback.

## Audits & Maintenance
id: audits-maintenance
menu: Quality & Compliance > Audits & Maintenance
route: /hospital/audits-maintenance
roles: admin, ops, quality_assurance, management
keywords: audit, audits, schedule audit, facility audit, maintenance, equipment, equipment servicing, maintenance task, repair, estate

Tabs: **Audits** and **Maintenance**.
- **Schedule Audit**, then **Start** and **Complete Audit**.
- **Add Maintenance Task**, then **Mark Complete** when done.

## Compliance & Audits
id: compliance
menu: Quality & Compliance > Compliance
route: /compliance
roles: admin, quality_assurance, management
keywords: compliance, ndpa, regulatory, governance, certificate, deviation report, recall, findings, observations, recommendations, ingest document, compliance score, hefamaa, audit trail

Where the hospital stands for HEFAMAA and NDPA, read live from the records.
- The **compliance score** is 100 less a deduction for each thing overdue or open today; **What is pulling the score down** lists each one and opens the page that fixes it.
- **HEFAMAA self-assessments**: recorded on Quality & Safety, listed here with their scores and follow-up dates.
- **Facility audits**: open audits (overdue ones in red) and those completed in the last six months, each with **Report**.
- **Audit trail**: whether the audit log is intact. Every action is recorded; clinical notes cannot be edited or deleted.

## Executive Overview
id: executive
menu: Management > Executive Overview
route: /executive, /executive/summary
roles: admin, management, finance, auditor
keywords: executive, executive overview, control centre, control center, kpis, hospital performance, profit, cash, revenue overview, what needs attention, executive report, board, revenue by department, revenue by payer, hmo vs private, rhs revenue, staff scheme, stock by payer, drug cost by payer, stock by department, what is left on the shelf, where the money goes

- The hospital on one page: billing (HMO vs private), profit and cash from Roy Books, what HMOs owe, today's patients and beds, pharmacy stock, quality, and staff. A ranked list shows what needs attention; every figure opens the page that owns it.
- **Revenue by department and payer**: what each department billed, split private, HMO, corporate and staff (RHS). Click a department for its months, services and HMOs.
- **Pharmacy stock: what came in and which payers it went to**: at cost and as charged, by month, payer and drug. Click any bar, payer or drug for the patients, HMOs and deliveries behind it.
- **Stock by department, and what is left**: where stock went at cost (each department's patients, the stores' own use, write-offs) and what is still on the shelf.
- **Where the money goes**: cost of sales and operating expenses from the ledger.
- **Executive report** produces a written summary.

## Roy Books (finance hub)
id: roy-books
menu: Roy Books > Control Tower, Receivables, Purchases & Payables, Stock & Pharmacy Valuation, Banking, Journals & Ledger, Financial Statements, Report Center, Fixed Assets, Close & Controls, Setup
route: /finance/books, /finance/books/sales, /finance/books/purchases, /finance/books/stock, /finance/books/banking, /finance/books/ledger, /finance/books/statements, /finance/books/reports, /finance/books/assets, /finance/books/close, /finance/books/setup
roles: admin, finance, management, pharmacist, quality_assurance
keywords: roy books, books, money movement, bank movement, where did the money go, where did the money come from, cash flow chart, recent transactions, latest transactions, control tower chart, pharmacy says, books says, pharmacy and books, pharmacy vs books, does pharmacy agree with finance, stock reconciliation, unit cost, selling price, value cost, margin, revalue, how do i use roy books, show me how, training, read aloud, from the stores, supplier invoices, store invoices, scancare books, finance, accounting, one-off payee, payee, pay to the order of, pay someone without a supplier, invoice number, which invoice number, start invoicing, continue numbering, ledger, general ledger, journal, journals, journals by type, sales journal, cash receipts journal, cash disbursements journal, purchase journal, general journal, cost of goods sold journal, fixed assets journal, trial balance, profit and loss, p&l, balance sheet, financial statements, receivables, payables, supplier payment, vendor payment, pay supplier, one-off payment, pay someone, payment window, bank, banking, bank reconciliation, fixed assets, assets in the books, depreciation, asset register, month end, period close, year end, budget, chart of accounts, sage, control tower, valuation, invoice register, last invoice, next invoice number, record receipt, void invoice, delete entry, delete journal, data issues, stock count, opening stock, csv, export

Bills, cashier payments, HMO claims and pharmacy stock post here automatically once the go-live date is set. Sage's history (2010 to its last export) is in the same ledger, so any report can start in 2010 and end today.
- **Control Tower**: the finance hub. At the top, whether the books are live and how recent they are, and **New** for every everyday action (receipt, supplier bill, pay supplier or expense, spend / receive money, journal, stock adjustment). The six headline cards (cash & bank, revenue, net profit, owed to us, we owe, stock) each show their last 12 months and open their detail when clicked. **Income, costs and profit**: pick this month, the last 3 or 12 months, a whole year (Sage's years too) or any dates; a sentence says what happened, the bars show income beside costs and the profit or loss left, then where the income came from and how each cost used it up. Click a month to open its days, a name to open its ledger. It warns when no running costs (salaries, power) are entered, because the profit then looks too high. **Money movement - bank & cash**: the balance of all bank and cash accounts over the period, money in (blue, above the line) and out (red, below) each day or month, **where the money came from and where it went** (patients & HMOs, counter sales; suppliers, salaries, diesel...), bank-to-bank transfers apart, and each account's opening, in, out and closing (click an account for its ledger); the same choice of periods, the balance of one account or of all together, and **Show as table**. Money moved between own accounts is marked ⇄ and is never counted as in or out. An account below zero is flagged to check. **Latest in the books**: the most recent transactions, click one for its journal. Then what is owed by age, **Needs attention** with the accounting checks, and **Hospital activity → the books**. A yellow banner means **Data issues** are open.
- **Receivables (Patients & HMOs)**: **Invoice register** is the one list of every invoice (Sage's and Roy Books', paid or not), with the **last invoice raised** and the **next invoice number** at the top and a Status filter (open, paid, void, draft). Click an invoice, then **Record receipt** to take payment against it. **Receipts** lists Roy Books receipts and, tagged Sage, Sage's. **Aged receivables** and every name list are A to Z.
- **Void an invoice**: open it and press **Void**; you are asked for a reason. Stock and postings are reversed. If it was the last number issued, the next invoice reuses the number and the voided one is renamed "-VOID".
- **Purchases & Payables**: **Pay supplier** opens the Payment window (like Sage's Payments screen): tick **Pay** on the bills being paid; the **Apply to expenses / assets** tab codes amounts to an expense or a fixed-asset account (it shows the asset account's value before and after). **One-off payment** pays anyone with no supplier record ("Pay to the order of"). A bill's panel has **Pay this bill**.
- **Stock & Pharmacy Valuation**: **Pharmacy & books** compares the inventory accounts, Roy Books' valued stock and the pharmacy's shelves, then **Pharmacy says / Roy Books says** item by item (quantity and value each side, Agrees or what differs, and the one thing to do), with each department store underneath. **Unit costs** shows every batch's unit cost (what the supplier charged: stock value and cost of sales) beside the drug's selling price (what bills charge: revenue) and the margin; both can be edited and saved - a new cost on stock already in the books revalues what is left of the batch (difference to stock adjustments, audited); a new price applies to the next bill. **Stock counts** shows every batch on the shelf (expiry, cost, last counted) before counting; posting a count brings the books to the shelf.
- **Show me how** (top bar) has finance walkthroughs: your daily check, record and pay a supplier or an expense, journals, stock and unit costs, month end and the statements, going live. The speaker button on a walkthrough reads each step aloud.
- **From the stores** (Purchases & Payables): the supplier invoices the stores and pharmacy recorded with their deliveries (with the invoice photo), to check against the delivery and turn into the supplier's bill. A supplier typed in by hand is flagged for you to add.
- **Billing & Cashier > End of day**: review each cashier's count (Mark reviewed, or Query it back).
- **Requests from departments** (Finance folder): see Requests to finance.
- **Banking**: bank accounts and reconciliation.
- **Journals & Ledger**: **Journal entries** (each journal; Sage's general-journal entries tagged Sage), **Journals by type** (Sales, Cash Receipts, Cash Disbursements, Purchases, Cost of Goods Sold, General, Inventory Adjustments, Fixed Assets - Sage's column layout, any period), **General ledger** (one account in Sage's layout: monthly beginning balance, every line, running balance; search as you type), **Trial balance**, **Chart of accounts** (balance at any date from the whole ledger, entries, first and last entry; click a balance for its lines).
- **Delete entry**: open a journal posted by mistake and press **Delete entry** (asks for a reason). The exact reversal is posted on the same date, every report returns to how it was, and the pair disappears from the ledger detail (it stays in Journal entries and the audit trail). Documents (invoices, receipts, payments) are voided instead.
- **Financial Statements**: P&L, balance sheet, cash flow. **Report Center**: Royan's reports first (HMO vs private, HMO monthly bills, claims ageing, Hope vs Sage), then statements, receivables, spending, banking, Sage history; **Show the other Sage 50 report types** reveals the rest.
- **Fixed Assets**: **Assets in the books** shows every fixed-asset account from the ledger - cost, accumulated depreciation, net book value and every purchase (search "generator", "ambulance", "2021"); **Add to register** starts a depreciation schedule without a new journal. **Depreciation register**, **Depreciation**, **Categories**.
- **Close & Controls**: **Data issues** lists every difference between Sage, Hope, the books and the shelves (e.g. no books after Sage's last export, pharmacy stock not in the books, payers with no Sage account) with what to do: accept with a reason, link a payer's Sage account, or post a correcting journal (numbered FIX-). **Check again** re-runs it. Also month-end: **Close period**, **Year-end close**, **Reopen**.
- **Setup**: chart of accounts, posting rules, settings (go-live date), budgets (rename, copy, delete, reopen), **Sage uploads** (upload the next Sage export: upload, Check, Load), **Payers (HMO / private)**.
- **CSV** buttons download exactly the table on screen (same columns, names not ids, amounts as numbers).

## Credit Control & Alerts
id: credit-control
menu: Roy Books > Credit Control & Alerts
route: /finance/ar, /finance/reports/ar/:bucket
roles: admin, auditor, finance, management
keywords: credit control, ar, accounts receivable, aging, ageing, overdue, debtors, who owes, collection, payment matching, run match, alert rules, alerts, hmo debt

- What HMOs and corporate payers owe, aged (Hope's billing less what Sage shows they paid; the books once live). The list is A to Z.
- The red **N active alerts - open** badge opens the alert worklist; each debtor has **Statement**, **Record receipt**, **Account** and **HMO bill**. **Show all** lists every alert; **Alert rules** opens the rules tab (**New Rule**, then **Create Rule**).
- Tabs: Invoice Match, P&L, Cash Flow (a run-rate forecast), Credit Risk.

## Fee Schedule and Payment Gateway
id: fees-payments
menu: Finance > Fee Schedule, Finance > Payment Gateway
route: /admin/fee-schedule, /admin/payments
roles: admin, finance
keywords: circumcision, dressing price, missing price, no price, prices to set, service not found, fee schedule, price list, tariff, service price, consultation fee, doctor fee, doctor's fee, specialty fee, follow-up fee, registration fee, registration charge, pay first, pay-first, visit type, visit types, what does the front desk charge, add service, change price, payment gateway, online payment, card payment, verify payment, paystack, flutterwave

- **Consultation prices by specialty**: first visit, follow-up, and how many days still count as a follow-up. Edit a row and **Save** it; the front desk and cashier use it at once. **Upload price list** loads many from a spreadsheet.
- **Doctors**: each doctor's specialty comes from HR. Leave the fee blank to charge the specialty price; type a fee and **Save** only where a doctor charges differently. Doctors appear here once registered in HR with the doctor role.
- **Registration charge and pay-first**: the new-patient registration amount, and whether lab, scan and pharmacy wait for payment.
- **Visit types**: what the front desk picks from (General consultation, Specialist clinic, Antenatal, Immunization, Dressing, Procedure, Lab test only, Scan only...). For each: **New patients pay registration**, **Consultation fee**, **Pick a specialist clinic**, and anything else billed with it (e.g. the antenatal booking fee).
- **Prices to set** (top of the page): what has no price, with how often it has been asked for. Type the price and **Save**. **Add a service** adds one that is missing.
- **All services and their prices**: every service the hospital charges for (circumcision, dressings, procedures, consultations, vaccines). Search, type the new price, **Save**. Lab, scan, drug and vaccine prices live on their own pages (vaccines: Immunization > Vaccine prices).
- **Payment Gateway**: online payments. **Initiate Payment**, then **Verify** to confirm one arrived.

## HR
id: hr
menu: HR
route: /hr, /hospital/hr
roles: admin, hr, management
keywords: hr, human resources, staff records, staff directory, add staff, shift, shifts, roster, shift roster, leave approval, timesheet, timesheets, payroll, salary, payslip, staff details, missing details, next of kin

Tabs: **Overview**, **Staff directory**, **Shift roster**, **Leave**, **Timesheets**, **Payroll**.
- New employee: **Add staff record**.
- Staff fill in their own phone, personal email, address, date of birth and next of kin in **My Workspace > My details**; it updates their record here.
- **Shift roster** is a calendar of everyone's shifts for the month. **Add to the roster**: choose the people, the shift, the first day and, to repeat it, **Repeat until**. **By person** shows one row for each person. HR, management, operations and admin can change it.
- Everyone can see it in **My Workspace > Staff roster**, with their own days highlighted and their next shift at the top. Doctors' own clinic hours show on it too.
- Staff request their own leave from **My Workspace > Leave**. HR approves it here on **Leave**; it shows on the roster.
- The shift roster is also what Monitoring uses to measure punctuality against clock-ins.
- Payroll posts to Roy Books.
- Training records (who is up to date on required training) are on **Quality & Compliance > Training records**; HR can record and manage them.

## Procurement & Stores
id: procurement
menu: Pharmacy > Pharmacy procurement / Supplier records
route: /procurement, /operations/suppliers
roles: auditor, store, admin, ops, pharmacist, finance, quality_assurance, management
keywords: procurement, purchase, purchase order, stock order, order stock, reorder, reorder plan, what to order, supplier, suppliers, add supplier, supplier metrics, stores, delivery, deliveries, receive stock, by store, store story, where did the stock go, data checks, records that look wrong

Tabs on Pharmacy procurement: **Reorder plan**, **Stock orders**, **By store**, **Suppliers**.
- **Reorder plan** works out what to order from actual use: **Order now**, **Order soon**, **Enough**, **May expire before use**.
- Press **Request** on a drug and it appears on **Stock orders** (also on Pharmacy > Inventory). An order goes Requested, Approved, With supplier, Received. **Record arrival** opens the receiving form; the order closes by itself when the stock is received.
- **By store**: pick a store for its shelf value, spend, open orders and latest deliveries. Click a delivery for what came in, the supplier, the invoice (with its photo) and the bill in the books, then where the stock went - which patients, under which payer, at what cost and what was charged.
- **Data checks**: records that look wrong (e.g. a delivery dated in the future, a drug that expired before it arrived, an invoice waiting over a week, stock received with no cost). Each shows on the delivery it is about; fix the record and it clears.
- **Add a supplier** (pharmacy, stores, laboratory, finance): on the **Suppliers** tab press **Add supplier**, or press **Add a new supplier** while receiving stock. Only the name is needed; Finance adds the bank details.
- **Supplier records** (admin and ops): **Add Supplier**, then **Create**. Performance: **View Metrics**.

## Patient Relations (HMO and corporate payers)
id: patient-relations
menu: Management > Patient Relations
route: /relations
roles: admin, finance, management
keywords: patient relations, crm, payer, payers, hmo relationship, corporate client, follow up hmo, hmo contacts, call log, who is slipping

- Every HMO and corporate payer: services billed, what they owe and how late, and contacts.
- Record a call or meeting: **Log**. Finish a follow-up: **Done**. Follow-ups you set appear on **My Workspace > My Day**.

## Administration: users and registrations
id: admin-users
menu: Users & Access > User Access / Staff Registrations / Audit Log
route: /admin/users, /admin/registrations
roles: admin
keywords: user access, sign in with username, username login, login with username, username only, new user, create account, add user, staff account, role, change role, permissions, access, pages, page access, which pages, role template, untick page, hide page, give a page, reset password, forgot password, password, staff registration, approve registration, approve staff, reject registration, sign up, register account, duplicate staff, hr record, link login, already in hr, approve, registered, registration, approve doctor, new staff, onboarding staff, send sign-in details, send login details, email password, login details, scancare books access, roy books access, who can see the books

- New staff account: **User Access**, then **New user**. Tick their role (e.g. Doctor): every page that role opens is ticked for you under **Pages they can open**. Untick a page to keep it out of their menu, or tick another page to give it to them as well (that adds the role that opens it, and only that page is ticked). **Reset to the role template** puts the role's pages back. Someone who does two jobs gets both roles. A reason is required.
- **Send sign-in details** emails the person their sign-in address and their password - to their personal email from HR, or the work email. The app's address is not in the email: staff open the app from the shortcut IT set up. IT types the password; it is saved only if the email was accepted, so a failed send never locks anyone out. Sending signs them out everywhere else. Use it again to reset a forgotten password.
- Ticking every role (a chief) opens every page and every menu entry. Roles only add access.
- Change someone's details or access: **Edit** - name, sign-in email, personal email, unit, job title and phone, then the same roles and page checklist, with what each change adds or removes. Unticked pages are listed on the user's row ("2 pages unticked from the role"). **Email sign-in details** in the same panel emails them their login. Password: **Password**. Deactivate: **Deactivate** (can be undone; their past work stays on record). **Delete** removes the login for good after typing its sign-in email; their HR record stays as deactivated unless "Also remove them from HR" is on.
- **Staff Registrations** lists pending self-registrations to approve or reject, and below them everyone who has a login, with a search.
- HR > Staff directory counts the same logins as User Access (the "Logins" line: total, active, deactivated), plus HR records without a login (mostly imported). **Possible duplicates** lists HR records without a login that have the same name as someone with a login; **Join** makes the imported record that person's HR record.
- Self-registered staff: **Staff Registrations**, then **Approve** or **Reject**. When approving, the system looks for the person in HR first; HR never holds the same person twice.
- The QA officer needs the **quality_assurance** role for the Quality pages; the stores team needs **store**.
- Forgotten password (non-admins): ask an administrator.
- **Automatic sign-out**: after 20 minutes without use Roy asks **Are you still there?**, then signs the person out. Change the time, or choose **Never**, at **Sign people out when nobody has used Roy for** on User Access. The signing tablet stays signed in.
- **Sign in with the username alone**: User Access > **Edit** > **Signing in**. Switched on, that person may type just the part of their email before the @ on the sign-in page (the password stays the same); everyone else signs in with their email. Two people with the same username cannot both have it.
- **Finance books**: User Access > **Edit** > **Finance books** has a switch for **Roy Books** and one for **Scancare Books**. A person sees and can switch to only the books that are on. Until you change it, admin and management have both and everyone else has Roy Books only.
- **Scancare's accountant** (30 Dec 2026): give the role **Scancare Accounts** on User Access (on its own, or with Scancare's other roles). They get **Scancare Books** in the **Scancare** folder (ledger, receivables, payables, banking, statements, close, all in Scancare's books), Scancare's **Billing & cashier** and the referring doctors' rebates. Royan's and Urology's books cannot be opened, whatever is ticked under Finance books; only Scancare's bills open; and they record only in Scancare Books. Someone who also holds Finance keeps the hospital's pages as well.

## Administration: system tools
id: admin-tools
menu: System > Workflow / Reliability Console / Agent Stack / Settings; Management > Clinical Data Explorer; Users & Access > Audit Log
route: /workflow, /admin/reliability, /admin/clinical-explorer, /admin/audit-log, /settings, /agents, /agents/:name
roles: admin, management, ops
keywords: workflow, automation, reliability, reliability console, errors, system health, something broken, bug, clinical data explorer, query data, audit log, who did what, activity log, settings, profile, notifications, agents, agent stack

- **Reliability Console** (admin): system health and errors. Start here if something behaves oddly. It checks its own findings again every 30 minutes and after each update (or with Check fixes now): a finding is shown as Not fixed, Fix in (watching) or Fixed, fixed ones leave the list, and one that happens again comes back. Admin or management can also mark a finding fixed, dismiss it, or reopen it.
- **Audit Log** (admin): who did what and when.
- **Clinical Data Explorer** (admin, management, ops): read-only search across clinical data, including migrated records. **Run Full Audit** checks data health.
- **Workflow** (admin): the **Workflows** tab lists every workflow of this hospital by name: 67 built-in workflows grouped by area (patient visits such as registration, appointments and emergencies; clinics such as antenatal, delivery, immunization and surgery; inpatients; lab and imaging; pharmacy such as sales returns; billing and HMO such as refunds, end of day and month-end claims; stores and purchasing; quality and safety such as complaints, inspections and corrective actions; staff such as leave and payroll), with a search box, and the hospital's own (New workflow: name it, start blank or from a copy of any workflow). Click one to see its steps as blocks: drag to reorder, add, rename, say who does it, remove, or create the hospital's own step; Add a step offers the workflow's own steps, the steps the hospital made, and every other workflow's steps (Steps from other workflows, searchable); a workflow of the hospital's own can be renamed or deleted, a built-in one put back to Roy's default. In the outpatient visit, where the Payment steps stand decides when a private patient pays (before the doctor, before each service, or once at the end) and the Pharmacy check step sends a private patient's drugs to the pharmacy before the cashier; in the walk-in lab or scan, a Payment before the test means it is paid before it is done. Admission, discharge and the hospital's own workflows are guidance for staff and Roy: nobody is held at their steps. Each workflow is made of **parts**, the small workflows inside it (the outpatient visit: Arrival, Seeing the doctor, Tests and treatment, Going home): drag a part to move it with all its steps; each part shows what it **needs** before it and what it **gives** the parts after it, and a move that puts a step before what it needs is refused with the reason (for example, Services needs tests ordered, which Consultation gives). Add a part (New part), or use a whole workflow as a part (Inpatient stay is Admission then Discharge): a change to the small workflow reaches the big one, and is refused if it would break it; a workflow that is a part of another cannot be deleted until it is taken out. A part can be made a workflow of its own (to use in others), and a linked part's steps can be copied in to change them in one workflow only. Open a step to add what it needs or gives in the hospital's own words, such as Consent signed. The Pending tab holds approvals waiting for a decision, and Audit Trail lists what was approved.
- **Agent Stack** (admin, management): the background agents and what each monitors.
- **Settings** (admin): profile, preferences and notifications; **Hospital identity**, where an admin sets (and adds, with Add company: a subsidiary, clinic or department with its own bills, whose money goes into the main company's books or books of its own in Roy Books, with its own bill and receipt prefixes if wanted, and the services it bills chosen on the company) the assistant's name, the app's colour and, for each company that bills here, the name, letterhead name, address, phones, email, website, logo and heading colour its invoices, receipts, claims forms and result reports print, and four switches for how it works (a visit's lines go on each company's own bill by this list: a service marked for a company, such as urology's, on its bill; scans on the imaging company's; the rest on the main company's): whether it takes the patient card, whether HMO cover and HMO prices apply to its bills, whether the cashier can change its bills, and whether HMO patients sign its receipts (Scancare keeps its own prices and takes no card; Urology takes no card); **Processes**, which links to the Workflow page where the hospital's workflows are now kept; **Modules**, where an admin switches off the pages this hospital does not use, so they leave everyone's menu (nothing is deleted; switching back on brings them back), and renames pages and menu folders for this hospital (click a name; a blank name goes back to Roy's), which the menu and Roy then use; each card on Settings is folded until its title is clicked; **Backups**; and **Hospital rules**, where an admin chooses which prices an HMO member pays when paying for a visit themselves (our own list, or their HMO's), whether a signed nurses' note is locked (anything more goes in an addendum) or can still be edited, and when a new night in a bed is charged (at every 12 noon, or every 24 hours from admission). A change applies at once and is kept in the audit log.
- **Settings** also has, for admins: **First-time setup** (only on a new client's server: a checklist of the steps that set the app up - identity, modules, rules, data packs, workflows, wards, prices, clinic templates, Roy Books, staff, backups - each with an Open button; Finish setup removes it); **Data packs** (reference lists that come with the app - the clinical starter set: diagnoses with ICD-10 codes, everyday lab tests, emergency types, the immunization schedule; the quality starter set: checklists, audit templates, training topics. **Check** shows what installing would add or update; **Install** adds what is missing and updates only what the hospital has not changed; nothing is deleted and no prices come with a pack); and, under the Settings title, the version this server runs (a release such as v2026.12.1; IT installs a release with update.sh --version=...).

## Quality & Compliance: how it fits together
id: quality-overview
menu: Quality & Compliance
route: /quality/dashboard
roles: quality_assurance, admin, management, ops
keywords: quality overview, how does quality work, compliance team, what does quality do, quality officer, difference between audit and inspection, finding, corrective action, start with quality, quality daily work

The idea: find a problem, give it to someone, check that it is fixed, and stop it from coming back.
- **Where problems come from**: incidents and infections reported by nurses and doctors, faults reported by staff, complaints, patients' feedback, and the team's own inspections and audits. They reach the QA Dashboard by themselves.
- **Every day**: Inspections (choose a checklist and a place, answer every item, press **Submit inspection**; it is not counted before), then Findings (say who fixes it, check it, close it).
- **Every week**: Monitoring, department by department (green, amber, red).
- **Every month**: planned audits, training that has expired, policies due for review, and the Monthly QA report from **QA reports**.
- **Inspection or audit?** An inspection is a quick regular look at a place. An audit is planned and asks for evidence against a standard.
- **Finding or corrective action?** A finding is one thing to fix. A corrective action changes why it keeps happening, with an owner and a deadline.
- **Show me how**, then **Quality & Compliance: start here**, goes through all of it on screen.

## QA Dashboard and the complaints register
id: qa-dashboard
menu: Quality & Compliance > QA Dashboard
route: /quality/dashboard
roles: admin, ops, management, quality_assurance
keywords: qa dashboard, quality dashboard, quality assurance, qa, pending issues, resolved issues, inspections due, open complaints, complaint, complaints, complaints register, log a complaint, patient complaint, poor feedback, qa reports, quality report, daily report, weekly report, monthly report

The hospital's quality position on one page. Every number is counted from the record where the work is done - nothing is typed in twice.
- **Pending issues**, **Resolved issues**, **Inspections due**, **Open complaints**. Click a number for the list; each row (incident, repair, servicing, facility audit, complaint, poor feedback rated 2 or below, inspection finding) opens on its own page.
- A repair that needs money: **To finance** raises a request to finance linked to the job.
- **Log a complaint**: anyone can log one (the front desk too). Patient, channel (in person, phone, email, letter, feedback form), department, what happened. The register and its detail are confidential to QA, management and admin; the person who logged it sees only the reference.
- A complaint goes **Open**, **Investigating**, **Resolved** (with the response to the patient), **Closed**. Past its due date QA is alerted once. Raise a corrective action from it if something must change.
- **QA reports** menu: daily, weekly and monthly quality reports and reports on complaints, incidents, inspections, audits, training and corrective actions; each opens in Write a report.
- Guided walkthrough: **Show me how** > The QA Dashboard and complaints.

## Inspections (daily rounds, checklists, findings)
id: qa-inspections
menu: Quality & Compliance > Inspections
route: /quality/inspections
roles: admin, ops, management, quality_assurance, nurse
keywords: inspection, inspections, daily inspection, ward round inspection, checklist, round, rounds, inspection due, start an inspection, finding, findings, failed item, before photo, after photo, fix, fixed, check the fix, inspection score

Tabs: **Today**, **Findings**, **History**, **Rounds and checklists**.
- **Today**: rounds due now (which checklist, where, how often) and inspections in progress (**Continue**). A round with no inspection in its period is due; after it, overdue.
- **Start an inspection**: pick the area and checklist. Answer every item **Pass**, **Fail** or **N/A**, with a comment and a "before" photo of anything wrong (photos are shrunk on the phone). Critical items are safety items.
- Submitting scores it (passed out of passed + failed) and turns every failed item into a **finding** with a due date. Open findings count as pending issues on the QA Dashboard.
- **Findings**: the person responsible records what was done with an "after" photo; QA checks the fix and closes it. Overdue findings alert QA. A finding can raise a request to finance or a corrective action.
- **Rounds and checklists** (QA and admin): keep the checklists (sections, items, critical items) and rounds (checklist, area, daily / weekly / monthly). **Add round**.
- Guided walkthrough: **Show me how** > Daily inspections.

## Monitoring (department scorecards, compliance)
id: qa-monitoring
menu: Quality & Compliance > Monitoring
route: /quality/monitoring
roles: admin, ops, management, quality_assurance
keywords: monitoring, scorecard, scorecards, department scorecard, rag, red amber green, which department, incidents trend, maintenance response, complaints trend, staff compliance, punctuality, late, lateness, missed shift, dress code, id card, conduct, hand hygiene, observation, record an observation, infection prevention, report a fault

Tabs: **Department scorecards**, **Incidents**, **Maintenance**, **Complaints**, **Staff compliance**, **Infection prevention**. Pick the period at the top.
- Reads everything recorded elsewhere: how many, where, how fast it was dealt with, and which department needs attention.
- **Department scorecards**: each measure green, amber or red against set thresholds; the department's rating is its worst measure, so every red traces to its cause.
- **Staff compliance**: punctuality is measured - each rota shift against that person's first clock-in (more than the allowed minutes late = late; no clock-in = missed). Dress code, ID cards, conduct and hand hygiene are observed: **Record an observation** (QA, a lead nurse, HR) with **Yes / No**.
- **Report a fault** logs broken equipment for maintenance.

## Corrective actions (CAPA)
id: qa-capa
menu: Quality & Compliance > Corrective actions
route: /quality/capa
roles: everyone
keywords: corrective action, corrective actions, capa, preventive action, action plan, raise an action, owner, deadline, overdue action, escalate, escalated, mark done, effective, not effective, my actions

- Owners see their own actions; QA, management and admin see all. The numbers count not done, overdue, escalated, done and waiting to be checked, and effective.
- **Raise an action** (QA, management, admin): what must change, why, owner, deadline, priority. Raised from an incident, complaint, inspection finding or audit non-conformity it stays linked to it.
- Automatic follow-up: the owner is reminded before the deadline, owner and QA are told when it is overdue, and it is escalated to management if it stays overdue (high priority: the first day).
- The owner: **Note** for progress, **Mark done** with what was done. Needs a purchase? **Request to finance** from the action.
- QA checks it: **Effective** closes it; **Not effective** sends it back with the reason. **Owner / deadline** reassigns; **Escalate** sends it up by hand; **Cancel action** needs a reason. Every step is kept.

## Quality audits
id: qa-audits
menu: Quality & Compliance > Quality audits
route: /quality/audits
roles: admin, ops, management, quality_assurance
keywords: quality audit, internal audit, audit plan, plan an audit, audit template, criteria, criterion, conforms, observation, non-conformity, nonconformity, minor, major, audit score, reopen audit

Tabs: **Audits** and **Templates**.
- **Plan an audit**: pick a template (its criteria are copied onto the audit and can be changed for this one), department, date and auditor.
- Conduct it: grade each criterion **Conforms**, **Observation** (conforms, room to improve), **Minor** or **Major non-conformity**, or not applicable, with the evidence. A non-conformity needs evidence.
- Complete it: every criterion graded. The score is the share of applicable criteria that conform. Each non-conformity can raise a corrective action. **Reopen to correct it** reopens a completed audit with a note.
- A completed audit can be written up in Write a report. Audits planned the old way on Audits & Maintenance open here read-only.

## Training records
id: qa-training
menu: Quality & Compliance > Training records
route: /quality/training
roles: everyone
keywords: training, training records, staff training, required training, mandatory training, who is up to date, expired training, training session, attendance, certificate, training done elsewhere, training topic, my training, cpd

Tabs: **Who is up to date**, **Sessions**, **Topics**, **My training**.
- **Who is up to date**: each staff member per required topic - up to date, due soon, expired or never - from their latest attended record and how often the topic is renewed.
- **Session** records a training: topic, date, trainer, attendance. People not yet on the staff register can be added by name (they count in attendance, not in the matrix).
- **Training done elsewhere** records an outside course with its certificate.
- **Topics** (QA, HR, admin, management): what training exists, how often it is renewed and which roles must have it.
- Everyone sees their own record on **My training**.

## Policies & SOPs
id: qa-policies
menu: Quality & Compliance > Policies & SOPs
route: /quality/policies
roles: everyone
keywords: policy, policies, sop, sops, standard operating procedure, procedure document, hospital policy, guideline, protocol, read policy, i have read, acknowledge, add a document, publish policy, review date

- Every member of staff can read the published policies and SOPs: **Open** or **Download**. **For you to read** counts the ones waiting for you.
- Where a policy asks for it, press **I have read and understood this** after reading. A new version asks again; QA sees who has and has not.
- QA, management and admin keep them: **Add a document** (a draft), upload versions, publish, retire. Publishing sets the next review date; QA is told when a review falls due.

## Imprest (petty cash)
id: imprest
menu: My Workspace > Imprest (petty cash); Finance > Imprest (petty cash) (Roy Books > Imprest)
route: /imprest
roles: the custodian and approver named in its setup; admin, finance, management; auditors read
keywords: imprest, impress, petty cash, set up the imprest, imprest setup, custodian, imprest approver, float, cash float, small expenses, recharge card, transport money, retire, retirement, retirement chart, imprest retirement chart, reimburse, reimbursement, top up, top-up, re-up, md approve imprest, imprest low, cash spend, spend from cash

The hospital's petty-cash float (Royan: ₦200,000), kept by the admin officer (the **custodian**) and topped up on the MD's (the **approver**'s) approval. It replaces the monthly IMPREST RETIREMENT CHART sheet.
- **Record a spend** (Cash book tab): what it was for, the **type** (Telephone, Transport, Fuel, Outside lab tests...; Roy suggests it from the words), the amount, the date, optionally the receipt number and the patient. It posts at once in Roy Books: the type's expense account goes up and petty cash comes down (a spend voucher, in Banking). A ₦500 recharge card is in Telephone Expense the moment it is saved.
- A spend cannot be more than the cash left, dated in the future, or before the first day run in Roy. A wrong one is **voided** with a reason and the books reverse it (not once it is on a retirement).
- **Retire and top up**: when the cash is low Roy warns the custodian. **Retire and send for approval** adds up every spend since the last top-up on one retirement sheet, with a summary by type, and tells the approver. The approver opens it, chooses where the top-up comes from (a bank or the main cash) and presses **Approve and top up**: the float goes back to its full amount and the books record the transfer. **Send back** (with a note) returns the spends to the custodian to correct. **Print the retirement sheet** for signatures.
- **Monthly chart**: the month as the old Excel had it (date, details, daily imprest, top-up, net balance, retirement), spend by type, and **Export to Excel**.
- **Patient refunds**: a refund the cashier started (Billing > Refunds) and paid in cash from the imprest is paid here: the patient's bill and credit come down, the books take it out of petty cash, and the cash book shows it.
- **History (old sheets)**: the old monthly sheets, loaded in Setup, to view month by month and in the spend-by-type table. They are not posted.
- **Set it up step by step** (Setup tab; it opens by itself the first time finance comes before it is set up): one question at a time, each with why it matters and what Royan chooses: the account the cash sits in, the float and the warning level, the **custodian** and the **approver** (picked by name, job or department from everyone who can sign in to Roy), where top-ups usually come from, and the first day with the cash in the box. It ends with a check of everything and the old sheets upload. The people named are told, and from then the imprest is in **their** menu (My Workspace > Imprest) and on their My Workspace page with the cash left, whatever their role; the approver's says when a retirement is waiting.
- **Setup** (finance, admin, management): the petty-cash account (Royan: 1001 Petty cash), the float, the warning level, the largest single spend, the custodian and approver, where top-ups usually come from, the first day run in Roy and the cash in the box that day (posted from an account, or recorded only when the opening balances already hold it), the spend types and their accounts and words, and the old workbook. Settings > Finance > **Run the imprest** turns it on or off.

## Requests to finance (purchases, repairs, quotations)
id: finance-requests
menu: My Workspace > Requests to finance (finance: Finance > Requests from departments)
route: /requests
roles: everyone
keywords: request to finance, requests to finance, finance request, purchase request, ask finance, need money, buy, buy equipment, repair cost, quotation, quotations, quote, approve purchase, approval, requisition, order, ordered, delivered, requests from departments

Anyone can ask finance to pay for something - a repair, equipment, supplies, a service.
- **New request**: title, category, department, urgency (**routine**, **urgent**, **emergency**), when it is needed, items with quantities and prices (**Add a line**), and why. Attach quotations - photos or PDFs, up to 10 MB each.
- From a repair (QA Dashboard **To finance**, Audits & Maintenance), a corrective action, an inspection finding or an audit, the request is linked and the job shows its progress.
- Finance, management and admin decide: **Approve** (amount and the chosen quotation), **Decline** with a reason, or **Ask a question**. Finance is reminded if a request waits too long - 4 hours for an emergency, a day if urgent, 5 days if routine.
- The requester: **Answer finance** to a question; **Change** while it is waiting; **Withdraw** to cancel.
- Then finance marks **Ordered / paid** (supplier and order reference) and the department marks **Delivered** with a note, attaching the invoice, receipt or delivery photo.
- The numbers at the top: waiting for finance, questions asked, approved to order, on order, approved this month.
- This is for things that are not stock. Stock is reordered from the store (Prompt reorder) or the pharmacy.

## Department Stores
id: department-stores
menu: Department Stores > Overview / Laboratory / Immunization / Urology / Ward / Theatre / Physiotherapy / Central stores
route: /hospital/stores, /hospital/stores/:dept
roles: finance, admin, management, pharmacist, nurse, lab, store, auditor, ops
keywords: what services use, service uses, items a service uses, taken off automatically, automatic stock, smart usage, at the pharmacy, pharmacy items for department, ours, not ours, scancare store, urology stock, department store, department stores, store, stores, lab store, ward store, theatre store, immunisation store, central store, consumables, reagents, quick add, add item, receive delivery, supplier invoice, used, issued, count, stock count, counted, expired, expired or finished, write off, prompt reorder, in the books, bin card, who was it used for, used for which patient, usage report, newest batch, immunization

- A store opens as a **List** of every item it keeps, with **Receive / Adjust**, **Edit** and **Reorder** on each row; **Cards** shows the same as cards.
- **Overview** lists every store with what is in date on its shelves, what expires within 90 days and whether it is in the books. Click a store to open it.
- **Quick add**: items the store used before but has none of on the shelf. Click one - name, code and last cost are filled in - and set the quantity and expiry.
- **Add item** for something new: item, batch, dates, quantity, unit cost.
- Click an item for its panel (Detail, Stock, Pricing, Used for, Trend, Bin card, **Adjust / Receive**). **What happened**: **Received** (a delivery), **Used / issued**, **Counted** (sets the shelf to your count), **Expired** or **Damaged**. Then **Save movement**.
- **Record a movement** lists the newest batch first; expired (history) and used up batches are at the end. For **Used / issued**, tick the patients it was **Used for** (in the lab, patients whose tests use the item come first): the quantity and the reason are filled in for you.
- **Batch number or expiry corrected** (under Record a movement, What happened): type the new batch number, expiry or date made; empty boxes keep what is there. Nothing is added to or taken off the shelf, and Roy Books' copy of the batch changes with it.
- **Who it was used for** (top of a store): every use by item, test, patient and day for any dates, with its cost and what the patient was charged, and a download. Click a patient to open their record. An item's panel shows its own under **Used for**.
- Receiving a delivery: fill in **Supplier's invoice** (supplier, invoice number, date, amount, photo up to 10 MB). It goes to Finance with the delivery.
- **In stock** lists only what is on the shelf and in date; only that counts in the store's value and in finance. **Expired or finished** keeps the rest as history: press **Receive** there when a new delivery comes and the item is back in stock, or open an expired batch to write it off (**Adjust**, **Expired**) or correct a wrong date.
- **Prompt reorder** on a low item raises a reorder that Procurement sees on **By store**.
- **In the books**: finance puts a counted store in the books (Roy Books > Stock); from then every movement posts automatically.
- **What services use** (every store but the laboratory, whose tests have Tests and items): choose a service and the items it uses from the store, and how many. Each time the service is charged to a patient, the items come off the shelf by themselves (the batch that expires first) and show under **Who it was used for**; if the charge is taken off the bill or the bill is voided, they go back. Charges made before an item was added are left as they are. **Remove** stops it.
- **At the pharmacy**: the pharmacy items the department uses, with how many the pharmacy has, the price and how many were given in 30 days. Roy suggests them (given to patients on a ward, named like theatre, urology or vaccine things, on the department's old Hope store list); press **Ours** to keep one, **Not ours** to remove it, or type 3 letters to add one. The pharmacy still keeps and gives them out.
- **Which books**: Roy Books > Stock shows a company's own stores: Royan Hospital the pharmacy and every store, Urology urology's store, Scancare the **Scancare** store. Urology's and Scancare's stock movements post in their own books.
- Guided walkthrough: **Show me how** > Receive, use and count stock.

## Urology department (desk, bills and books)
id: urology-desk
menu: Urology > Dashboard, Follow-up & stents, Prices & stock, Billing & cashier, Urology Books (only for accounts given the Urology department)
route: /urology, /urology/stock, /hospital/urology-billing, /finance/books?company=CLF
roles: everyone
keywords: urology, urology department, urology desk, urology dashboard, urologist, urology patient, urology tag, urology bill, urology receipt, URB, URR, urology billing, urology cashier, urology books, urology prices, arrive at urology, register at urology, urology queue, begin consultation urology, patient still red, ready for doctor red, call in urology, paid ready for you

- Urology runs like Scancare: every patient keeps the same Royan hospital number; a patient registered at urology carries the **Urology** tag. Urology has its own bills (**URB-**) and receipts (**URR-**) and its own books (**Urology Books**, company CLF), apart from the hospital's and Scancare's.
- Switched on per person on **User Access** (**Urology department**), not a role. Even an administrator sees it only once it is on for their account.
- **Dashboard** (/urology): one set of figures at a time; press **Today** (arrived, not seen yet, with the doctor, results to read, seen), **Money today** (billed, taken, still owed) or **Stents & follow-up** (overdue stents, stents due this week, awaiting and overdue investigations, ready for doctor review, patients to contact, unable to reach, completed this week). Each box opens its list, and **Open the follow-up list** is under the follow-up figures. On the same row, on the right, buttons open Billing & cashier, Prices & stock and Urology Books. **Today's patients** lists every urology patient in the doctor's order (an emergency, ready for the doctor, results to read, with the doctor, the rest), red until the doctor begins and green after. The button on each row is the next step, as on the doctor's own queue: **Paying at the cashier first** (a private patient pays the consultation before the doctor; the doctor is told on the bell when it is paid), **Call in** (their number on the waiting-room screen), **Begin** (starts the consultation; the row turns green), **Continue** (back to the note), **Review results**, or **Open**. Writing the doctor's note also begins the visit, so a patient who was seen never stays red. Press a patient to open the doctor's panel (**Open Full Chart** in it for the whole record); **Follow-up** starts a follow-up or a stent.
- **Why is a urology patient still red after the doctor saw them?** The doctor wrote in the panel without pressing **Begin**. Since 29 Dec 2026 the note begins the visit by itself; press **Begin** on the row or **Begin consultation** in the doctor's panel (or write the note) and it turns green. **End consultation** in the panel then sends the patient on to the pharmacy or the cashier.
- **Register a patient** (new patients, with the urology tag) and **Arrive a patient**: the patient, who pays, the doctor (urology doctors first), the **urology consultation** (Automatic, First visit, Follow-up, Review, or No consultation), and what they came for (search urology's services and add each one). The bill is shown line by line before **Arrive**. The main front desk does both too: tick **A urology patient** when registering, and choose the Urology clinic when arriving.
- What urology bills: the urology consultations and urology's procedures and services go on urology's bill; the registration fee and everything else (lab, scans, drugs) stay on the hospital's. The patient card is for hospital services, so urology bills are paid directly.
- **Urology's prices** (Urology > **Prices & stock** > **Prices**, /urology/stock): urology's services at the prices already on the list. Whoever has the Urology department types a new price and presses Save; new bills use it. An admin (or **Can change all prices**) chooses **Which services are urology's**.
- **Billing & cashier** (/hospital/urology-billing): the hospital's cashier page for urology's own bills: Bills, HMO Claims, Patient Account, Awaiting Generation (urology visits) and End of day. On the hospital's Billing & Cashier, **Urology bills** is a choice in the company list.
- **Urology's stock** (Urology > **Prices & stock** > **Stock**) is urology's own store, the same as Department Stores > Urology. Under **What services use**, say what each urology service uses: it comes off the shelf by itself when the service is charged. Urology's stock is in Urology's books.

## Clinical Follow-up (granted module)
id: clinical-followup
menu: Urology > Follow-up & stents (only for accounts given the Urology department)
route: /clinical-followup
roles: everyone
keywords: clinical follow-up, follow up, follow-up episode, call back, call-back, ready for call back, outstanding investigations, stent, stents, stent registry, stent removal, ureteral stent

- Now part of the **Urology department** (Urology > Follow-up & stents), switched on per person on **User Access** - not a role. Even an administrator sees it only once it is turned on for their account.
- **Follow-ups**: an episode is one planned follow-up that depends on several investigations. It stays **Waiting** until every required test is final, then moves to **Ready** for call-back by itself. **New follow-up** starts one. **Contact early…** needs a reason and is recorded; **Log contact**, **Complete**, **Notify patient**.
- **Add tests and scans** (on a follow-up, **Add**): **Ordered at Royan** lists the patient's lab tests and scans ordered on their visits (last week's are ticked); each completes by itself when the laboratory verifies the result or Scancare reports the scan. Not ordered yet: order it on the visit (Order lab or Order scan) and it shows there. **Done elsewhere**: search and pick several; each waits until its result is entered with **Result** when the patient brings it. **Result expected by** sets the date; a test past it shows **Late** in red and counts as an overdue investigation on the urology dashboard.
- **Unable to reach**: the follow-ups whose last call was not answered or a wrong number. They stay outstanding until the patient is reached.
- **The doctor is emailed** when every required result is final, or a final result is amended: the hospital number and the follow-up's title, never the name.
- **Add to follow-up** on the patient's page and on the urology dashboard's list: tests and results to follow up, or a stent to remove or change.
- **Stent registry**: each stent with side, size, insertion and planned removal; **Due today**, due-soon and overdue stents are flagged.
- Settings (admin): stent reminder days, signed off clinically.

## Things the system does not do
id: not-available
menu: none
route: none
roles: everyone
keywords: can i edit, can i delete, delete, undo, unsign, edit signed, open old document, legacy document, old files, allergy history, type icd code, see other pages, not available, doesn't exist, does not exist, is there a way

Say these plainly when asked:
- Signed clinical notes cannot be deleted by anyone. The writer or any doctor can change one (**Modify this note**) and becomes its signer, and what it said before is kept.
- Document files (scans, PDFs) migrated from the old Hope system are listed but cannot be opened. Only the list came across. Migrated notes, lab results and imaging reports do open.
- No allergy history came from the old system. An empty allergy list means "never recorded".
- Shared hospital (system) note templates cannot be edited. Doctors create their own instead (**Template** > **New template**).
- You do not type ICD-10 codes. You search the diagnosis in words and the code fills itself.
- Roy cannot prescribe, order tests, discharge, admit, book appointments or create bills from chat. Those are done on their pages.
- You cannot see pages outside your role. An administrator changes access in **User Access**.
- A verified lab result or finalized radiology report is not deleted. It is amended (**Amend Result** / **Amend Report**) and the original stays on record. The one exception is an entry that is not the patient's at all (training or filler data, wrong patient): admin or management can Remove (test entry), and for a lab test also the laboratory (**Remove test**; a verified one only the Senior Lab Attendant); it is archived with the reason and can be put back.
- The complaints register is confidential: staff who log a complaint see only its reference number. QA, management and admin see the register.
- Only finance, management and admin approve requests to finance. A requester cannot approve their own.
- A recall cannot be deleted. One opened by mistake is voided (releasing the batch) only before anything has been credited or returned.
- A cashier's reviewed End of day count cannot be changed unless finance reopens it for a recount.

## Part payments, receipt signatures, removing test entries, Scancare images, expenses and journals
id: how-it-works
menu: several pages, named in each line
route: none
roles: everyone
keywords: part payment, pay part, sign receipt, receipt signature, signing tablet, my name on documents, remove test entry, remove training entry, image server, view images, fix images, not matched, wrong mrn on images, go live, pay an expense, one-off payment, cost of sales, journal entry, unit cost missing, read aloud

- **Full payment, Tick the items, or part payment:** Receive asks which. For a private patient **Tick the items** is chosen, with every item ticked: untick what the patient is not paying for today. The bill is made again for the ticked items only, paid in full, and they can be given. Nothing is deleted: what was unticked waits on the visit, on no bill, and is held (lab, scan, pharmacy) until paid. (A line typed on the bill, or a stay's nights, go on a second bill to pay instead.)
- **The patient comes back for the rest (30 Dec 2026):** open the same bill (Bills, or the patient's history). The Detail tab lists **Not paid for yet**: tick what they pay for now and press **Add to this bill**. The amount shown is only what is still to pay. On a bill nothing was paid on, it goes back on the same bill; on a bill already paid it is billed as an add-on, listed under **Added to this bill later** with its own receipt, so earlier receipts stay as they are. Roy opens Payments to take it; once paid it goes to the lab or the pharmacy. Walkthrough: The patient pays for some items now, the rest later. It is offered while nothing is paid, discounted or covered by an HMO on that bill. In the bills list, **More to pay** means some items are paid in full and the others are not paid yet; **Part paid** means money is short on a bill. The receipt says PART PAYMENT or PAID IN FULL.
- **Part payment:** choose Part payment and type what the patient pays. Tick "Let the patient go ahead now" to release the services; the balance stays on the bill. When the patient comes back, an amber banner at the front desk and the cashier shows what is still owed from earlier visits; collect it on that bill.
- **Patient signs the receipt:** after Receive payment, choose Send to signing tablet (a tablet at the cashier open on `#/signing-tablet?station=cashier`), Sign on this screen, or Skip. The signature prints on the receipt.
- **My name on documents:** My workspace › My signature › "Show my name on receipts and reports". The signature and role always print on receipts and scan reports. Lab reports print with no names, roles or signature lines; switch on **Lab staff names** on the report to put them on.
- **Several lab results on one page** (26 Dec 2026): in the lab, **Print N results together** (under Tests on this visit) opens one report with all the patient's finished results of the visit, each can be unticked. Or, on a lab report, **Print on the same page** lists the patient's other finished tests of the visit; tick them (or **All**) and they print on one A4 sheet, each under its own name, so a one-line result (pregnancy test, HbA1c) does not take a page of its own. A test is never split across two pages.
- **Several results from different days in one print** (30 Dec 2026): wherever a patient's lab results are listed (the lab panel's **History** tab > Earlier lab results, **Past results** from the lab search, the lab **History** tab's patient, or the patient's record > **Orders**), tick **Print together** on each result, or press **Tick the N from <date>** for the latest day's, then **Print N together**. In the report choose **Fit on fewer pages** (short tests share a sheet) or **Each test on its own page**. One patient's results per report.
- **Removing a training or filler entry from a real patient (admin and management only):** open the visit story or the scan and press Remove (test entry), with a reason. For a lab test press **Remove test** (see Laboratory): its unpaid charge comes off the bill too. It disappears from the record, queues and reports; it is kept and can be put back from "Removed from this record" in the visit story. A bill that charged a scan, note or prescription is not changed: revise the bill.
- **ScanCare images:** on the worklist and Reported today, View report opens the report and View images opens the patient's images in a new tab, so both can be seen at once. Radiology › Image server lists every study received, with View images; studies whose Patient ID is not an MRN are marked Not matched and can be moved to the right MRN.
- **Delete a scan or a study from Scans & worklist (29 Dec 2026, admin and management):** the **…** (More) on a row. **Remove scan** takes the scan order and its report off the patient's record, the worklist and the reports (ordered twice, wrong patient, a test entry): an unpaid charge comes off its bill; a paid one stays until the cashier voids the receipt, or admin removes the scan and leaves the bill. It is kept with who and why and can be put back from the patient's record. On Recent studies, **Take off this list** hides the images' row (test images, sent twice, not ours): the images stay on the image server, and **Hidden studies** shows it again.
- **Images of a patient who is not on file (12 Dec 2026):** Scancare › Recent studies (or Radiology › Image server) › **Fix**. It first shows everyone on file who could be them (similar name, same date of birth, nearly the same number), with a search: press **This is them** and the images move to that patient. If they are nobody on file, press **Register this patient**: name, sex and date of birth are filled in from the images; check them, add the phone and who pays, and press Register and link the images. They keep the hospital number on the images when it is a proper, unused one; otherwise they get the next number. The Scancare / radiology team, admin and management can do it.
- **Roy Books live (accrual):** Roy Books › Setup › Settings › **Go live now** with the date real use began (e.g. 1 Dec 2026). It loads the pharmacy's opening stock and posts everything since that date (stock received, supplier invoices as supplier bills, bills, payments, dispensing, payroll); from then on each activity posts as it happens, so the income statement, cash flow, receivables, aged payables and supplier statements are current. Typing a date alone does not load the opening stock. Anything that cannot post is listed in Close & Controls with the reason and Retry. Sage uploaded later is added at its own date.
- **Paying an expense:** Roy Books › Purchases & Payables › Pay supplier (or One-off payment). Choose the supplier (or type who was paid), the bank it was paid from, and on the Expenses tab the expense account (e.g. Printing & stationery) and amount; attach the receipt. With a supplier it becomes a supplier bill paid at once (in the supplier's ledger and statement); either way the expense is in the income statement and the bank goes down immediately. Financial Statements › Operating expenses lists every expense by account with its supplier, reference and receipt.
- **Cost of sales:** a drug sells at its selling price (revenue); when it is dispensed, its purchase cost goes to Cost of drugs and comes off stock, so gross profit is the difference. Lab tests and consultations carry no drug cost. Lab store purchases go to Cost of lab kits & reagents.
- **Journals (Roy Books › Journals & Ledger › Journal entry):** pick what you want to do - move money between bank / cash accounts, split or move income, move an expense, pay an expense from a bank, money in that is not from a patient - and the lines say which account to debit and which to credit. Post journal moves the accounts at once (ledger, bank, statements); with approval switched on (Setup › Controls) it goes to the approver. Supplier and patient money goes through Pay supplier / Record receipt, which post the same debit and credit and also keep their ledgers right.
- **Unit costs that were missing (9 Dec 2026):** 205 pharmacy batches imported from HOPE as one opening total per drug had no unit cost; they now carry the average cost of the HOPE batches behind that total. Two drugs had no cost anywhere (Dicynone 250mg, Olanzapine 5mg): enter theirs in Stock > Unit costs. Urology's store items without a cost (instruments, gowns, disinfectants, and HOPE's TEST PRODUCT rows) had none in HOPE either: enter them on the item's Pricing tab.
- **Read aloud:** every Show me how walkthrough has a speaker button at the top of its card; switched on, each step is read out as it opens (remembered on that computer).

## What is new (22 December 2026)
id: whats-new
menu: What's new (top bar of every page)
route: none
roles: everyone
keywords: what's new, whats new, what is new, new features, new update, updates, latest changes, what changed, what has changed, recent changes

**What's new** in the top bar lists the changes that touch your work, each with **Show me**. A line at the top of the page points to it once after every update. This update:
- **Receiving stock**: the expiry typed with a delivery replaces the batch's old one, in the books too. A drug card shows **Latest delivery exp** beside the nearest expiry when an older batch is still on the shelf. The same quantity of the same item received again within a day asks first (OK only for a second delivery). Adding a drug already on file, even one taken off the list, puts the stock on it and brings it back on the list.
- **Vitals**: height, and the **BMI** worked out from the weight and height. In Queue & Flow the vitals window has **Taken by**: the nurse signed in, or choose another nurse once for that sign-in; that nurse is named on the vitals and as the patient's nurse.
- **Urology**: **Arrive a patient** has urology's services to press (billed on urology's bill) and a doctor search; **New follow-up** has the usual titles to press; User Access has the **Urologist** and **Urology desk** job templates, which switch the Urology department on.
- **Dashboards clear themselves**: an admission request closes once the patient is in a bed or the visit is over; a decided discount leaves the inbox; **On the ward in Hope** drops confirmed patients (an hour to undo). The side panel shows the latest diagnosis. Appointments > **Show me how** explains the doctors' rota.
- **Department stores tied to the work**: **What services use** takes a service's items off the store's shelf when it is charged (urology's stock is on the urology dashboard and Urology > Stock); **At the pharmacy** shows each department the pharmacy items it uses; Roy Books > Stock shows each company its own stores.
- **Month-end claims**: HMO Desk & Coverage > **Month-end claims** puts together each HMO's month (patients, bills, total) to print, download for Excel and mark as sent.
- **Sign in with the username alone**: an admin switches it on for a person at User Access > **Edit** > **Signing in**; that person can then type just the part of their email before the @ when signing in.
- **Urology follow-up**: **Add** on a follow-up takes several tests at once: **Ordered at Royan** (they complete by themselves when the result is ready) or **Done elsewhere** (enter the result when it comes), each with **Result expected by**; late ones show **Late**. New lists: **Unable to reach** and stents **Due today**. The doctor is emailed when every result is in. **Add to follow-up** is on the patient's page and the urology dashboard.
- **The Urology department**: a **Urology** folder in the menu (for people given the Urology department on User Access) with its **Dashboard**, **Follow-up & stents**, **Billing & cashier** and **Urology Books**. Urology has its own bills (URB-) and receipts (URR-), like Scancare; patients keep their Royan number, with the Urology tag when registered there. Register and arrive patients on the dashboard or at the main front desk; urology changes its own prices on **Urology's prices**.
- **Take off the registration fee at any time**: Take off registration fee on the ticket just issued, after Check in on Booked today, or on the bill at Billing & Cashier, for any patient and visit until money is received. The rest of the bill stays; it is not charged on the next visit.
- **Nurses remove a wrongly ordered test**: on the ward's Charges, Remove beside the test takes it off the record and the bill, until the laboratory puts a result on it.
- **Changing prices**: only an admin, or someone given **Can change all prices** on User Access, changes a price: the price lists and a price typed on a bill or a charge. Cashiers bill at the list's price. The **Prices** column on User Access shows each login: All prices, Own list or No. Press it (or Edit): **Changing prices** is the first box. Switch **Can change all prices** off or on, for anyone including admins; laboratory, pharmacy, Scancare, store and vaccine staff also have **Can change their department's own prices**, on to start with. Press **Save changes** with a reason. Finance and management have all prices to start with.
- **Drugs go to the pharmacy before the cashier (private patients)**: the doctor's drugs are not billed straight away. The pharmacists are told; on the patient's drugs, **Not sent to the cashier yet** lists them with the total. Check each (Change what is given, or Not given), then press **Send to the cashier**: a summary of each drug, how many and the price, then one bill, and the cashier is told. Each drug then reads Submitted for payment, then Paid, give it. The cashier's bill says which drugs are still with the pharmacy. HMO, company (monthly) and ward drugs are billed as before.
- **The nurse is named automatically**: on the OPD queue, a nurse who presses **Vitals** (or saves vitals, or confirms triage) becomes the patient's nurse in the **Nurse** column when no nurse is named yet. Another nurse can still be chosen there.
- **Doctors work from My Dashboard**: signing in opens it with the doctor's queue: **OPD · Outpatients** (your clinic's patients first, **All patients** for everyone; red not seen yet, green seen) or **IPD · Inpatients** (**Ward round note** opens the bed). Begin, Call in, Continue and Review results work there.
- **The bed for doctors and nurses**: each sees only their own buttons (doctors blue, nurses pink); vitals charts, doctors' notes, nursing notes, drugs and discharge in folders that open and shut; notes one line each with **View more**.
- **Easier to see**: big **OPD · Outpatients** / **IPD · Inpatients** buttons with **Outpatient dashboard** or **Inpatient dashboard** as the title; rows red until seen and green after; **Notes so far** on the Notes tab has **This visit**, **Earlier outpatient (OPD)** and **Earlier inpatient (IPD)**.
- **The queue keeps one steady layout**: it no longer switches between a table and stacked rows while the minutes tick; badges such as **Results ready** stay whole, and the payer is beside the patient's name.
- **Print a receipt again**: on Billing & Cashier, **Receipt** on a paid row prints its last receipt; inside the bill, **Print receipt** is beside Invoice and at the bottom (choose which when there were several payments); the patient's account has **Print** beside each receipt.
- **Sales return (pharmacy)**: when a patient brings a drug back, the pharmacist opens the prescription and presses **Sales return** (on Detail, or on Dispense beside what was given): how many came back, whether it can be sold again (back on the shelf) or not (opened, damaged, expired), and why. The bill follows: not paid yet (an HMO's too), it is reduced; paid, the cashier is told what to refund or keep as credit. All of it back closes the prescription as returned.
- **User Access, Show me how**: press it on User Access and Roy lights up each button in turn: New user, Prices, Password, Deactivate, Edit, Changing prices, roles and pages, the reason and Save changes.
- **Fee Schedule, All services**: shows every service, including those filed under laboratory or pharmacy (e.g. HISTOLOGY). When Add a service says a service is already on the price list, Roy fills the search with its name so you can change its price there.
- **Pay privately for this visit**: an HMO patient whose HMO does not cover it, or who would rather pay, is switched for this visit only (Front Desk when already on a visit, the ticket just issued, the patient's page, or the bill at Billing & Cashier). No second registration and no registration fee; the HMO stays on file; unpaid bills are raised again at **private prices**, the same as any private patient, not the HMO's (26 Dec 2026), and what is ordered from then on is at private prices too. The visit shows **HMO name, paying privately** on the queues, the lab, scans, pharmacy, the cashier's lists and the bill. **Bill the HMO for this visit** on the bill switches back, at the HMO's prices.
- **Lab Order Queue**: age and sex beside each patient's name; point at a test to see what it costs (on its bill, or the price list's when not billed yet).
- **Who attended**: the patient's page names the front desk officer who checked the patient in and each nurse who attended on that visit, filled in by itself.
- **Leave off the registration fee**: a tick at check-in, Do not charge the registration fee.
- **Recheck vitals**: on the queue, for a patient whose visit is open since an earlier day or who is back for a result.
- **Part cash, part POS or transfer**: when receiving a payment, Paid in more than one way takes each part under its own method, on one receipt.
- **Patients referred** (Scancare): admin and management can Remove a wrong or repeated scan or test.
- **The same drug, added up** (pharmacy): on Dispensing, Drugs on this visit shows a drug prescribed several times as one line with its total; press it for each time.
- **Inspections**: Inspect beside each checklist and round starts the inspection; it counts once Submit inspection is pressed. Edit questions changes what the checklist asks and is not an inspection.
- **Void all and discharge** (admin, finance, management): open the patient's bill on Billing & Cashier and press Void all and discharge. It cancels the whole stay, or an outpatient's visit. Every unpaid bill is voided, nothing on the stay is billed again, the patient is discharged and the bed is free. What was already paid stays, with its receipt; the rest of a part-paid bill is written off; a bill claimed from the HMO stays. The bill shows who did it, when and why, finance, management and admin get a notification, and it is in the audit log. Void bill is different: it corrects one bill, the patient stays in the bed, and the stay is billed again at discharge. Notes and drugs given stay on the record.
- **Vitals in view**: the latest vitals show at the top of the patient panel on the queue and of the Doctor panel, on every tab, with the date if they were not taken today. In a SOAP note, General examination has Put the vitals in this note.
- **Changing a drug's price**: a pharmacist presses the price on the drug's card on Inventory, or opens the drug, Price, Change price. Price also lists each batch on the shelf with its cost and margin at today's price; Own price gives one batch its own price. Below cost, Roy asks why. Price changes shows who changed it, when, from what to what.
- **Quality records lead to each other**: a line on the QA Dashboard opens the incident, audit, repair or feedback itself. A corrective action can be raised from an incident (open it), an infection event (Quality & Safety, Infection Control), a repair (Audits & Maintenance, Maintenance), a staff observation that did not meet the standard (Monitoring, Staff compliance), a complaint, a failed inspection item or an audit criterion. An audit planned with criteria is graded and completed on Audits, not on Audits & Maintenance.
- **Nursing notes**: Save keeps the note unsigned, to edit at any time: press **Edit** on it, change it and Save again, or **Sign** to finish it. **Save and sign** finishes it at once. A signed nursing note cannot be changed by anyone; to add to it press **Add addendum**.
- **Correct vitals**: wherever vitals are shown (the doctor's panel at OPD, its Vitals tab, the nurse's Vitals tab, the bed panel, the flowsheet's **Correct vitals** row, emergency, the patient's **All Vitals**), press **Edit**, change what was wrong (empty a box to clear it), add why if you wish, then **Save the correction**. The reading keeps its time and who took it and says **corrected by** you; what it said before is kept in the audit log. Vitals brought over from Hope are kept as they were.
- **Prescribing**: Frequency has At night (nocte), In the morning, Morning and night, Every 4 hours, Every other day and Once a week; Duration takes any number of days, weeks or months, typed (6 days). On the ward's drug chart a night dose is due at 9 pm and a morning one at 8 am.
- **Receipts and invoices**: they open at once in their new tab; when the server is slow the page says so, with Try again and Sign in. The invoice prints in slightly smaller letters.
- **Pharmacy**: a confirmed price turns To give into Submitted for payment, then Paid, give it; the pharmacy adds its own suppliers with Add a new supplier.
- **The queue clears itself**: patients waiting for a test result are not on the list and come back when it is out; visits from earlier days close, or move to Coming back for results.
- **A visit still open**: registering that patient asks to continue it or to close it and start a new one.
- **Room at 12 noon, nursing at 12 midnight**: that is when a new night and a new day are added.
- **Prices on the ward**: oxygen, meals, specialists and services can be changed for one patient, when adding them or with the pencil after.
- **Bills list**: the room and its price have their own column; Show items and Show bills open the details.
- **Inpatient and outpatient notes**: every note, doctors' and nurses', says Inpatient or Outpatient, the old ones from Hope too. To find the notes of an operation or an admission: open the patient (Patients (PCE)), Notes tab, press **Inpatient**, then choose the stay by its dates. Doctors' notes / Nurses' notes and Print follow that choice. A note is inpatient when it is written while the patient is admitted; the line above the note form says which it will be.
- **An inpatient's room on the cashier's page**: the Bills list, the open bill and **On admission now** show the room and bed, the price a night, the nights so far and what they come to. Nights not on the bill yet are added by **Receive** (or **Generate the bill**).
- **End consultation** (doctors): press it, then **Yes, end it**. Nothing has to be prescribed or ordered first, with a free note, the template or no note. The panel closes and the visit goes on to the pharmacy or the cashier by itself. To add something later open the patient's record, or open the visit and press **Resume consultation**.
- **Finished patients leave the queue by themselves**: nobody presses Done or Discharge for an outpatient. The visit closes within a minute or two once the doctor has ended the consultation (or signed the note after the last result, an hour ago), every test, scan and drug ordered is done or given, and nothing is owed. Anything given and not billed is sent to the cashier by itself. Not closed: somebody who owes, who waits or returns for results, whose results are not read, an admitted patient, an emergency.
- **Find a patient in a clinic's queue**: the search above the Antenatal, Gynaecology and every Specialist Clinics queue takes a name, hospital or card number, phone or ticket. Somebody not in the queue today is found in the hospital's records with **Open record**. Patients the doctor is done with are at the bottom of the queue.
- **The laboratory removes a wrong or repeated test**: everyone with the Laboratory role has **Remove test** in the open test, beside the order number. Its unpaid charge comes off the bill. A verified result is removed by the Senior Lab Attendant.
- **Change anything on a bill** (cashier, finance): **On admission now** > **Generate the bill** makes the bill of the stay by itself and opens it. Press **Edit bill** (on every open bill) to type over the name, quantity or price of any line, take a line off, or **Add a service** from the price list or as typed with its price. For what is taken off choose **Do not charge it** (it does not come back on a later bill; it can be put back from Edit bill) or **Bill it later**. A lower price or something not charged needs a reason, kept in the audit log. **Save bill**, then **Receive**. The walkthrough is **The bill of a patient going home, and changing any bill**.
- **No Stop on a drug issued in full**: it only says **Issued in full**; nothing is left to stop and it does not hold a discharge. If more is needed, prescribe it again. **Stop** stays while some of it is still to come.
- **The deposit is counted once**: when money is on the patient card and the cashier chooses cash, POS or transfer, Roy asks if it is new money; **Use the deposit** takes it from the card. If the deposit was already received a second time on a bill: open the bill > **Payments** > **It was the deposit: take it from the card**. That receipt is voided and the card pays. A void bill shows nothing to pay and has **Open** for the bill that replaced it.
- **The invoice, as the hospital's form** (24 Dec 2026): the patient's name, address, Patient ID, Sex / Age and Primary Care Provider at the top; then the columns Sr. No., Item, CGHS Code No., Rate, Qty. and Amount under "Conservative Charges (the stay's dates)" (or "Outpatient Charges (the date)"). Each room prints once with the dates of its nights, e.g. Ground Floor (04/12/2026-06/12/2026), its nightly rate and the number of nights; every other service (nursing fee, consultation, meals, transfusion, procedures) prints on its own line with its rate, quantity and amount; Laboratory Charges, Radiology Charges and Pharmacy Charges print as one sum each (Qty. "--"), and drugs brought back that came off the bill as Pharmacy Return Charges (a minus). Then the Total, the amount in words, Amount Paid and Balance, Signature of Patient and the hospital's box for the cashier.
- **Refunds** (26 Dec 2026): Billing & Cashier > **Refunds** lists every patient owed money back. **Roy found these**: a drug changed, returned or not given after its bill was paid, and bills paid for more than they charge; talk to the patient, then **Start refund** or **Not needed** (say why, e.g. kept as credit). For a patient who asks, open the paid bill and press **Refund**: type how many of each item come back and why; Roy works out the amount (never more than was paid). A started refund waits for finance, who are told; the cashier never pays a refund out of the till. Finance: Roy Books > Sales > Refunds > **Refunds to pay**: pay the patient, press **Refund paid** with how (cash, transfer, POS reversal, cheque) and the reference. Roy lowers the charge on the bill (credit note) and pays the refund from the account for that method in Roy Books, tells the cashier and clears it from both lists. **Decline** says why. **Done** shows every refund paid, declined or set aside.
- **Bill breakdown**: for a patient who wants to see everything, press **Bill breakdown** on the bill (or **Breakdown** on the bills list or the ward's running bill), or tick **Full breakdown** at the top of the invoice. It lists every test, every drug and every service under its heading, with the day it was used, each heading's subtotal and the drugs returned. For a patient on admission it includes the nights, nursing and drugs used since the last bill; they are billed when the cashier presses Receive.
- **Deposits of an inpatient**: Billing & Cashier > **On admission now** > **Deposit** on the patient's row > **Load money**. The deposit is kept on the patient card. On the invoice, **Amount Paid (deposit and on admission)** is the deposit with every payment made since the admission; **Paid at OPD, before admission** is a separate line, and the balance takes off both. To settle the bill press Receive, then **Use the deposit**; what is left is paid by cash, POS or transfer. A deposit larger than the bill shows as left over on the patient card.
- **Edit a bill**: Billing & Cashier > open the bill > **Edit bill**. Take an item off, change how many, put back an order, or add something from the price list. If money was already received, give the reason: the receipt is voided, the bill is changed, and the right amount is received again. A bill with a waiver or an HMO payment is corrected under **Corrections**.
- **Make a bill**: Billing & Cashier > **Make a bill**, for any patient and any test, medicine, vaccine or service. Other services alone make a bill and put nobody on a queue, for a charge that was missed. An HMO's bill needs a visit; otherwise choose that the patient pays.
- **Old Hope card balances (30 Dec 2026)**: what Hope's card history leaves on a patient's card is shown on the patient card as **Old Hope card: to check**, with what was loaded, paid from the card and refunded in Hope and when it was last used. It is not on the Roy card and not in the books, because Hope's history may be old (the money may have been used or refunded without Hope recording it). **Billing & Cashier > Old Hope cards** lists everyone left to check; a patient's bill shows an amber line with **Check it**. Finance, billing or the cashier asks the patient, then presses **The patient still has it** (types the amount, no more than Hope shows, and how it was checked: it goes on the card as money held for the patient, against opening balance equity in Roy Books, and is not in the end of day) or **Already used** (nothing comes over). Name, time and reason are kept, and the audit log. An admin or finance can **Undo** while none of the money brought over is spent. Amounts marked wrong? are card numbers typed as money in Hope. Walkthrough: Money left on an old Hope card.
- **Patient card where the cashier sees it (30 Dec 2026)**: any patient, private or HMO, can keep money on the card. A green **on the card** mark shows it on the patient's row in the bills list and at the top of the bill on every tab (press it to pay). On the Detail tab, beside Receive, a green box pays from the card: **Pay from the card** when it holds enough (the rest stays on the card), or **Card + the rest** when it holds less: the card pays what it has and the patient pays the rest by cash, POS or transfer in the same step. On Payments: **Card only, the rest later**, and **Top up the card** (opens the patient card to load money). Walkthrough: Money on the patient card.
- **Patient card beside the bill**: Receive shows the money on the patient's card and what is left after the bill, with **Pay from the card**. The invoice shows what was on the card, what was paid from it and what is left; the receipt shows the card's balance.
- **Full, some items, or part payment**: Receive on Billing & Cashier asks what the patient is paying for; the bills list shows what is to pay and what is paid, item by item.
- **Both queues on OB-GYN and antenatal**: the page has two buttons, Antenatal and Gynaecology, each with its count; press one to see that queue and work from it. Mothers checked in for Antenatal are under Antenatal.
- **All clinics on one list**: Specialist Clinics opens on All clinics, everybody in any clinic today with the clinic's name; press a clinic for its patients only. Visits left open from earlier days are on Queue & Flow, not here.
- **Wrong drug given?** The pharmacy can correct any drug after it was given, ward drugs too, or take it back altogether. The bill, the stock and the books follow, and the doctor and the cashier are told.
- **Direct sale or prescription** at the pharmacy: sell to a customer from outside with just a name, or add medicines for any patient, private, HMO or staff.
- **Vaccine prices put right**: vaccines given together are charged as one item, as the hospital always has (newborn **BCG-HBV-OPV**, **PENTA-PCV-IPV** at 6, 10 and 14 weeks, the 9 month set). The front desk can change the vaccines before billing, and a child already on a visit is billed too.
- **Edit or remove a prescribed medicine** wherever a doctor prescribes: the consultation panel, the note's plan, the patient page. The pharmacy is told and the bill follows.
- **Enter in the SOAP note is a new line** again. The **`** key above Tab goes to the next section, **Tab** to the next box.
- **Antenatal: first visit / Antenatal: follow-up** are two choices at the front desk, each with its own price.
- **Antenatal register filled**: the old system's pregnancies, visits, deliveries and babies are on OB-GYN and antenatal; each opens a panel where everything can be corrected, and the doctor orders tests and prescribes. Antenatal patients are on the main queue, the Gynaecology queue and the antenatal queue.
- **Prices brought up to date**: services charged to patients who pay for themselves are at the hospital's own price as it stood in December 2026 (some had been higher).
- **Old HMOs switched off**: an HMO not billed in 2026 is no longer offered, and a patient still written on one counts as paying for themselves until the front desk says who pays. On HMO Desk & Coverage, the HMO list, **Switched off** shows them; **Details**, then press **Inactive**, switches one on again and its patients return to it.
- **Card renewal**: the front desk is told when a patient's 3-year card is out, takes the fee and types the new card number. **Card renewals** on Patient Registry lists everybody due.
- **Remove test** in the laboratory, for the new **Senior Lab Attendant** role: the test and its results leave the record and its unpaid charge comes off the bill.
- **Only stock in date is shown**, in every store and on every finance page. In a store, **Expired or finished** keeps the rest. In Roy Books > **Stock**, **Batches & expiry**, choose **Expired (history)**; **Prepare the write-off** takes expired pharmacy stock out of the ledger once a second person approves it.
- **Doctors' notes**: an unsigned note waits under **Notes to finish** and opens where it was left, on any computer; **Add addendum** is on every note, also another doctor's and those from Hope.
- **Admitted patients**: the daily **nursing fee** adds itself; **Oxygen**, **Specialist's visit**, **Meals** and **Service or item** go on the bill from the patient's bed panel; Roy asks when a note names oxygen or a specialist and the bill does not.
- **Doctors**: **End consultation** takes the patient off the queue when nothing is left to give or pay; **Waits for results**, **Returns for results** and **Resume consultation**; **Modify this note** with no reason needed; in the SOAP note **Enter** goes to the next section; the side panel shows the diagnosis and **Open the notes and continue**.
- **Queue & Flow**: starts fresh every day, numbers too.
- **Front desk**: **Dressing** (major or minor) is a visit type; circumcision and dressings are found in the Consultation search.
- **Every queue** shows who pays, with the HMO's name, as chosen at the front desk.
- **Lab**: **Order tests** takes several tests at once; each row shows OPD or IPD; **From** and **To** search by date.
- **Pharmacy**: **Paper prescription** for patients on admission, with **Add another drug**; **Broken** as a reason for taking stock out.
- **Cashier**: **Monthly billing** tab; one visit is one bill; the payment method must be chosen, and **Change** corrects a wrong one.
- **Finance**: the **Fee Schedule** lists every service with its price, and what has no price yet.
