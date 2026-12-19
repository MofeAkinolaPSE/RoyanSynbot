import type { Walkthrough, WalkthroughStep } from "./walkthroughs";

/**
 * The guide of each page (client, 17 Dec 2026): press Show me how and the page you are on is explained part by part,
 * each part lit up, in the order a person works. The task walkthroughs (walkthroughs.ts) teach one job across pages;
 * these answer "what is everything on this screen?".
 *
 * A step lights up its part by the words on it (`find`), so a guide covers a page without marking up every control:
 *   "Refresh"            a tab, button, link, heading or label starting with those words
 *   "table:Queue #"      the table holding that column
 * `reveal` opens a tab first (looking only, nothing is saved). page-guides.spec.ts fails when the words leave the app.
 * Keep the wording in step with backend/src/knowledge/roy_feature_guide.md.
 */
type Opt = Pick<WalkthroughStep, "anchor" | "find" | "reveal" | "action" | "caution" | "cue">;
const s = (title: string, body: string, find?: string | Opt, more?: Opt): WalkthroughStep =>
  ({ title, body, ...(typeof find === "string" ? { find } : find), ...more });
/** Opens the tab and lights it up. */
const tab = (name: string, body: string, title = name): WalkthroughStep => ({ title, body, find: name, reveal: name });
const LOOK: Opt = { caution: true, action: "observe" };

type PageGuide = { title: string; summary: string; steps: WalkthroughStep[] };

// What an admitted patient's panel holds: part of the IPD guide, and the panel's own guide.
const BED_PANEL: WalkthroughStep[] = [
  s("The patient and the bed", "The top shows the bed, the ward and who is in it, with their latest vitals. Check the allergies before you write or give anything.", "Occupant"),
  s("Doctor's work", "Ward round note writes today's note with the earlier ones under it. Prescribe, Order lab, Order scan, Results and Surgery are beside it, so a round is done from here without opening another page.", "Ward round note"),
  s("Prescribe for an admitted patient", "The drug goes to the pharmacy at once as a ward drug. The nurse collects it shift by shift and each issue goes on the patient's bill by itself. Write the full quantity for the course, so the pharmacy knows when it is complete.", "Prescribe"),
  s("Nurse's work", "Record vitals, Nursing note and Nursing record (flowsheet, fluid balance, care plans, medicines given) are written against this stay.", "Record vitals"),
  s("Need the doctor?", "Prompt doctor puts a pop-up on the doctor's screen: patient waiting, urgent result, needs attention.", "Prompt doctor"),
  s("Need something from the pharmacy?", "Ask the pharmacy sends it with your name. A medicine goes on this patient's prescriptions; gloves, gauze and other items go as a requisition. Ask here, not on paper, so the stock and the bill follow.", "Ask the pharmacy"),
  s("A yellow question at the top", "When a note says oxygen was given, or names a specialist, and the bill has nothing for it, Roy asks here. Press Add the oxygen or Add the fee, or say Not used or Did not come. It is not asked again until a new note says so.", { anchor: "stay-prompts" }),
  s("Oxygen", "Press it whenever the patient is given oxygen. Type how long, in hours or days, and who asked for it. The price is per day, so part of a day is one day; the hours are written on the bill.", { anchor: "stay-oxygen" }),
  s("A specialist came to see them", "Press Specialist's visit, choose the specialty, first visit or follow-up, and type the specialist's name, also when they are from outside. The fee goes on the bill of the stay with the name.", { anchor: "stay-specialist" }),
  s("Meals, and other services or items", "Meals ticks breakfast, lunch, dinner or liquid diet for the day. Service or item adds anything else a doctor asked for: suctioning, nebulisation, dressing, catheter. Drugs, gloves and syringes are asked from the pharmacy.", { anchor: "stay-meals" }),
  s("Prescribed drugs", "Every drug of this stay, in a list below the buttons: who wrote it, how much has been given, and whether it is still running. While some is still to come, a doctor or any nurse presses Edit to correct it or Stop to end it, with the reason. Issued in full has nothing left to stop: prescribe again for more. The pharmacy, and the doctor who wrote it, are told at once.", "Drugs on this stay"),
  s("What is running and what is finished", "Running means the pharmacy is still giving it, with how much so far. Dispensed means the full quantity has been given. Neither stops the bill or the discharge.", "Drugs on this stay"),
  s("Everything done on this stay", "Activity on this stay shows the vitals, notes, drugs, tests and charges together, latest first.", "Activity on this stay"),
  s("Going home: the steps", "Five steps, each with who does it: the nurse confirms what was given, the pharmacy closes the drugs, the bill is made, the patient pays, then Discharge. The next one is marked.", { anchor: "discharge-steps" }),
  s("The bill so far", "The bed, the daily nursing fee, drugs given, tests, scans and procedures add up here by themselves. An HMO with no agreed price for nursing pays it inside the room, so it is not added. The cashier can stop it or charge it for one stay. Asked from the pharmacy, not given yet is listed apart: it is charged only when it is given.", "Bill for this stay so far"),
  s("Generate the bill", "Puts the whole stay on one bill for the cashier (or the HMO): what is new joins the bill not paid yet. At the cashier the same button takes the payment. Print shows every item.", "Generate bill", LOOK),
  s("Move the patient", "Move to another bed keeps the same visit, notes and drugs. The nights so far are charged at the old bed's rate.", "Move to another bed"),
  s("Discharge", "Discharge patient writes the summary from the stay for you to check, bills whatever is left, and frees the bed. If money is owed it says how much: the patient pays at the cashier, then press it again. Drugs still running are stopped by the discharge.", "Discharge patient", LOOK),
];

const PHARMACY_PANEL: WalkthroughStep[] = [
  s("The drug you are on", "The name at the top is the drug you are giving now, with the patient, the MRN and how much has been given so far.", { anchor: "pharmacy-panel-title" }),
  s("All the drugs on this visit", "One line says how many are to give, given in part, given or cancelled. Press it to open the list and press a drug to move to it. Press again to fold it away, so the form below has room.", { anchor: "pharmacy-visit-drugs" }),
  s("The patient is going home", "Nothing more to give closes the ward drugs given in part. What was issued stays on the bill and nothing is added. Press it when the ward says the patient is being discharged.", { anchor: "pharmacy-finish-drugs", ...LOOK }),
  tab("Detail", "The patient, the most recent vitals with the weight, what the doctor wrote, the full-course quantity, who prescribed it and every change made since. Check the dose against the weight here."),
  tab("Dispense", "Opens ready to use: the selling price is filled in, and the quantity too unless it is a ward drug taken shift by shift."),
  s("A ward patient's drug", "Choose the nurse collecting it and the quantity for this shift, then Issue. The name is kept for the next drug. When the full quantity is issued the drug is done; you can still issue more if the doctor keeps it going.", "Collected by"),
  s("Emergency, given first", "Tick this when the drug was given before it was written down, and say when it was given. You can post it up to three days later.", "Emergency - it was given first"),
  s("Quantity, price and batch", "Type what you are giving. The price comes from the price list; only a pharmacist changes it. Leave the batch on FIFO, the oldest first, unless you hold another pack.", { anchor: "pharmacy-dispense-form" }),
  s("Change what is given, or not given", "Change what is given swaps the product or the quantity, keeps the doctor's order on record and corrects the bill. Not given (out of stock) takes the drug off. Every drug must be given or marked not given before an HMO patient can sign.", "Change what is given"),
  s("Give it", "Takes the stock off the shelf, puts it on the bill and moves to the next drug on the visit.", { anchor: "pharmacy-dispense-button", ...LOOK }),
  s("What has been given", "Each time it was given is listed with who collected it, the batch and the person. Record Return takes it back; a discount is asked for there and an administrator decides. To correct a drug already given, press Wrong drug or amount? Change what was given. On a ward drug, press Wrong drug or amount? on that issue.", "Record Return"),
  tab("Administer", "Records that the patient has taken the dose: how much, the route, the time and a witness. Giving a drug out and the patient taking it are two different records."),
  tab("History", "Every medicine this patient has been given, whichever visit it was."),
  tab("Patient's signature", "For an HMO patient: the claims form goes to the signing tablet by itself. Only the patient signs. Then press Confirm the drugs were given as listed."),
];

const GUIDES: Record<string, PageGuide> = {
  "/": { title: "ROY Workstation", summary: "Your home page: what is happening in the hospital now, and the way to every page.", steps: [
    s("This is your home page", "It shows the hospital now. The menu on the left holds only the pages your role opens.", "ROY Workstation"),
    s("Quick Access", "One press to the pages you use most.", "Quick Access"),
    s("Patient Flow Today", "How many patients are at each step, from registration to discharge. Live Queue opens the list itself.", "Patient Flow Today"),
    s("Queue by Department", "Where patients are waiting, department by department.", "Queue by Department"),
    s("System Notifications", "What Roy wants you to know: overdue work, alerts and messages.", "System Notifications"),
    s("Clinical Summary", "Today's appointments, tests and prescriptions in numbers.", "Clinical Summary"),
  ] },
  "/workspace": { title: "My Workspace", summary: "Your own day: tasks, messages, leave, hours and your details.", steps: [
    tab("My Day", "What needs you today: your work, reminders and the clock. Start work, Break and End work are here."),
    tab("My Work", "Your tasks. Work for your role (patients waiting, results to read, stock to act on) can be taken with Take it and closes by itself when it is done."),
    tab("Inbox", "Requests from colleagues and messages from the system. The number in the top bar is what you have not read."),
    tab("Messages", "Talk to one colleague or a team."),
    tab("Team", "Who you work with and who is on now."),
    tab("Staff roster", "The month's duties, department by department."),
    tab("Progress", "The hours you have worked and what you have completed."),
    tab("My Account", "Your phone, email, address and next of kin. Keep them up to date: they go straight to your HR record."),
    s("Add something", "Task, Reminder and Note are for you. Ask sends a request to a colleague, Message starts a conversation and Leave asks for time off.", "Reminder"),
  ] },
  "/hospital/admin-dashboard": { title: "Admin Dashboard", summary: "The whole hospital at a glance.", steps: [
    s("The hospital at a glance", "The cards count patients waiting, beds in use, tests and prescriptions outstanding.", "Admin Dashboard"),
    s("Department Queue", "Where patients are waiting now.", "Department Queue"),
    s("Quality & Safety", "Open incidents and what is overdue.", "Quality & Safety"),
    s("Staff On Duty Today", "Who is rostered or clocked in.", "Staff On Duty Today"),
    s("Lab TAT", "How long results are taking.", "Lab TAT"),
    s("Pending HMO Claims", "Claims sent and not yet answered.", "Pending HMO Claims"),
  ] },
  "/hospital/doctor": { title: "My Dashboard (doctors)", summary: "Your patients, results and appointments on one page.", steps: [
    tab("My patients", "The clinical side of your day. The other tabs are your tasks, inbox and messages."),
    s("Patients waiting for you", "Patients the front desk or the queue gave you. Call brings their number up; Begin opens the consultation. A private outpatient must pay the consultation first.", "table:Complaint"),
    s("Today's appointments", "Everyone booked to see you today, with the time. Set your clinic hours so patients can be booked into them.", "Today's Appointments"),
    s("Active encounters", "Patients you have started and not finished. Workspace goes back to the same consultation.", "Active Encounters"),
    s("Results back", "Tests and scans you ordered that are ready to read, critical ones first. All seen clears the list once you have read them.", "Results back to read"),
    s("Requested today", "Everything you ordered today and where each one is.", "Requested today"),
    s("Results not yet back", "Investigations you ordered that are still out, so none is forgotten.", "Investigations Outstanding"),
    s("Critical results find you", "When the lab saves a critical value a red pop-up appears on whatever page you are. Open it and press that you have seen it: the lab is told."),
  ] },
  "/hospital/nurse": { title: "Nursing Station", summary: "Admissions to place, vitals to take, your ward and what is urgent.", steps: [
    s("Ward today", "The numbers count patients waiting for a nurse, patients in beds, free beds and critical flags.", "Ward today"),
    s("Admission requests", "A doctor has asked for a bed. Press Choose ward & bed, pick a free one and confirm. The patient then appears on the IPD list.", "Choose ward & bed"),
    s("Patients waiting for vitals", "Press Vitals on the row, type them in, then Save & Confirm Vitals. The patient goes on to the doctor, or to the cashier if the consultation is not paid.", "table:Chief Complaint"),
    s("On the ward in Hope", "Patients who were in a bed before the change to Roy. Open each, choose the bed they are in and press Confirm.", "On the ward in Hope"),
    s("Your inpatients", "Press a patient to open the nursing record: notes, vitals, flowsheet, fluid balance, care plans and medicines given.", "Inpatients"),
    s("Critical flags", "Results beyond the critical limits for patients on the wards. Open, act and acknowledge.", "Critical Flags"),
    s("Where to work on an admitted patient", "Queue & Flow, then IPD, is the list of everyone in a bed: their drugs, bill and discharge are there."),
  ] },
  "/hospital/front-desk": { title: "Front Desk", summary: "Find the patient, check them in, and answer the pharmacy.", steps: [
    s("The numbers", "Patients waiting, with a doctor, the average wait and the doctors on seat.", "Waiting now"),
    s("Find the patient first", "Type a name, phone, MRN or card number. Try another spelling before you decide they are new: about 60,000 patients are already here.", { anchor: "frontdesk-search" }),
    s("Change HMO", "When the patient has moved to another HMO, or has none on file: choose HMO / Insurance, then Change HMO. It can also be done from Edit on the patient's page. The new HMO's prices and cover apply from then."),
    s("Card expired", "A card lasts 3 years for patients who pay for themselves. When it is out, or runs out in the next 60 days, Roy says so under the patient's name. Press Renew card, type the new card number, and the fee goes on the bill for this visit.", "Renew card", LOOK),
    s("New patient", "Only when the search finds nobody. Fill in the form and the card number; they then come back here for the visit.", "New patient"),
    s("Why they have come", "General consultation, Specialist clinic, Antenatal, Immunisation, Dressing (then major or minor), Procedure, Lab test only, Scan only, or Other visit (no charge). The Consultation search also finds circumcision and dressings. The fee follows what you choose and shows before the ticket is issued.", { anchor: "frontdesk-visit-type" }),
    s("Who pays", "Private, Monthly billing, HMO / Insurance or RHS (Staff). What you choose here shows on every queue: the lab, Scancare, the pharmacy and the doctor. Change who pays corrects it. For an HMO patient the fee becomes that HMO's agreed price, and What the HMO covers tells you if a service is not covered, so the patient knows before they go in.", "Payer"),
    s("Doctor and room", "Doctors on seat, their room and how many are waiting. Leave it empty if any doctor will do.", { anchor: "frontdesk-doctor" }),
    s("Complaint and priority", "What the patient says is wrong, in a few words, and Normal, Urgent or Emergency.", { anchor: "frontdesk-complaint" }),
    s("Issue the ticket", "Opens the visit, bills the consultation and gives the queue number. If it says Already on the queue, they have an open visit: do not register them again.", { anchor: "frontdesk-register", ...LOOK }),
    s("Back for the results", "A patient who went home to wait for a result goes on with the same visit. Press this instead of opening a new one.", "Back for the results"),
    s("Booked today", "Patients with an appointment who have not arrived. Check in opens the visit with their doctor.", { anchor: "frontdesk-booked" }),
    s("Sent for tests or scans only", "Lab and scan walk-ins still in the building, and where each one is.", { anchor: "frontdesk-walkins" }),
    s("Pharmacy approvals", "Drugs the pharmacy needs you to agree to. Tick to approve or cross to reject: the pharmacy cannot give them until you do.", { anchor: "frontdesk-approvals" }),
    s("Consulting rooms", "As each doctor arrives, put them in their room. The cross frees it.", { anchor: "frontdesk-rooms" }),
    s("Emergency", "Calls every doctor and team at once. The patient does not have to be registered, or even known.", { anchor: "desk-emergency", ...LOOK }),
  ] },
  "/hospital/patients": { title: "Patient Registry", summary: "Find any patient, or register a new one.", steps: [
    s("Search", "Name, phone, MRN or card number. Press a patient to open the chart.", "Patient Registry"),
    s("Register Patient", "For someone the search does not find. Registering does not put them on the queue: check them in at the Front Desk.", "Register Patient"),
    s("Card renewals", "Patients whose 3-year card is out or running out: here today, running out soon, or expired and seen this past year. Renew from the list, or download it to call them.", "Card renewals"),
    s("The list", "MRN, age, HMO, phone and when they were registered. Previous and Next move through it.", "table:Full Name"),
  ] },
  "/hospital/patients/:mrn": { title: "The patient's chart", summary: "Everything about one patient since 2016.", steps: [
    s("Clinical and contact", "Allergies, problems, last vitals, HMO and contact details. No allergy listed means none was recorded, not that there is none: ask.", "Clinical"),
    tab("Cover Sheet", "The patient's story in order: visits, results, notes and drugs, latest first. Story opens a whole visit on one page."),
    tab("Visits", "Every visit, with what was done on it."),
    tab("Notes", "All clinical and nursing notes, old ones included. Outpatient and Inpatient keep them apart; under Inpatient, choose a stay by its dates to read only that admission, such as an operation and the days after it. Print this note prints one; the writer can modify a signed note, and the first version is kept."),
    tab("Labs", "Every result with its trend. View report opens the printed sheet."),
    s("Meds, Orders, Surgery and Consent", "Past and present medicines; tests and scans ordered; operations; and consent forms to print and sign.", "Orders"),
    s("Actions", "Order a test, prescribe, book an appointment, write a letter, upload a document or scan a paper note. Anything you order goes to that department at once.", "Actions: order, prescribe, book"),
    s("Print and send", "Print record prints the chart, Print notes the notes only. Notify sends the patient a message.", "Print record"),
  ] },
  "/hospital/queue": { title: "Queue & Flow: outpatients", summary: "Today's outpatients in order: vitals, doctor, cashier, services, discharge.", steps: [
    s("Find a patient", "Type a name, hospital number, card number or queue number. It looks through every step of the queue.", { anchor: "queue-search" }),
    s("OPD or IPD", "OPD is today's outpatients. IPD is everyone in a bed. Each has its own guide: press IPD, then Show me how again.", "IPD"),
    s("List or Board", "List is one row for each patient. Board shows the same patients in columns, one for each step.", "Board"),
    s("The numbers", "On the queue, waiting before the doctor, with the doctor, and at the lab, Scancare, pharmacy or cashier.", "On the queue"),
    s("The steps", "Press a step to see only those patients. Waiting means before the doctor.", { anchor: "queue-stages" }),
    s("One row, one patient", "Number, payer, what they came for, where they are, tests and drugs outstanding, how ill they are and how long they have waited. Dx is the diagnosis once the doctor has written it. Press the row: the side panel has the diagnosis and Open the notes and continue.", "table:Queue #"),
    s("The coloured button is the next step", "Vitals, then Doctor, then Review results. Do what the button says: it changes by itself as the patient moves on.", { anchor: "queue-vitals" }),
    s("Pay first at cashier", "A private patient who has not paid the consultation. The doctor cannot call them in until it is paid. HMO, staff, admitted and emergency patients are never held.", "Pay first at cashier"),
    s("Send to clinic", "The patient has to see another clinic today, such as the physician: press it, choose the clinic, then Send. The visit, its number and its bill stay the same, and the patient waits on that clinic's queue. Do not end the visit or register again.", { anchor: "queue-send-clinic" }),
    s("Upload note", "The doctor wrote on paper: press it, choose the scanned page from this computer, then Upload. It is kept on this visit, and the pharmacy can open it.", "Upload note"),
    s("Nurse and Prompt", "Nurse opens the nursing record. Prompt puts a pop-up on the doctor's screen.", { anchor: "queue-prompt" }),
    s("Results and returns", "In the consultation the doctor presses Waits for results or Returns for results. Waiting patients keep their place and the row says how many results are back. Resume consultation carries on with the same visit."),
    s("End consultation", "The doctor is done: press it, then Yes, end it. Nothing has to be prescribed or ordered first, and a note is not required. The patient leaves the queue at once, or after the pharmacy and the cashier. Resume consultation opens it again."),
    s("Discharge", "Nobody has to press it for an outpatient: when the doctor is done and the results are read, everything was given and paid, the visit leaves the queue by itself within a minute or two. At cashier means money is still owed. Patients gone today are listed at the bottom.", "Discharged today"),
    s("Notes to finish", "A doctor's own notes that are not signed, and their visits with no note. Open the list, then Finish the note opens it where it was left, on any computer.", { anchor: "notes-to-finish" }),
    s("Visits left open", "The queue and its numbers start fresh every day at midnight. A yellow line at the top counts visits from earlier days that still owe money or wait for a result. Open them, then discharge or carry on with each one."),
    s("Open Encounter", "Starts a visit for a patient already in the hospital who is not on the queue. New arrivals go through the Front Desk.", "Open Encounter"),
  ] },
  "/hospital/queue?kind=ipd": { title: "Queue & Flow: inpatients (IPD)", summary: "Everyone in a bed: their drugs, care, bill and discharge, step by step.", steps: [
    s("This is the inpatient list", "Everyone in a bed now. A patient joins when a nurse confirms the bed, and leaves when they are discharged.", "IPD Workspace"),
    s("Admission requests", "Patients a doctor wants admitted. Choose the ward and bed and confirm; the patient then opens here.", "Choose ward & bed"),
    s("On the ward in Hope", "Patients who were in a bed before the change to Roy. Open each, choose their bed and press Confirm. They then join this list.", "On the ward in Hope"),
    s("The list", "Where they are, who pays, when they came in, how many nights, the running bill and where they stand.", "table:Running bill"),
    s("Running bill", "The bed, the daily nursing fee, drugs given, tests and procedures, adding up by themselves. Bed not priced means the ward has no nightly rate: tell Finance before the patient goes home.", "Running bill"),
    s("Open a patient", "Press the row. Everything for this patient is in the panel that opens, and the next steps of this guide walk through it.", { anchor: "ipd-row", action: "click", cue: "Press the first patient's row." }),
    ...BED_PANEL,
    s("Discharging, in order", "1. The doctor says the patient can go. 2. The pharmacy gives the drugs to take home. 3. Press Discharge patient: the bill is made. 4. The patient pays at the cashier. 5. Press Discharge patient again: the bed is free."),
    s("If it will not discharge", "The message says why. Almost always money is still owed. A drug given in part does not stop a discharge."),
  ] },
  "/hospital/wards": { title: "Wards & Beds", summary: "Every bed, who is in it, and admitting, moving or discharging.", steps: [
    s("Beds in numbers", "All beds, occupied and free.", "Total Beds"),
    tab("Ward Overview", "Each ward with its beds. Press a ward to see its beds."),
    tab("Bed Detail", "Every bed in the ward with its room, rate for a night, and patient. Press a bed to open it."),
    s("An empty bed", "Press it, find the patient and admit them. Mark Reserved holds it; Mark Maintenance takes it out of use.", "table:Bed No."),
    s("An occupied bed", "Opens the patient's whole stay: notes, drugs, tests, bill, move and discharge. It is the same panel as Queue & Flow, IPD, and has its own Show me how.", "table:Bed No."),
    s("Add Ward and Add Bed", "Give each its nightly rate, or the stay will charge nothing for the bed.", "Add Ward"),
  ] },
  "/hospital/lab": { title: "Laboratory", summary: "From the order to the verified result, the templates and the lab's stock.", steps: [
    tab("Order Queue", "Every test ordered, urgent ones first. Press a row to open it."),
    s("Read a row", "Patient, outpatient (OPD) or inpatient (IPD) with the bed, who pays, the test, who asked, how urgent, the sample and how long it has waited. Awaiting payment means a private patient has not paid: no sample until they do.", "table:Order #"),
    s("Working a test", "Open it, then: Collect Specimen, Record Result, and Verify. The result's lines, units and ranges are already there; type only the values, with the down and up arrow keys to move between them. The doctor sees nothing until it is verified.", "table:Order #"),
    s("Order tests", "For a patient who comes straight to the lab. Add every test they need, then order them together: it opens the visit and puts them on one bill to pay at the cashier.", "Order tests"),
    s("Find by date", "Choose From and To to see every test of those days, finished ones too. The History tab goes back ten years.", "Order Queue"),
    tab("History", "Every test done before, with search and dates."),
    tab("Turnaround & Critical", "How long tests take, and each critical result with who was alerted and who has seen it. After 15 minutes unseen it turns red: phone the ward."),
    tab("Test Catalogue", "Every test, its sample and its price."),
    tab("Result templates", "The lines, units and ranges each test opens with. Change a range here and every later result uses it; results already given stay as they were."),
    tab("Tests and items", "What each test uses from the lab store. Once agreed, saving a result takes the items off the shelf."),
    tab("Critical limits", "Values that raise the red alarm to the doctor and the ward."),
    s("Lab stock", "The lab's own store: reagents, strips and consumables, with expiry dates.", { anchor: "lab-stock-button" }),
    s("Stock used for patients", "What each test took off the lab's shelf: the item, how many, the patient and test, the cost and what is left. Choose the days, or press an item to see only that one.", { anchor: "lab-stock-used" }),
  ] },
  "/hospital/pharmacy": { title: "Pharmacy: dispensing", summary: "The prescriptions waiting, ward drugs, paper prescriptions, requisitions and returns.", steps: [
    s("The numbers", "Prescriptions to act on, not given yet, given, and returned.", "Active Rx"),
    s("Prescriptions", "One row for each patient's visit, with all their drugs. They arrive by themselves when the doctor prescribes.", { anchor: "pharmacy-queue", reveal: "Prescriptions" }),
    s("Choose what to see", "To dispense is the work waiting. On the ward shows every drug of the patients in a bed, so the next shift's drugs are found quickly. The others show one kind only.", { anchor: "pharmacy-filters" }),
    s("Read a row", "Who pays (HMO, Staff, Admitted), the drugs, the HMO's answer on each one, and where they stand: to give, given in part, given.", "table:Prescribed drugs"),
    s("Open a patient", "Press the row. The panel has all the drugs of the visit; the next steps explain it.", { anchor: "pharmacy-row", action: "click", cue: "Press the first patient's row." }),
    ...PHARMACY_PANEL,
    s("Direct sale or prescription", "Close the panel to see this button. For anybody who comes to the pharmacy itself. Press Customer from outside and type a name, or search for a patient, private, HMO or staff. Pick the medicines and send the bill to the cashier. Once paid, dispense it from To Dispense.", { anchor: "pharmacy-direct-sale" }),
    s("Physician and specialist patients today", "At the top when there are any. Open the sheet if it has been uploaded, press Enter prescription, then dispense and sign as usual, private or HMO.", "Physician and specialist patients today"),
    s("Paper prescription", "Close the panel to see this button. For a doctor who wrote on paper, for patients on admission only: choose the patient from the list of those in a bed, the doctor, then each drug with its quantity. Press Add another drug for the next one. The drugs join the stay and are charged as you issue them.", { anchor: "pharmacy-paper" }),
    tab("Ward requisitions", "What the wards asked for: items for a patient go on the patient's bill, items for the ward do not. Issue what you have."),
    tab("Returns", "Drugs brought back, why, and whether they went back on the shelf."),
    s("Inventory Workspace", "The pharmacy's stock, deliveries, expiry dates and prices.", { anchor: "pharmacy-inventory-link" }),
  ] },
  "/hospital/pharmacy/inventory": { title: "Pharmacy Inventory", summary: "What is on the shelf, what is running out or expiring, and what it costs.", steps: [
    s("The cards are shortcuts", "Critical, expiring soon and pending orders open the list they count.", { anchor: "inventory-kpis" }),
    tab("Stock", "Every drug with its quantity, batches and expiry. Press one to receive a delivery, correct a batch or see its price."),
    s("In stock, or Expired or finished", "The list shows only what can be sold: on the shelf and in date. The rest is under Expired or finished, where Receive adds new stock.", { anchor: "inventory-stock-choice" }),
    s("Add Drug", "Only for a drug that is not on the list. Search first: a second entry splits its stock.", { anchor: "inventory-add-drug" }),
    tab("Consumables", "Gloves, syringes and the like, including those that have run out."),
    tab("Trending", "What is being used most."),
    tab("Stock orders", "What was asked for and where it has got to. Press Record arrival when it comes."),
    tab("Expired & expiring", "Batches past their date and those going in the next 30 days. Dispose takes expired stock off the shelf with the reason."),
    tab("Unit costs", "What each batch in date cost beside what we sell it for, with the margin. Type a new price and Save. Expired batches are under their own choice."),
    tab("Free stock", "Donations and trial stock, kept apart because they cost nothing."),
    tab("Brands by payer", "Which brand private patients get and which each HMO gets. The dispense form warns when the wrong one is chosen."),
    tab("Stock vs owed", "What the shelf holds against what patients are still owed."),
    tab("Report", "The whole shelf with values, to print or download."),
  ] },
  "/hospital/billing": { title: "Billing & Cashier", summary: "Take payments, gather an inpatient's bill, correct, claim and close the day.", steps: [
    s("The numbers", "What is owed, and bills pending, part paid or in dispute.", "Total Outstanding"),
    s("Find a patient", "Type a name, hospital number, card number, phone, ticket or bill number. It looks in every bill, paid ones too, and says if a visit is still waiting for its bill. Beside it, choose a clinic: specialist, immunisation or antenatal.", { anchor: "billing-search" }),
    tab("Bills", "One record for each visit, even when it was billed in parts: who it is and where they were seen, what is on it, what is owed and paid, and whether the HMO claims form is signed. Receive puts the unpaid parts on one bill first. Invoice prints the whole visit."),
    s("Given or not", "A green tick beside a service means the patient has had it. An empty circle means not yet. 1 of 2 given counts them.", "table:On the bill"),
    s("The claims form", "Not signed means the HMO patient has still to sign. Press Claims form to open it for signing.", "table:Claims form"),
    s("Make a bill", "For any patient: choose the tests, medicines, vaccines or services. Tests, medicines and vaccines send the patient to the lab, the pharmacy or the immunisation nurse. Other services alone make a bill and nothing else, such as a charge that was missed. Clinics that add their own services send them here by themselves.", "Make a bill"),
    s("Edit a bill", "Open the bill and press Edit bill. Type over any name, quantity or price, take a line off, or add any service from the price list or typed. What you take off is either not charged at all, or billed later. If money was taken, give the reason: the receipt is voided, then you receive the right amount again.", "table:Patient Due"),
    s("The patient card", "Receive shows what is on the patient's card and what is left after the bill. Pay from the card takes it from there. The invoice and the receipt show it too.", "table:Patient Due"),
    s("Take a payment", "Receive opens the bill with the amount filled in. Choose Full payment, Only some items or Part payment, then Cash, POS or Transfer.", "table:Patient Due"),
    s("Only some items, or part of the money", "Only some items: untick what the patient is not taking today. What is ticked is paid in full and can be given; the rest stays to pay and is held. Part payment: type what they give; the balance stays on their account.", "table:Patient Due"),
    s("More to pay, or Part paid", "More to pay: some items are paid in full, the others are not paid yet. Part paid: money is short on a bill. The list shows what is to pay, each with its price, and what is already paid.", "table:Payment"),
    s("Two visits to the cashier", "A private patient pays the consultation before the doctor, then pays for what the doctor ordered. HMO patients pay only what their HMO does not cover.", "table:Patient Due"),
    tab("Awaiting Generation", "Work done and not billed yet, with the names of what is waiting. Choose Inpatients or Outpatients at the top."),
    tab("Monthly billing", "Patients who are seen all month without paying. The figures at the top, then everyone with something on the tab. Press a patient: the panel shows what each visit ran up, the bills made before and what was paid. Generate the bill puts the whole month on one bill."),
    s("On admission now", "Everyone in a bed with what their stay has run up. Press Generate the bill on the patient's row when they are going home: the whole stay goes on one bill, which opens for you to check, edit and receive. Press the row first to read every item. What is used after a payment goes on the next bill. Oxygen, a specialist's visit, meals and other services are added there too.", "On admission now"),
    s("An inpatient's room", "Under the patient's name: the room and bed, the price a night, the nights so far and what they come to. Nights not on the bill yet are added when you press Receive.", "table:Patient"),
    s("A deposit", "Press Deposit on the patient's row, then Load money. It is kept on the patient card. The invoice counts it under Amount Paid, with what was paid on admission; money paid at OPD before the admission stands apart. When the bill is settled, press Use the deposit.", "On admission now"),
    s("A drug given in part", "It does not hold the bill. What the pharmacy issued is on the bill; what was asked for and not given is listed apart and charged to nobody.", "On admission now"),
    tab("HMO Claims", "The bills the HMOs pay, outpatient or inpatient: Not signed yet, Signed, All, and Claims sent. The total the HMO owes is at the top. Bills holds only what patients pay."),
    tab("Patient Account", "One patient's bills, payments and balance together."),
    tab("End of day", "Your takings split into Cash, POS and Transfer. If a payment was saved under the wrong method, press Change beside it first. Count the drawer, type the figures and Submit my count. Accounts then review it."),
  ] },
  "/hospital/scancare-billing": { title: "Scancare Billing & Cashier", summary: "The hospital's cashier page, for Scancare's own bills and money.", steps: [
    s("Find a client", "Type a name, hospital number, card number, phone or bill number. Paid bills are found too.", { anchor: "billing-search" }),
    s("A client at the desk", "New bill for a client: choose the scans or lab tests and who sent them. The payment opens by itself. Register client is for somebody new.", "New bill for a client"),
    tab("Bills", "Scancare's bills only: what is on each, what has been done, what is owed and what is paid."),
    s("Take a payment", "Receive opens the bill with the amount filled in. Choose Cash, POS or Transfer. The receipt opens to print.", "table:Patient Due"),
    tab("HMO Claims", "Scancare's bills that an HMO pays, signed or not."),
    tab("Patient Account", "One client's bills, payments and balance together."),
    tab("Awaiting Generation", "Scans with no Scancare bill yet. Press Bill study, then take the payment under Bills. If the order only says X-RAY, press Choose and bill and pick the study that was done."),
    tab("Daily sales report", "Everything sold and received on a day: each client, service, payer and who sent them, with cash, POS and transfer totals. Choose the day or a range, then Print or Download for Excel."),
    tab("End of day", "Your takings split into Cash, POS and Transfer. Count them and press Submit my count. Accounts then review it."),
  ] },
  "/hospital/hmo": { title: "HMO Desk & Coverage", summary: "Today's HMO patients, claims forms, approvals, and each HMO's prices.", steps: [
    tab("HMO Desk", "Four boxes: On the queue now, Still to sign, Signed, and Approvals to answer. Press one to see its patients, and a patient to see the services, bills and the signature."),
    s("When the patient signs", "The claim is settled: billed, signed and what the HMO owes. Nobody confirms it again. Earlier visits never signed for are offered with the same signature.", "HMO Desk"),
    s("Claims history", "Any patient's older visits, by name, card number or date.", "Claims history"),
    tab("Claims forms", "Every form for a day, by HMO, with who has signed. Tick the ones you want and print them together."),
    tab("Patients", "Everyone under cover, or only those attended to between two dates."),
    tab("HMOs", "The HMOs we work with. Search by name or code and press one to see what it pays for each service. Details has its contacts and plans. Add HMO adds one."),
    tab("HMO terms and cover", "Choose an HMO on the left: every service, what that HMO pays, its own name and code, and what it does not cover. The pencil changes one. Special rules (part payment, limits) are below."),
    tab("Service Catalog", "What each service costs. Choose an HMO under Whose terms to see and change what that HMO pays, its own name and code for the service, and whether it covers it at all."),
    s("What an HMO does not cover", "Mark it not covered in that HMO's terms. The front desk, the doctor and the cashier then see it, the patient pays, and it stays off the claim.", "Service Catalog"),
    tab("Approvals", "Services waiting for an HMO's answer. Resolve records the approval code, or that it was refused."),
  ] },
  "/hospital/radiology": { title: "Scancare", summary: "Scans from request to report, and Scancare's prices.", steps: [
    s("The numbers", "Scans waiting, in progress, reported and urgent.", "Pending / Scheduled"),
    s("Walk-in registration", "For a client who comes straight to Scancare: find them by name and date of birth, then the scans or lab tests, and the doctor who sent them. The referring doctor earns the rebate only if you enter them.", "Walk-in registration"),
    tab("Dashboard", "Scancare's day: clients, money and what is waiting."),
    tab("Prices", "Scancare's price list for scans and lab tests. A change applies from the next bill."),
    tab("Worklist", "Every scan to do. Open one: Schedule, Start Scan, write the report, then Verify & Finalize. A private client's scan is held until it is paid."),
    tab("History", "Every study done, with its images and report."),
    tab("Not yet billed", "Scans done or ordered that are on no bill."),
    tab("TAT & Volume", "How many of each scan, and how long reports take."),
  ] },
  "/hospital/scancare/referrals": { title: "Patients referred", summary: "The clients sent to Scancare, and by whom.", steps: [
    s("The clients", "Each client with the doctor who sent them. The doctor earns the rebate only when they are entered here or at registration."),
  ] },
  "/hospital/scancare/doctors": { title: "Referring doctors & rebates", summary: "The doctors who send clients, and what each is owed.", steps: [
    s("The doctors", "What each doctor's clients were charged and paid for scans and lab tests, the total rebate, what is to pay now and what comes when clients pay. Press a doctor to see every client behind the figure."),
  ] },
  "/hospital/theatre": { title: "Surgical Theatre", summary: "Today's list from waiting to recovery, and every case.", steps: [
    s("Today's theatre queue", "Five columns: Waiting, Pre-op, In theatre, Recovery and Done today. Emergencies are first. One button on each card moves the patient on.", { anchor: "theatre-queue" }),
    s("The records it asks for", "The pre-op checklist before theatre, the operative notes before recovery, the post-op record before completion. The button opens the one that is missing.", { anchor: "theatre-queue" }),
    tab("All Cases", "Every operation booked or done. Press one to open its records."),
    tab("Daily Schedule", "One day's list in order of time."),
    s("Booking", "Operations are booked from the consultation or the patient's bed (Surgery). A procedure checked in at the front desk appears here by itself."),
  ] },
  "/hospital/mch": { title: "OB-GYN and antenatal", summary: "Today's antenatal and gynaecology queues, every pregnancy on record, deliveries and babies.", steps: [
    s("Antenatal or Gynaecology", "Two queues on one page, each with how many are waiting. Press the one you want; this computer opens on it next time.", { anchor: "obgyn-queues" }),
    s("Find a patient", "Type a name, card number, phone or ticket to find her in the queue. If she is not here today, Roy shows her from the hospital's records with Open record. Mothers the doctor is done with are at the bottom.", { anchor: "clinic-search" }),
    s("The Gynaecology queue", "The gynaecologist's patients, with the next step as a button: Vitals, Doctor, Review results. A finished patient leaves by themselves. Mothers checked in for Antenatal are under Antenatal.", { anchor: "gynaecology-queue" }),
    s("Today's antenatal queue", "Every mother checked in for Antenatal, and a pregnant patient of the gynaecologist. The same visit is on the main queue and the Gynaecology queue. Doctor opens the notes, tests and prescribing; Open ANC record records today's visit; Book ANC registers a new pregnancy.", { anchor: "antenatal-queue" }),
    s("Four lists", "Pregnant now, due in 4 weeks, visit overdue and at risk. Press one to see its mothers.", { anchor: "anc-lists" }),
    tab("Antenatal register", "Every pregnancy, with those of the old system. Search by name, hospital number or phone, and press one to open it."),
    s("On her panel", "Her visits, tests, scans, medicines, delivery, children and other pregnancies. Edit corrects the pregnancy; the pencil corrects a visit. Prescribe and Order tests work once the front desk has checked her in.", "table:G/P"),
    s("Delivery and the baby", "Record delivery on her panel, then Add the baby. That opens the child's own record, joined to the mother's.", "table:G/P"),
    tab("Deliveries", "Every delivery by year, with how the baby was born. Press one to open it."),
  ] },
  "/hospital/immunisation": { title: "Immunisation", summary: "Today's children, the doses due, and the vaccine prices.", steps: [
    s("Today's immunisation queue", "Everyone checked in for a vaccine: the last dose, the one due next and what is owed. Open record opens the child's card.", { anchor: "immunisation-queue" }),
    s("Pay, then give", "The cashier takes the payment for the vaccine chosen. Here it then says paid, give it. An HMO patient's goes on the HMO bill.", { anchor: "immunisation-queue" }),
    s("Giving a dose", "Open record, then Give now. It comes off the vaccine store and is tied to the payment.", { anchor: "immunisation-queue" }),
    s("A dose given before", "Given here before: put the date, and Roy looks for the payment. If there is none it goes to the cashier. Given elsewhere: for the card only, nothing to pay. The Dose Log shows paid or to pay for every dose.", { anchor: "immunisation-queue" }),
    s("How many are left?", "When a vaccine you use is not on the store's list, Roy asks how many are left. Type it, or press Later: nothing is held up.", { anchor: "immunisation-queue" }),
    s("Find children who are behind", "Overdue and Due Soon list them, so they can be called.", "Overdue"),
    s("All children", "Each child's age, mother, and next dose. View Record opens the card.", "table:Baby"),
    s("New Baby", "For a child with no record. Join them to the mother if she is our patient.", "New Baby"),
    s("Vaccine prices", "What each vaccine is billed as and its price. Those with no price are first: set them here.", "Vaccine prices"),
  ] },
  "/hospital/specialist": { title: "Specialist Clinics", summary: "Every clinic's patients on one list, or one clinic at a time.", steps: [
    s("Clinic dashboard & queue", "All clinics shows everybody. Press a clinic's name to see that one only; this computer opens on it next time. Each patient has the next step as a button, like the main queue.", "Clinic dashboard & queue"),
    s("Find a patient", "Type a name, card number, phone or ticket. It looks in the clinic that is open, or every clinic under All clinics. Somebody not here today is found in the hospital's records, with Open record.", { anchor: "clinic-search" }),
    s("Services", "Beside each patient. Choose what the clinic is doing from the price list: it goes to the cashier straight away, and here you see when it is paid. Press Mark done when the patient has had it.", "Services"),
    s("Note templates", "The questions each specialty's note asks. Change them to suit the clinic.", "Note templates"),
    s("Clinic notes", "Notes written in these clinics.", "Clinic notes"),
    s("How patients get here", "The front desk chooses Specialist clinic and the clinic's name at check-in, so the clinic's own fee applies."),
  ] },
  "/hospital/appointments": { title: "Appointments", summary: "Booking, checking in, the doctors' rota and clinic hours.", steps: [
    s("The numbers", "Booked, arrived, completed and did not come.", "Scheduled"),
    tab("Appointments", "One day as a list, or the week and month as a calendar. Press an appointment to change it."),
    s("Book", "Choose the patient, the doctor and a free time. How often repeats it. The doctor is told.", { anchor: "appointments-book" }),
    s("Check in", "When the patient comes. It opens the visit with their doctor and bills the consultation. Do not register them again at the front desk.", "Check in"),
    tab("Doctors' rota", "Who is on duty each day. In a month with a rota, patients are booked only on a doctor's own days."),
    s("Clinic hours", "The days and times each doctor sees patients, and their days off. Set once, then free times show by themselves.", { anchor: "appointments-hours" }),
  ] },
  "/calendar": { title: "Hospital Calendar", summary: "Everything happening in the hospital, by day.", steps: [
    s("The month or the week", "Theatre, admissions, babies due, audits, servicing, deliveries, leave and who is on duty. Press a day to see all of it.", "Hospital calendar"),
    s("Choose what to see", "Press a kind to hide or show it. Appointments are hidden at first because there are so many.", "Show the appointments"),
    s("Add an event", "A meeting, drill or public holiday that all staff see.", "Add an event"),
    s("Open the record", "Press an entry for its details; from there you reach the case, the audit or the patient. Drag it to another day to move it."),
  ] },
  "/calendar/tasks": { title: "My Schedule", summary: "Your own diary, nobody else's.", steps: [
    s("What is here", "Appointments booked to see you, tasks given to you or made by you, and events you are invited to."),
    s("Add to it", "A task you make without choosing someone is yours. The whole hospital's diary is the Hospital Calendar."),
  ] },
  "/hospital/emergency": { title: "Emergencies", summary: "Call the team, and follow each emergency to its end.", steps: [
    s("The red button", "Opens the call. Press Call the team now: nothing else has to be filled in.", { anchor: "desk-emergency", ...LOOK }),
    s("Open emergencies", "The ones going on are first. Open one for its board: who is coming, what is needed, the drugs given and what is still missing.", "Emergencies"),
    s("Past emergencies", "The last thirty, with how each one ended.", "Past emergencies"),
    s("Payment", "An emergency is never held for payment. The bill is made when the patient is known."),
  ] },
  "/hospital/audits-maintenance": { title: "Audits & Maintenance", summary: "Facility audits, and equipment to service.", steps: [
    tab("Audits", "Audits planned and done. Start begins one; Complete closes it with what was found."),
    s("Schedule Audit", "Plan one: the area, the date and who does it.", "Schedule Audit"),
    tab("Maintenance", "Equipment to service or repair, and what is late."),
    s("Add Maintenance Task", "The equipment, the work, the date and who does it.", "Add Maintenance Task"),
  ] },
  "/hospital/quality": { title: "Quality & Safety", summary: "Incidents, infections and the HEFAMAA checklist.", steps: [
    tab("Incidents", "Everything reported, with where it stands. Reporting protects the patient and you."),
    s("Report Incident", "What happened, where and when. Near misses count too.", "Report Incident"),
    tab("Infection Control", "Infections by type and by ward. Log Infection adds one."),
    s("HEFAMAA", "The inspection checklist and its score.", "HEFAMAA"),
  ] },
  "/hospital/reports": { title: "Reports & Analytics", summary: "Charts of visits, money, patients and tests.", steps: [
    s("Reports & Analytics", "Choose the subject and the dates; the charts follow. To write a report in words use Write a report.", "Reports & Analytics"),
    s("Download CSV", "The figures, to open in Excel.", "Download CSV"),
  ] },
  "/reports/library": { title: "Report library", summary: "Every report already written.", steps: [
    s("Report library", "Reports written about a patient, an incident, an HMO or a month. Open one to read it, or download it for Word.", "Report library"),
  ] },
  "/compliance": { title: "Compliance", summary: "Where the hospital stands, and what is pulling it down.", steps: [
    s("Compliance score", "100, less something for each thing overdue or open today.", "Compliance"),
    s("What is pulling the score down", "Each one, with the page that puts it right.", "What is pulling the score down"),
    s("Audit trail", "Every action is recorded. This says whether that record is complete.", "Audit trail"),
  ] },
  "/relations": { title: "Patient Relations", summary: "Each HMO and company: what they owe, and the calls made.", steps: [
    s("HMOs and companies", "Each with what was billed, what is owed and how late it is. Press one to open it.", "Patient Relations"),
    s("Keep a record of calls", "Write what was said and when to follow up. The follow-up then shows on your day."),
  ] },
  "/operations/suppliers": { title: "Suppliers", summary: "Who supplies us and how well they do.", steps: [
    s("The numbers", "How many suppliers, how reliable they are and what we owe them.", "Total Suppliers"),
    s("Each supplier", "Press one for its deliveries, delays and contacts.", "Avg Reliability"),
  ] },
  "/finance/ar": { title: "Credit Control & Alerts", summary: "Who owes the hospital, how late, and what to do.", steps: [
    tab("AR Aging", "What each HMO and company owes, by how late it is. Statement, Record receipt and HMO bill are on each line."),
    s("Triggered Alert Rules", "Debts that have passed a limit you set.", "Triggered Alert Rules"),
    tab("Invoice Match", "Puts a payment received against the bills it paid."),
    tab("Cash Flow", "What is expected in and out."),
    tab("Credit Risk", "Payers that are slipping."),
  ] },
  "/admin/registrations": { title: "Staff Registrations", summary: "Approve new staff, and see who has a login.", steps: [
    s("Waiting for you", "People who signed up. Approve gives them a login; Reject refuses it. Below them is everyone who has a login.", "Staff Registrations"),
  ] },
  "/admin/audit-log": { title: "Audit Log", summary: "Who did what, and when.", steps: [
    s("Audit Log", "Every action in Roy, latest first. Nothing here can be changed or deleted.", "Audit Log"),
  ] },
  "/admin/payments": { title: "Payment Gateway", summary: "Online payments and whether they came through.", steps: [
    s("Payments", "Each online payment and where it stands. Verify checks it again.", "Payment Gateway"),
    s("Initiate Payment", "Starts an online payment for a bill.", "Initiate Payment", LOOK),
  ] },
  "/settings": { title: "Settings", summary: "Your profile, preferences and notifications.", steps: [
    s("Settings", "Your profile and preferences. Roles and pages are set on User Access.", "Settings"),
  ] },
  // side panels: opened from the panel's own Show me how
  "panel:pharmacy": { title: "Giving out a patient's drugs", summary: "Every part of this panel.", steps: PHARMACY_PANEL },
  "panel:bed": { title: "An admitted patient", summary: "Every part of this panel: care, drugs, bill and discharge.", steps: BED_PANEL },
  "panel:opd": { title: "The doctor's panel", summary: "Every tab of the consultation, and how it ends.", steps: [
    tab("Summary", "Latest vitals, recent notes and everything on this visit. Read it before you start."),
    tab("Past visits", "Earlier visits with their notes and results."),
    tab("Vitals", "Today's vitals. You can add your own."),
    tab("Results", "Tests and scans that are back, with images. Earlier ones too."),
    tab("Notes", "Write the note: the complaint, what you found, the diagnosis and the plan. A whole template fills it for you to edit. Send orders sends them at once. Sign at the end: you can still modify your note afterwards."),
    tab("Orders", "Order lab tests, scans, medicines or surgery. Add another makes a list. For an HMO patient, what the HMO covers is shown here."),
    tab("Prescribe", "The drug, the dose, how often and for how long. It reaches the pharmacy at once."),
    tab("Referral", "Writes the letter from the visit; check it and print."),
    s("End consultation", "Press it, then Yes, end it. Nothing has to be prescribed first. The patient goes on to the pharmacy, the cashier or home. Waits for results keeps their place; Returns for results lets them come back on the same visit.", { anchor: "consult-end", ...LOOK }),
    s("Request Admission", "Tells the nurses to find a bed.", "Request Admission", LOOK),
    s("Discharge", "Shows when the visit is at billing, and at any time for a patient in a bed. The summary is written from the visit for you to check. Money still owed is paid first.", "Discharge", LOOK),
  ] },
  "panel:nursing": { title: "The nursing record", summary: "Every tab of this panel.", steps: [
    tab("Detail", "The patient and the visit."),
    tab("Notes", "Nursing notes in your own words. The time is kept with each one."),
    tab("Vitals", "Every set taken, and where to add a new one."),
    tab("Flowsheet", "The day on one sheet: vitals, fluids, medicines and observations, each with the time and the person. Add entry writes a line."),
    tab("Fluid Balance", "Fluids in and out, with the balance worked out."),
    tab("Care Plans", "The problem and what is to be done about it. Close it when it is resolved."),
    tab("Drug chart", "Every drug with when each dose is due. Mark each one given, or why it was missed; your name and the time are kept."),
    tab("Charges", "The running bill. Add what the ward used if it is not already there."),
  ] },
  "panel:lab": { title: "Working a lab test", summary: "From the sample to the verified result.", steps: [
    tab("Detail", "The patient, the test, who ordered it and how far it has got."),
    tab("Specimen", "Collect Specimen records who took it and when. Reject Specimen asks for another, with the reason. Send Out is for an outside lab."),
    tab("Result", "The lines, units and ranges are ready: type the values. Those outside the range turn red. Edit lines changes them for this result; Change this test's template changes them for every one after."),
    s("Critical", "Alerts the doctor and the ward now. Values beyond the critical limits do it by themselves.", { anchor: "lab-critical-button", ...LOOK }),
    s("Verify", "Releases the result to the doctor. Check the patient's name and the values first. A wrong one is corrected with Amend Result, and the first is kept.", { anchor: "lab-verify-button", ...LOOK }),
    tab("History", "This patient's other results, and any changes to this one."),
    s("Remove test", "For a wrong test, one ordered twice, or the wrong patient. Choose why. It leaves the record with its results, and an unpaid charge comes off the bill. Once the bill is paid, the cashier voids the receipt first. Once the result is verified, only the Senior Lab Attendant or an admin removes it.", "Remove test", LOOK),
  ] },
  "panel:billing": { title: "One bill", summary: "The charges, payments, claim and corrections.", steps: [
    tab("Detail", "Every charge, the HMO's share, any discount and what the patient owes."),
    s("Add a service", "One more test, medicine, vaccine or service for the same patient. For an HMO patient, choose for each one whether the HMO or the patient pays. Both show on the bill.", "Add a service"),
    tab("Payments", "Receive payment: the amount, then Cash, POS or Transfer. Each payment has its receipt to print."),
    tab("Claims", "The HMO claim: submit it, then record the answer."),
    tab("Patient account", "All this patient owes and has paid, on every bill."),
    tab("Corrections", "What was changed on the bill."),
    s("Release services", "Lets the lab, Scancare and the pharmacy go ahead before the bill is fully paid.", "Release services", LOOK),
    s("Void bill", "For a wrong bill. It asks why, and the bill stays on record.", "Void bill", LOOK),
  ] },
  "panel:radiology": { title: "Working a scan", summary: "From the request to the final report.", steps: [
    tab("Detail", "The client, the scan and the images."),
    tab("Report", "Opens with the standard report for this scan. Fill in each ___ and change what differs. Save, verify later keeps a draft."),
    s("Verify", "Finalises the report and shows it to the doctor. Afterwards it is changed with Amend Report.", { anchor: "radiology-verify-button", ...LOOK }),
    tab("History", "The client's other scans, and changes to this report."),
  ] },
};

export const PAGE_GUIDES: Walkthrough[] = Object.entries(GUIDES).map(([key, g]) => ({
  id: `guide:${key}`, title: g.title, summary: g.summary, steps: g.steps, estMinutes: Math.max(1, Math.round(g.steps.length / 4)),
}));
const BY_ID = new Map(PAGE_GUIDES.map((w) => [w.id, w]));

export function getGuideById(id: string): Walkthrough | undefined {
  return BY_ID.get(id);
}

/** The guide of the page on screen: its own view first (?kind=ipd), then the page, then a page with a parameter. */
export function getGuideForPage(pathname: string, search = ""): Walkthrough | undefined {
  const kind = new URLSearchParams(search).get("kind");
  const one = (k: string) => BY_ID.get(`guide:${k}`);
  return (kind && one(`${pathname}?kind=${kind}`)) || one(pathname)
    || (/^\/hospital\/patients\/[^/]+$/.test(pathname) ? one("/hospital/patients/:mrn") : undefined)
    || (pathname.startsWith("/hospital/emergency/") ? one("/hospital/emergency") : undefined);
}
