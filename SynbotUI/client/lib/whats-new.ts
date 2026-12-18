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
  { date: "2026-12-18", title: "The Enter key in the SOAP note", roles: ["doctor", "physiotherapist"], guide: "soap-note",
    body: "Enter now goes to the next section: S, O, A, P. For the next box inside a section press Tab, Alt and the down arrow, or the Next box button. Shift and Enter starts a new line." },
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
  { date: "2026-12-18", title: "Claims to confirm", roles: ["hmo"], href: "/hospital/hmo", guide: "guide:/hospital/hmo",
    body: "Once the patient has signed, the claim waits on the HMO Desk under Signed, to confirm. A form not signed yet stays here too and no longer holds the patient on the queue." },
];

export const LATEST_UPDATE = WHATS_NEW[0].date;

/** The changes that touch this person's work, newest first. */
export function whatsNewFor(roles: string[] | null | undefined): NewThing[] {
  const have = new Set((roles ?? []).map((r) => r.toLowerCase()));
  const all = have.has("admin") || have.has("management");
  return WHATS_NEW.filter((n) => all || n.roles.some((r) => have.has(r)));
}
