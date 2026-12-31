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
  /** Instead of an anchor: the words on the control ("Refresh"), or "table:Queue #" for the table with that column. */
  find?: string;
  /** A tab to open before showing this step, by its words. Only ever a tab: looking, never saving. */
  reveal?: string;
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
  // ───────────────────────────────────────────────────────────────────────────
  {
    id: "journey-hospital",
    title: "Follow a patient through Royan",
    summary: "One visit, end to end: front desk, vitals, paying for the consultation, the doctor, paying for what was ordered, lab, Scancare, pharmacy, discharge - and where it lands in the books.",
    roles: ["management", "admin"],
    homeRoute: "/executive",
    estMinutes: 7,
    steps: [
      {
        title: "The patient arrives at the Front Desk",
        body: "The desk finds the patient (or registers them), picks the Visit type - doctor consultation, specialist clinic, antenatal, immunization, procedure, lab test only or scan only - and the Payer: Private, HMO / Insurance or RHS (Staff). The fee for the chosen doctor or clinic shows before the ticket is issued.",
        navigateTo: "/hospital/front-desk",
        anchor: "frontdesk-visit-type",
        action: "observe",
        cue: "The visit type decides what the front-desk bill holds.",
      },
      {
        title: "Vitals, then the consultation is paid",
        body: "On Queue & Flow the nurse takes vitals. A private outpatient then pays for the consultation at the cashier before the doctor can call them in - the queue shows Pay first at cashier. Emergencies, HMO, RHS and admitted patients are never held.",
        navigateTo: "/hospital/queue",
        anchor: "queue-stages",
        action: "click",
        cue: "Click a stage to see who is waiting there",
      },
      {
        title: "The consultation",
        body: "The doctor sees the patient on My Dashboard, writes the SOAP note with a diagnosis, and orders lab tests, scans, drugs or a procedure. Anyone can press Prompt on the queue to call the doctor to a waiting patient.",
        navigateTo: "/hospital/doctor",
        anchor: "doctor-my-patients",
        action: "observe",
        cue: "A doctor's patients for today.",
      },
      {
        title: "The patient pays for what was ordered",
        body: "Lab, Scancare and the pharmacy only serve a private patient once their bill is paid. HMO and RHS patients pay only for what the HMO desk marked not covered. Each cashier closes the day on End of day.",
        navigateTo: "/hospital/billing",
        anchor: "billing-bills-tab",
        action: "observe",
        cue: "Every bill, paid or owing.",
      },
      {
        title: "Lab, Scancare and pharmacy",
        body: "The lab takes the sample, Scancare does the scan and the pharmacy dispenses. A critical result raises a red alert on the doctor's and ward nurse's screens at once; a verified result can be emailed to the patient.",
        navigateTo: "/hospital/lab",
        anchor: "lab-worklist",
        action: "observe",
        cue: "The lab's order queue.",
      },
      {
        title: "Admission, theatre, clinics",
        body: "A doctor's admission request waits on the Nursing Station until a nurse chooses a ward and bed. Theatre runs its own board for the day, and each specialist clinic has its own queue, as do immunization and antenatal.",
      },
      {
        title: "Discharge and the books",
        body: "The doctor drafts the discharge summary from the visit and discharges. Every bill, payment, HMO claim and dispensed drug has already posted to Roy Books; this page shows the day, revenue by department and payer, and where the stock went.",
        navigateTo: "/executive",
        anchor: "exec-revenue-payers",
        action: "observe",
        cue: "Revenue by department and payer.",
      },
    ],
  },

  // ───────────────────────────────────────────────────────────────────────────
  {
    id: "find-register-patient",
    title: "Serving a patient at the front desk",
    summary: "Put doctors in rooms, find or register the patient, choose the visit type and payer, see the fee, check them in, and send them to vitals and the cashier.",
    roles: ["receptionist", "ops", "nurse", "admin", "management"],
    homeRoute: "/hospital/front-desk",
    estMinutes: 6,
    steps: [
      {
        title: "Before the first patient: doctors to rooms",
        body: "As each doctor arrives, click Assign a doctor next to a room on Consulting rooms today and type their name. Only doctors on seat are offered at check-in; a green dot shows who is signed in to Roy right now.",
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
        body: "Try a different spelling or the phone number first - a duplicate record splits the patient's history in two. Only then click New patient at the top, register them, and come back to check them in. A new patient pays the registration fee on their first visit.",
      },
      {
        title: "An emergency? One button",
        body: "Click the red Emergency button and Call the team now. No name is needed: every team and every doctor on seat is called, the patient goes on the inpatient queue and nothing waits for payment. Who the patient is and what happened can be filled in later on the emergency board.",
        anchor: "desk-emergency",
        action: "observe",
      },
      {
        title: "Booked patients",
        body: "Booked today lists the patients with an appointment who are not in yet. Check in opens their visit with their doctor and room and bills the consultation.",
        anchor: "frontdesk-booked",
        action: "observe",
        cue: "Check in is all a booked patient needs.",
      },
      {
        title: "Pick the visit type",
        body: "Doctor consultation, Specialist clinic (then choose the clinic - its own fee applies), Antenatal first visit or follow-up (each has its own price), Immunization, Procedure (then pick from the short list, e.g. circumcision or wound dressing), Lab test only or Scan only. You never pick tests, scans or vaccines here: the lab, Scancare or the nurse add them.",
        anchor: "frontdesk-visit-type",
        action: "observe",
        cue: "What the patient came for decides the bill.",
      },
      {
        title: "Choose the payer",
        body: "Private, HMO / Insurance (the membership number fills from their record - correct it if the card differs) or RHS (Staff) for Royan, Placeware and Scancare staff schemes. HMO and RHS bills go to the scheme at its own prices, so the patient is not held at the cashier.",
      },
      {
        title: "Choose the doctor and see the fee",
        body: "Each doctor shows their room, how many are waiting and their consultation fee. To pay at the cashier shows the total before you issue the ticket. + Visiting consultant or outside procedure adds a typed-in charge with its fee.",
        anchor: "frontdesk-doctor",
        action: "click",
        cue: "Click to see the doctors on seat",
      },
      {
        title: "Click Register Encounter & Issue Ticket",
        body: "The patient goes on the queue with a number. Ticket Issued tells you where they go next: for a private patient, Send the patient to the cashier before the doctor - Print invoice gives them the bill. If the button reads Already on the queue, they are checked in today.",
        anchor: "frontdesk-register",
        action: "observe",
        caution: true,
        cue: "This creates a real registration. Look, then come back.",
      },
      {
        title: "Lab-only and scan-only patients",
        body: "They go on the Sent from the front desk list at the Laboratory or Scancare, where the attendant adds the tests or scans and sends them to the cashier. No registration or consultation is charged.",
      },
      {
        title: "Inpatients",
        body: "Choosing Inpatient Admission as the care setting raises an admission request automatically: the patient goes to the IPD queue to wait for a bed, not to OPD.",
      },
      {
        title: "A patient is unhappy? Log a complaint",
        body: "Log a complaint records it for Quality Assurance with the patient, what it is about and the priority. QA is told at once and answers within 2 days for high priority.",
        anchor: "frontdesk-complaint",
        action: "click",
        cue: "Click Log a complaint to see the form (Cancel closes it)",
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
    summary: "Take vitals, send the patient on (paying first where needed), prompt a doctor, answer critical alerts and admit patients to a ward and bed.",
    roles: ["nurse", "ops", "admin", "management"],
    homeRoute: "/hospital/queue",
    estMinutes: 5,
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
        title: "Save & Confirm Vitals, then the cashier",
        body: "The doctor sees the vitals at once. A private outpatient whose consultation is not paid shows Pay first at cashier: send them to pay, and the doctor can call them in once it is paid. HMO, RHS, emergency and admitted patients go straight on.",
      },
      {
        title: "Call the doctor to a patient: Prompt",
        body: "Prompt on the patient's row sends the doctor a pop-up: patient waiting, urgent result, needs attention or other. Choose the doctor and how - in the app, SMS or email - and their answer (Coming now, In 10 min, Seen, Can't come) pops up for you.",
        anchor: "queue-prompt",
        action: "observe",
        cue: "Prompt is on each patient's row.",
      },
      {
        title: "A red alert: a critical result",
        body: "When the lab marks a result critical, a red pop-up appears on whatever page you are on, with a chime: the patient, the ward and bed, and the values. Press I have seen this (add what you are doing about it). Remind me in 5 min only hides it for five minutes.",
      },
      {
        title: "Admit a patient: choose ward and bed",
        body: "A doctor's admission request waits on the Nursing Station (and at the top of the IPD queue). Choose ward & bed: pick the ward, then a room and bed with its nightly price. Choosing the bed admits the patient and starts the room charge.",
        navigateTo: "/hospital/nurse",
      },
      {
        title: "Patients on the ward",
        body: "On Wards & Beds click a bed for the patient's panel: the nursing record (vitals, notes, the day's flowsheet, care plans, MAR), Doctor's notes, Prescribe, Prompt doctor, orders and discharge.",
      },
      {
        title: "The nursing record",
        body: "Open a patient for Notes, Vitals, Flowsheet, Fluid Balance, Care Plans and Drug chart. Show me how inside the record walks you through it.",
      },
      {
        title: "Move, bill and send home",
        body: "At the bottom of the bed's panel: Move to another bed (any free bed, any ward) and Discharge patient. Bill for this stay so far shows the nights, the daily nursing fee, drugs given out and what the ward added (oxygen, meals, a specialist's visit); Generate bill puts it on a bill. Discharge bills the rest by itself and waits until the patient's part is paid.",
      },
    ],
  },

  // ───────────────────────────────────────────────────────────────────────────
  {
    id: "journey-doctor",
    title: "Seeing a patient as a doctor",
    summary: "From your dashboard to the note, orders, results, critical alerts, prompts and the discharge summary - one patient end to end.",
    roles: ["doctor", "admin", "management"],
    homeRoute: "/hospital/doctor",
    estMinutes: 6,
    steps: [
      {
        title: "Your patients for today",
        body: "My patients shows today's appointments, the patients checked in to you, results to review and who you have finished. A private patient can be called in once their consultation is paid; the nurse's vitals are already recorded.",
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
        body: "Notes: Subjective, Objective, Assessment, Plan. Add diagnosis searches in words and fills the ICD-10 code. The note's own Show me how covers it in detail.",
      },
      {
        title: "Order what the patient needs",
        body: "Orders: Order Lab Test, Order Radiology, Order Medication, Book Surgery (priced procedures from the fee schedule are listed first). An HMO patient shows what their HMO covers; Request HMO approval asks for a service it does not.",
        anchor: "consult-orders-tab",
        action: "click",
        cue: "Click Orders",
      },
      {
        title: "End the consultation",
        body: "Press End consultation, then Yes, end it. Nothing has to be prescribed or ordered first. The panel closes, and the cashier, lab or pharmacy carry on. Waits for results brings the patient back to you when every result is in. To add something later, open the visit and press Resume consultation.",
        anchor: "consult-end",
        action: "observe",
        caution: true,
        cue: "This moves the patient on. Look, do not press during training.",
      },
      {
        title: "Results come to you",
        body: "My investigations on the Workstation and Results to review on My Dashboard show results back and tests still out (chase after 7 days). A normal result also lands in your inbox as Result back.",
        anchor: "consult-results-tab",
        action: "click",
        cue: "Click Results",
      },
      {
        title: "Critical results and prompts pop up",
        body: "A critical result is a red pop-up with a chime on whatever page you are on: press I have seen this. A nurse's or desk's Prompt is a card in the corner that does not block your screen: answer Coming now, In 10 min, Seen or Can't come with one tap.",
      },
      {
        title: "Open a result as the printed report",
        body: "View report shows the result on the letterhead; Print prints it, and Email to patient sends it as a PDF once it is verified.",
        anchor: "view-report",
        action: "click",
        cue: "Click View report",
      },
      {
        title: "Discharge with a summary",
        body: "Every discharge box has Draft from this visit: it writes the summary from the notes, results, procedures and medicines. Fill in the [to complete] parts (condition at discharge, follow-up) or delete them - discharge is refused until you do. Print discharge summary on the visit story gives the PDF.",
      },
    ],
  },
  // ───────────────────────────────────────────────────────────────────────────
  {
    id: "emergency",
    title: "An emergency, from the first minute",
    summary: "Call everyone with one button, see who is coming, ask for what is needed, and fill in the details once it settles.",
    homeRoute: "/hospital/emergency",
    estMinutes: 3,
    steps: [
      {
        title: "Press Emergency, then Call the team now",
        body: "The red button is on the Front Desk, the Nursing Station, this page and every patient's record. It opens a small window where nothing has to be filled in. With no name, a record is opened as UNKNOWN with the time, to be named later. The patient goes on the inpatient queue at once, waiting for a bed, and their panel opens on the side.",
        navigateTo: "/hospital/emergency",
        anchor: "desk-emergency",
        action: "click",
        cue: "Click Emergency to see the window. Call the team now calls everybody for real, so press Cancel while you are learning.",
      },
      {
        title: "Say if you are coming",
        body: "Every doctor on seat and every team that is in gets a card with a sound, whatever page they are on. On my way shows your name, so the team knows who to expect. A doctor on seat who is not signed in is listed with a phone number.",
        anchor: "emergency-answer",
      },
      {
        title: "Fill in what you learn",
        body: "What happened, where they are, about how old: type it when you know it and it saves when you leave the box. Everybody with the panel open sees it, and the queue says it too.",
        anchor: "emergency-known",
      },
      {
        title: "Ask for what is needed",
        body: "Press a button (Medicine, Blood, IV line, Oxygen, Urgent scan...) and that team is told at once. They answer On it, then Done. Type a detail first if there is one, such as the drug or the number of units.",
        anchor: "emergency-ask",
      },
      {
        title: "Choose the kind of emergency when you know it",
        body: "It brings up first steps to tick and the usual tests and scans, each ordered as urgent with one press. They are suggestions: the doctor decides. The kind can be changed at any time.",
        anchor: "emergency-suggest",
      },
      {
        title: "Give first, write after",
        body: "The pharmacy can hand medicines out on the call. Record them after with Prescribe, Drug given or Items from the pharmacy, so the stock and the bill are right.",
        anchor: "emergency-write",
      },
      {
        title: "Doctors and the medical director: change, stop, advise",
        body: "Every medicine prescribed is listed with the dose and who wrote it. A doctor or the medical director can Edit it, or Remove or Stop it, with a reason: the first order is kept, and the pharmacy and the team are told. Advise the team puts your advice on top of the panel and rings the people treating.",
        anchor: "emergency-advice",
      },
      {
        title: "Say who the patient is",
        body: "When somebody knows, click Say who this is. Find the patient if they have been here before, and everything done so far moves to their record. Otherwise type their details.",
        anchor: "emergency-identify",
      },
      {
        title: "End the emergency",
        body: "Choose how it ended. The team is stood down. A patient who is staying remains on the inpatient queue; one who is not goes to the outpatient queue to be finished. Anything still listed under To fill in can be done after.",
        anchor: "emergency-end",
        action: "observe",
      },
    ],
  },
  // ───────────────────────────────────────────────────────────────────────────
  {
    id: "clinic-hours",
    title: "Clinic hours and appointments",
    summary: "Set when a doctor can be seen, book a patient into a free time (once or repeating), and check them in on the day.",
    roles: ["doctor", "receptionist", "nurse", "ops", "admin", "management"],
    homeRoute: "/hospital/appointments",
    estMinutes: 3,
    steps: [
      {
        title: "The doctors' rota",
        body: "Everybody's days for the month, with the patients booked on each. The front desk, HR and management use Fill the rota (two days on, two off, taking turns) or press a single day. A doctor presses a day on their own row to take it; a day that already has its doctors is closed.",
        navigateTo: "/hospital/appointments",
        anchor: "appointments-rota",
        action: "click",
        cue: "Click the Doctors' rota tab",
      },
      {
        title: "Open the clinic hours",
        body: "A doctor sees My clinic hours. The front desk and nurses see Doctors' clinic hours and choose the doctor. Hours are set once and stay the same every week.",
        navigateTo: "/hospital/appointments",
        anchor: "appointments-hours",
        action: "click",
        cue: "Click the clinic hours tab",
      },
      {
        title: "Set the week",
        body: "Click Add next to each day the doctor sees patients and set the times. Start from these uses the days they usually worked in Hope. One patient every sets how far apart the times are. Then Save hours.",
        anchor: "clinic-hours-week",
        action: "observe",
        cue: "Nothing changes until Save hours is pressed.",
      },
      {
        title: "Days off",
        body: "Days off stop bookings on those days. If patients are already booked, their names and phone numbers are shown so they can be called. Approved leave closes its days by itself.",
        anchor: "clinic-hours-off",
        action: "observe",
      },
      {
        title: "Book a patient",
        body: "Choose the patient, the doctor and one of the free times. How often repeats the visit every week, 2 weeks or 4 weeks. Another time, agreed with the doctor, books outside their hours. The doctor is told.",
        anchor: "appointments-book",
        action: "observe",
        cue: "The same window opens from the patient's record and from Book follow-up in the consultation.",
      },
      {
        title: "When the patient comes in",
        body: "Click Check in, here or on Booked today at the front desk. It opens the visit with their doctor and room, gives the ticket number and bills the consultation. Registering them at the desk the usual way also marks the appointment.",
      },
    ],
  },

  // ───────────────────────────────────────────────────────────────────────────
  // Admin, 23 Dec 2026: "we need a walkthrough to explain how the doctor rota works and how it's connected in the entire system"
  {
    id: "doctors-rota",
    title: "The doctors' rota, and what it changes",
    summary: "Who is on which day and night, how to fill it, and how it decides bookings, rooms and the calendar.",
    roles: ["doctor", "receptionist", "nurse", "ops", "hr", "admin", "management"],
    homeRoute: "/hospital/appointments",
    estMinutes: 3,
    steps: [
      {
        title: "Open the rota",
        body: "Appointments, then Doctors' rota. One row for each doctor, one column for each day of the month. Today is the blue column.",
        navigateTo: "/hospital/appointments",
        anchor: "appointments-rota",
        action: "click",
        cue: "Click the Doctors' rota tab",
      },
      {
        title: "Reading a day",
        body: "A coloured letter is a duty: D for day, N for night. x means away (approved leave). The small grey number is how many patients are booked with that doctor that day, from appointments, including those brought over from Hope. A number with no letter means patients are booked but the doctor is not on the rota that day.",
        anchor: "rota-map",
        action: "observe",
      },
      {
        title: "Duty times",
        body: "Sets the hours of each duty and how many doctors each one needs. A day that has its doctors is closed to more who pick for themselves.",
        anchor: "rota-times",
        action: "observe",
        cue: "Front desk, HR and management only.",
      },
      {
        title: "Fill the rota",
        body: "Puts the doctors on in turns (two days on, two off) for the month. Then press any day to put a doctor on or off. A doctor can press a day on their own row to take it.",
        anchor: "rota-fill",
        action: "observe",
        cue: "Nothing is booked or moved by filling the rota: it only says who is in.",
      },
      {
        title: "What it changes",
        body: "In a month where a doctor is on the rota, patients can only be booked with them on their days. Their clinic hours for that weekday give the times. Each duty is also an HR shift, and shows on the hospital calendar. A doctor who is not on the rota that month is booked by their clinic hours, as before.",
        anchor: "rota-map",
        action: "observe",
      },
    ],
  },

  // ───────────────────────────────────────────────────────────────────────────
  {
    id: "edit-a-bill",
    title: "The bill of a patient going home, and changing any bill",
    summary: "Roy makes the bill from the stay. Check it, change names, quantities or prices, add services, then take the payment.",
    roles: ["cashier", "finance", "admin", "management"],
    homeRoute: "/hospital/billing",
    estMinutes: 3,
    steps: [
      {
        title: "1. Let Roy make the bill",
        body: "On Billing & Cashier, find the patient under On admission now and press Generate the bill. The bed, nursing, drugs, tests and procedures are put on it by themselves, and the bill opens for you to check.",
        navigateTo: "/hospital/billing",
        anchor: "billing-bills-tab",
        action: "click",
        cue: "Click Bills",
      },
      {
        title: "2. Press Edit bill",
        body: "It is at the top of every open bill, for outpatients too. If money was already received, give the reason: the receipt is voided, and you receive the right amount after.",
        anchor: "billing-edit-bill",
        action: "observe",
      },
      {
        title: "3. Change what is there",
        body: "Type over the name, the quantity or the price of any line. The bin takes a line off. Then choose: Do not charge it, and it never comes back, or Bill it later.",
        anchor: "bill-editor",
        action: "observe",
      },
      {
        title: "4. Add a service",
        body: "Type under Add a service and press it on the list: it joins the bill at its price, which you can change. Not on the list? Add it as typed and type its price. Anything else used on the visit is listed below, one press to add.",
        anchor: "bill-add-line",
        action: "observe",
      },
      {
        title: "5. Save, then receive",
        body: "A lower price, or something not charged, needs a reason. Save bill makes the corrected bill with a new number. Then press Receive. If the patient paid a deposit, press Use the deposit first.",
        anchor: "bill-editor-save",
        action: "observe",
      },
    ],
  },
  {
    id: "hope-card-check",
    title: "Money left on an old Hope card: check it before it counts",
    summary: "Hope's card history may be old. Check with the patient, then bring the money onto the card or mark it as already used. Nothing is in the books until you do.",
    roles: ["cashier", "finance", "admin", "management", "billing"],
    homeRoute: "/hospital/billing",
    estMinutes: 3,
    steps: [
      {
        title: "1. Open Old Hope cards",
        body: "On Billing & Cashier, Old Hope cards lists every patient whose Hope card still shows money that nobody has checked, the most recently used first.",
        navigateTo: "/hospital/billing",
        anchor: "billing-hope-cards-tab",
        action: "click",
        cue: "Click Old Hope cards",
      },
      {
        title: "2. Why it is checked first",
        body: "Hope's history may be out of date: the money may have been spent or refunded in a way Hope did not record. So it is not on the Roy card and not in the books. Find a patient by name or hospital number and press them.",
        anchor: "hope-cards-list",
        action: "observe",
      },
      {
        title: "3. Look at Hope's history and ask the patient",
        body: "You see what was loaded, paid from the card and refunded in Hope, and the last time it was used. An amount marked wrong? is a card number typed as money: type only what the patient really has. Ask the patient, and look at their Hope receipts.",
        anchor: "hope-card-check",
        action: "observe",
      },
      {
        title: "4. Decide, and say how you checked",
        body: "The patient still has it: type the amount (no more than Hope shows) and how you checked. It goes on the patient card and can pay bills; it is not money received today, so it is not in your end of day. Already used: nothing comes over and the patient leaves the list. Your name, the time and the reason are kept.",
        anchor: "hope-card-check",
        action: "observe",
        caution: true,
      },
      {
        title: "5. At the cashier",
        body: "On a patient's bill, an amber line says when their old Hope card is still to check. Check it opens the patient card, where the same choice is.",
        reveal: "Detail",
        anchor: "bill-hope-card",
        action: "observe",
      },
      {
        title: "6. A mistake can be undone",
        body: "An admin or finance presses Undo on the decision, with the reason. Money brought over comes off the card, if none of it was spent yet, and the patient is back on the list.",
        anchor: "hope-card-decided",
        action: "observe",
      },
    ],
  },
  {
    id: "pay-from-the-card",
    title: "Money on the patient card: pay from it, top it up, pay the rest",
    summary: "See at a glance who has money on their card, private or HMO, pay the bill from it, and take the rest in cash, POS or transfer.",
    roles: ["cashier", "finance", "admin", "management"],
    homeRoute: "/hospital/billing",
    estMinutes: 2,
    steps: [
      {
        title: "1. Open the list of bills",
        body: "On Billing & Cashier, open Bills.",
        navigateTo: "/hospital/billing",
        anchor: "billing-bills-tab",
        action: "click",
        cue: "Click Bills",
      },
      {
        title: "2. See who has money on the card",
        body: "A patient with money on their card has a green \"on the card\" mark under their name. Private or HMO, any patient can keep money on the card.",
        anchor: "bills-on-card",
        action: "observe",
      },
      {
        title: "3. Open the bill",
        body: "The green amount stays at the top of the bill on every tab. Press it to pay from the card.",
        anchor: "bill-card-badge",
        action: "observe",
      },
      {
        title: "4. Pay from the card",
        body: "On the Detail tab, beside Receive, the green box says what the card pays. If the card holds enough, Pay from the card settles the bill and the rest stays on the card. If not, Card + the rest takes what is on the card and asks how the patient pays the rest now: cash, POS or transfer. One step, and nothing is counted twice.",
        reveal: "Detail",
        anchor: "bill-card-pay",
        action: "observe",
      },
      {
        title: "5. Or top up the card first",
        body: "On the Payments tab, Top up the card opens the patient card: Load money, choose how it was paid, and the card then pays the bill. Card only, the rest later takes what is on the card and leaves the balance owing.",
        reveal: "Payments",
        anchor: "billing-card-topup",
        action: "observe",
      },
    ],
  },
  {
    id: "pay-for-some-now",
    title: "The patient pays for some items now, the rest later",
    summary: "Untick what a private patient is not paying for today. It waits on the visit, is not given until paid, and is ticked on the same bill when they come back.",
    roles: ["cashier", "finance", "admin", "management"],
    homeRoute: "/hospital/billing",
    estMinutes: 3,
    steps: [
      {
        title: "1. Open the patient's bill",
        body: "On Billing & Cashier, open Bills and press the patient's bill. Then press Receive payment.",
        navigateTo: "/hospital/billing",
        anchor: "billing-bills-tab",
        action: "click",
        cue: "Click Bills",
      },
      {
        title: "2. Every item comes ticked",
        body: "For a private patient, Tick the items is chosen by itself and every item on the bill is ticked. With everything ticked, the patient pays the whole bill.",
        anchor: "billing-how-paid",
        action: "observe",
      },
      {
        title: "3. Untick what is not paid for today",
        body: "Untick a test or a drug the patient will not pay for now. Nothing is deleted: the bill is made again for the ticked items only, and what you unticked waits on the visit, on no bill. The lab and the pharmacy do not get it until it is paid.",
        anchor: "billing-pick-items",
        action: "observe",
      },
      {
        title: "4. Collect only the ticked",
        body: "Collect now shows the total of the ticked items. Take the money and print the receipt as usual: what is paid goes to the lab or the pharmacy.",
        anchor: "billing-to-collect",
        action: "observe",
      },
      {
        title: "5. When the patient comes back",
        body: "Open the same bill (Bills, or the patient's history). On the Detail tab, Not paid for yet lists what was unticked. Tick what they are paying for now and press Add to this bill: the amount shown is only what is still to pay, because the rest was paid before. Roy opens the Payments tab for you to take it.",
        reveal: "Detail",
        anchor: "bill-held-back",
        action: "observe",
      },
      {
        title: "6. It stays one bill",
        body: "On a bill already paid, what was added is listed under Added to this bill later, with its own receipt, so the receipts you gave before stay as they are. On a bill nothing was paid on yet, it goes back on the same bill.",
        anchor: "bill-held-back",
        action: "observe",
      },
    ],
  },
  {
    id: "cashier-payment",
    title: "Serving a patient at the cashier",
    summary: "Take the consultation before the doctor and the orders after, print the receipt, release the services, handle HMO not-covered items.",
    roles: ["cashier", "finance", "admin", "management"],
    homeRoute: "/hospital/billing",
    estMinutes: 4,
    steps: [
      {
        title: "Two visits to you",
        body: "A private outpatient comes to you twice: after vitals to pay the consultation (the front desk's bill - the doctor cannot call them in until it is paid), and after the doctor for the tests, scans and drugs ordered. HMO and RHS patients only pay for what is not covered.",
      },
      {
        title: "Find the patient's bill",
        body: "Bills lists every bill - Royan's and, separately, Scancare's. The search box finds anybody by name, hospital number, card number, phone or bill number, paid bills too.",
        navigateTo: "/hospital/billing",
        anchor: "billing-bills-tab",
        action: "click",
        cue: "Click Bills",
      },
      {
        title: "Open the bill",
        body: "Click the patient's bill. It shows each service, what the HMO or staff scheme covers (if any), what the patient owes and what is paid.",
      },
      {
        title: "Record Payment",
        body: "Press Receive. Full payment is chosen and the amount is filled in. Choose Cash, POS, Transfer or Card (nothing is chosen for you) and save, then Receipt or Print Invoice for the patient. Once paid, the doctor, lab, Scancare and the pharmacy can serve them.",
        anchor: "billing-record-payment",
        action: "observe",
        caution: true,
        cue: "This records real money. Look, do not press during training.",
      },
      {
        title: "Some items now, or part payment",
        body: "Tick the items: untick what the patient is not paying for today. The ticked items are paid in full and can be given; the rest waits on the visit and is not given until paid (the walkthrough The patient pays for some items now shows how they pay later). Part payment: type what they give. Tick Let the patient go ahead now and lab, scan and pharmacy can serve them; the balance stays on their account.",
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
      {
        title: "Close your day: End of day",
        body: "End of day shows what you took today split into Cash, POS and Transfer, with every receipt (click a receipt number to open it). On My day, count the cash in your drawer, add up your POS slips and check transfers in the bank app, type each figure under Cash / POS / Transfer counted and press Submit my count; if it does not match, a note is required. Your line then changes from Not counted to Counted, waiting for accounts. Previous day / Next day step through days and Print gives a sheet for your book.",
        anchor: "billing-day-tab",
        action: "click",
        cue: "Click End of day",
      },
      {
        title: "Accounts review the counts",
        body: "Finance and management see every cashier for the day with the hospital's cash, POS and transfer totals (Royan and Scancare separately). Not counted means that cashier has not submitted yet; only the cashier can count. Click a cashier to check the count, then Mark reviewed to confirm it, or Query it back with a note for a recount. A reviewed day is locked until reopened. The How the end-of-day count works guide on the page lists the steps.",
      },
    ],
  },
  // ───────────────────────────────────────────────────────────────────────────
  {
    id: "soap-note",
    title: "Writing a SOAP note",
    summary: "Fill each section, add a diagnosis (optional), order from the Plan, then sign.",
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
        title: "Write the whole note from the keyboard",
        body:
          "Enter starts a new line in the same box. The ` key, just above Tab, goes to the next section: Subjective, Objective, Assessment, Plan. Tab goes to the next box, Shift+Tab back. Alt+1 to 4 jump to a section; Alt+M medicine, Alt+L lab, Alt+R scan, Alt+G diagnosis, Alt+T templates. From the Plan it lands on Sign note, and Enter again signs.",
        anchor: "soap-keyboard",
        action: "observe",
        cue: "Enter on the finished plan goes to Sign note; Enter again signs.",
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
        title: "Diagnosis: search ICD-10 or type it in words",
        body:
          "Add a diagnosis from the ICD-10 search, or type it in your own words when there is no match. A diagnosis is recommended but no longer needed to sign the note.",
        anchor: "soap-plan-section",
        action: "observe",
        cue: "Plan: what you will do, plus orders.",
      },
      {
        title: "Place orders from the Plan",
        body:
          "Choose Medication, Allergy, Immunization, Lab, Radiology or Procedure, and pick from the catalogue. Orders go out when you sign, or at once with Send now.",
        anchor: "soap-order-bar",
        action: "click",
        cue: "Click any order type to open its dialog",
      },
      {
        title: "Sign the note",
        body:
          "Click Sign note, always at the foot of the panel. The note saves first, then any order not sent yet goes out. Send orders sends them before you sign. You can modify your own note afterwards.",
        anchor: "soap-sign-button",
        action: "observe",
        caution: true,
        cue: "Signing saves the note and sends the orders.",
      },
    ],
  },

  // ───────────────────────────────────────────────────────────────────────────
  {
    id: "note-addendum",
    title: "Finishing, modifying and adding to a note",
    summary: "Finish a note you left, modify your own, or add an addendum to any note.",
    roles: ["doctor", "nurse", "admin", "management"],
    homeRoute: "/hospital/queue",
    estMinutes: 2,
    steps: [
      {
        title: "Notes to finish",
        body: "A note you have not signed is saved as you write. It waits in this line at the top of Queue & Flow and of your dashboard, on any computer. Open the list and press Finish the note.",
        anchor: "notes-to-finish",
      },
      {
        title: "Add an addendum to any note",
        body: "Every note has Add addendum: your own, another doctor's, an earlier visit's or one from Hope. It goes under the note with your name and the time, and the note itself does not change.",
        anchor: "note-addendum-button",
      },
      {
        title: "You can modify your own signed note",
        body:
          "The person who wrote a note can change it, and so can any doctor, also a note from the old software. Whoever changes it signs it. Nothing is lost: the first version is kept on the record. Nobody can delete a signed note.",
      },
      {
        title: "Press Modify on the note",
        body:
          "Your last note is at the top of Notes, with Modify this note. Other notes you wrote have Modify beside them.",
        anchor: "note-amend-button",
        action: "click",
        cue: "Press Modify",
      },
      {
        title: "Write the correction",
        body:
          "Change any part of the note and save. A short reason is optional, for example 'wrong dose recorded'.",
        anchor: "addendum-reason",
        action: "observe",
        cue: "The reason can be left empty.",
      },
      {
        title: "The note shows the new text",
        body:
          "It says when it was modified, and the first version can still be read. You can modify the same note again.",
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
        body: "The patient signs at the pharmacy tablet, or here. Once they have signed, the claim is settled and nobody confirms it again. Claims form opens it to print.",
      },
      {
        title: "A day's claims forms",
        body: "The Claims forms tab lists every HMO visit for a day, or any dates, with who has signed. Choose an HMO if you want one only, then Print prints them all, one to a page.",
        anchor: "hmo-claims-forms-tab",
        action: "click",
        cue: "Click Claims forms",
      },
    ],
  },

  // ───────────────────────────────────────────────────────────────────────────
  {
    id: "lab-remove-test",
    title: "Removing a lab test",
    summary: "Take a test ordered by mistake, twice or for the wrong patient off the record and off the bill.",
    roles: ["lab", "lab_senior", "admin", "management"],
    homeRoute: "/hospital/lab",
    estMinutes: 1,
    steps: [
      {
        title: "Open the test",
        body: "Type the patient's name, the test or the order number, then click the test to open it.",
        navigateTo: "/hospital/lab",
        anchor: "lab-worklist",
        action: "click",
        cue: "Click Order Queue, then the test",
      },
      {
        title: "Press Remove test",
        body: "It is beside the order number. Choose why, then press Remove test. The test and its results leave the patient's record, and an unpaid charge comes off the bill. If the bill is paid, the cashier voids the receipt first. A test with a verified result is removed by the Senior Lab Attendant. An admin can put the test back.",
        action: "observe",
        cue: "Remove test, beside the order number.",
      },
    ],
  },
  {
    // the lab, 30 Dec 2026: "they should be able to select multiple results and print at once... some tests can be
    // merged on a single page if their content is not much"
    id: "lab-print-several",
    title: "Print several lab results at once",
    summary: "Tick a patient's results, from one visit or several, and print them as one report: short tests share a page, or each test on its own page.",
    roles: ["lab", "lab_tech", "laboratory", "lab_senior", "admin", "management", "doctor", "nurse", "receptionist"],
    homeRoute: "/hospital/lab",
    estMinutes: 2,
    steps: [
      {
        title: "Open the patient",
        body: "Order Queue: click the patient's row. The panel lists the tests of the visit; when two or more are finished, Print N results together prints them all on one report.",
        navigateTo: "/hospital/lab",
        anchor: "lab-worklist",
        action: "click",
        cue: "Click Order Queue, then a patient",
      },
      {
        title: "Results from other days too",
        body: "History tab in the panel (Earlier lab results), Past results from the search, or the patient's record (Orders): tick Print together on each result you want, or press Tick the N from <date> for the latest day's, then Print N together.",
      },
      {
        title: "Fit on fewer pages, or one test a page",
        body: "In the report, Fit on fewer pages lets short tests share an A4 sheet (a test is never split across two pages); Each test on its own page starts every test on a new sheet. Print on the same page adds or takes away the visit's other tests before you print.",
      },
    ],
  },
  {
    id: "lab-verify",
    title: "Serving a patient in the lab",
    summary: "From the doctor's order (or a front-desk walk-in) to the sample, the result, critical alerts, verification, the printed report and emailing it.",
    roles: ["lab", "admin", "management"],
    homeRoute: "/hospital/lab",
    estMinutes: 6,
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
        title: "Walk-ins sent from the front desk",
        body: "A patient checked in for Lab test only is on Sent from the front desk. Add the tests the patient asks for, then Send to cashier: the tests go on the Royan bill, and after payment you take the sample from the normal worklist.",
        anchor: "frontdesk-walkins",
        action: "observe",
        cue: "Lab-only patients from the front desk.",
      },
      {
        title: "Lab stock lives in the department store",
        body: "The Lab stock button opens the Laboratory's own store — reagents, test strips and consumables. You receive deliveries (with the supplier's invoice), record what a run used, count the shelf and write off expired stock there.",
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
        body: "Enter the observed value on each line and Save Result. A value outside the normal range turns red with H or L as you type. Edit lines unlocks the lines for an exception.",
        anchor: "lab-result-lines",
        action: "observe",
        cue: "One value per line.",
      },
      {
        title: "A critical value alerts the doctor and nurse",
        body: "A value beyond the critical limits (set on the Reference ranges tab, e.g. PCV below 20) alerts the ordering doctor - and the ward nurses if the patient is admitted - with a red pop-up at once. Press Critical - alert the doctor & nurse to raise it yourself for anything else. Still phone if nobody acknowledges it.",
        anchor: "lab-critical-button",
        action: "observe",
        cue: "This button marks the result critical when you save.",
      },
      {
        title: "Follow the alert",
        body: "The result and the Critical Results list show who was alerted, who has seen it and when. After 15 minutes unseen it turns red: call the ward or the doctor.",
        anchor: "lab-result-entry",
        action: "click",
        cue: "Click Turnaround & Critical",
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
        title: "Print or email the report",
        body: "View report shows the result on the letterhead; Print prints it. Email to patient (beside Print) sends it as a PDF to the email on file - type one in if there is none, and it is saved for next time. Only verified results can be sent.",
        anchor: "view-report",
        action: "click",
        cue: "Click View report",
      },
    ],
  },

  // ───────────────────────────────────────────────────────────────────────────
  {
    id: "admit-from-outpatient",
    title: "A patient who came as an outpatient goes to the ward: one visit, one bill",
    summary: "From the doctor's decision to the bed, what the ward adds, what the cashier sees, and the one invoice for the stay. Nobody registers the patient again or opens a new visit.",
    roles: ["doctor", "nurse", "matron", "cashier", "receptionist", "pharmacist", "finance", "admin", "management"],
    homeRoute: "/hospital/wards",
    estMinutes: 3,
    steps: [
      {
        title: "1. The doctor asks for the admission, on the same visit",
        body: "In the consultation, press Request admission. The stay is this visit: the tests, drugs and notes already on it stay with the patient. Do not register the patient again, and do not open a new visit at the front desk, the lab or the pharmacy: a second visit is how a ward patient ends up with a bill per meal.",
        anchor: "opd-request-admission",
        action: "observe",
      },
      {
        title: "2. The nurse gives the bed",
        body: "Admission requests lists the patients the doctors want admitted. Choose the ward, then the bed: the patient is in the bed and on the inpatient list, on the visit the doctor asked from.",
        anchor: "admission-requests",
        action: "observe",
      },
      {
        title: "3. Open the patient's bed",
        body: "Wards & Beds, then press the bed. Everything for the stay is done from here: vitals, notes, drugs, and what goes on the bill.",
        navigateTo: "/hospital/wards",
        anchor: "wards-beds-tab",
        action: "click",
        cue: "Click the Beds tab",
      },
      {
        title: "4. Meals, oxygen and services: from the bed",
        body: "Under the bed's bill, Add to the bill puts breakfast, lunch, dinner, liquid diet, oxygen, a specialist's visit or any other service on the stay. They are billed with the stay, on one bill, with the room and the nursing fee.",
        anchor: "stay-services",
        action: "observe",
      },
      {
        title: "5. The cashier: a ward patient is billed on the stay",
        body: "In Billing & Cashier, A patient to bill? says so in amber when the patient is on the ward: what is added there goes on the stay too, never on a bill of its own. Meals and ward services are best left to the ward (step 4).",
        anchor: "walkin-on-ward",
        action: "observe",
      },
      {
        title: "6. One bill and one invoice for the stay",
        body: "Open the stay's bill. If any bill from the stay was made apart (on another visit or on none), the Detail tab lists it: Bring them onto this bill voids them and puts everything on the one bill. Bills already paid, from the patient card too, stay paid and print on the stay's invoice: every charge, every payment and the one balance, so you can see whether the patient owes or is free to go. Do not void the small bills by hand: their items would wait on the other visit.",
        anchor: "bill-stay-others",
        action: "observe",
        caution: true,
      },
      {
        title: "7. Going home",
        body: "Discharge on the bed bills what the stay used since the last bill, on the same bill when nothing is paid on it yet. See Sending an admitted patient home for the rest.",
        anchor: "bed-discharge",
        action: "observe",
      },
    ],
  },
  {
    id: "discharge-inpatient",
    title: "Sending an admitted patient home",
    summary: "From the last drug to the empty bed: the nurse confirms, the pharmacy closes, the cashier is paid, the doctor discharges.",
    roles: ["nurse", "doctor", "pharmacist", "cashier", "admin", "management", "ops"],
    homeRoute: "/hospital/wards",
    estMinutes: 3,
    steps: [
      {
        title: "Open the patient's bed",
        body: "Wards & Beds, then press the bed. Going home: the steps lists what is left, who does it, and marks the next one.",
        navigateTo: "/hospital/wards",
        anchor: "wards-beds-tab",
        action: "click",
        cue: "Click Bed Detail",
      },
      {
        title: "1. The nurse confirms what was given",
        body: "Press Confirm what was given. Every drug is listed with what the pharmacy issued. Change the number if the patient had less. What was not used is written down to go back to the pharmacy.",
        anchor: "ward-confirm-given",
        action: "observe",
      },
      {
        title: "2. The pharmacy closes the drugs",
        body: "The pharmacist opens the patient and presses Nothing more to give. Unused drugs go back on the shelf and come off the bill, so the patient pays only for what they had.",
        anchor: "pharmacy-finish-drugs",
        action: "observe",
      },
      {
        title: "3. The bill",
        body: "The cashier presses Generate the bill on the patient's row under Awaiting Generation, then takes the payment. The bed, drugs, tests and procedures are all on that one bill.",
      },
      {
        title: "4. The patient pays",
        body: "Cashier: Billing & Cashier, find the patient, Receive. An HMO patient signs the claims form instead and pays only what is not covered.",
      },
      {
        title: "5. Discharge",
        body: "The doctor presses Discharge patient, checks the summary and saves. The bed is free.",
        anchor: "discharge-steps",
        action: "observe",
      },
    ],
  },
  {
    id: "scancare-report",
    title: "Serving a patient at Scancare",
    summary: "From the doctor's request, a front-desk walk-in or a walk-in study to the scan, the pre-filled report, verification, printing and emailing it.",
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
        title: "Scan-only patients from the front desk",
        body: "A patient checked in for Scan only is on Sent from the front desk. Add the scans they ask for and Send to cashier: they go on the Scancare bill. After payment, do the scan from the worklist.",
        anchor: "frontdesk-walkins",
        action: "observe",
        cue: "Scan-only patients from the front desk.",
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
        title: "Print or email the report",
        body: "View report (print) shows the scan on the Scancare report sheet; Print prints it. Email to patient sends it as a PDF once it is verified. The doctor sees the same report.",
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
    summary: "The prescription arrives, you check every drug on the visit, dispense what the doctor prescribed and keep stock right.",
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
        title: "Somebody comes straight to the pharmacy",
        body: "Press Direct sale or prescription. For a customer from outside, a name is enough. For a patient of the hospital, search for them: private, HMO or staff. Pick the medicines. A private customer pays at the cashier, then you dispense it from To Dispense like any other.",
        anchor: "pharmacy-direct-sale",
        action: "observe",
      },
      {
        title: "Open the patient's prescription",
        body: "It opens on Dispense. All drugs on this visit lists every line the doctor prescribed - drug, dose, frequency, duration, quantity and status. Click a line to switch to that drug.",
      },
      {
        title: "Check what is filled in",
        body: "The quantity the doctor prescribed and the drug's unit price are already filled in. Keep FIFO for the batch, change the quantity for a part supply, and tick Counselling given.",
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
        body: "Stock is taken from the batch and the dispensing posts to the books. An allergy or interaction warning stops you first; Override & Dispense records your reason. A batch under recall is skipped automatically.",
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
        body: "Inventory Workspace shows live stock, batches, expiry dates and low-stock flags; the Reorder plan says what to order. Recalls and medication incidents are on Pharmacy Quality Control.",
        anchor: "pharmacy-inventory-link",
        action: "click",
        cue: "Click Inventory Workspace",
      },
    ],
  },

  // ───────────────────────────────────────────────────────────────────────────
  {
    id: "immunisation-queue",
    title: "Running the immunization clinic",
    summary: "Today's immunization queue: open the child's card, give and bill the doses due, finish the visit, and keep vaccine prices right.",
    roles: ["nurse", "admin", "management", "ops"],
    homeRoute: "/hospital/immunisation",
    estMinutes: 4,
    steps: [
      {
        title: "Who is waiting",
        body: "Today's immunization queue lists everyone the front desk checked in for Immunization: their last dose, the dose due next (or the oldest one missed), the doses given today and the amount owed. A vaccine paid for at the cashier says paid, give it.",
        navigateTo: "/hospital/immunisation",
        anchor: "immunisation-queue",
        action: "click",
        cue: "Click a patient's row",
      },
      {
        title: "Open record",
        body: "Open record opens the child's vaccination card for this visit. The dose pop-up ticks only what is due now - overdue up to 90 days or due within 14 days - not the whole backlog.",
      },
      {
        title: "Billed as",
        body: "Each dose has a Billed as choice, filled in from the vaccine's usual price item, or Record only. Recording the doses bills them on the visit (HMO and RHS cover apply) and takes each dose off the Immunization store.",
      },
      {
        title: "The parent pays, then Finish",
        body: "Send the parent to the cashier. Finish needs at least one dose recorded and nothing owed; the doses given become the visit summary and the child leaves the queue.",
      },
      {
        title: "Vaccine prices",
        body: "The Vaccine prices panel lists each vaccine with what it is billed as and its price, unpriced ones first. Typing a new price changes it for every patient from then on (bills already raised keep their price); Bill as… links a vaccine to an existing price item. Every change is logged with who made it.",
      },
    ],
  },

  // ───────────────────────────────────────────────────────────────────────────
  {
    id: "antenatal-queue",
    title: "Running the antenatal clinic",
    summary: "Today's antenatal queue: book a new mother, open her record, record the visit, prescribe and finish.",
    roles: ["nurse", "doctor", "admin", "management"],
    homeRoute: "/hospital/mch",
    estMinutes: 3,
    steps: [
      {
        title: "Who is waiting",
        body: "The page has two queues, Antenatal and Gynaecology, each with its count. Antenatal lists every mother checked in for Antenatal, and a pregnant patient of the gynaecologist: weeks pregnant today, due date, G/P, risks, today's blood pressure and her last visit. The same visit is on the main queue and on the Gynaecology queue. A mother not yet booked shows Not booked for ANC yet.",
        navigateTo: "/hospital/mch",
        anchor: "antenatal-queue",
        action: "click",
        cue: "Press Antenatal",
      },
      {
        title: "Book ANC for a new mother",
        body: "Book ANC opens the booking form filled in with her and this visit, then her panel. Type the last period and the due date is worked out. Where the laboratory already has her blood group or a screening result, press Use it. The booking fee is charged once per pregnancy at check-in.",
      },
      {
        title: "Open ANC record",
        body: "Her panel has everything on this pregnancy: visits, tests and scans, medicines, the delivery, her children and her other pregnancies. Press Record visit: today's weeks and the nurse's weight and blood pressure are already in it. A high blood pressure is pointed out.",
      },
      {
        title: "The doctor",
        body: "Doctor on the queue, or Doctor's note, Prescribe and Order tests and scans on her panel, open the same doctor's panel as the main queue. They work once she is checked in at the front desk.",
      },
      {
        title: "Correct anything",
        body: "Edit changes the pregnancy: dates, blood tests, risks, history, delivery plan and status. The pencil on a visit corrects that visit, also one from the old system. Each change is kept in the audit log.",
      },
      {
        title: "Finish",
        body: "Finish needs today's visit recorded, nothing owed, and no medicine or test still waiting. Weeks, BP and the next visit date become the visit summary.",
      },
    ],
  },

  // ───────────────────────────────────────────────────────────────────────────
  {
    id: "theatre-board",
    title: "Running today's theatre list",
    summary: "The theatre board: move each case from waiting through pre-op, theatre and recovery, with the record each step needs, and send day cases home.",
    roles: ["doctor", "nurse", "admin", "management", "ops"],
    homeRoute: "/hospital/theatre",
    estMinutes: 4,
    steps: [
      {
        title: "Today's theatre queue",
        body: "Five columns: Waiting, Pre-op, In theatre, Recovery, Done today. Cases booked for today, earlier cases not yet done (flagged with their date), anything in progress and today's finished cases. Emergencies and urgent cases are first.",
        navigateTo: "/hospital/theatre",
        anchor: "theatre-queue",
        action: "click",
        cue: "Click a case card",
      },
      {
        title: "Read a card",
        body: "Each card shows the patient, the procedure, the surgeon, whether they have arrived, the amount owed, admitted or day case, and the waiting time or time in theatre.",
      },
      {
        title: "One button for the next step",
        body: "Start pre-op, Into theatre, To recovery, Completed. When a step needs a record first, the button opens it: Pre-op checklist before theatre, Operative notes before recovery, Post-op record before completion. Into theatre is refused without the checklist.",
      },
      {
        title: "Front-desk procedures join the board",
        body: "A Procedure check-in (e.g. circumcision) books the case for today, already billed at the desk, so it is not billed again.",
      },
      {
        title: "Send home or back to the ward",
        body: "A day case goes home with Send home: the case must be completed, the post-op record must say discharge criteria are met, and nothing owed. Admitted patients show Back to the ward.",
      },
    ],
  },

  // ───────────────────────────────────────────────────────────────────────────
  {
    id: "specialist-clinic",
    title: "Running a specialist clinic",
    summary: "Each clinic's own dashboard and queue: who is waiting, with the doctor, after the doctor, and the next step for each patient.",
    roles: ["doctor", "nurse", "admin", "management", "ops"],
    homeRoute: "/hospital/specialist",
    estMinutes: 3,
    steps: [
      {
        title: "Clinic dashboard & queue",
        body: "The first tab. All clinics is one list of everybody. Beside it, each clinic with patients today has its count; any other is under Another clinic. The clinic you press is open next time too. The front desk sends patients here by choosing Specialist clinic and the clinic.",
        navigateTo: "/hospital/specialist",
      },
      {
        title: "The numbers on one line",
        body: "Waiting, with the doctor, after the doctor (results, pharmacy, cashier), seen today, longest wait (with the average) and money owed now.",
      },
      {
        title: "The next step on each patient",
        body: "Each row shows the ticket, stage, doctor and room, time waiting and amount owed, with the next step done here: Vitals, Doctor (opens the doctor's panel), Review results, At cashier, Discharge.",
      },
      {
        title: "Also on OPD",
        body: "The patient is on both queues: their clinic's and OPD (badge Specialist: Urology, for example). Note templates and Clinic notes are the other two tabs.",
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
        title: "Write your note, then Save or Save and sign",
        body:
          "Type your observation in your own words. Nursing notes do not have to follow the Subjective-Objective-Assessment-Plan order. Save keeps the note so you can edit it and sign it later. Save and sign finishes it.",
        anchor: "nursing-note-input",
        action: "observe",
        cue: "You can type here. Nothing is saved until you click Save or Save and sign.",
      },
      {
        title: "Use the Flowsheet for hourly observations",
        body:
          "Click Flowsheet for the day on one sheet: vitals, fluids, medicines given and other observations. Add entry writes a new line with the time and your name.",
        anchor: "nursing-flowsheet-tab",
        action: "click",
        cue: "Click Flowsheet",
      },
      {
        title: "Modify a signed note",
        body:
          "Press Modify on a note you wrote, change it and give the reason. The first version is kept on the record.",
      },
    ],
  },


  // ───────────────────────────────────────────────────────────────────────────
  {
    id: "roy-books-tour",
    title: "Find your way around Roy Books",
    summary: "What each tab in the finance books is for - Control Tower, Billing, Receivables, Stock, Purchases (with the stores' supplier invoices), the ledger and the statements.",
    roles: ["finance", "accountant", "admin", "management"],
    homeRoute: "/finance/books",
    estMinutes: 4,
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
        title: "Billing & Cashier - payments and End of day",
        body:
          "Billing & Cashier is the cashier's page inside the books. Its End of day tab is where you review each cashier's count of cash, POS and transfer: Mark reviewed, or Query it back with a note.",
        anchor: "books-nav-billing",
        action: "click",
        cue: "Click Billing & Cashier",
      },
      {
        title: "Receivables - who owes you",
        body:
          "Receivables lists every patient and every HMO with a balance. Open an HMO to see all the patients under it and each one's account.",
        anchor: "books-nav-sales",
        action: "observe",
      },
      {
        title: "Stock - shelves and their value",
        body:
          "Stock shows pharmacy and every department store: what is on the shelf, what it is worth, what expires soon, and every movement. 'Receive, use and count stock' covers it in full.",
        anchor: "books-nav-stock",
        action: "observe",
      },
      {
        title: "Supplier invoices from the stores",
        body:
          "When a store receives a delivery it records the supplier's invoice (number, date, amount and a photo). Those arrive in Purchases & Payables › From the stores for you to check against the delivery and turn into the supplier's bill. A supplier typed in by hand (not on the list) is flagged for you to add.",
      },
      {
        title: "Journals & Ledger, and the Statements",
        body:
          "Journals & Ledger is every posting behind the numbers - each bill, payment and stock movement writes one. Financial Statements gives the Trial Balance, P&L and Balance Sheet from those postings.",
        anchor: "books-nav-ledger",
        action: "observe",
      },
      {
        title: "The rest of the books",
        body:
          "Banking, Report Center, Fixed Assets, Close & Controls and Setup each have their own tab. Requests from departments (in the Finance folder) is where departments ask you to pay for things - see 'Requests to finance'.",
        anchor: "books-nav-statements",
        action: "observe",
      },
    ],
  },

  // ───────────────────────────────────────────────────────────────────────────
  // Finance, task by task (9 Dec 2026: "finance should really understand how to use the application ... make it
  // very informative"). Each follows one real job from start to finish, says what it does to the books, and stays
  // observe-only on anything that posts.
  // ───────────────────────────────────────────────────────────────────────────
  {
    id: "finance-daily",
    title: "Finance: your daily check in Roy Books",
    summary: "Ten minutes each morning: is yesterday's hospital activity in the books, does the cash agree, who owes us, and what needs fixing.",
    roles: ["finance", "accountant", "admin", "management"],
    homeRoute: "/finance/books",
    estMinutes: 5,
    steps: [
      {
        title: "Start on Control Tower",
        body: "Control Tower is the finance home. The cards show today's revenue, what patients and HMOs owe, cash and bank, and what you owe suppliers. Click any card to open the list behind it.",
        anchor: "books-nav-control-tower",
        navigateTo: "/finance/books",
        action: "observe",
      },
      {
        title: "Check the hospital's activity reached the books",
        body: "Hospital activity → the books shows every kind of activity - bills, payments, drugs dispensed, stock received, supplier bills - and how much of it has posted. Anything that did not post is counted in red with the reason. A line that has not posted is not in the P&L or the balance sheet until it is fixed.",
        anchor: "books-activity",
        action: "observe",
        cue: "Red numbers are what to fix today.",
      },
      {
        title: "Watch the money move",
        body: "Money movement shows every bank and cash account together: the balance over the period (or one account's, from the list beside it), money in (blue, above the line) and money out (red, below) each day or month, and where the money came from and where it went - patients and HMOs in; suppliers, salaries, diesel and the rest out. Bank to bank transfers are shown apart. Hover anything for the figure; click a month to open it, or an account to see its ledger lines.",
        anchor: "books-money-movement",
        action: "observe",
        cue: "Pick This month, Last 3 months, Last 12 months or a whole year at the top of the panel.",
      },
      {
        title: "Review the cashiers' end of day",
        body: "Billing & Cashier › End of day has each cashier's count of cash, POS and transfer beside what the system took. Mark reviewed when they agree; Query it back with a note when they do not.",
        anchor: "books-nav-billing",
        action: "observe",
      },
      {
        title: "See who owes the hospital",
        body: "Receivables lists every patient and HMO with a balance. Aged receivables shows how long each has been owing (30, 60, 90 days and over) - chase the oldest first. Open an HMO to see every patient under it.",
        anchor: "books-nav-sales",
        action: "click",
        cue: "Click Receivables",
      },
      {
        title: "Aged receivables",
        body: "This tab groups each balance by age. The CSV button downloads exactly what is on screen for the credit-control meeting.",
        anchor: "books-sales-aging",
        action: "click",
        cue: "Click Aged receivables",
      },
      {
        title: "Fix what the books flag",
        body: "Close & Controls › Data issues lists every difference between the hospital, the books and the shelves, each with what to do. Work through it after the morning check: accept with a reason, link a payer, or post the correcting journal.",
        anchor: "books-nav-close",
        action: "observe",
      },
    ],
  },
  {
    id: "finance-pay-supplier",
    title: "Finance: record and pay a supplier or an expense",
    summary: "From the delivery to the payment: the store's invoice becomes a bill, you pay it from a bank, and an expense paid on the spot is a bill paid at once - with the receipt attached.",
    roles: ["finance", "accountant", "admin", "management"],
    homeRoute: "/finance/books/purchases",
    estMinutes: 6,
    steps: [
      {
        title: "Open Purchases & Payables",
        body: "Everything you owe and pay lives here: suppliers' bills, payments, what each supplier is owed and the supplier statement.",
        anchor: "books-nav-purchases",
        navigateTo: "/finance/books/purchases",
        action: "observe",
      },
      {
        title: "Invoices the stores sent you",
        body: "When the pharmacy or a store receives a delivery, it enters the supplier's invoice with a photo. Once the books are live, each one becomes the supplier's bill automatically: the stock is in the books and the supplier is owed. Check the amount against the delivery here.",
        anchor: "books-purchases-stores",
        action: "click",
        cue: "Click From the stores",
      },
      {
        title: "The bills you owe",
        body: "Bills lists every supplier bill, paid or not, with what is left to pay. Open one to see its lines, the delivery behind it and any files attached.",
        anchor: "books-purchases-bills",
        action: "click",
        cue: "Click Bills",
      },
      {
        title: "Pay supplier",
        body: "Pay supplier opens the payment window. Choose the bank or cash account the money leaves from, the supplier, and tick Pay on the bills being paid (part payments are fine). The bank goes down and the supplier's balance goes down by the same amount.",
        anchor: "books-pay-supplier",
        action: "observe",
        caution: true,
        cue: "It records a real payment - open it only to pay.",
      },
      {
        title: "An expense paid on the spot",
        body: "In the same window, the Apply to expenses tab pays an expense: pick the expense account (fuel, repairs, diesel...). If a supplier is named it becomes that supplier's bill, paid at once, so it shows on their ledger and statement. Attach the receipt with the file button: it stays with the payment.",
        action: "observe",
      },
      {
        title: "Check it landed",
        body: "Payments lists every payment. Aged payables shows what is still owed by age, and Supplier statement prints one supplier's bills and payments with the running balance - send it to them when balances are queried.",
        anchor: "books-purchases-statement",
        action: "click",
        cue: "Click Supplier statement",
      },
      {
        title: "Where expenses show",
        body: "Every expense paid appears in Financial Statements › Operating expenses, by account and month, and in the income statement. The bank account it came from shows the payment in Banking.",
        anchor: "books-nav-statements",
        action: "observe",
      },
    ],
  },
  {
    id: "finance-journal",
    title: "Finance: move money or correct an entry with a journal",
    summary: "Bank to bank transfers, splitting a lump-sum income, moving an expense to the right account, paying an expense: pick the template, enter the amount, post.",
    roles: ["finance", "accountant", "admin"],
    homeRoute: "/finance/books/ledger",
    estMinutes: 5,
    steps: [
      {
        title: "What a journal is for",
        body: "A journal moves an amount from one account to another when no screen does it for you: money from one bank to another, a lump-sum income split across services, an expense posted to the wrong account. Bills, payments and stock post on their own - do not journal those.",
        navigateTo: "/finance/books/ledger",
        action: "observe",
      },
      {
        title: "Debit and credit in one line",
        body: "Debit the account that receives, credit the account that gives. Moving ₦50,000 from Access to GTBank: debit GTBank ₦50,000, credit Access ₦50,000. Both sides must be equal before it can post.",
        action: "observe",
      },
      {
        title: "Start a journal entry",
        body: "Journal entry opens the form. You can try it: nothing is saved until you post.",
        anchor: "books-journal-new",
        action: "click",
        cue: "Click Journal entry",
      },
      {
        title: "Pick what you want to do",
        body: "These templates fill the lines for the everyday jobs: Bank to bank, Split income, Move income, Move an expense, Pay an expense, Money received. Choose one and it asks only for the accounts and the amount. Any accounts gives a blank journal.",
        anchor: "books-journal-templates",
        action: "observe",
        cue: "Pick Bank to bank to see it fill.",
      },
      {
        title: "Customers, suppliers and stock have their own screens",
        body: "Receivables, payables and inventory are control accounts: a journal cannot touch them without special permission, because their screens keep each patient, supplier and batch in step. The form points you to the right screen.",
        action: "observe",
      },
      {
        title: "Post journal",
        body: "Post journal moves the accounts at once: the ledger, the bank balances and the statements all change. A wrong journal is undone with Delete entry, which posts the exact reverse on the same date with your reason.",
        anchor: "books-journal-post",
        action: "observe",
        caution: true,
        cue: "Posting changes the books - press it only for a real entry.",
      },
      {
        title: "See it in the ledger",
        body: "Journal entries lists every journal. General ledger shows any account line by line with its running balance - open the bank account to see the transfer arrive.",
        anchor: "books-ledger-gl",
        action: "observe",
      },
    ],
  },
  {
    id: "finance-stock",
    title: "Finance: stock, unit costs and the pharmacy's figures",
    summary: "Unit cost (what we paid) against selling price (what we charge), the margin, and how the pharmacy's shelf and Roy Books are kept saying the same thing.",
    roles: ["finance", "accountant", "admin", "management", "pharmacist"],
    homeRoute: "/finance/books/stock",
    estMinutes: 6,
    steps: [
      {
        title: "Open Stock",
        body: "Stock is the pharmacy and every department store in the books: what is on the shelf, what it is worth at cost, and every movement. Only stock in date is shown; what has expired is under Batches & expiry, Expired (history), where finance prepares its write-off.",
        anchor: "books-nav-stock",
        navigateTo: "/finance/books/stock",
        action: "observe",
      },
      {
        title: "Unit cost and selling price",
        body: "Unit costs shows each batch's unit cost - what the supplier charged for one, which becomes cost of sales when it is dispensed - beside the drug's selling price, which bills charge and which becomes revenue. The margin each is the difference.",
        anchor: "books-stock-costs",
        action: "click",
        cue: "Click Unit costs",
      },
      {
        title: "Edit a cost or a price",
        body: "Type a new figure under Unit cost or Selling price and press Save. A new cost on stock already in the books revalues what is left of the batch (the difference goes to stock adjustments, with an audit record). A new selling price applies to the next bill. Use the filter for items without a cost, without a price, or selling at or below cost.",
        action: "observe",
      },
      {
        title: "Pharmacy says / Roy Books says",
        body: "Pharmacy & books puts the pharmacy's figure beside the books' figure for every drug - quantity and value - and says whether they agree. Where they do not, the last column says the one thing to do. Department stores are compared store by store underneath.",
        anchor: "books-stock-reconciliation",
        action: "click",
        cue: "Click Pharmacy & books",
      },
      {
        title: "Counting brings them together",
        body: "When the quantities differ, count the shelf in Stock counts. Posting the count moves the books to what is really there and posts the difference as a stock adjustment.",
        anchor: "books-stock-counts",
        action: "observe",
      },
      {
        title: "Free stock",
        body: "Stock a supplier gives free is received with Free stock ticked: no bill, no cost, and it sells with nothing against it. The pharmacy archives what is left at its cut-off from Inventory › Free stock; only free stock can be archived.",
        action: "observe",
      },
    ],
  },
  {
    id: "finance-month-end",
    title: "Finance: month end and the statements",
    summary: "Read the income statement, balance sheet and cash flow, check the trial balance, and close the month.",
    roles: ["finance", "accountant", "admin", "management"],
    homeRoute: "/finance/books/statements",
    estMinutes: 5,
    steps: [
      {
        title: "Open Financial Statements",
        body: "Pick the period at the top. Everything here is built from the postings, so it is as current as the hospital's last bill or payment.",
        anchor: "books-nav-statements",
        navigateTo: "/finance/books/statements",
        action: "observe",
      },
      {
        title: "Income statement (P&L)",
        body: "Revenue from every bill, less cost of sales (drugs and consumables at their unit cost), less operating expenses, gives the profit for the period. The P&L covers one year at a time; at year end its profit moves into retained earnings.",
        anchor: "books-statements-pl",
        action: "click",
        cue: "Click Income statement",
      },
      {
        title: "Balance sheet",
        body: "What the hospital owns and owes at a date, from the very first entry to that date: bank and cash, receivables, stock, assets, payables, and equity including retained earnings. It is cumulative, which is why it does not reset each year.",
        anchor: "books-statements-bs",
        action: "click",
        cue: "Click Balance sheet",
      },
      {
        title: "Cash flow and operating expenses",
        body: "Cash flow explains why the bank moved. Operating expenses lists each expense account by month - the separate expenses page finance asked for.",
        anchor: "books-statements-cf",
        action: "observe",
      },
      {
        title: "Check the trial balance",
        body: "Journals & Ledger › Trial balance lists every account's balance; debits must equal credits. Click a balance to see the lines behind it.",
        anchor: "books-nav-ledger",
        action: "observe",
      },
      {
        title: "Close the month",
        body: "Close & Controls › Periods & year end closes a month once it is checked, so nothing can post into it by mistake. Clear the Data issues first. A closed month can be reopened with a reason.",
        anchor: "books-nav-close",
        action: "observe",
        caution: true,
        cue: "Closing stops postings into that month.",
      },
    ],
  },
  {
    id: "finance-go-live",
    title: "Finance: going live and the January fresh start",
    summary: "What Go live now does, what to check before and after, and how the new year starts clean.",
    roles: ["finance", "accountant", "admin", "management"],
    homeRoute: "/finance/books/setup",
    estMinutes: 4,
    steps: [
      {
        title: "Before going live",
        body: "Make sure the pharmacy's batches have unit costs (Stock › Unit costs, filter Without a unit cost) and the stores are counted. Whatever is on the shelf on the day becomes the opening stock at those costs. Go live now is on the Settings tab.",
        anchor: "books-setup-settings",
        navigateTo: "/finance/books/setup",
        action: "click",
        cue: "Click Settings",
      },
      {
        title: "Go live now",
        body: "Go live now sets the cut-over date for every company, loads the shelf as opening stock, posts stock received, turns parked supplier invoices into bills, and posts every bill, payment and dispense since the date. From then on everything posts as it happens.",
        anchor: "books-go-live",
        action: "observe",
        caution: true,
        cue: "This switches the books on for real.",
      },
      {
        title: "After going live",
        body: "Open Control Tower › Hospital activity → the books: everything should show as posted. Anything in red has its reason; Close & Controls lists it to fix.",
        action: "observe",
      },
      {
        title: "The January fresh start",
        body: "At the year end, close December, load the accountant's closing balances as the opening balances (Setup › Sage transfer & opening stock), count the stock, and start January on those figures. The P&L starts from nil; the balance sheet carries forward.",
        anchor: "books-nav-setup",
        action: "observe",
      },
    ],
  },
  {
    id: "pharmacy-free-stock",
    title: "Pharmacy: receive free stock and archive what is left",
    summary: "Stock given free (a trial or donation): receive it as Free stock, sell from it, and archive the rest at your cut-off.",
    roles: ["pharmacist", "pharmacy", "admin", "management"],
    homeRoute: "/hospital/pharmacy/inventory",
    estMinutes: 3,
    steps: [
      {
        title: "Receive it as Free stock",
        body: "Receive stock as usual, and under How it came in choose Free stock instead of Supplier's invoice. No invoice is needed and it has no cost. It is kept as its own batch, marked FREE.",
        anchor: "receive-free-toggle",
        action: "observe",
        cue: "Open Receive Stock on a drug to see the switch.",
      },
      {
        title: "Topping up a batch",
        body: "Receiving the same batch number again adds to that batch. If the price is different, the batch's unit cost becomes the average of the two, so the shelf and the books keep the same value.",
        action: "observe",
      },
      {
        title: "Free stock tab",
        body: "Inventory › Free stock lists every free batch still on the shelf: how much came in, how much is left, its expiry and what it sells for.",
        anchor: "inventory-free-stock",
        action: "click",
        cue: "Click Free stock",
      },
      {
        title: "Archive the rest",
        body: "At your cut-off (for example 1 January) or when it expires, press Archive the rest and give the reason. It leaves the shelf and the books, and the record stays. In December the page reminds you. Only free stock can be archived: paid stock leaves through an adjustment Finance approves.",
        action: "observe",
      },
    ],
  },

  // ───────────────────────────────────────────────────────────────────────────
  {
    id: "dept-stock",
    title: "Receive, use and count stock",
    summary: "How a department store works: quick-add a known item, receive a delivery with the supplier's invoice, record what was used, count the shelf, write off expired stock.",
    roles: ["finance", "accountant", "admin", "management", "pharmacist", "nurse", "lab", "store"],
    homeRoute: "/hospital/stores",
    estMinutes: 5,
    steps: [
      {
        title: "Open a store",
        body:
          "Department Stores is its own folder in the sidebar. The Overview lists every store - Laboratory, Immunization, Urology, Ward, Theatre and so on - with what is in date on its shelves, what expires soon and whether it is in the books. Click a store to open it.",
        navigateTo: "/hospital/stores",
        action: "observe",
        cue: "Click a store card, or a store under Department Stores in the sidebar.",
      },
      {
        title: "Quick add: items the store already uses",
        body:
          "Quick add lists the items this store has used before but has none of on the shelf, most used first. Click one and the form opens with its name, code and last cost filled in - just set the quantity and expiry. It is the same on every store.",
        anchor: "store-quick-add",
        navigateTo: "/hospital/stores/immunisation",
        action: "click",
        cue: "Click Quick add",
      },
      {
        title: "Add an item that is new",
        body:
          "Add item records something new on the shelf: the item, batch, manufacture and expiry dates, quantity and unit cost. Use it only when the item is not in Quick add.",
        anchor: "stock-add-item",
        action: "observe",
        cue: "Click Add item to open the form.",
      },
      {
        title: "Open an item to record a change",
        body:
          "Each item on the shelf is a card. Click one to open its panel - Detail, Stock (batches), Pricing, Trend, Bin card and Adjust / Receive. 'Adjust' is where you record anything that happened: a delivery, stock used, a count, an expiry.",
        anchor: "store-item-grid",
        action: "observe",
        cue: "Click any item card here, then open its Adjust / Receive tab.",
      },
      {
        title: "Say what happened",
        body:
          "'What happened' is the key choice. Received adds a delivery. Used / issued takes stock off. Counted sets the shelf to what you counted. Expired or Damaged writes stock off. Enter the quantity and a short reason, then Save movement.",
        anchor: "stock-move-type",
        action: "observe",
        cue: "Pick what happened, then Save movement.",
      },
      {
        title: "A delivery comes with the supplier's invoice",
        body:
          "When you receive a delivery, fill in Supplier's invoice: pick the supplier from the list (or type the name - Finance will add it), the invoice number, date and amount, and attach a photo or scan (PDF, JPG or PNG, up to 10 MB). It goes to Finance with the delivery so the supplier is paid for exactly what arrived.",
        anchor: "supplier-invoice",
        action: "observe",
        cue: "Shown when you receive a delivery.",
      },
      {
        title: "Expired stock is history",
        body:
          "In stock shows only what is on the shelf and in date, and only that counts in the store's value and in finance. Expired or finished keeps the rest: press Receive there when a new delivery comes, or open an expired batch to write it off or correct a wrong date.",
        anchor: "store-views",
        action: "observe",
        cue: "Click Expired or finished to see it.",
      },
      {
        title: "What services use, and the pharmacy's items",
        body:
          "What services use: choose a service and the items it uses from this store. Each time the service is charged to a patient they come off the shelf by themselves, and go back if the charge is taken off. At the pharmacy: the pharmacy items this department uses, with what the pharmacy has. Press Ours or Not ours, or add an item.",
        anchor: "store-views",
        action: "observe",
        cue: "Click What services use or At the pharmacy.",
      },
      {
        title: "Running low? Prompt a reorder",
        body:
          "An item at or below its reorder level shows 'Prompt reorder' on its card. It raises a request on the store's reorder queue, which Procurement sees on its By store tab. Something that is not stock (a repair, equipment)? Use Requests to finance instead.",
        anchor: "store-item-grid",
        action: "observe",
      },
      {
        title: "Put the store in the books",
        body:
          "The 'In the books' tile says whether the store's value is in the accounts. Once a store is counted, finance presses 'Put in the books' in Roy Books › Stock. From then on every movement posts a journal automatically.",
        anchor: "store-kpis",
        action: "observe",
        cue: "The 'In the books' status shows in this metric row.",
      },
    ],
  },

  // ───────────────────────────────────────────────────────────────────────────
  {
    id: "pharmacy-inventory",
    title: "Keep pharmacy stock right",
    summary: "Add and refill drugs, receive deliveries with the supplier's invoice, read the demand trend, and act on the reorder and expiry alerts.",
    roles: ["pharmacist", "admin", "management"],
    homeRoute: "/hospital/pharmacy/inventory",
    estMinutes: 4,
    steps: [
      {
        title: "The headline numbers are shortcuts",
        body:
          "The cards across the top are live: drugs held, stock value, Critical items, Warning / expiring soon and reorders waiting. Each card is clickable and jumps to what it counts.",
        navigateTo: "/hospital/pharmacy/inventory",
        anchor: "inventory-kpis",
        action: "observe",
        cue: "Click a card to go straight to what it counts.",
      },
      {
        title: "The tabs",
        body:
          "Stock shows every drug as a card - on hand, batches and nearest expiry; filter by category or risk tier, or search. Consumables lists every ward item, even those that have run out. Stock orders shows what was requested and where it has got to.",
        anchor: "inventory-tabs",
        action: "click",
        cue: "Click Stock orders",
      },
      {
        title: "Add a new drug",
        body:
          "Add Drug registers a drug the catalogue does not have yet, with its first batch. Start typing a name you already stock and it offers to restock that one instead of creating a duplicate.",
        anchor: "inventory-add-drug",
        action: "observe",
        cue: "Click Add Drug to open the form.",
      },
      {
        title: "Receive a drug you already have",
        body:
          "On a drug's card, press Receive - it opens on Receive Stock. Enter the batch, quantity and dates; 'Fill from last delivery' copies the supplier and price. Fill in the supplier's invoice (number, date, amount and a photo) so Finance can pay it. The shelf and the books update together.",
        anchor: "inventory-stock-grid",
        action: "observe",
        cue: "Each card here has a Receive button.",
      },
      {
        title: "Read the demand trend",
        body:
          "Open a drug card, then its Trend tab: how much has gone out over 30 days, 90 days or a year, so you see demand building before the drug runs out.",
        anchor: "inventory-stock-grid",
        action: "observe",
      },
      {
        title: "Reorder, expiry and recalls",
        body:
          "A drug below its reorder level shows Reorder on its card. Expired stock is on the Expired & expiring tab - write it off there. Recalls and medication incidents live on Pharmacy Quality Control. Vaccines are counted in the Immunization department store, not here.",
        anchor: "inventory-stock-grid",
        action: "observe",
      },
    ],
  },

  // ───────────────────────────────────────────────────────────────────────────
  // Pharmacy, 24 Dec 2026: "the new expiry date did not change". The new delivery was right; an older batch with the
  // Refunds (client, 26 Dec 2026): the cashiers could not find who was owed money back, and refunds were not in the books.
  // The cashier starts a refund on the bill; finance pays it and marks it done; Roy Books follows.
  {
    id: "refunds",
    title: "Refunds: from the cashier to finance",
    summary: "Where to see every patient owed money back, how the cashier starts a refund on a bill, and how finance pays it so it reaches Roy Books and leaves the list.",
    roles: ["cashier", "finance", "accountant", "admin", "management"],
    homeRoute: "/hospital/billing",
    estMinutes: 3,
    steps: [
      {
        title: "Every refund in one place",
        body:
          "Billing & Cashier now has a Refunds tab. The number on it is how many patients are owed money back and not paid yet. Nobody has to search notifications or bills to find them.",
        navigateTo: "/hospital/billing?tab=refunds",
        anchor: "billing-refunds-tab",
        action: "click",
        cue: "Click Refunds.",
      },
      {
        title: "What Roy found by itself",
        body:
          "Roy lists money owed back that it noticed: a drug changed, returned or not given after its bill was paid, and a bill paid for more than it charges. Talk to the patient: press Start refund, or Not needed if they keep it as credit (say so).",
        anchor: "refunds-found",
        action: "observe",
      },
      {
        title: "A patient asks for a refund",
        body:
          "Open their paid bill and press Refund. Type how many of each item come back (the test not done, the drug not wanted) and why. Roy works out the amount; it cannot be more than was paid. A bill paid over shows Refund the difference.",
        anchor: "refunds-found",
        action: "observe",
        cue: "On a paid bill, the Refund button is beside Receipt.",
      },
      {
        title: "Finance pays it, not the cashier",
        body:
          "Once started, the refund waits for finance, who are told at once. The cashier does not give money out of the till for a refund. The patient waits here until it is paid.",
        anchor: "refunds-waiting",
        action: "observe",
      },
      {
        title: "Finance: Refund paid",
        body:
          "In Roy Books, Sales > Refunds, Refunds to pay lists what the cashiers started. Pay the patient, then press Refund paid with how (cash, transfer, POS reversal, cheque) and the reference. Roy lowers the charge on the bill, pays the refund out of the right account in the books, tells the cashier and clears it from both lists. Decline says why, and the cashier is told.",
        navigateTo: "/finance/books/sales?tab=refunds",
        anchor: "refunds-to-pay",
        action: "observe",
      },
      {
        title: "Done",
        body:
          "Done (on either list) shows every refund paid, declined or set aside, with who, when, how and the reference. Paid refunds are also in the Refunds register below and in the cashier's end of day.",
        action: "observe",
      },
    ],
  },
  // old date was still on the shelf and the card showed its date. This walks through reading and fixing expiry dates.
  {
    id: "expiry-dates",
    title: "Expiry dates: read them and put them right",
    summary: "Why a drug can show an old expiry after a delivery, how to see every batch's date, and how to correct a date, count old stock to zero or restock the right drug.",
    roles: ["pharmacist", "pharm_tech", "store", "admin", "management"],
    homeRoute: "/hospital/pharmacy/inventory",
    estMinutes: 3,
    steps: [
      {
        title: "Each delivery is a batch with its own date",
        body:
          "A delivery with a new batch number is added as a new batch with its own expiry. The batch already on the shelf keeps its own date. A drug's card shows the date that comes first: \"8 exp 2026-12-31\" means 8 of the old batch expire then. Latest delivery exp shows the new date.",
        navigateTo: "/hospital/pharmacy/inventory",
        anchor: "inventory-stock-grid",
        action: "observe",
        cue: "On a card, look for the two dates side by side.",
      },
      {
        title: "The old batch goes out first",
        body:
          "Roy sells the batch that expires first, so the old tablets are used before the new ones. On its expiry date that batch leaves the shelf on its own, and the new batch stays on sale. Nothing stops you selling the drug.",
        anchor: "inventory-stock-grid",
        action: "observe",
      },
      {
        title: "See every batch and its date",
        body:
          "Click the drug's card, then the Stock tab: every batch on the shelf, its quantity and its expiry. This is where you check what is really there.",
        anchor: "inventory-stock-grid",
        action: "click",
        cue: "Click a card, then Stock.",
      },
      {
        title: "Old stock is not really there: count it out",
        body:
          "If the old batch is no longer on the shelf, type the minus figure (for example -8) in the +/- box on its row and press the arrows beside it. Finance approves it in Roy Books, and only the new date is left.",
        anchor: "inventory-stock-grid",
        action: "observe",
      },
      {
        title: "A batch shows the wrong date: Edit it",
        body:
          "Open the drug: on the Detail tab, Expiry dates lists every batch with its date. Press Change expiry on the batch, type the date printed on the pack and Save (Edit on the Stock tab does the same). The pharmacy, the department stores and Roy Books all change with it.",
        anchor: "inventory-stock-grid",
        action: "observe",
        cue: "Change expiry is beside each batch under Expiry dates.",
      },
      {
        title: "Receiving the same batch again",
        body:
          "Receive with the same batch number adds to that batch, and the expiry you type becomes its date. A new batch number makes a new batch. Type the batch number exactly as on the pack.",
        anchor: "inventory-stock-grid",
        action: "observe",
      },
      {
        title: "Add Drug finds the drug you already have",
        body:
          "Typing a drug you stock under a slightly different name (Glimepiride 2mg for GLIMEPIRIDE 2MG TAB) no longer makes a second drug. Roy asks: OK adds the stock to the drug on the list. Cancel, then OK, only if it is really a new drug. Best of all, pick the drug from the list as you type.",
        anchor: "inventory-add-drug",
        action: "observe",
      },
      {
        title: "Department stores: correct a batch",
        body:
          "In a department store, open the item, Adjust / Receive, Record a movement, and choose Batch number or expiry corrected. Type the new batch number or dates; the quantity does not change.",
        navigateTo: "/hospital/stores",
        action: "observe",
        cue: "Open a store, click an item, then Adjust / Receive.",
      },
    ],
  },

  // ───────────────────────────────────────────────────────────────────────────
  {
    id: "fee-schedule",
    title: "Set prices, doctors' fees and visit types",
    summary: "Consultation prices per specialty, each doctor's fee, the registration charge, pay-first, and what each front-desk visit type charges.",
    roles: ["admin", "finance", "management"],
    homeRoute: "/admin/fee-schedule",
    estMinutes: 4,
    steps: [
      {
        title: "Consultation prices, one row per specialty",
        body:
          "This table sets what the front desk charges for a consultation in each specialty - a first visit, a follow-up, and how many days still count as a follow-up. Type a figure and press Save on that row; the cashier and the books use it at once.",
        navigateTo: "/admin/fee-schedule",
        anchor: "fee-specialty-table",
        action: "click",
        cue: "Click a price in any row",
      },
      {
        title: "Doctors inherit their specialty's fee",
        body:
          "In the Doctors table each doctor's specialty comes from their staff record. Leave the fee blank to charge the specialty price; type a fee only where a doctor charges differently, then Save that row. Doctors appear here once registered in HR with the doctor role.",
        anchor: "fee-doctors-table",
        action: "observe",
        cue: "Blank = the specialty price; type + Save to override one doctor.",
      },
      {
        title: "Registration charge and pay-first",
        body:
          "Set the new-patient registration charge and whether lab, scan and pharmacy wait for payment - the pay-first rule. 'Upload price list' loads many specialty prices from a spreadsheet at once.",
        anchor: "fee-reg-payfirst",
        action: "observe",
      },
      {
        title: "What each visit type charges",
        body:
          "The visit types table is what the front desk picks from: General consultation, Specialist clinic, Antenatal, Immunization, Dressing, Procedure, Lab test only, Scan only and the rest. For each one tick whether new patients pay registration, whether a consultation fee applies, and whether the desk must pick a specialist clinic. Anything else billed with it (e.g. the antenatal booking fee) is listed beside it.",
      },
      {
        title: "All services and their prices",
        body:
          "Every service the hospital charges for, with its price: circumcision, dressings, procedures, consultations, vaccines, ward services. Search by name. Type a new price and press Save; new bills use it at once. Lab tests and drugs are priced on their own pages.",
        anchor: "fee-other-services",
        action: "observe",
      },
    ],
  },

  // ───────────────────────────────────────────────────────────────────────────
  {
    id: "hr-overview",
    title: "Run Human Resources",
    summary: "The six HR tabs - overview, staff directory, timesheets, shift roster, leave and payroll - and where each number comes from.",
    roles: ["hr", "admin", "management"],
    homeRoute: "/hr",
    estMinutes: 3,
    steps: [
      {
        title: "Everything HR in six tabs",
        body:
          "Human Resources reads what staff record in their own workspace - clock-ins, leave requests, hours, and their own details from My details - so the numbers here are live, not re-keyed.",
        anchor: "hr-tabs",
        navigateTo: "/hr",
        action: "observe",
        cue: "The tabs are along the top of the page.",
      },
      {
        title: "Overview - today at a glance",
        body: "Who is on seat, hours so far, who is on leave, and anything needing a decision. Click any person to open their full record.",
        anchor: "hr-tab-overview",
        action: "click",
        cue: "Click the Overview tab.",
      },
      {
        title: "Staff directory - the people",
        body:
          "Every staff record - role, department, contact and status. Staff fill in their own phone, personal email, address, date of birth and next of kin in My workspace › My details, so you do not re-key them. 'Add staff record' adds someone new.",
        anchor: "hr-tab-directory",
        action: "click",
        cue: "Click the Staff directory tab.",
      },
      {
        title: "Timesheets - hours worked",
        body: "Hours each person recorded from their workspace clock, by day and week. HR can correct an entry; the total feeds payroll.",
        anchor: "hr-tab-timesheets",
        action: "click",
        cue: "Click the Timesheets tab.",
      },
      {
        title: "Shift roster",
        body: "A calendar of who works when. Add to the roster puts people on a shift, for one day or repeated. Everyone sees it in their own workspace with their days highlighted. Approved leave shows here automatically.",
        anchor: "hr-tab-shifts",
        action: "click",
        cue: "Click the Shift roster tab.",
      },
      {
        title: "Leave - approve or decline",
        body: "Requests staff raised from their workspace. Approve or decline each one; an approved leave then shows on the roster and the overview.",
        anchor: "hr-tab-leave",
        action: "click",
        cue: "Click the Leave tab.",
      },
      {
        title: "Payroll - what everyone is paid",
        body: "Builds each period's run from the hours and staff records and posts the cost to Roy Books. Accounting reviews it before anyone is paid.",
        anchor: "hr-tab-payroll",
        action: "click",
        cue: "Click the Payroll tab.",
      },
    ],
  },

  // ───────────────────────────────────────────────────────────────────────────
  {
    id: "my-details",
    title: "Keep your own details up to date",
    summary: "Fill in your phone, personal email, address and next of kin yourself, so HR has them right.",
    homeRoute: "/workspace",
    estMinutes: 2,
    steps: [
      {
        title: "My details is on your workspace",
        body:
          "Open My workspace. My details shows what HR holds about you and what is still missing - phone number (and a second phone), personal email, home address, date of birth, gender and next of kin. Your sign-in email is shown but set by IT.",
        navigateTo: "/workspace",
        anchor: "my-details",
        action: "click",
        cue: "Click My details",
      },
      {
        title: "Fill in what is missing and save",
        body:
          "Type in what is missing or out of date and save. It updates your HR record directly - no form to hand in. Your role and department are set by HR and admin, not here.",
      },
      {
        title: "Also on your workspace",
        body:
          "Clock in and out, request leave, see your tasks and notifications, read the policies assigned to you, see your training, and follow any Requests to finance you raised.",
      },
    ],
  },

  // ───────────────────────────────────────────────────────────────────────────
  {
    id: "user-access",
    title: "Give staff their logins",
    summary: "Create a login, set the roles that decide what someone sees, and send them their sign-in details.",
    roles: ["admin"],
    homeRoute: "/admin/users",
    estMinutes: 3,
    steps: [
      {
        title: "Every login in one list",
        body:
          "User Access lists every login with its roles and whether it is active. The numbers at the top count active logins, clinical staff, admins and logins without an HR profile (fix those in HR).",
        navigateTo: "/admin/users",
      },
      {
        title: "New user",
        body:
          "New user creates a login. Tick their role - Doctor, Nurse, Laboratory and so on - and every page that role opens is ticked for you underneath. Untick a page to keep it from them, or tick another page to give it to them too. The pages ticked are their menu.",
        anchor: "users-new",
        action: "click",
        cue: "Click New user",
      },
      {
        title: "Send sign-in details",
        body:
          "Send sign-in details emails the person their sign-in address and their password - to their personal email from HR, or their work email. The app's address is not in the email; staff open the app from the shortcut IT set up. IT types the password; it is saved only if the email was accepted, so a failed send never locks anyone out. Sending signs them out everywhere else. Use it again to reset a forgotten password.",
        anchor: "users-send-signin",
        action: "observe",
        caution: true,
        cue: "This sends a real message to the staff member.",
      },
      {
        title: "Deactivate, do not delete",
        body: "When someone leaves, Deactivate their login. Their past work stays on record under their name.",
      },
    ],
  },

  // ───────────────────────────────────────────────────────────────────────────
  {
    id: "digital-engagement",
    title: "Message patients and read their feedback",
    summary: "Bulk messages, single messages, patient replies, and the feedback forms patients fill after a visit.",
    roles: ["admin", "management", "ops", "quality_assurance"],
    homeRoute: "/hospital/engagement",
    estMinutes: 4,
    steps: [
      {
        title: "Six tabs",
        body: "Bulk messages, Replies, Feedback, Message Logs, Templates and Telemedicine.",
        navigateTo: "/hospital/engagement",
        anchor: "engagement-tabs",
        action: "click",
        cue: "Click Bulk messages",
      },
      {
        title: "Bulk messages",
        body:
          "1. Who gets it: filter by gender, age, last visit (e.g. seen in the last 3 months, not seen for over a year) and payer (self-pay, any HMO). The count of who will get it shows as you filter. 2. The message: name the campaign, start from a template or write it, and optionally attach a feedback form. Send a test to yourself first, then start it. Opted-out patients are left out; a campaign can be paused and resumed.",
        caution: true,
      },
      {
        title: "One patient",
        body: "Send Message on a patient's chart (or Notify patient on many pages) sends to one person. Every message sent is on Message Logs.",
      },
      {
        title: "Replies",
        body: "When a patient replies to an email, it lands on Replies with the patient matched. Answer from there; the number on the tab is what is unread.",
      },
      {
        title: "Feedback forms",
        body:
          "Quality & Safety sends a short feedback link by SMS or email - to one patient, or attached to a bulk campaign. The patient answers a few questions on their phone, no sign-in. Answers arrive on the Feedback tab with the scores and comments. A rating of 2 or below shows on the QA Dashboard as poor feedback to follow up.",
      },
    ],
  },

  // ───────────────────────────────────────────────────────────────────────────
  {
    id: "procurement-by-store",
    title: "Follow orders and deliveries by store",
    summary: "The reorder plan, stock orders, and each store's deliveries - supplier, invoice, where the stock went - with the data checks.",
    roles: ["finance", "admin", "management", "ops", "store", "pharmacist", "auditor"],
    homeRoute: "/procurement",
    estMinutes: 4,
    steps: [
      {
        title: "Four tabs",
        body:
          "Reorder plan says what to order from measured use. Stock orders follows each order from requested to received. By store is every store's shelf, spend, orders and deliveries. Suppliers is the supplier list.",
        navigateTo: "/procurement",
        anchor: "procurement-tabs",
        action: "click",
        cue: "Click By store",
      },
      {
        title: "A store's story",
        body: "Pick a store to see its shelf value, what it spent, orders still open and its latest deliveries.",
      },
      {
        title: "Click a delivery",
        body:
          "The side panel shows what came in, the supplier, the invoice (with its photo) and the bill in the books, then where the stock went: which patients, under which payer, at what cost and what was charged.",
      },
      {
        title: "Data checks",
        body:
          "Data checks at the top lists records that look wrong - a delivery with no invoice, a price far from the last one, stock issued with no patient. Each shows on the delivery it is about; fix the record, and it clears.",
      },
    ],
  },

  // ───────────────────────────────────────────────────────────────────────────
  {
    id: "executive-payers",
    title: "Read the executive dashboard",
    summary: "Revenue by department and payer, pharmacy stock by payer, stock by department, and where the money goes.",
    roles: ["admin", "management", "finance", "auditor"],
    homeRoute: "/executive",
    estMinutes: 3,
    steps: [
      {
        title: "Revenue by department and payer",
        body:
          "What each department billed, split private, HMO, corporate and staff (RHS) by the payer each charge was billed to. Click a department for its months, services and HMOs.",
        navigateTo: "/executive",
        anchor: "exec-revenue-payers",
        action: "click",
        cue: "Click a department",
      },
      {
        title: "Pharmacy stock and its payers",
        body: "What came into the pharmacy and which payers it went to, at cost and as charged, by month. Click any bar, payer or drug for the patients, HMOs and deliveries behind it.",
        anchor: "exec-stock-payers",
        action: "observe",
      },
      {
        title: "Stock by department, and what is left",
        body: "Where stock went at cost - each department's patients, the stores' own use, write-offs - and what is still on the shelf. Click a department for its items.",
        anchor: "exec-stock-departments",
        action: "observe",
      },
      {
        title: "Where the money goes",
        body: "The expense side from the ledger: cost of sales and operating expenses. Each panel's link opens the full page behind it.",
      },
    ],
  },

  // ───────────────────────────────────────────────────────────────────────────
  {
    id: "pharmacy-quality",
    title: "Recalls, incidents and expiry checks",
    summary: "Pharmacy Quality Control: expired and expiring stock, missing facts, medication incidents and drug recalls.",
    roles: ["pharmacist", "admin", "management", "quality_assurance"],
    homeRoute: "/quality-control",
    estMinutes: 4,
    steps: [
      {
        title: "Five checks",
        body:
          "Expired stock still on the shelf, stock expiring within 90 days, batches missing expiry or cost, medication incidents open, and recalls open. Each has its tab.",
        navigateTo: "/quality-control",
      },
      {
        title: "Report a medication incident",
        body:
          "A wrong drug, dose or patient, a near miss, a reaction: report it here with what happened and the patient if there was one. It goes to the QA officer and stays open until closed.",
        anchor: "qc-report-incident",
        action: "click",
        cue: "Click Report medication incident",
      },
      {
        title: "Open a recall",
        body:
          "When a manufacturer, NAFDAC or the supplier recalls a batch - or a complaint shows a bad batch - open a recall from the batch, or search a patient's invoice and recall the batch of one of its drugs. Give the class (I serious, II reversible, III unlikely to harm). The batch is frozen at once - it can no longer be dispensed - and every patient who received it is traced with their invoice.",
        anchor: "recall-open",
        action: "observe",
        caution: true,
        cue: "This blocks a real batch.",
      },
      {
        title: "Work the recall",
        body: "Mark each patient contacted, returned, unreachable or not needed. A return credits the patient's hospital bill and puts the stock back in the frozen batch; an old Hope sale becomes a refund or credit for Finance to settle. Send the stock back to the supplier, then close the recall. A recall opened by mistake can be voided (releasing the batch) until something has been credited or returned.",
      },
    ],
  },

  // ───────────────────────────────────────────────────────────────────────────
  {
    id: "activity-report",
    title: "Hospital activity for a month or a year",
    summary: "Patients seen, admissions, deliveries, theatre cases, immunizations and more - download it, or write it up as a report.",
    roles: ["admin", "management", "ops", "quality_assurance", "finance", "auditor", "receptionist"],
    homeRoute: "/reports/activity",
    estMinutes: 2,
    steps: [
      {
        title: "Pick a month or a year",
        body: "Choose the month, or a whole year, to see the hospital's activity: patients seen, new registrations, admissions, deliveries, theatre cases, immunizations, and the trend over the months before.",
        navigateTo: "/reports/activity",
      },
      {
        title: "Month by month, and the boxes",
        body: "Month by month is the monthly returns medical records files: each key figure, each month. Below it every part (attendance, departments, diagnoses, maternity, surgeries, immunizations) is a box: press it to open, and use its own Print or CSV to take that part alone.",
        anchor: "activity-months",
        action: "click",
        cue: "Click Month by month: the key figures to open it",
      },
      {
        title: "Take it with you",
        body: "Print (the whole report, on the letterhead), CSV (for a spreadsheet) or Word (already laid out) gives you the same figures to share.",
        anchor: "activity-actions",
      },
      {
        title: "Write it up",
        body: "Write up the month (or the year) opens the report composer with these figures in, so you only write the commentary.",
      },
    ],
  },

  // ───────────────────────────────────────────────────────────────────────────
  {
    id: "write-report",
    title: "Write a report",
    summary: "Pick a report type, let Roy draft it from the figures, edit, and download the figures or the report in Word.",
    roles: ["admin", "management", "ops", "quality_assurance", "doctor", "finance", "auditor"],
    homeRoute: "/reports/new",
    estMinutes: 3,
    steps: [
      {
        title: "Pick what the report is about",
        body:
          "Choose the report type and its subject - a patient, a department, a month. The QA reports (daily, weekly and monthly quality reports, complaints, incidents, inspections, audits, training, corrective actions) are here too, and on the QA Dashboard's QA reports menu.",
        navigateTo: "/reports/new",
      },
      {
        title: "The figures come first",
        body:
          "The report is built from the hospital's own records. Download the figures (Word) gives you just those figures, laid out, if you want to write it yourself.",
        anchor: "report-figures",
        action: "click",
        cue: "Click Download the figures (Word)",
      },
      {
        title: "Draft, edit, keep",
        body: "Roy drafts each section from the figures. Read and edit every section - you sign it, not Roy. Reports already written on this subject are listed so nothing is written twice.",
      },
    ],
  },

  // ─── Quality & Safety (8.1-8.7) ────────────────────────────────────────────
  {
    id: "qa-start",
    title: "Quality & Compliance: start here",
    summary: "How the quality pages fit together, how they join the rest of the hospital, and what to do each day, week and month.",
    roles: ["quality_assurance", "admin", "management", "ops"],
    homeRoute: "/quality/dashboard",
    estMinutes: 5,
    steps: [
      {
        title: "The idea in one line",
        body:
          "Find a problem, give it to someone, check that it is fixed, and stop it from coming back. Every page in Quality & Compliance does one part of that.",
        navigateTo: "/quality/dashboard",
      },
      {
        title: "Where the problems come from",
        body:
          "From the whole hospital, by themselves. Nurses and doctors report incidents and infections. The front desk and you log complaints. Staff report broken equipment. Patients answer feedback forms. All of it lands on this dashboard, so you do not have to collect it.",
        anchor: "qa-kpis",
        action: "observe",
        cue: "Each number opens its list.",
      },
      {
        title: "Every day: inspect",
        body:
          "Open Inspections, press Start an inspection, answer each item and press Submit inspection. Each Fail becomes a finding. If you do not submit, it is not counted.",
        navigateTo: "/quality/inspections",
        anchor: "inspections-tabs",
        action: "click",
        cue: "Click Today: what is due, and what you have not finished.",
      },
      {
        title: "Every day: follow the findings",
        body:
          "On Findings, say who will fix each one. When they say it is fixed, go and look, then close it. If it needs money, press Request to finance: it goes straight to the finance team.",
      },
      {
        title: "When it keeps coming back: a corrective action",
        body:
          "Give it an owner and a deadline. Roy reminds them, and tells management when it is late. You decide at the end whether it worked.",
        navigateTo: "/quality/capa",
        anchor: "capa-raise",
        action: "observe",
        cue: "You can also raise one from an incident, a complaint, a finding or an audit.",
      },
      {
        title: "Every week: look at the departments",
        body:
          "Monitoring rates each department green, amber or red. Talk to the ones in red. Record an observation when you see a dress code, ID card or hand washing problem.",
        navigateTo: "/quality/monitoring",
        anchor: "monitoring-tabs",
        action: "observe",
        cue: "Start with Department scorecards.",
      },
      {
        title: "Every month: audit, training, policies, report",
        body:
          "Do the planned audits. Check who needs training. Look at policies due for review. Then open QA reports on the dashboard and pick Monthly QA: Roy writes it from the records.",
        navigateTo: "/quality/audits",
        anchor: "audits-tabs",
        action: "observe",
        cue: "Plan an audit puts it on the calendar.",
      },
      {
        title: "If you are lost",
        body:
          "Press Show me how at the top of any page: it explains that page part by part, and nothing is saved. Or ask Roy with the round button at the bottom right, for example: how do I do an inspection?",
      },
    ],
  },

  {
    id: "qa-dashboard",
    title: "The QA Dashboard and complaints",
    summary: "The hospital's quality position on one page - pending and resolved issues, inspections due, complaints - and how to log a complaint and run the QA reports.",
    roles: ["quality_assurance", "admin", "management", "ops"],
    homeRoute: "/quality/dashboard",
    estMinutes: 4,
    steps: [
      {
        title: "Four numbers, read from the real records",
        body:
          "Pending issues, resolved issues, inspections due and open complaints. Nothing is typed in twice: incidents, repairs, audits, complaints, poor feedback (rated 2 or below) and inspection findings are counted from the pages where the work is done. Click a number for the list behind it.",
        navigateTo: "/quality/dashboard",
        anchor: "qa-kpis",
        action: "click",
        cue: "Click Pending issues",
      },
      {
        title: "Each issue opens where it is worked",
        body:
          "Every row in the list says what it is (incident, repair, complaint, poor feedback, inspection finding) and opens on its own page. A repair that needs money has To finance, which raises a request to finance already linked to the job.",
      },
      {
        title: "Log a complaint",
        body:
          "Anyone can log a patient's complaint - the front desk takes most. Pick the patient (or type a name), the channel (in person, phone, email, letter, feedback form), the department and what happened. The person who logs it sees only the reference; the register is confidential to QA, management and admin.",
        anchor: "qa-log-complaint",
        action: "observe",
        cue: "Log a complaint opens the form.",
      },
      {
        title: "Follow a complaint to the end",
        body:
          "A complaint goes Open, Investigating, Resolved (with the response to the patient), then Closed. A complaint past its due date alerts QA once. If something must change, raise a corrective action from it.",
      },
      {
        title: "QA reports",
        body:
          "QA reports writes the daily, weekly and monthly quality reports and the reports on complaints, incidents, inspections, audits, training and corrective actions, from the records. Pick one to open it in Write a report; Download the figures (Word) gives you the numbers on their own.",
        anchor: "qa-reports-menu",
        action: "observe",
        cue: "Pick a report from this menu.",
      },
    ],
  },

  {
    id: "qa-inspections",
    title: "Daily inspections",
    summary: "Inspection rounds, standard checklists, scoring, findings with before-and-after photos, and checking the fix.",
    roles: ["quality_assurance", "admin", "management", "ops", "nurse"],
    homeRoute: "/quality/inspections",
    estMinutes: 5,
    steps: [
      {
        title: "Today: what is due",
        body:
          "Today lists the rounds due now - which checklist, where, how often - and inspections in progress (Continue). A round with no inspection in its period is due; past it, overdue. Due rounds count on the QA Dashboard.",
        navigateTo: "/quality/inspections",
        anchor: "inspections-tabs",
        action: "click",
        cue: "Click Today",
      },
      {
        title: "Start an inspection",
        body:
          "Start an inspection (or Start on a due round): pick the area and checklist. Answer every item Pass, Fail or N/A, with a comment, and take a 'before' photo of anything wrong - photos are shrunk on the phone before upload. Critical items are safety items.",
      },
      {
        title: "Submit: the score and the findings",
        body:
          "Submitting scores it (passed out of passed + failed) and turns every failed item into a finding with a due date. Open findings count as pending issues.",
      },
      {
        title: "Fix and check the finding",
        body:
          "On Findings, the person responsible records what was done with an 'after' photo; QA checks the fix and closes it. A finding past its due date alerts QA. Needs money? Request to finance from the finding. Needs more than a quick fix? Raise a corrective action.",
        anchor: "inspections-kpis",
        action: "observe",
        cue: "Open findings, fixed-to-check and overdue are counted here.",
      },
      {
        title: "Set up rounds and checklists",
        body:
          "QA and admin keep the checklists (sections, items, which are critical) and the rounds (checklist, area, daily / weekly / monthly) on Rounds and checklists. History has every past inspection with its score.",
      },
    ],
  },

  {
    id: "qa-monitoring",
    title: "Monitoring and department scorecards",
    summary: "Incidents, maintenance, complaints, staff compliance and infection prevention over a period, with a green / amber / red scorecard per department.",
    roles: ["quality_assurance", "admin", "management", "ops"],
    homeRoute: "/quality/monitoring",
    estMinutes: 4,
    steps: [
      {
        title: "Pick a period, read the tabs",
        body:
          "Monitoring reads everything recorded elsewhere over the period you choose: Department scorecards, Incidents, Maintenance, Complaints, Staff compliance and Infection prevention.",
        navigateTo: "/quality/monitoring",
        anchor: "monitoring-tabs",
        action: "click",
        cue: "Click Department scorecards",
      },
      {
        title: "Scorecards: every red has a reason",
        body:
          "Each measure is rated green, amber or red against set thresholds; the department's rating is its worst measure, so you can always trace a red to the measure behind it.",
      },
      {
        title: "Staff compliance",
        body:
          "Punctuality is measured: each rota shift against that person's first clock-in that day (late, or missed if no clock-in). Dress code, ID cards, conduct and hand hygiene are observed - Record an observation (QA, a lead nurse or HR) with Yes / No.",
      },
      {
        title: "Maintenance and faults",
        body: "Report a fault logs broken equipment for the maintenance team; the Maintenance tab shows how many and how fast they were fixed.",
      },
    ],
  },

  {
    id: "qa-capa",
    title: "Corrective actions",
    summary: "Raise an action, give it an owner and a deadline, follow it to done, and check it worked.",
    homeRoute: "/quality/capa",
    estMinutes: 4,
    steps: [
      {
        title: "Your actions and everyone's",
        body:
          "The numbers count actions not done, overdue, escalated, done and waiting to be checked, and judged effective. Owners see their own actions; QA, management and admin see all.",
        navigateTo: "/quality/capa",
        anchor: "capa-kpis",
        action: "observe",
        cue: "Click a number to filter the list.",
      },
      {
        title: "Raise an action",
        body:
          "Raise an action: what must change, why, the owner, the deadline and the priority. Raise it from an incident, complaint, inspection finding or audit non-conformity and it stays linked to it.",
        anchor: "capa-raise",
        action: "click",
        cue: "Click Raise an action",
      },
      {
        title: "The owner does it",
        body:
          "The owner is reminded before the deadline, told when it is overdue, and it is escalated to management if it stays overdue (high priority the first day). Note adds progress; Mark done says what was done. Needs a purchase? Request to finance from the action.",
      },
      {
        title: "QA checks it worked",
        body:
          "Done is not closed. QA judges it: Effective closes it; Not effective sends it back with the reason. Owner / deadline reassigns it; Escalate sends it up by hand; Cancel action needs a reason. Every step is kept in its history.",
      },
    ],
  },

  {
    id: "qa-audits",
    title: "Quality audits",
    summary: "Plan an audit from a template, grade each criterion with evidence, raise actions for non-conformities, write it up.",
    roles: ["quality_assurance", "admin", "management", "ops"],
    homeRoute: "/quality/audits",
    estMinutes: 4,
    steps: [
      {
        title: "Plan an audit",
        body:
          "Plan an audit: pick a template (its criteria are copied onto the audit and can be changed for this one), the department, the date and the auditor.",
        navigateTo: "/quality/audits",
        anchor: "audits-plan",
        action: "click",
        cue: "Click Plan an audit",
      },
      {
        title: "Conduct it",
        body:
          "Grade each criterion - Conforms, Observation (conforms, with room to improve), Minor or Major non-conformity, or not applicable - with the evidence. A non-conformity needs evidence.",
      },
      {
        title: "Complete: score and actions",
        body:
          "Completing needs every criterion graded. The score is the share of applicable criteria that conform. Each non-conformity can raise a corrective action linked to it. Reopen to correct it reopens a completed audit with a note.",
        anchor: "audits-kpis",
        action: "observe",
        cue: "Overdue, next 30 days, average score and non-conformities.",
      },
      {
        title: "Templates and write-ups",
        body:
          "Templates keeps the standard audits. A completed audit can be written up in Write a report. Audits planned the old way on Audits & Maintenance open here read-only.",
        anchor: "audits-tabs",
        action: "observe",
      },
    ],
  },

  {
    id: "qa-training",
    title: "Training records",
    summary: "Who is up to date on required training, sessions with attendance, training done elsewhere, and your own record.",
    homeRoute: "/quality/training",
    estMinutes: 3,
    steps: [
      {
        title: "Who is up to date",
        body:
          "For each required topic, each staff member is up to date, due soon, expired or never done - from their latest attended record and how often the topic must be renewed.",
        navigateTo: "/quality/training",
        anchor: "training-tabs",
        action: "click",
        cue: "Click Who is up to date",
      },
      {
        title: "Record a session",
        body:
          "Session records a training: topic, date, trainer and who attended. Staff not yet on the staff register can be added by name; they count in attendance but not in the matrix.",
      },
      {
        title: "Training done elsewhere",
        body: "Training done elsewhere records a course someone did outside, with its certificate.",
      },
      {
        title: "Topics and My training",
        body:
          "Topics sets what training exists, how often it is renewed and which roles must have it (QA, HR, admin, management). Everyone sees their own record on My training.",
        anchor: "training-kpis",
        action: "observe",
        cue: "Up to date, expired or not done, sessions and attendance.",
      },
    ],
  },

  {
    id: "qa-policies",
    title: "Policies & SOPs",
    summary: "Read the hospital's policies and procedures, confirm you have read them, and (for QA) keep them current.",
    homeRoute: "/quality/policies",
    estMinutes: 2,
    steps: [
      {
        title: "Every policy in one place",
        body:
          "Every member of staff can read the published policies and SOPs: Open reads it, Download saves the file. 'For you to read' counts the ones waiting for you.",
        navigateTo: "/quality/policies",
        anchor: "policies-kpis",
        action: "click",
        cue: "Click For you to read",
      },
      {
        title: "Confirm you have read it",
        body:
          "Where a policy asks for it, press 'I have read and understood this' after reading. A new version asks again; QA sees who has and who has not.",
      },
      {
        title: "Keeping them (QA, management, admin)",
        body:
          "Add a document starts a draft; upload versions, publish it, retire it. Publishing sets the next review date, and QA is told when a review falls due.",
        anchor: "policies-add",
        action: "observe",
        cue: "Only QA, management and admin see Add a document.",
      },
    ],
  },

  {
    id: "requests-to-finance",
    title: "Requests to finance",
    summary: "Ask finance to pay for something - a repair, equipment, supplies - with quotations, then follow it to approval, order and delivery.",
    homeRoute: "/requests",
    estMinutes: 4,
    steps: [
      {
        title: "Anyone can ask",
        body:
          "Requests to finance is in everyone's menu (finance: Finance › Requests from departments). The numbers show what is waiting for finance, questions asked, approved to order, on order and approved this month.",
        navigateTo: "/requests",
        anchor: "requests-kpis",
        action: "observe",
        cue: "Click a number to filter the list.",
      },
      {
        title: "New request",
        body:
          "New request: a title, the category, your department, the urgency (routine, urgent, emergency), when it is needed, the items with quantities and prices (Add a line), and why. Attach the quotations - photos or PDFs, up to 10 MB each. Raised from a repair, corrective action, inspection finding or audit, it stays linked to it.",
        anchor: "requests-new",
        action: "click",
        cue: "Click New request",
      },
      {
        title: "Finance decides",
        body:
          "Finance opens the request: Approve (with the amount and the chosen quotation), Decline with a reason, or Ask a question. Finance is reminded if a request waits too long - 4 hours for an emergency, a day if urgent, 5 days if routine.",
        caution: true,
      },
      {
        title: "Answer finance",
        body: "If finance asks a question you are notified; Answer finance replies in the request's thread. Change edits it while it is still waiting; Withdraw cancels it.",
      },
      {
        title: "Ordered, then delivered",
        body:
          "Finance marks it Ordered / paid with the supplier and order reference, and the department marks it Delivered with a note, attaching the invoice, receipt or delivery photo. The linked repair or action shows the request's progress.",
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
