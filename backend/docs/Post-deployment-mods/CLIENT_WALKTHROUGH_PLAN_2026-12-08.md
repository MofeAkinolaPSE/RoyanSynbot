# Client walkthrough: fix plan (8 Dec 2026)

Source: the client's walkthrough (front desk to finance), about 30 screenshots, and photos of Hope's urinalysis screen.
Status key: **Done** = built and checked locally · **Next** = in progress · **Planned** = not started.

## 1. Laboratory (highest priority: templates)
| # | Item | Status |
|---|------|--------|
| L1 | Result templates were empty (test name plus one blank line). Each test now loads its full lines in this order: saved template, then lines rebuilt from Hope's result history, then a standard template (E/U/Cr, FBC, FBC/MP, urinalysis, LFT, lipids, MP, FBS/RBS, HbA1c, Widal, HBsAg, HCV, HIV, VDRL, PT, group/genotype, ESR, uric acid, PCV, Hb). Each line has units and a normal range. Migration 292 rebuilds the templates from Hope's history on the server. | Done |
| L2 | Urinalysis matches Hope's screen: Colour, Turbidity/Clarity, pH, Urobilinogen, Protein, Specific gravity, Blood, Glucose, Nitrites, Leukocytes, Bilirubin, Ascorbic acid, Ketone. Each has a dropdown. Other qualitative lines (Positive/Negative, Reactive) are dropdowns too; numeric lines take a number and flag H/L. | Done |
| L3 | "Ordered by" and "Collected by" show staff names, not IDs. | Done |
| L4 | Specimen form: container and volume are dropdowns, and the label is filled in automatically (patient + test). | Done |
| L5 | "Collect specimen" also receives the specimen and opens the Result tab. The separate "Receive" step is gone. | Done |
| L6 | One queue row per patient visit. The side panel collects specimens for all of that visit's tests, switches between them, saves them, and prints one combined report. The doctor sees one result per patient. | Done |
| L7 | Report layout: test name as the heading, then a table of Parameter, Result, Unit and Range, with abnormal results flagged. | Done |
| L8 | Every test in the catalogue (all 279) now opens with its own lines. Before, 106 had none, and cultures, stool analysis and glucose profiles were one line each. Cultures (urine, HVS/ECS, wound, ear, eye, throat, semen, sputum, blood, CSF) get Macroscopy, Microscopy, Gram stain, Culture (organism, colony count) and a 28-antibiotic sensitivity list, each answered S, I or R. Other tests: stool analysis gets macroscopy, microscopy and occult blood; semen analysis follows WHO; glucose profiles get one line per point; 24-hour urine gets volume, concentration and output; body fluids, ABG, clotting, thyroid, tumour markers, hormones, and serology with Reactive/Non-reactive dropdowns. A combined test (FBC/MP/Widal, Blood group and genotype) gets each part's lines under its own heading. Where Hope recorded a test, the lab's own units and ranges are kept. Migration 294 switches off a stray "Imported lab order" template that gave the urine pregnancy test blood-count lines. | Done |
| L9 | More detail on the report (screen, print and emailed PDF). Each test shows specimen and container, when it was collected, reported and verified, and by whom. Lines are grouped under sub-headings, with a separate Flag column (H, L, A = abnormal finding, C = critical) and a flag key. "< 5.2" and ">= 15" style ranges and qualitative results (Reactive, Growth) are flagged. There is a Comment line, and the reason for any amendment. | Done |

## 2. Pharmacy
| # | Item | Status |
|---|------|--------|
| P1 | "Prescribed by" shows the doctor's name. | Done |
| P2 | Batch choice reads "FIFO — recommended". | Done |
| P3 | HMO patients are not blocked. A side panel shows covered / not covered for each drug (also in the lab). | Done |
| P4 | Signature tab: "Sign on the tab", the patient signs, "Save signature", and the claims form opens with the signature on it. | Done |

## 3. Front desk and OPD queue
| # | Item | Status |
|---|------|--------|
| F1 | Choosing a visit type (e.g. Antenatal) fills in the department and the likely care setting. Both can still be changed. The "visit consultation or outside procedure" button stays. | Done |
| Q1 | New patient: only **Vitals** shows. After vitals are saved, the patient goes to the cashier. After payment, **Nurse** and **Doctor** show. Vitals are taken once. | Done |
| Q2 | The nurse dropdown lists only nurses who are online. | Done |
| Q3 | The queue resets every 24 hours (no more patients "waiting 142 h"). | Done |

## 4. Billing and receipts
| # | Item | Status |
|---|------|--------|
| B1 | The cashier can add or remove lines on the bill's Detail tab, and the total updates (e.g. the patient pays for 2 of 4 tests). | Done |
| B2 | The ₦7,500 "Miscellaneous" line reads "Registration". | Done |
| B3 | Drug lines are billed at the pharmacy unit price (e.g. Paracetamol 500 mg × 9 at ₦11.25), not ₦0. | Done |
| B4 | Paid patients move to "Recently completed". | Done |
| B5 | Neater receipt and invoice, with a small-paper (80 mm) receipt option. The patient signature line is removed. | Done |
| B6 | A "Hide my name" tick on lab, HMO and pharmacy receipts. The title and signature still print. | Done |

## 5. Doctor
| # | Item | Status |
|---|------|--------|
| D1 | The Vitals tab shows the nurse's latest saved vitals. | Done |
| D2 | The Results tab lists the visit's results with every parameter and "Print all lab results" (done). Still to do: the Workstation cards ("My investigations", "Results to review") open straight to the result, and duplicate cards are removed. | Next |
| D3 | "Amend" edits the original note and marks it "Corrected" (who, when, why). The wording before the correction is kept and shown under "Show the wording before correction". | Done |
| D4 | A diagnosis is optional when signing. A free-text diagnosis is allowed alongside the ICD search. | Done |
| D5 | PCE cover sheet shows the latest vitals, immunizations and allergies directly. Allergies carry across visits, and more can be added. | Next |
| D6 | Plan dialogs (medication, lab, radiology, procedure, immunisation) let you add several items without closing. | Done |
| D7 | Prescribing has a "tablets per dose" field. Quantity = tablets × frequency × days (e.g. 2 × 3 × 5 = 30). | Done |

## 6. HMO
| # | Item | Status |
|---|------|--------|
| H1 | Claims form: a clean diagnosis line and a short clinical summary. | Done |
| H2 | "Sign as HMO officer" on the HMO Desk. The officer's saved signature (My workspace › My signature) prints beside the patient's. | Done |
| H3 | Claims history for each patient, printable for past visits. | Done |
| H4 | Signature pad: see the recommendation below. | Done |

## 7. Finance
| # | Item | Status |
|---|------|--------|
| N1 | Statements showed ₦0 because Roy Books was never switched on. **Setup step for finance, no code change:** Roy Books › Setup › Settings › Go-live (cut-over) date, then Close › "Post bills, payments & dispenses in range" from that date. Revenue, cost of sales, profit and cash flow then fill in. | Action: finance |
| N2 | The receipts register showed only 1 receipt. Same cause as N1: it lists Roy Books' receipts, which fill in after go-live and the backfill. Void the test receipt RCP-000001 afterwards. | Action: finance |
| N3 | The invoice register opens a side panel to view or edit an invoice before printing. Receipts can be taken from Finance as well. | Next |

## 8. ScanCare (PACS)
| # | Item | Status |
|---|------|--------|
| S1 | "Start scan" opens the report page with "Waiting for images from the image server…". When the study arrives (matched by MRN), the images attach on their own. "View report" shows the text and the images. | Done |

## 9. User Access
| # | Item | Status |
|---|------|--------|
| U1 | New roles: Pharmacy technician and Laboratory technician, each with its own page set. | Done |

## Second review (9 Dec 2026)
| # | Item | Status |
|---|------|--------|
| R1 | **Signing tablet.** A tablet stays open on the Signing tablet page. The pharmacist presses Send to signing tablet. The patient's name and the visit's drugs appear on the tablet, and the patient signs with the pen. The signature lands on the HMO claims form and the pharmacist's screen updates by itself. The sign pop-up opens by itself when the last drug on an HMO visit is dispensed; Later leaves it on the Signature tab. The separate per-dispense Capture signature button is gone (one signature per visit). Migration 295. | Done |
| R2 | Pharmacy queue and Dispensed today: one row per visit, with a drug count and numbered drug names. Lab, ScanCare and pharmacy Done today rows group by visit too. The pharmacy panel numbers the visit's drugs and moves to the next drug after each dispense. Batch and expiry are labelled optional (they record the pack's own batch when it differs from the stock batch picked). | Done |
| R3 | Lab: pressing Record Result no longer clears typed values. The visit's tests are a numbered list with each test's next step. Each test has its own report. Email to patient can add the visit's other verified tests, each as its own PDF in the same email. The signatory's saved signature prints above the name on screen and in the PDF. | Done |
| R4 | Prescribe: the drugs added are a numbered list (click for details). Per dose counts tablets, capsules or mL, not packs. A one-line summary (form, strength, class, route, pack size) shows for the picked drug. | Done |
| R5 | Billing: the side panel is larger and coloured, with numbered lines and a total. The "General Consultation x 2 - no price" line came from a bill raised on 1 Dec, before the consultation had a price, and "Edit lines" carried the ₦0 over. A ₦0 line from the price list now takes today's price when the bill is edited: open the bill, Edit lines, Save. | Done |
| R6 | Finance: the Receipts list shows the cashiers' receipts (tagged Cashier, they open the printed receipt) until they are in the books. The Cost of Goods Sold journal shows Sage's 4,856 cost-of-sales lines. Purchases and Inventory adjustments say why they are empty (Sage had neither). An account opened from an entry opens on that entry's year. Empty months fold into one line, debits, credits and net movement are totalled, and an empty period offers "Show <year>" of the last activity. | Done |
| R7 | Cashier end of day: How the end-of-day count works (cashier counts and submits; Counted, waiting for accounts; accounts Mark reviewed or Query; Not counted = the cashier has not submitted). Receipts open the printed receipt. Show me how and Roy updated. Receipt numbers carry the month and restart monthly: RHR-2026-12-0001, SCR-2026-12-0001 (migration 296). | Done |
| R8 | Immunisation: the schedule showed each vaccine three times. The seed had run three times; migration 297 removes the copies and adds a key. The chart groups vaccines by age, coloured by status. Each vaccine has Give now (recorded and billed on the visit, taken from the store) and Given earlier (recorded from the card with its date, no charge, no stock). The status turns to Given. | Done |
| R9 | Specialist clinics: the Antenatal clinic also lists visits checked in as Antenatal at the front desk. | Done |

## Third review (9 Dec 2026, afternoon)
| # | What was asked | Status |
|---|---|---|
| T1 | Antenatal patient "At cashier ₦5,000" but missing from the cashier's To collect. To collect took the newest 50 bills of any status and kept the unpaid ones, so an older unpaid bill fell off the list. The server now returns every open bill (pending, part paid, disputed), however old. The clinic's At cashier button opens that patient's bills. | Done |
| T2 | Part payment. When the patient pays part, a tick "Let the patient go ahead now" releases the services; the balance stays on the bill. Earlier unpaid balances show in an amber banner at the front desk, on the patient's bills and on the cashier's bill when they come back, and are collected there. A released part-paid bill no longer holds the patient at the clinic. | Done |
| T3 | Surgery workflow simpler: Verify sits with the op notes; the extra footer buttons are gone; All cases and the daily schedule are folded away. | Done |
| T4 | Patient signs the receipt: after Receive payment a pop-up offers Send to signing tablet, Sign on this screen, or Skip. The signature prints on the receipt (migration 298). | Done |
| T5 | Name on documents: My signature has "Show my name on receipts and reports". The signature and role always print. | Done |
| T6 | Sidebar: Patients & Flow renamed Patients & Ward. | Done |
| T7 | Specialist clinics: Seen today shows one short line per patient (the diagnosis, full summary on hover); the page no longer stretches sideways. | Done |
| T8 | Training / filler entries on a real patient: admin and management can Remove (test entry) a lab test, scan, note or undispensed prescription from the visit story, the lab panel or the scan panel, with a reason. It leaves every list and report; it is kept whole and can be put back from "Removed from this record" (migration 299). Bills are not changed. | Done |
| T9 | ScanCare images: the worklist and Reported today have View report and View images (report in the app, images in their own tab, side by side). The Image server page lists every study received, matched or not, with View images. The viewer was checked end to end through nginx. Storage per study (about 7 MB an image) is normal; no change. | Done |
| T10 | Immunisation: Given earlier only on overdue vaccines; upcoming have Give now only. Cards are coloured: red overdue, amber upcoming, green given. | Done |
| T11 | Finance live (accrual): nothing reached the statements because Roy Books had no cut-over date, so every bill, payment and dispense was skipped. Typing a date in Settings only set it (no opening stock, so dispenses failed; earlier days skipped). New **Go live now** (Setup › Settings, and the Not live yet banner): sets the date for every company, sets up Scancare's books, loads the pharmacy opening stock (shelf + dispensed since − received since), posts stock received since the date, turns parked supplier invoices into supplier bills (aged payables, supplier statements), then posts bills, payments, dispensing and payroll. Safe to re-run. Sage loaded later is trued up at its own date; what is posted here stays. Also: "This month" started on the last day of the previous month (UTC); fixed. | Done |
| T12 | Finance meeting: expenses and cost of sales. (a) Pay supplier / One-off payment with a supplier now makes a supplier bill paid at once for each expense line (it was a bank voucher with the supplier's name only, so no bill, supplier ledger or statement showed it); without a supplier it stays a spend voucher. Both take a receipt / invoice attachment. Expense in the income statement, bank down, at once. (b) Store invoices (lab, other stores) become supplier bills at receipt once the books are live: lab to Cost of lab kits & reagents, others to consumables (stationery, kitchen, maintenance by name). (c) Financial Statements › Operating expenses: by account, each entry with supplier, reference and receipt. (d) An expense or income account with an unusual subtype no longer drops out of the income statement. (e) Cost of sales: drugs sell at the selling price (revenue) and the dispense posts the purchase cost (cost of drugs); a batch with no cost now opens at the drug's latest known cost so its dispenses carry a cost. Balance sheet already carries retained earnings forward and this year's profit as current earnings. Requests to finance do not post to the books (payment is entered in Purchases & Payables). | Done |
| T13 | Control Tower › Hospital activity → the books (Today / This month / This year): what the hospital did and what it became - revenue, cost of sales, expenses, cash, receivables, payables, stock - by kind of activity, with anything not in the books and the reason (link to Close & Controls). | Done |
| T14 | Journals: the entry screen saved drafts only (Post now was hidden on the saved draft), so a journal never seemed to do anything. Now: Post journal in one step (to the approver when approval is on); templates for the everyday journals (bank to bank, split / move income, move an expense, pay an expense from a bank, money in); the debit / credit side highlighted; picking the suppliers', patients' or stock control account points to Pay supplier / Record receipt / Stock adjustment so those ledgers stay right. | Done |

## Signing tablet: what to buy and how to set it up
- **Tablet:** any Android tablet with a pen. The Samsung Galaxy Tab S6 Lite (S Pen included) is the economical choice; a Galaxy Tab S9 FE also works. Any tablet with Chrome works with a finger or a cheap capacitive stylus, but a pen gives a cleaner signature.
- **Set-up:** on the tablet, open Chrome at `https://<server>/#/signing-tablet?station=pharmacy`, sign in once with a pharmacy account, and add it to the home screen. Keep the tablet on, on charge, with the screen timeout long (Settings › Display), on the hospital Wi-Fi.
- **Use:** the pharmacist dispenses; on an HMO visit the sign pop-up opens and Send to signing tablet puts the form on the tablet. The patient signs and presses Done; the pharmacist's screen shows it signed. Sign on this screen instead stays available if the tablet is off.

## What to do on the server after deploying
1. Pull, rebuild and restart: `docker compose build backend frontend && docker compose up -d --no-deps backend frontend`. Migrations 292 (lab templates from Hope's history) and 293 (note corrections) run at start-up.
2. Finance: set the go-live date and run the backfill (N1/N2).
3. Each HMO officer saves their signature once in My workspace › My signature.
4. For the pharmacy signature: set up the signing tablet (see above). Migrations 295 (signing requests), 296 (receipt numbers by month) and 297 (vaccine schedule copies) run at start-up.
5. Each lab scientist and radiologist saves their signature once (My workspace › My signature) so it prints on the reports they verify.
6. Migrations 298 (receipt signatures, name choice) and 299 (removed entries) run at start-up. For receipt signing on a tablet at the cashier, open `https://<server>/#/signing-tablet?station=cashier` on it and sign in with a cashier account.
8. Finance: Roy Books › Setup › Settings › Go live now, date 1 Dec 2026 (or the first day of real use). Then Close & Controls lists anything that could not post (e.g. a drug dispensed with no stock).
7. Clean the training entries off RH26-65109: as admin, open the visit story (or the lab test) and use Remove (test entry) on each filler test.

## January 2027: fresh start (finance and EMR)
Plan agreed 9 Dec 2026: keep testing in December, then start the books fresh from 1 January with finance's final data.
1. Finance closes 2026 in Sage and exports it (trial balance at 31 Dec 2026, GL, customer and vendor lists, invoice register, receipts). Upload in Roy Books › Setup › Sage uploads.
2. The latest EMR data (Hope) is imported as before.
3. Roy Books › Setup › Settings › Go live now, date **1 Jan 2027**. Opening stock = the pharmacy shelves on 31 Dec; the 31 Dec trial balance brings every account to Sage's figures (December test postings are absorbed into that true-up, not added on top).
4. Before go-live, take out test records that should not reach the books at all: Close & Controls › Exclude (test bills), Remove (test entry) on a patient's record.
5. From 1 Jan the Control Tower's "Hospital activity → the books" shows each day's activity and what it became; Close & Controls lists anything that did not post.
