/**
 * What has changed in Roy, told to each person once (client, 18 Dec 2026). A line at the top of the page says how many
 * changes touch their work; the list explains each one and Show me opens the page and walks through it.
 *
 * For the next update: put the new changes at the top with that day's date. Everybody who has not seen that date is told
 * once, on whichever computer they sign in. A second update on the same day is "2026-12-18.2". Keep the last two or three updates. Name controls exactly as on the screen,
 * and keep roy_feature_guide.md ("What is new") in step. whats-new.spec.ts checks that every guide named here exists.
 */
export type NewThing = {
  date: string;                // yyyy-mm-dd of the update, .2 for a second one that day
  title: string;
  body: string;
  roles: string[];             // admin and management see everything
  href?: string;               // the page Show me opens
  guide?: string;              // a page guide ("guide:/hospital/lab") or a walkthrough id ("soap-note")
};

const CLINIC = ["doctor", "nurse", "receptionist", "ops", "physiotherapist"];

export const WHATS_NEW: NewThing[] = [
  { date: "2026-12-19.5", title: "Full, some items, or part payment", roles: ["cashier", "finance", "receptionist"], href: "/hospital/billing", guide: "guide:/hospital/billing",
    body: "Receive now asks what the patient is paying: Full payment, Only some items, or Part payment. With Only some items, untick what they are not taking today; the rest stays to pay. The bills list shows which items are to pay and which are paid, and the receipt says Part payment or Paid in full." },
  { date: "2026-12-19.4", title: "Gynaecology queue on the OB-GYN page", roles: ["doctor", "nurse", "receptionist", "ops"], href: "/hospital/mch", guide: "guide:/hospital/mch",
    body: "Antenatal and Gynaecology are now two buttons at the top of OB-GYN and antenatal, each with how many are waiting. Press one to see its queue. Everything is done there: vitals, doctor, results and discharge. Your computer opens on the one you used last." },
  { date: "2026-12-19.4", title: "All clinics on one list", roles: ["doctor", "nurse", "receptionist", "ops"], href: "/hospital/specialist", guide: "specialist-clinic",
    body: "Specialist Clinics now has All clinics: everybody in any clinic today, with the clinic's name beside them. Press a clinic to see only its patients. Visits left open from earlier days are no longer mixed in; they are on Queue & Flow." },
  { date: "2026-12-19.3", title: "Wrong drug given? Correct it", roles: ["pharmacist", "pharm_tech", "cashier", "doctor"], href: "/hospital/pharmacy", guide: "guide:/hospital/pharmacy",
    body: "Open the prescription and press Wrong drug or amount? Change what was given. Pick the right drug or quantity, or say it should not have been given at all. It now works for ward drugs too. The stock and the bill follow. If it was paid, the cashier is told what to refund or collect, and the doctor is told." },
  { date: "2026-12-19.2", title: "Direct sale at the pharmacy", roles: ["pharmacist", "pharm_tech", "cashier"], href: "/hospital/pharmacy", guide: "dispensing",
    body: "Press Direct sale or prescription on the Dispensing page. Sell to a customer from outside with just a name, or pick any patient, private, HMO or staff, and add their medicines. The cashier takes the money, then you dispense as usual." },
  { date: "2026-12-19.2", title: "Vaccine prices put right", roles: ["receptionist", "cashier", "nurse", "ops"], href: "/hospital/immunisation", guide: "guide:/hospital/immunisation",
    body: "Vaccines given together are now charged as one item, as the hospital always has. A newborn pays 10,000 naira for BCG, hepatitis B and polio. The front desk sees the vaccines due and can change them before billing. A child already on another visit now reaches the cashier too." },
  { date: "2026-12-19", title: "Edit or remove a medicine you prescribed", roles: ["doctor", "nurse", "pharmacist", "pharm_tech"], href: "/hospital/queue", guide: "soap-note",
    body: "Wrong medicine or dose? It is listed where you prescribe: the Prescribe and Orders tabs, the plan of the note and the patient page. Press Edit or Remove. The pharmacy is told and the bill follows. If some was already given, it is Stop instead." },
  { date: "2026-12-19", title: "Enter is a new line in the SOAP note", roles: ["doctor", "physiotherapist"], guide: "soap-note",
    body: "Enter now always starts a new line in the box you are in. To move without the mouse, press the ` key just above Tab: it goes to the next section, S, O, A, P. Tab goes to the next box and Shift+Tab goes back." },
  { date: "2026-12-19", title: "Antenatal: first visit or follow-up", roles: ["receptionist", "cashier", "ops", "nurse"], href: "/hospital/front-desk",
    body: "The front desk now picks Antenatal: first visit or Antenatal: follow-up, and the bill takes the right price. The price shows before the ticket is issued." },
  { date: "2026-12-18.8", title: "The antenatal register is filled", roles: ["doctor", "nurse"], href: "/hospital/mch", guide: "antenatal-queue",
    body: "Every pregnancy from the old system is there, with its visits, blood tests, risks, delivery and baby. Press a mother to open her panel: record the visit, correct anything, order tests and prescribe. Four lists show who is pregnant now, due soon, late for a visit or at risk." },
  { date: "2026-12-18.8", title: "Antenatal patients on three queues", roles: ["doctor", "nurse", "receptionist", "ops"], href: "/hospital/mch", guide: "antenatal-queue",
    body: "Check a mother in for Antenatal as before. She is on the main queue, the Gynaecology queue and the antenatal queue, and it is the same visit on all three." },
  { date: "2026-12-18.7", title: "Prices brought up to date", roles: ["receptionist", "cashier", "finance", "hmo", "ops"],
    body: "About 180 services were charging patients who pay for themselves more than the hospital's own price, for example the paediatrician and circumcision. They are now at the price used up to December. Finance can change any of them on the Fee Schedule." },
  { date: "2026-12-18.7", title: "Old HMOs switched off", roles: ["receptionist", "cashier", "finance", "hmo", "ops"], href: "/hospital/hmo", guide: "guide:/hospital/hmo",
    body: "HMOs not billed in 2026 are no longer offered. The front desk is told when a patient was on one, so they ask who pays now. The HMO team finds them under Switched off and can switch one on again." },
  { date: "2026-12-18.6", title: "Card renewal every 3 years", roles: ["receptionist", "cashier", "ops"], href: "/hospital/patients?view=cards", guide: "guide:/hospital/patients",
    body: "When a patient who pays for themselves has a card that is out or nearly out, the front desk sees it under their name. Press Renew card and type the new number: the fee goes to the cashier and the old numbers stay. Card renewals on Patient Registry lists everybody due." },
  { date: "2026-12-18.6", title: "Stores show only stock in date", roles: ["lab", "nurse", "pharmacist", "physiotherapist", "store", "radiology"], href: "/hospital/stores", guide: "dept-stock",
    body: "In stock lists what is on the shelf and not expired, and only that counts in the value. Everything else is kept under Expired or finished. When a new delivery comes, press Receive there and the item is back in stock." },
  { date: "2026-12-18.6", title: "Remove a lab test", roles: ["lab_senior"], href: "/hospital/lab", guide: "lab-remove-test",
    body: "Open the test and press Remove test beside its order number. Choose why. The test and its results leave the patient's record, and an unpaid charge comes off the bill. Once the bill is paid, the cashier voids the receipt first." },
  { date: "2026-12-18.6", title: "Senior Lab Attendant role", roles: ["admin"], href: "/admin/users", guide: "user-access",
    body: "Only people with this role, admin and management can remove a lab test. On User Access open the person, tick Senior Lab Attendant and save; they sign in again to get it." },
  { date: "2026-12-18.6", title: "Finance pages without expired stock", roles: ["finance", "accountant", "auditor"], href: "/finance/books/stock", guide: "finance-stock",
    body: "Every stock figure in Roy Books is now stock in date only. Expired batches are under Batches & expiry, Expired (history). Press Prepare the write-off there to take them out of the ledger: a second person approves it." },
  { date: "2026-12-18.5", title: "Type lab results with the arrow keys", roles: ["lab"], href: "/hospital/lab", guide: "guide:/hospital/lab",
    body: "In a result, type the first value, press the down arrow and you are on the next one. The up arrow goes back. No mouse needed." },
  { date: "2026-12-18.5", title: "Lab stock used for patients", roles: ["lab"], href: "/hospital/stores/lab?view=uses", guide: "guide:/hospital/lab",
    body: "Press Stock used for patients at the top of the Laboratory page: every item the tests used, how many, for which patient, and what is left. It can be saved to Excel." },
  { date: "2026-12-18.5", title: "Find a patient by date of birth", roles: ["radiology", "receptionist", "cashier", "lab", "nurse"], href: "/hospital/radiology", guide: "guide:/hospital/radiology",
    body: "Patients with the same name? Scancare's walk-in registration has a Date of birth box, and every match shows its date of birth. In any patient search you can also type the date, such as Ade Bola 12/05/1990." },
  { date: "2026-12-18.5", title: "Scancare Marketing role", roles: ["admin"], href: "/admin/users", guide: "user-access",
    body: "On User Access, choose Scancare Marketing for the people in charge of the doctors' rebates. The Scancare pages are ticked for them; untick or add any page." },
  { date: "2026-12-18.4", title: "Read the uploaded notes on the patient's record", roles: ["doctor", "nurse", "pharmacist", "receptionist", "admin"], href: "/hospital/patients", guide: "guide:/hospital/patients",
    body: "Open the patient in Patients (PCE): Uploaded notes is at the top of the Cover Sheet and of the Notes tab. Press one to read the page there, enlarge it or go to the next. Doctors see the same list under Notes in the consultation." },
  { date: "2026-12-18.3", title: "Send a patient to another clinic", roles: ["doctor", "nurse", "receptionist", "pharmacist", "cashier"], href: "/hospital/queue", guide: "guide:/hospital/queue",
    body: "The patient saw the GP and must see the physician today? Press Send to clinic on the queue, or Send to another clinic in the consultation. The visit and its number stay the same. Nobody ends the visit or registers the patient again." },
  { date: "2026-12-18.3", title: "Dispense for a physician who writes on paper", roles: ["pharmacist"], href: "/hospital/pharmacy", guide: "guide:/hospital/pharmacy",
    body: "Today's physician and specialist patients are at the top of Dispensing. Press Enter prescription, type what the sheet says, then dispense and sign as usual, private or HMO. Open the sheet shows the page if it was uploaded." },
  { date: "2026-12-18.3", title: "Upload the doctor's note", roles: ["nurse", "receptionist", "pharmacist", "doctor"], href: "/hospital/queue", guide: "guide:/hospital/queue",
    body: "The doctor wrote on paper? Press Upload note on the patient's queue row, or Upload doctor's note in their visit, and choose the scanned page from the computer. It is kept on that visit, and the pharmacy can open it at once." },
  { date: "2026-12-18.2", title: "Modify any earlier note", roles: ["doctor", "nurse", "physiotherapist"], guide: "note-addendum",
    body: "Open the patient's Notes and press Modify on any note, also one that says From Hope. Any doctor can, and a nurse on a nurses' note. Save and sign, and the note is signed by you. What it said before is kept." },
  { date: "2026-12-18.2", title: "Check the price before payment", roles: ["pharmacist"],
    body: "For a private patient, press To give beside the drug. Roy shows what one sells for, what the patient pays, the cost and the stock. Press Price is right, or type the right price and save: the bill follows, and it becomes the drug's price." },
  { date: "2026-12-18.2", title: "Only medicines in stock are given out", roles: ["pharmacist", "cashier", "doctor", "nurse"],
    body: "A medicine with none on the shelf in date cannot be billed over the counter, dispensed or issued to a ward. The search names it under Not in stock. Doctors still find it, marked not in stock. If the pharmacy has it, they receive it or correct its count and date in Inventory." },
  { date: "2026-12-18.2", title: "Paying privately means our own medicine price", roles: ["pharmacist", "cashier", "hmo", "finance"],
    body: "An HMO patient who pays for a visit themselves now pays Royan's price for medicines, not the HMO's. When the HMO pays, nothing changes." },
  { date: "2026-12-18.2", title: "Only stock you can sell", roles: ["pharmacist"], href: "/hospital/pharmacy/inventory", guide: "guide:/hospital/pharmacy/inventory",
    body: "Inventory now shows only drugs on the shelf and in date. The rest is under Expired or finished. If a drug is there but the pack has a later date, open it, then Stock, and correct the date: it can be sold again at once." },
  { date: "2026-12-18.2", title: "Selling prices corrected, and easy to change", roles: ["pharmacist", "finance"], href: "/hospital/pharmacy/inventory", guide: "guide:/hospital/pharmacy/inventory",
    body: "Prices now come from the batch in stock with the furthest expiry date. Open a drug and press Change price, or type the new price when you receive stock. Please look through Prices to confirm on the Unit costs tab." },
  { date: "2026-12-18.2", title: "Signed means settled", roles: ["hmo", "pharmacist"], href: "/hospital/hmo", guide: "guide:/hospital/hmo",
    body: "When the patient signs, the claim is done: nobody confirms it again. Visits they did not sign for before are offered on the same form, and one signature covers those they agree to." },
  { date: "2026-12-18.2", title: "No more marking services covered", roles: ["hmo", "pharmacist", "lab", "radiology", "cashier"],
    body: "What is on the HMO's list is covered. If a service is not on it, Roy says Ring the HMO desk first. If they say yes, give it or enter the result: that counts as covered. If no, press Patient pays." },
  { date: "2026-12-18.2", title: "HMO bills have their own tab", roles: ["cashier", "finance", "hmo", "auditor"], href: "/hospital/billing?tab=claims", guide: "guide:/hospital/billing",
    body: "Bills is what patients pay. HMO Claims is what the HMOs pay, outpatient or inpatient: not signed yet, signed, or all, with the total owed. The search works on both." },
  { date: "2026-12-18.2", title: "Failed postings are tried again", roles: ["finance"], href: "/finance/books/close",
    body: "What did not reach Roy Books is tried again every hour, and Retry all does it now. What stays on the list says what it needs." },
  { date: "2026-12-18.2", title: "Finish a note you left", roles: ["doctor", "physiotherapist"], href: "/hospital/queue", guide: "note-addendum",
    body: "A note is saved as you write it. If you stop before signing, it waits under Notes to finish, at the top of Queue & Flow and of your dashboard, on any computer. Visits with no note are listed there too. Press Finish the note and it opens where you left it." },
  { date: "2026-12-18.2", title: "Add an addendum to any note", roles: ["doctor", "nurse", "physiotherapist"], guide: "note-addendum",
    body: "Every note now has Add addendum: in the consultation, Past visits, the patient's record and the bed panel. It works on another doctor's note and on notes from Hope. Yours goes under the note with your name and the time." },
  { date: "2026-12-18.2", title: "Oxygen on the patient's bill", roles: ["nurse", "doctor", "cashier", "finance"], href: "/hospital/queue?kind=ipd", guide: "guide:/hospital/queue?kind=ipd",
    body: "Open the admitted patient and press Oxygen. Type how long it was used and who asked for it. It is on the running bill and the invoice at once. If a note says oxygen was given and the bill has none, Roy asks you." },
  { date: "2026-12-18.2", title: "A specialist's visit on the bill", roles: ["nurse", "doctor", "cashier", "finance"], href: "/hospital/queue?kind=ipd", guide: "guide:/hospital/queue?kind=ipd",
    body: "When a consultant comes to see an admitted patient, press Specialist's visit, choose the specialty and type their name. The fee goes on the bill of the stay." },
  { date: "2026-12-18.2", title: "Meals and other services for admitted patients", roles: ["nurse", "doctor", "cashier", "finance"], href: "/hospital/queue?kind=ipd", guide: "guide:/hospital/queue?kind=ipd",
    body: "Meals ticks breakfast, lunch or dinner for the day. Service or item adds anything else a doctor asked for, from the price list: suctioning, nebulisation, a catheter." },
  { date: "2026-12-18.2", title: "The nursing fee adds itself", roles: ["nurse", "cashier", "finance", "hmo"], href: "/hospital/billing", guide: "guide:/hospital/billing",
    body: "The daily nursing fee is now on the bill of every admitted patient, one for each night, with nobody typing it. An HMO with no agreed price for nursing pays it inside the room, so it is left out. The cashier can stop it or charge it for one stay." },
  { date: "2026-12-18", title: "Ending a consultation", roles: ["doctor", "physiotherapist"], href: "/hospital/queue", guide: "guide:/hospital/queue",
    body: "End consultation really ends it. With nothing left to give or pay, the patient leaves the queue at once. You can end without a note: Roy asks you first." },
  { date: "2026-12-18", title: "Waiting for results", roles: ["doctor", "nurse", "physiotherapist"], href: "/hospital/queue", guide: "guide:/hospital/queue",
    body: "When tests are still out, the doctor presses Waits for results (the patient stays) or Returns for results (the patient goes home and comes back). The queue shows how many are back. Resume consultation carries on with the same visit." },
  { date: "2026-12-18", title: "Change a signed note freely", roles: ["doctor", "nurse", "physiotherapist"], guide: "note-addendum",
    body: "Open your note and press Modify this note. Change any part, even one line, and save. The reason is optional. What it said before is kept." },
  { date: "2026-12-18", title: "Diagnosis beside the patient", roles: ["doctor", "nurse", "physiotherapist"], href: "/hospital/queue", guide: "guide:/hospital/queue",
    body: "Press a patient on the queue: the side panel shows the diagnosis, and Open the notes and continue takes you straight into the consultation." },
  { date: "2026-12-18", title: "The queue starts fresh every day", roles: CLINIC, href: "/hospital/queue", guide: "guide:/hospital/queue",
    body: "Queue & Flow holds today's patients, and the numbers start again from 1 each morning. Older visits that still owe money or wait for a result are under the yellow line at the top." },
  { date: "2026-12-18", title: "Who pays, the same on every queue", roles: [...CLINIC, "lab", "radiology", "pharmacist", "hmo"],
    body: "Every queue now shows the HMO's name, as the front desk chose it. An HMO patient who pays for a visit themselves still shows the HMO, with paying privately beside it. If the HMO shown is wrong, the front desk corrects it with Change who pays." },
  { date: "2026-12-18", title: "Dressing and circumcision", roles: ["receptionist", "ops"], href: "/hospital/front-desk", guide: "guide:/hospital/front-desk",
    body: "Dressing is now a visit type: choose it, then major or minor. Circumcision and dressings are also found in the Consultation search, with their prices." },
  { date: "2026-12-18", title: "Order several tests at once", roles: ["lab"], href: "/hospital/lab", guide: "guide:/hospital/lab",
    body: "Press Order tests, choose the patient, add every test, then order them together. They go on one bill." },
  { date: "2026-12-18", title: "OPD or IPD, and search by date", roles: ["lab"], href: "/hospital/lab", guide: "guide:/hospital/lab",
    body: "Each row shows whether the patient is outpatient or inpatient, with the ward and bed. From and To on the order queue show every test of those days, finished ones too." },
  { date: "2026-12-18", title: "OPD or IPD on the worklist", roles: ["radiology"], href: "/hospital/radiology", guide: "guide:/hospital/radiology",
    body: "Each study shows whether the patient is outpatient or inpatient, with the ward and bed, and who pays." },
  { date: "2026-12-18", title: "Paper prescriptions", roles: ["pharmacist"], href: "/hospital/pharmacy", guide: "guide:/hospital/pharmacy",
    body: "Paper prescription is for patients on admission only: choose from the list of those in a bed. Add another drug adds the next one." },
  { date: "2026-12-18", title: "Broken bottles", roles: ["pharmacist"], href: "/hospital/pharmacy/inventory", guide: "guide:/hospital/pharmacy/inventory",
    body: "Open the drug, take the quantity out of its batch and choose Broken as the reason, so the shelf and Roy agree." },
  { date: "2026-12-18", title: "Monthly billing has its own tab", roles: ["cashier", "finance", "auditor"], href: "/hospital/billing", guide: "guide:/hospital/billing",
    body: "It shows what is on every tab and what is still to pay. Press a patient to see their visits, bills and payments, then Generate the bill for the month." },
  { date: "2026-12-18", title: "One visit, one bill", roles: ["cashier", "finance"], href: "/hospital/billing", guide: "cashier-payment",
    body: "A visit billed in parts is one row. Receive joins the unpaid parts into one bill, and Invoice prints the whole visit." },
  { date: "2026-12-18", title: "Cash, POS or Transfer: choose every time", roles: ["cashier", "finance"], href: "/hospital/billing", guide: "cashier-payment",
    body: "The method is no longer filled in as Cash. Saved the wrong one? Press Change beside the payment, on End of day or on the patient's card, and choose the right one. The books follow." },
  { date: "2026-12-18", title: "Fee Schedule lists every service", roles: ["finance"], href: "/admin/fee-schedule", guide: "fee-schedule",
    body: "Search any service, circumcision and dressings included, and change its price. Services with no price are at the top, with how often each has been asked for. Please fill these in: they cannot be charged until you do." },
];

export const LATEST_UPDATE = WHATS_NEW[0].date;

/** The changes that touch this person's work, newest first. */
export function whatsNewFor(roles: string[] | null | undefined): NewThing[] {
  const have = new Set((roles ?? []).map((r) => r.toLowerCase()));
  const all = have.has("admin") || have.has("management");
  return WHATS_NEW.filter((n) => all || n.roles.some((r) => have.has(r)));
}
