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
| L6 | One queue row per patient visit. The side panel collects specimens for all of that visit's tests, switches between them, saves them, and prints one combined report. The doctor sees one result per patient. | Next |
| L7 | Report layout: test name as the heading, then a table of Parameter, Result, Unit and Range, with abnormal results flagged. | Next |

## 2. Pharmacy
| # | Item | Status |
|---|------|--------|
| P1 | "Prescribed by" shows the doctor's name. | Done |
| P2 | Batch choice reads "FIFO — recommended". | Done |
| P3 | HMO patients are not blocked. A side panel shows covered / not covered for each drug (also in the lab). | Planned |
| P4 | Signature tab: "Sign on the tab", the patient signs, "Save signature", and the claims form opens with the signature on it. | Planned |

## 3. Front desk and OPD queue
| # | Item | Status |
|---|------|--------|
| F1 | Choosing a visit type (e.g. Antenatal) fills in the department and the likely care setting. Both can still be changed. The "visit consultation or outside procedure" button stays. | Planned |
| Q1 | New patient: only **Vitals** shows. After vitals are saved, the patient goes to the cashier. After payment, **Nurse** and **Doctor** show. Vitals are taken once. | Planned |
| Q2 | The nurse dropdown lists only nurses who are online. | Planned |
| Q3 | The queue resets every 24 hours (no more patients "waiting 142 h"). | Planned |

## 4. Billing and receipts
| # | Item | Status |
|---|------|--------|
| B1 | The cashier can add or remove lines on the bill's Detail tab, and the total updates (e.g. the patient pays for 2 of 4 tests). | Planned |
| B2 | The ₦7,500 "Miscellaneous" line reads "Registration". | Planned |
| B3 | Drug lines are billed at the pharmacy unit price (e.g. Paracetamol 500 mg × 9 at ₦11.25), not ₦0. | Planned |
| B4 | Paid patients move to "Recently completed". | Planned |
| B5 | Neater receipt and invoice, with a small-paper (80 mm) receipt option. The patient signature line is removed. | Planned |
| B6 | A "Hide my name" tick on lab, HMO and pharmacy receipts. The title and signature still print. | Planned |

## 5. Doctor
| # | Item | Status |
|---|------|--------|
| D1 | The Vitals tab shows the nurse's latest saved vitals. | Planned |
| D2 | The Results tab lists ordered results and opens each one. Workspace cards open straight to the result, with no duplicate cards. | Planned |
| D3 | "Amend" edits the original note and marks it "Corrected". It no longer adds an addendum. | Planned |
| D4 | A diagnosis is optional when signing. A free-text diagnosis is allowed alongside the ICD search. | Planned |
| D5 | PCE cover sheet shows the latest vitals, immunizations and allergies directly. Allergies carry across visits, and more can be added. | Planned |
| D6 | Plan dialogs (medication, lab, radiology, procedure, immunisation) let you add several items without closing. | Planned |
| D7 | Prescribing has a "tablets per dose" field. Quantity = tablets × frequency × days (e.g. 2 × 3 × 5 = 30). | Planned |

## 6. HMO
| # | Item | Status |
|---|------|--------|
| H1 | Claims form: a clean diagnosis line and a short clinical summary. | Planned |
| H2 | An "HMO officer sign" button. The patient's and the officer's signatures appear side by side. | Planned |
| H3 | Claims history for each patient, printable for past visits. | Planned |
| H4 | Signature pad: see the recommendation below. | Planned |

## 7. Finance
| # | Item | Status |
|---|------|--------|
| N1 | Statements show ₦0 and "Not live yet: set the cut-over date". Set the go-live date and post payments, so revenue, cost of sales, profit and cash flow fill in. | Planned |
| N2 | The receipts register lists every receipt (only one test receipt showed). | Planned |
| N3 | The invoice register opens a side panel to view or edit an invoice before printing. Receipts can be taken from Finance as well. | Planned |

## 8. ScanCare (PACS)
| # | Item | Status |
|---|------|--------|
| S1 | "Start scan" opens the report page with "Waiting for images from the image server…". When the study arrives (matched by MRN), the images attach on their own. "View report" shows the text and the images. | Planned |

## 9. User Access
| # | Item | Status |
|---|------|--------|
| U1 | New roles: Pharmacy technician and Laboratory technician, each with its own page set. | Planned |

## Signature pad recommendation
- **Cheapest that works with the browser:** a Windows tablet or any touchscreen. The app's signature box already works with finger or stylus, so no driver is needed.
- **Dedicated pad:** the Wacom One small pen tablet (CTL-472). It works as a pen-mouse in any browser, with no extra software beyond the Wacom driver. Approx. ₦60–90k.
- **Avoid** pads that need vendor SDKs (Topaz, Wacom STU): they need a local bridge service to talk to a web app.
