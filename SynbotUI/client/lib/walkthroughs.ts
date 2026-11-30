/**
 * Task walkthroughs — Tier 2 of in-app training.
 *
 * The role tour (tour-config.ts) answers "where are my pages". These answer
 * "how do I do this", which is the harder question and the one the SOAP note
 * actually raises. They are invoked on demand from a "Show me how" control, not
 * forced on first login.
 *
 * ANCHORING: steps target a `data-tour-id` attribute rather than a CSS class or
 * DOM path, so a restyle cannot silently break a walkthrough. A step whose
 * anchor is missing from the page degrades to a plain explanation rather than
 * pointing at nothing — the content still teaches, it just cannot highlight.
 */

export type WalkthroughStep = {
  title: string;
  body: string;
  /** `data-tour-id` of the element to highlight. Omit for a plain step. */
  anchor?: string;
  /** Optional route to move to before showing this step. */
  navigateTo?: string;
  /**
   * What the learner should do here.
   *
   * "click"   — the highlighted control is safe to press. The step advances
   *             when they actually press it, so the walkthrough is driven by
   *             doing rather than by reading and clicking Next.
   * "observe" — default. Look, do not press. Used where the control commits
   *             something (signing, verifying, dispensing) and pressing it
   *             during training would write to a real record.
   */
  action?: "click" | "observe";
  /**
   * Marks a control that commits an irreversible clinical action. Renders the
   * spotlight amber instead of blue and states plainly not to press it now.
   * Always pair with action: "observe".
   */
  caution?: boolean;
  /** Short imperative shown under the body, e.g. "Open the Notes tab". */
  cue?: string;
};

export type Walkthrough = {
  id: string;
  title: string;
  /** One line, shown in the training menu. */
  summary: string;
  /** Roles this is offered to. Undefined = everyone. */
  roles?: string[];
  /** Route where the "Show me how" control appears. */
  homeRoute?: string;
  estMinutes: number;
  steps: WalkthroughStep[];
};

// Copy rule: each step title says what to do; the body says where, what to
// press and what happens next, in one or two short sentences. Keep a reason only
// when it changes behaviour (safety, medico-legal, duplicates). Name controls
// exactly as they appear on screen. Roy's chat guide
// (backend/src/knowledge/roy_feature_guide.md) describes the same tasks; keep the
// two in step.
//
// Shape (Oct 2026): most walkthroughs follow ONE PATIENT through a department -
// how that team receives the patient, serves them and hands them on - moving
// across the pages involved (navigateTo). The visit order they teach is Royan's:
// front desk -> vitals -> doctor -> cashier -> lab / Scancare / pharmacy ->
// discharge. Anything that writes to a real record stays observe-only.
export const WALKTHROUGHS: Walkthrough[] = [
  // ───────────────────────────────────────────────────────────────────────────
  {
    id: "journey-hospital",
    title: "Follow a patient through Royan",
    summary: "One visit, end to end: front desk, vitals, doctor, cashier, lab, Scancare, pharmacy, discharge - and where it lands in the books.",
    roles: ["management", "admin"],
    homeRoute: "/executive",
    estMinutes: 6,
    steps: [
      {
        title: "The patient arrives at the Front Desk",
        body: "The desk searches for the patient (or registers them), chooses the payer - Private or HMO - picks a doctor who is on seat today and issues a queue ticket.",
        navigateTo: "/hospital/front-desk",
        anchor: "frontdesk-rooms",
        action: "observe",
        cue: "Each morning the desk puts every doctor in a consulting room here.",
      },
      {
        title: "Vitals, then the doctor",
        body: "On Queue & Flow the patient waits for vitals; the nurse records them and the patient moves to Ready for doctor. Nobody pays before seeing the doctor.",
        navigateTo: "/hospital/queue",
        anchor: "queue-stages",
        action: "click",
        cue: "Click a stage to see who is waiting there",
      },
      {
        title: "The consultation",
        body: "The doctor sees the patient on My Dashboard, writes the SOAP note with an ICD-10 diagnosis, and orders lab tests, scans and drugs from the Orders tab.",
        navigateTo: "/hospital/doctor",
        anchor: "doctor-my-patients",
        action: "observe",
        cue: "A doctor's patients for today.",
      },
      {
        title: "The cashier",
        body: "After the doctor the patient pays for the consultation and what was ordered. HMO patients pay only for what the HMO team marked not covered.",
        navigateTo: "/hospital/billing",
        anchor: "billing-bills-tab",
        action: "observe",
        cue: "Every bill, paid or owing.",
      },
      {
        title: "Lab, Scancare and pharmacy",
        body: "Once the bill is paid, the lab takes the sample, Scancare does the scan and the pharmacy dispenses. Results come back to the doctor as the printed Scancare report.",
        navigateTo: "/hospital/lab",
        anchor: "lab-worklist",
        action: "observe",
        cue: "The lab's order queue.",
      },
      {
        title: "HMO patients",
        body: "The HMO Desk checks what each HMO covers before the claims form goes out; the patient signs the form on the signature pad.",
        navigateTo: "/hospital/hmo",
        anchor: "hmo-desk-tab",
        action: "observe",
        cue: "Today's HMO patients.",
      },
      {
        title: "Discharge and the books",
        body: "The patient leaves from Done - pay & discharge on the queue. Every bill, payment, HMO claim and dispensed drug has already posted to Roy Books; the Executive Overview shows the day.",
        navigateTo: "/executive",
      },
    ],
  },

  // ───────────────────────────────────────────────────────────────────────────
  {
    id: "find-register-patient",
    title: "Serving a patient at the front desk",
    summary: "Put doctors in rooms, find or register the patient, check them in to a doctor, answer pharmacy approvals.",
    roles: ["receptionist", "ops", "nurse", "admin", "management"],
    homeRoute: "/hospital/front-desk",
    estMinutes: 4,
    steps: [
      {
        title: "Before the first patient: doctors to rooms",
        body: "As each doctor arrives, click Assign a doctor next to a room on Consulting rooms today and type their name. Only doctors on seat are offered at check-in.",
        navigateTo: "/hospital/front-desk",
        anchor: "frontdesk-rooms",
        action: "observe",
        cue: "Assign a doctor next to each room.",
      },
      {
        title: "A patient walks in: search first",
        body: "Type the name, phone number or MRN. Most patients are already here, with records from as far back as 2016.",
        anchor: "frontdesk-search",
        action: "click",
        cue: "Click in the search box",
      },
      {
        title: "Not found? Try another spelling, then New patient",
        body: "Try a different spelling or the phone number first - a duplicate record splits the patient's history in two. Only then click New patient at the top, register them, and come back to check them in.",
      },
      {
        title: "Choose payer, doctor and priority",
        body: "Pick the visit type and the Payer: Private, or HMO / Insurance (the card number fills from their record). Choose the doctor - each shows their room and how many are waiting - then the Priority and the complaint.",
        anchor: "frontdesk-doctor",
        action: "click",
        cue: "Click to see the doctors on seat",
      },
      {
        title: "Click Register Encounter & Issue Ticket",
        body: "The patient goes on the queue with a number and appears on the chosen doctor's dashboard. If the button reads Already on the queue, they are already checked in today.",
        anchor: "frontdesk-register",
        action: "observe",
        caution: true,
        cue: "This creates a real registration. Look, then come back.",
      },
      {
        title: "Where the patient goes next",
        body: "Vitals with the nurse, then the doctor. They pay at the cashier after the doctor, not here. Display board at the top shows the waiting room their number and room.",
      },
      {
        title: "Pharmacy approvals",
        body: "When the pharmacy asks the desk to approve a drug it appears under Pharmacy approvals waiting: tick to approve, cross to reject.",
        anchor: "frontdesk-approvals",
        action: "observe",
        cue: "Requests from the pharmacy land here.",
      },
    ],
  },

  // ───────────────────────────────────────────────────────────────────────────
  {
    id: "journey-nurse",
    title: "Serving a patient as a nurse",
    summary: "Take the patient's vitals, send them to the doctor, and look after admissions and the nursing record.",
    roles: ["nurse", "ops", "admin", "management"],
    homeRoute: "/hospital/queue",
    estMinutes: 3,
    steps: [
      {
        title: "Find the patients waiting for vitals",
        body: "Queue & Flow lists today's outpatients by stage. Waiting for vitals is your list; the front desk's check-ins land here.",
        navigateTo: "/hospital/queue",
        anchor: "queue-stages",
        action: "click",
        cue: "Click Waiting for vitals",
      },
      {
        title: "Click Vitals on the patient",
        body: "It opens the vitals form. Nothing is saved until you press Save & Confirm Vitals.",
        anchor: "queue-vitals",
        action: "click",
        cue: "Click Vitals",
      },
      {
        title: "Save & Confirm Vitals",
        body: "Fill in what you measured and save. The doctor sees the vitals in the consultation at once, and the patient moves to Ready for doctor.",
      },
      {
        title: "Send the patient to the doctor",
        body: "The patient's chosen doctor sees them on My Dashboard. If no doctor was chosen at the desk, Doctor on the patient's row assigns one.",
      },
      {
        title: "Admissions and the ward",
        body: "When a doctor requests an admission it appears at the Nursing Station. On Wards & Beds pick a free bed and Confirm Admission; Free Bed after discharge.",
        navigateTo: "/hospital/nurse",
      },
      {
        title: "The nursing record",
        body: "Open a patient for Notes, Vitals, Flowsheet, Fluid Balance, Care Plans and MAR. Show me how inside the record walks you through it.",
      },
    ],
  },

  // ───────────────────────────────────────────────────────────────────────────
  {
    id: "journey-doctor",
    title: "Seeing a patient as a doctor",
    summary: "From your dashboard to the note, orders, the cashier and the results - one patient end to end.",
    roles: ["doctor", "admin", "management"],
    homeRoute: "/hospital/doctor",
    estMinutes: 5,
    steps: [
      {
        title: "Your patients for today",
        body: "My patients shows today's appointments, the patients checked in to you, results to review and who you have finished. The nurse's vitals are already recorded.",
        navigateTo: "/hospital/doctor",
        anchor: "doctor-my-patients",
        action: "observe",
        cue: "Begin next to a patient opens the consultation.",
      },
      {
        title: "Click Begin",
        body: "The consultation opens: Summary, Vitals, Results, Notes, Orders, Prescribe and Referral. Read the vitals first.",
      },
      {
        title: "Write the note",
        body: "Notes: Subjective, Objective, Assessment, Plan. Each section stays open while you type; Continue moves you on. Add diagnosis searches in words and fills the ICD-10 code. The note's own Show me how covers it in detail.",
      },
      {
        title: "Order what the patient needs",
        body: "Orders: Order Lab Test, Order Radiology, Order Medication, Book Surgery. An HMO patient shows what their HMO covers at the top; Request HMO approval asks for a service it does not.",
        anchor: "consult-orders-tab",
        action: "click",
        cue: "Click Orders",
      },
      {
        title: "End the consultation",
        body: "End consultation sends the patient on: they pay at the cashier, then go to lab, Scancare or the pharmacy. End - see again with results brings them back to you when the results are in.",
        anchor: "consult-end",
        action: "observe",
        caution: true,
        cue: "This moves the patient on. Look, do not press during training.",
      },
      {
        title: "Review the results",
        body: "Returned results show on My Dashboard and in the consultation's Results tab, each with View report - the printable Scancare report sheet.",
        anchor: "consult-results-tab",
        action: "click",
        cue: "Click Results",
      },
      {
        title: "Open a result as the printed report",
        body: "View report shows the result with the patient's details on the Scancare letterhead; Print prints it. Print all lab results gives the visit on one sheet.",
        anchor: "view-report",
        action: "click",
        cue: "Click View report",
      },
    ],
  },

  // ───────────────────────────────────────────────────────────────────────────
  {
    id: "soap-note",
    title: "Writing a SOAP note",
    summary: "Fill each section, add a diagnosis, order from the Plan, then sign.",
    roles: ["doctor", "admin", "management"],
    homeRoute: "/hospital/queue",
    estMinutes: 5,
    steps: [
      {
        title: "Work through the four sections",
        body:
          "Subjective, Objective, Assessment and Plan. Every section is open to write in; a section stays open while you type, and Continue to the next section moves you on when you are ready.",
        anchor: "soap-stepper",
        action: "observe",
        cue: "Click any section in this bar to jump to it.",
      },
      {
        title: "Fill in the Chief Complaint",
        body:
          "Type the main complaint in Chief Complaint. History of Presenting Complaint and Review of Systems are optional. Continue to Objective when you are done.",
        anchor: "soap-chief-complaint",
        action: "observe",
        cue: "Type the complaint here.",
      },
      {
        title: "Insert phrases with the template button",
        body:
          "Click the template button on a section, tick the phrases you want, and insert them. Your own templates are listed above the shared ones.",
        anchor: "soap-template-subjective",
        action: "click",
        cue: "Click the template button",
      },
      {
        title: "Fill the blanks before inserting",
        body:
          "A phrase with a blank shows a box to type in; a phrase with a choice shows a dropdown. Fill them, insert, and edit the text in the note as normal.",
      },
      {
        title: "Record the examination",
        body:
          "Write general findings here, then each system below. Click Findings for templates by organ system, or All systems Negative for a normal review.",
        anchor: "soap-objective-general",
        action: "observe",
        cue: "General findings first, then each system below.",
      },
      {
        title: "Add a diagnosis by searching in words",
        body:
          "Click Add diagnosis and type the condition, for example 'malaria'. Pick the match and the ICD-10 code fills in automatically. You never type a code.",
        anchor: "soap-add-diagnosis",
        action: "click",
        cue: "Click Add diagnosis",
      },
      {
        title: "A note needs a diagnosis to be signed",
        body:
          "You can write the Plan at any time, but the note cannot be signed until Assessment has at least one diagnosis. A plan without a recorded diagnosis is a clinical and medico-legal gap.",
        anchor: "soap-plan-section",
        action: "observe",
        cue: "Plan: what you will do, plus orders.",
      },
      {
        title: "Place orders from the Plan",
        body:
          "Choose Medication, Allergy, Immunisation, Lab, Radiology or Procedure, and pick from the catalogue. Orders are held with the note and sent only when you sign.",
        anchor: "soap-order-bar",
        action: "click",
        cue: "Click any order type to open its dialog",
      },
      {
        title: "Sign the note",
        body:
          "Click Sign note. The note saves first, then the orders are sent. After signing, nobody can edit the note, including administrators. Corrections are made with an addendum.",
        anchor: "soap-sign-button",
        action: "observe",
        caution: true,
        cue: "Signing locks the note permanently and sends the orders.",
      },
    ],
  },

  // ───────────────────────────────────────────────────────────────────────────
  {
    id: "note-addendum",
    title: "Correcting a signed note",
    summary: "Add an addendum: click Amend, write the correction and a reason, sign it.",
    roles: ["doctor", "nurse", "admin", "management"],
    homeRoute: "/hospital/queue",
    estMinutes: 2,
    steps: [
      {
        title: "Signed notes cannot be edited",
        body:
          "Nobody can edit or delete a signed note, including administrators and IT. To correct one, you add an addendum beneath it.",
      },
      {
        title: "Click Amend on the note",
        body:
          "Find the signed note and click Amend. This opens the addendum. The original note is not changed.",
        anchor: "note-amend-button",
        action: "click",
        cue: "Click Amend",
      },
      {
        title: "Write the correction and a short reason",
        body:
          "Write the correction, then a one-line reason, for example 'wrong dose recorded' or 'result received after signing'. Click Sign addendum.",
        anchor: "addendum-reason",
        action: "observe",
        cue: "One line is enough.",
      },
      {
        title: "The addendum appears under the original",
        body:
          "Both show together, with your name and the time on the addendum. You can add more than one addendum to the same note.",
      },
    ],
  },

  // ───────────────────────────────────────────────────────────────────────────
  {
    id: "personal-template",
    title: "Creating your own template",
    summary: "Save phrases you write often as a template, then insert them with one click.",
    roles: ["doctor", "admin"],
    homeRoute: "/hospital/queue",
    estMinutes: 3,
    steps: [
      {
        title: "Open the template button on the section",
        body:
          "Click Template on the section you are writing. On Subjective and Objective it is a menu: choose Note templates.",
        anchor: "soap-template-subjective",
        action: "click",
        cue: "Click Template",
      },
      {
        title: "Click New template",
        body:
          "New template is at the bottom left of the template window. Nothing is saved until you click Save template.",
        anchor: "note-template-new",
        action: "click",
        cue: "Click New template",
      },
      {
        title: "Name it",
        body:
          "Use a name you will recognise in the list, for example 'Routine antenatal review'.",
        anchor: "note-template-name",
        action: "observe",
        cue: "Type a name here.",
      },
      {
        title: "Write one phrase per line, in the right section",
        body:
          "There is a box for Subjective, Objective, Assessment and Plan; fill only the ones you need. Each line becomes a phrase you can tick. Type ?? where a detail changes per patient. Use what I've written in this section copies in the text from your note.",
        anchor: "note-template-phrases",
        action: "observe",
        cue: "One line = one phrase. ?? = a blank to fill per patient.",
      },
      {
        title: "Keep it private or share it",
        body:
          "Leave Share with other doctors off and only you see it. Turn it on and every doctor can use it, but only you can change it.",
      },
      {
        title: "Click Save template",
        body:
          "It appears at the top of your template list, marked Yours, in each section you wrote phrases for. Select it and use Edit or Delete to change it later. Notes already written with it are not affected.",
        anchor: "note-template-save",
        action: "observe",
        cue: "Click Save template when you are ready.",
      },
    ],
  },

  // ───────────────────────────────────────────────────────────────────────────
  {
    id: "cashier-payment",
    title: "Serving a patient at the cashier",
    summary: "The patient comes from the doctor: take the payment, print the receipt, release the services, handle HMO not-covered items.",
    roles: ["cashier", "finance", "admin", "management"],
    homeRoute: "/hospital/billing",
    estMinutes: 3,
    steps: [
      {
        title: "Find the patient's bill",
        body: "The patient comes to you after the doctor. Bills lists every bill; the consultation and everything ordered are on it - Royan's and, separately, Scancare's.",
        navigateTo: "/hospital/billing",
        anchor: "billing-bills-tab",
        action: "click",
        cue: "Click Bills",
      },
      {
        title: "Open the bill",
        body: "Click the patient's bill. It shows each service, what the HMO covers (if any), what the patient owes and what is paid.",
      },
      {
        title: "Record Payment",
        body: "The amount owed is filled in. Choose Cash, POS, Transfer or Card and save, then Receipt or Print Invoice for the patient. Once paid, lab, Scancare and the pharmacy can serve them.",
        anchor: "billing-record-payment",
        action: "observe",
        caution: true,
        cue: "This records real money. Look, do not press during training.",
      },
      {
        title: "Part payment",
        body: "If the patient can only pay part and must be seen now, Release services lets lab, scan and pharmacy go ahead; the balance stays on their account.",
      },
      {
        title: "HMO patients",
        body: "An HMO visit's bill shows What the HMO covers. A service the HMO team marked not covered is the patient's to pay here; Request HMO approval asks the HMO team to get it approved instead.",
        anchor: "hmo-services-check",
        action: "observe",
        cue: "Only on an HMO patient's bill.",
      },
      {
        title: "Corrections",
        body: "A discount is requested here and approved by an administrator. A wrong bill is voided with a reason; its orders can then be billed again.",
      },
    ],
  },

  // ───────────────────────────────────────────────────────────────────────────
  {
    id: "hmo-services",
    title: "Serving an HMO patient",
    summary: "Check what the HMO covers, answer approval requests, and get the claims form signed and checked.",
    roles: ["hmo", "finance", "admin", "management"],
    homeRoute: "/hospital/hmo",
    estMinutes: 3,
    steps: [
      {
        title: "Today's HMO patients",
        body: "HMO Desk lists every HMO patient on the queue: where they are, what was ordered and what the pharmacy has given.",
        navigateTo: "/hospital/hmo",
        anchor: "hmo-desk-tab",
        action: "click",
        cue: "Click HMO Desk",
      },
      {
        title: "Open the patient",
        body: "Click the patient. Their card number, diagnosis, drugs, bills and the claims form are on one panel.",
      },
      {
        title: "Mark what the HMO covers",
        body: "Under Services - what the HMO covers, mark each service Covered or Not covered. Not covered moves it to the patient to pay; it is held at lab, scan or pharmacy until paid and stays off the claim. Unmarked, the HMO pays in full.",
        anchor: "hmo-services-check",
        action: "observe",
        cue: "Covered / Not covered on each service.",
      },
      {
        title: "Answer approval requests",
        body: "When the doctor or cashier requests approval for a not-covered service, ask the HMO, then record HMO approved with the authorisation code (it goes back on the claim) or HMO declined (the patient pays).",
      },
      {
        title: "The claims form",
        body: "Open Royan claims form prints the visit's claim. The patient signs on the signature pad; then I have checked the claims form.",
      },
    ],
  },

  // ───────────────────────────────────────────────────────────────────────────
  {
    id: "lab-verify",
    title: "Serving a patient in the lab",
    summary: "From the doctor's order to the sample, the result, verification and the printed report.",
    roles: ["lab", "admin", "management"],
    homeRoute: "/hospital/lab",
    estMinutes: 4,
    steps: [
      {
        title: "The order arrives",
        body: "Order Queue: a doctor's order appears as soon as it is placed. STAT and urgent orders sort to the top.",
        navigateTo: "/hospital/lab",
        anchor: "lab-worklist",
        action: "click",
        cue: "Click Order Queue",
      },
      {
        title: "Lab stock lives in the department store",
        body:
          "The Lab stock button opens the Laboratory's own store — reagents, test strips and consumables. You receive deliveries, record what a run used, count the shelf and write off expired stock there. It is the same stock finance sees in Roy Books.",
        anchor: "lab-stock-button",
        action: "observe",
        cue: "Click Lab stock to open the Laboratory store.",
      },
      {
        title: "Find the patient's order",
        body: "Type the patient's name, the test or the order number, then click the order to open it.",
        anchor: "lab-order-status",
        action: "click",
        cue: "Click in the search box",
      },
      {
        title: "Take and receive the sample",
        body: "Collect Specimen, then Receive Specimen (Reject Specimen if it is unusable). A private patient who has not paid is held - send them to the cashier first.",
      },
      {
        title: "Open the Result tab",
        body: "The test's lines are already there - investigation, units and normal range from its template.",
        anchor: "lab-result-tab",
        action: "click",
        cue: "Click Result",
      },
      {
        title: "Type only the values",
        body: "Enter the observed value on each line and Save Result. Values outside the range print in red. Edit lines unlocks the lines for an exception.",
        anchor: "lab-result-lines",
        action: "observe",
        cue: "One value per line.",
      },
      {
        title: "Click Verify & Authenticate to release the result",
        body:
          "A result is not visible to the requesting doctor until it is verified. Check the values before you verify. If a verified result is wrong, use Amend Result; the original stays on record.",
        anchor: "lab-verify-button",
        action: "observe",
        caution: true,
        cue: "Verifying releases the result to the doctor. Do not verify a real result during training.",
      },
      {
        title: "The printed report",
        body: "View report shows the result on the Scancare report sheet with the patient's details; Print prints it for the patient.",
        anchor: "view-report",
        action: "click",
        cue: "Click View report",
      },
      {
        title: "Critical values",
        body: "Turnaround & Critical flags values outside the critical range. Phone the requesting doctor as well; the flag does not replace the call.",
        anchor: "lab-result-entry",
        action: "click",
        cue: "Click Turnaround & Critical",
      },
    ],
  },

  // ───────────────────────────────────────────────────────────────────────────
  {
    id: "scancare-report",
    title: "Serving a patient at Scancare",
    summary: "From the doctor's request (or a walk-in) to the scan, the pre-filled report, verification and the printed report.",
    roles: ["radiology", "admin", "management"],
    homeRoute: "/hospital/radiology",
    estMinutes: 4,
    steps: [
      {
        title: "The request arrives",
        body: "Worklist shows the studies doctors have ordered. A patient who comes straight to Scancare is registered with Walk-in study.",
        navigateTo: "/hospital/radiology",
        anchor: "radiology-worklist-tab",
        action: "click",
        cue: "Click Worklist",
      },
      {
        title: "Do the scan",
        body: "Open the study: Schedule, then Start Scan. A private patient who has not paid is held - send them to the cashier (or Billing & cashier here) first.",
      },
      {
        title: "The report is already written",
        body: "The Report tab opens with Scancare's standard report for that study and this patient's indication. Fill in every ___ (measurements) and change what differs; Common phrases for this study adds a phrase with one click.",
        anchor: "radiology-report-text",
        action: "observe",
        cue: "Fill the ___ blanks for this patient.",
      },
      {
        title: "Save, then verify",
        body: "Save Report, then Verify & Finalize. A finalized report can only be corrected with Amend Report; the original stays on record.",
        anchor: "radiology-verify-button",
        action: "observe",
        caution: true,
        cue: "Verifying finalizes the report. Do not verify a real report during training.",
      },
      {
        title: "The printed report",
        body: "View report (print) shows the scan on the Scancare report sheet; Print prints it for the patient. The doctor sees the same report.",
        anchor: "view-report",
        action: "click",
        cue: "Click View report",
      },
    ],
  },

  // ───────────────────────────────────────────────────────────────────────────
  {
    id: "dispensing",
    title: "Serving a patient at the pharmacy",
    summary: "The prescription arrives, you check it, dispense what the doctor prescribed and keep stock right.",
    roles: ["pharmacist", "admin", "management"],
    homeRoute: "/hospital/pharmacy",
    estMinutes: 4,
    steps: [
      {
        title: "The prescription arrives",
        body: "Prescriptions: anything a doctor prescribes appears here at once. To Dispense lists what is waiting.",
        navigateTo: "/hospital/pharmacy",
        anchor: "pharmacy-queue",
        action: "click",
        cue: "Click Prescriptions",
      },
      {
        title: "Open the patient's prescription",
        body: "It opens on Dispense. Drug, dose, route and frequency are exactly as the doctor chose them.",
      },
      {
        title: "Check what is filled in",
        body: "The quantity the doctor prescribed and the drug's unit price are already filled in. Keep Auto (FEFO) for the batch, change the quantity for a part supply, and tick Counselling given.",
        anchor: "pharmacy-dispense-form",
        action: "observe",
        cue: "Check, do not retype.",
      },
      {
        title: "Ask about allergies: an empty list is not a clear patient",
        body:
          "No allergy history came across from the old system. An empty allergy list means nobody recorded one; it does not mean the patient has none. Ask, and record any allergy you find.",
      },
      {
        title: "Click Dispense",
        body: "Stock is taken from the batch and the dispensing posts to the books. An allergy or interaction warning stops you first; Override & Dispense records your reason.",
        anchor: "pharmacy-dispense-button",
        action: "observe",
        caution: true,
        cue: "This gives out real stock. Look, do not press during training.",
      },
      {
        title: "Held prescriptions",
        body: "A private patient who has not paid is held - send them to the cashier first. A drug the HMO team marked not covered is held until the patient pays or the HMO approves it.",
      },
      {
        title: "Keep stock right",
        body: "Inventory Workspace shows live stock, batches, expiry dates and low-stock flags; the Reorder plan says what to order.",
        anchor: "pharmacy-inventory-link",
        action: "click",
        cue: "Click Inventory Workspace",
      },
    ],
  },

  // ───────────────────────────────────────────────────────────────────────────
  {
    id: "nursing-record",
    title: "The nursing record and observation chart",
    summary: "Record vitals, write notes, and read the patient's full nursing history.",
    roles: ["nurse", "admin", "management"],
    homeRoute: "/hospital/nursing",
    estMinutes: 3,
    steps: [
      {
        title: "Record vitals on the Vitals tab",
        body:
          "Click Vitals, then Record Vitals. Once saved, the vitals appear in the doctor's consultation immediately; there is nothing else to send.",
        anchor: "nursing-vitals-tab",
        action: "click",
        cue: "Click Vitals",
      },
      {
        title: "Read the full history on the Notes tab",
        body:
          "Click Notes. It shows every nursing note for this patient across every visit, including notes from the old system.",
        anchor: "nursing-notes-tab",
        action: "click",
        cue: "Click Notes",
      },
      {
        title: "Write your note and click Save note",
        body:
          "Type your observation in your own words. Nursing notes do not have to follow the Subjective-Objective-Assessment-Plan order. Nothing is saved until you click Save note.",
        anchor: "nursing-note-input",
        action: "observe",
        cue: "You can type here. Nothing is saved until you click Save note.",
      },
      {
        title: "Use the Flowsheet for hourly observations",
        body:
          "Click Flowsheet for the hourly observation chart, grouped by day. Fluid Balance, Care Plans and MAR each have their own tab.",
        anchor: "nursing-flowsheet-tab",
        action: "click",
        cue: "Click Flowsheet",
      },
      {
        title: "Correct a signed note with an addendum",
        body:
          "A signed nursing note cannot be edited. Click Amend on it and add a correction. Both versions stay visible, each with a name on it.",
      },
    ],
  },

  // ───────────────────────────────────────────────────────────────────────────
  // Finance — Roy Books. These were missing: finance had no "Show me how" at all.
  {
    id: "roy-books-tour",
    title: "Find your way around Roy Books",
    summary: "What each tab in the finance books is for — Control Tower, Billing, Receivables, Stock, the ledger and the statements.",
    roles: ["finance", "accountant", "admin", "management"],
    homeRoute: "/finance/books",
    estMinutes: 3,
    steps: [
      {
        title: "Control Tower is the finance home",
        body:
          "This first tab is the dashboard: today's revenue, what patients and HMOs owe, cash collected and the revenue-by-month chart. Everything else is a tab across the top of this bar.",
        anchor: "books-nav-control-tower",
        navigateTo: "/finance/books",
        action: "observe",
        cue: "This is the tab you are on now.",
      },
      {
        title: "Billing & Cashier — take a payment",
        body:
          "Billing & Cashier is where the cashier finds a patient's bill, takes the payment and prints the receipt. It opens inside the books, so you stay in finance.",
        anchor: "books-nav-billing",
        action: "observe",
        cue: "Click it when you want to bill or take a payment.",
      },
      {
        title: "Receivables — who owes you",
        body:
          "Receivables lists every patient and every HMO with a balance. Open an HMO to see all the patients under it and each one's account.",
        anchor: "books-nav-sales",
        action: "observe",
      },
      {
        title: "Stock — what is on the shelves and in the books",
        body:
          "Stock shows pharmacy and every department store: what is on the shelf, what it is worth, what has expired, and every movement. The next walkthrough, 'Receive, use and count stock', covers it in full.",
        anchor: "books-nav-stock",
        action: "observe",
      },
      {
        title: "Journals & Ledger, and the Statements",
        body:
          "Journals & Ledger is every posting behind the numbers — each bill, payment and stock movement writes one. Financial Statements gives the Trial Balance, P&L and Balance Sheet from those postings.",
        anchor: "books-nav-ledger",
        action: "observe",
      },
      {
        title: "That is the shape of the books",
        body:
          "Purchases & Payables (suppliers), Banking, Report Center, Fixed Assets, Close & Controls and Setup each have their own tab. Open any of them the same way.",
        anchor: "books-nav-statements",
        action: "observe",
      },
    ],
  },

  // Department / finance stock — teaches the Adjust panel the user found unclear.
  {
    id: "dept-stock",
    title: "Receive, use and count stock",
    summary: "How a department store works: add an item, record what happened to it (received, used, counted, expired), and put the store in the books.",
    roles: ["finance", "accountant", "admin", "management", "pharmacist", "nurse", "lab", "store"],
    homeRoute: "/hospital/stores",
    estMinutes: 4,
    steps: [
      {
        title: "Open a store",
        body:
          "Department Stores is its own folder in the sidebar. The Overview lists every store — Laboratory, Immunisation, Urology, Ward, Theatre and so on — each as a card with what is on its shelves, what has expired, and whether it is in the books. Click a store (or its sidebar entry) to open it.",
        navigateTo: "/hospital/stores",
        action: "observe",
        cue: "Click a store card, or a store under Department Stores in the sidebar.",
      },
      {
        title: "Add an item to the store",
        body:
          "Inside a store, Add item records something new on the shelf: the item, its batch, when it was made and when it expires, how many there are and the unit cost. Use it when a product is on the shelf but not yet in the system.",
        anchor: "stock-add-item",
        navigateTo: "/hospital/stores/immunisation",
        action: "observe",
        cue: "Click Add item to open the form.",
      },
      {
        title: "Open an item to record a change",
        body:
          "Each item on the shelf is a card in this grid. Click one to open its panel — Detail, Stock (its batches), Pricing, Trend, Bin card and Adjust / Receive. 'Adjust' does not only mean 'fix a mistake': it is where you record anything that happened — a delivery came in, stock was used, you counted the shelf, or something expired.",
        anchor: "store-item-grid",
        action: "observe",
        cue: "Click any item card here, then open its Adjust / Receive tab.",
      },
      {
        title: "Say what happened",
        body:
          "In the panel, 'What happened' is the key choice. Received adds a delivery to the shelf. Used / issued takes stock off. Counted sets the shelf to the number you counted. Expired or Damaged writes stock off. Enter the quantity and a short reason, then Save movement.",
        anchor: "stock-move-type",
        action: "observe",
        cue: "This is inside the Adjust panel — pick what happened, then Save movement.",
      },
      {
        title: "Expired stock sits on its own",
        body:
          "Anything past its expiry date is pulled out into this red 'Expired stock' list at the bottom of the store. Click a row to write it off (Adjust › Expired) or, if the date was wrong, correct it (Adjust › Received with the right expiry). Clearing this list is part of counting a store.",
        anchor: "store-expired",
        action: "observe",
        cue: "Click any row here to write it off or fix its date.",
      },
      {
        title: "Running low? Prompt a reorder",
        body:
          "An item at or below its reorder level shows a 'Prompt reorder' button on its card. Press it to raise a request on the store's reorder queue; when the stock arrives you Receive it against a supplier, and — if the store is in the books — that receipt becomes a supplier bill in Roy Books automatically, so nothing is counted twice.",
        anchor: "store-item-grid",
        action: "observe",
        cue: "A low item's card shows a 'Prompt reorder' button.",
      },
      {
        title: "Put the store in the books",
        body:
          "This 'In the books' tile tells you whether the store's value is in the accounts. A store starts off NOT in the books. Once it has been counted and the expired stock written off, finance presses 'Put in the books' in Roy Books › Stock. From then on every movement posts a journal automatically, so the shelf and the accounts always agree.",
        anchor: "store-kpis",
        action: "observe",
        cue: "The 'In the books' status shows in this metric row.",
      },
    ],
  },

  // Pharmacy inventory — the card page had no walkthrough (P16).
  {
    id: "pharmacy-inventory",
    title: "Keep pharmacy stock right",
    summary: "Add and refill drugs, receive deliveries with batch and dates, read the demand trend, and act on the reorder and expiry alerts.",
    roles: ["pharmacist", "admin", "management"],
    homeRoute: "/hospital/pharmacy/inventory",
    estMinutes: 4,
    steps: [
      {
        title: "The headline numbers are shortcuts",
        body:
          "The cards across the top are live: how many drugs you hold, the stock value, Critical and Warning items, what is expiring soon and reorders waiting. Each card is clickable — Critical jumps to the critical items, Expiring Soon opens the expired list, Pending Reorders opens the reorder queue.",
        navigateTo: "/hospital/pharmacy/inventory",
        anchor: "inventory-kpis",
        action: "observe",
        cue: "Click a card to go straight to what it counts.",
      },
      {
        title: "Find a drug",
        body:
          "The Stock tab shows every drug as a card — what is on hand, how many batches and the nearest expiry. Filter by category or risk tier, or search by name. Trending, Replenishment, Expired and Report are the other tabs.",
        anchor: "inventory-tabs",
        action: "observe",
        cue: "Stock, Trending, Replenishment, Expired, Report.",
      },
      {
        title: "Add a new drug",
        body:
          "Add Drug registers a drug the catalogue does not have yet, with its first batch — quantity, unit cost, when it was made and when it expires. Start typing a name you already stock and it offers to restock that one instead of creating a duplicate.",
        anchor: "inventory-add-drug",
        action: "observe",
        cue: "Click Add Drug to open the form.",
      },
      {
        title: "Refill a drug you already have",
        body:
          "Each drug is a card in this grid. On a card, press Refill — it opens the drug straight on Receive Stock. Enter the new batch, quantity and dates; 'Fill from last delivery' copies the supplier and price from the last one. The shelf and the books update together.",
        anchor: "inventory-stock-grid",
        action: "observe",
        cue: "Each card here has a Refill button.",
      },
      {
        title: "Read the demand trend",
        body:
          "Click a drug card to open it, then open the Trend tab. It charts how much has gone out over 30 days, 90 days or a full year, so you can see demand building before the drug runs out.",
        anchor: "inventory-stock-grid",
        action: "observe",
        cue: "Open a drug card, then its Trend tab.",
      },
      {
        title: "Reorder and expiry",
        body:
          "A drug below its reorder level shows a Reorder button on its card that raises a replenishment request. Expired stock is pulled onto its own Expired tab — write it off there. Vaccines are counted in the Immunisation department store, not here; the Vaccines filter links across to it.",
        anchor: "inventory-stock-grid",
        action: "observe",
        cue: "Low drugs show a Reorder button on their card.",
      },
    ],
  },

  // Fee Schedule / pricing — new emphasis after the pricing work (P15/P16).
  {
    id: "fee-schedule",
    title: "Set prices and doctors' fees",
    summary: "Set the consultation price per specialty and each doctor's fee, the registration charge and the pay-first rule — and understand the one-off services table.",
    roles: ["admin", "finance", "management"],
    homeRoute: "/admin/fee-schedule",
    estMinutes: 3,
    steps: [
      {
        title: "Consultation prices, one row per specialty",
        body:
          "This table sets what the front desk charges for a consultation in each specialty — a first visit, a follow-up, and how many days still count as a follow-up. Type a new figure in a row and press Save on that row; the cashier and the books use it straight away.",
        navigateTo: "/admin/fee-schedule",
        anchor: "fee-specialty-table",
        action: "observe",
        cue: "Edit a price in a row, then press that row's Save button.",
      },
      {
        title: "Doctors inherit their specialty's fee",
        body:
          "This is the Doctors table. Each doctor's specialty is matched from their staff record; the fee boxes show that specialty's price greyed in. Leave them blank to charge the specialty price — it keeps up if the price changes later. Type a fee only where a doctor charges differently, then press Save on that row; that fee then goes on the bill instead.",
        anchor: "fee-doctors-table",
        action: "observe",
        cue: "Blank = the specialty price; type + Save to override one doctor.",
      },
      {
        title: "Doctors appear from HR",
        body:
          "You never add a doctor here by hand — they appear in this table automatically once registered in HR with the doctor role. Set their specialty in HR and the matched fee follows.",
        anchor: "fee-doctors-table",
        action: "observe",
      },
      {
        title: "Registration charge and pay-first",
        body:
          "Here at the top you set the new-patient registration charge (type the amount and Save) and, beside it, whether lab, scan and pharmacy wait for payment — the pay-first rule. 'Upload price list' loads many specialty prices from a spreadsheet at once.",
        anchor: "fee-reg-payfirst",
        action: "observe",
        cue: "Set the registration amount and the pay-first rule here.",
      },
      {
        title: "The 'Other services' table",
        body:
          "This card explains the table right below it: it is only for one-off services you price by hand — a dressing, a medical report, a certificate. It is empty until you add one, and that is normal. Lab, scan and drug prices live on their own pages, not here.",
        anchor: "fee-other-services",
        action: "observe",
      },
    ],
  },

  // Human Resources — the page had no walkthrough.
  {
    id: "hr-overview",
    title: "Run Human Resources",
    summary: "The six HR tabs — overview, staff directory, timesheets, shift roster, leave and payroll — and where each number comes from.",
    roles: ["hr", "admin", "management"],
    homeRoute: "/hr",
    estMinutes: 3,
    steps: [
      {
        title: "Everything HR in six tabs",
        body:
          "Human Resources reads what staff record in their own workspace — clock-ins, leave requests, hours — so the numbers here are live, not re-keyed. The six tabs run left to right: Overview, Staff directory, Timesheets, Shift roster, Leave and Payroll.",
        anchor: "hr-tabs",
        navigateTo: "/hr",
        action: "observe",
        cue: "The tabs are along the top of the page.",
      },
      {
        title: "Overview — today at a glance",
        body:
          "Click the Overview tab. It shows who is on seat, hours so far, who is on leave, and anything needing a decision. Click any person on this page to open their full record.",
        anchor: "hr-tab-overview",
        action: "click",
        cue: "Click the Overview tab.",
      },
      {
        title: "Staff directory — the people",
        body:
          "Click Staff directory. It lists every staff record — role, department, contact and status. To add someone new, use 'Add staff record' at the top right (HR and admin only).",
        anchor: "hr-tab-directory",
        action: "click",
        cue: "Click the Staff directory tab.",
      },
      {
        title: "Timesheets — hours worked",
        body:
          "Click Timesheets. These are the hours each person recorded from their workspace clock, by day and week. HR can correct an entry here, and the total feeds payroll.",
        anchor: "hr-tab-timesheets",
        action: "click",
        cue: "Click the Timesheets tab.",
      },
      {
        title: "Shift roster",
        body:
          "Click Shift roster to see who is rostered when. An approved leave shows here automatically.",
        anchor: "hr-tab-shifts",
        action: "click",
        cue: "Click the Shift roster tab.",
      },
      {
        title: "Leave — approve or decline",
        body:
          "Click Leave. These are the requests staff raised from their workspace. Approve or decline each one here; an approved leave then shows on the roster and the overview.",
        anchor: "hr-tab-leave",
        action: "click",
        cue: "Click the Leave tab.",
      },
      {
        title: "Payroll — what everyone is paid",
        body:
          "Click Payroll. It builds each period's run from the hours and the staff records and posts the cost to Roy Books. Accounting reviews it before anyone is paid.",
        anchor: "hr-tab-payroll",
        action: "click",
        cue: "Click the Payroll tab.",
      },
    ],
  },

  // Clinical Follow-up module (gated). Plain steps for now; the work-queue anchors arrive with Phases 2–4.
  {
    id: "clinical-followup",
    title: "Clinical Follow-up",
    summary: "Track investigations to final results, know when a patient is ready for call-back, record contact, and manage stents.",
    homeRoute: "/clinical-followup",
    estMinutes: 2,
    steps: [
      {
        title: "A module you are granted, not a role",
        body:
          "Clinical Follow-up is switched on per person on the User Access page. Even an administrator only sees it once it is turned on for their account, and the server checks that on every request — so the page and its data are never reachable without the grant.",
        navigateTo: "/clinical-followup",
        action: "observe",
      },
      {
        title: "The follow-up queues",
        body:
          "These tiles are the queues. An episode is one planned follow-up that depends on several investigations. It stays in 'Waiting' until EVERY required test is finalised and authenticated — a single pending test keeps the patient out of the call-back queue. When the last result is final, it moves to 'Ready' on its own. Use 'New follow-up' (top right) to start one.",
        anchor: "cf-stats",
        action: "observe",
        cue: "Waiting and Ready counts show here; the tiles below are the stents.",
      },
      {
        title: "Early contact, on the record",
        body:
          "If a clinician must reach the patient before all results are in, they can override — but it asks for a reason and records who did it and when, and it does not pretend the outstanding tests are done.",
        action: "observe",
      },
      {
        title: "Ureteral stents",
        body:
          "Click 'Stent registry' to switch from follow-ups to the stents. Each stent is kept with its side, size, insertion and planned removal date; the tiles above flag stents due soon and overdue so none is forgotten. An exchange keeps the old stent's history rather than overwriting it.",
        anchor: "cf-view-toggle",
        action: "click",
        cue: "Click the Stent registry button.",
      },
    ],
  },
];

export function getWalkthroughsForRole(role: string): Walkthrough[] {
  return WALKTHROUGHS.filter((w) => !w.roles || w.roles.includes(role));
}

/** Every walkthrough any of these roles may use (a person with several roles gets them all). */
export function getWalkthroughsForRoles(roles: string[]): Walkthrough[] {
  const have = new Set(roles.map((r) => r.toLowerCase()));
  return WALKTHROUGHS.filter((w) => !w.roles || w.roles.some((r) => have.has(r)));
}

export function getWalkthroughsForRoute(route: string, role: string): Walkthrough[] {
  return getWalkthroughsForRole(role).filter((w) => w.homeRoute === route);
}

export function getWalkthroughById(id: string): Walkthrough | undefined {
  return WALKTHROUGHS.find((w) => w.id === id);
}
