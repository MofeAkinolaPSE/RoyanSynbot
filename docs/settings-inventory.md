# Roy for every hospital: what is core, what is a setting, what is data

Stage 3 of the plan (28 Dec 2026). Roy was built with one client, Royan, and its rules are written into the code:
about 430 places are marked with the meeting or day a rule came from ("client, 17 Dec 2026", "pharmacy meeting"),
and 262 places name Royan's companies (ROYAN, SCANCARE, UROLOGY) in 56 files. This is the sorting of all of it, so a
second hospital runs the same code with its own settings and its own data.

- **Core:** right for any hospital. Stays as it is, for everybody.
- **Setting:** a fair choice another hospital could make differently. Becomes a switch, with Royan's choice as the default.
- **Data:** names, prices, lists and forms. Comes from the client (our Excel templates or their old system), never from code.

## 1. Core (about 85% of the 430)

Most of what Royan asked for is simply how a good hospital system works, and every client gets it unchanged:

- One visit, one bill; the stay on one bill; nothing billed twice; a voided bill frees its orders to be billed again
- Every bill line names what it is for; receipts numbered by the hospital; cheques need their number
- Only what is in stock and in date is offered, prescribed, billed or counted as stock (drugs and consumables)
- Refunds: one list, started at the cashier, paid by finance, posted to the books
- The correction pen: reduce, reallocate, refund, reverse, each with a reason and in the books
- Notes: unsigned notes kept as drafts on any computer; addenda never change the note; who changed what is kept
- Vitals corrected where they are seen, the original kept
- Lab: results verified once, changed only by an amendment that keeps the original; critical values raise an alert
- Pharmacy: first-expiry batch first; sales returns back on the shelf; a paid drug not given waits to be refunded
- Waiting for a result: the patient leaves the queue and comes back to it when the result is out
- Finished visits close by themselves; a visit left open from an earlier day is offered, not duplicated
- Names picked from staff lists, not typed; Show me how on every page; What's new told once to each person
- HMO: the claims form, signing on the tablet, month-end claims, the HMO's agreed prices, cover checks before giving

These need nothing done except the tests that already guard them (stage 1).

## 2. Settings (about 40 choices)

Royan's choice is the default. ★ = Royan already changed its mind once, so it is the first to become a switch.

### Billing and the cashier
| Setting | Royan's choice | Where it lives now |
|---|---|---|
| Pay before care | private outpatients pay first (already a setting: `pay_first`) | stage_billing, billing_setup |
| ★ HMO member paying privately is charged | our own list price (was the HMO's price until 26 Dec) | services/coverage.py `price_payer_id`, `at_own_prices` |
| HMO with no cover rule for a service | pays it all (`default_full`) | services/coverage.py |
| Who may ask for a discount | any department except the cashier | billing_hospital `request_discount` |
| Who approves a discount | finance, management or admin, never the one who asked | billing_hospital `decide_discount` |
| Who starts a refund / who pays it | cashier desk / finance | billing_corrections `_REFUND_DESK`, `_REFUND_PAYERS` |
| Pay after care | the cashier may allow it for a private patient | billing_stay_charges, stage_billing |
| Monthly billing (running tab) | on | services/monthly_billing.py |
| Patient card | lasts 3 years, renewal fee | services/patient_cards.py |
| Invoice layout | the hospital's form (CGHS Code column, "Conservative Charges") | pages/HospitalInvoice.tsx |
| Who signs receipts | the cashier; Scancare's receipts are not signed | BillingWorkspacePanel, HospitalInvoice |
| HMO claims form signatures | only the patient signs; pharmacist and HMO officer confirm on screen | billing_documents, HospitalInvoice |

### Wards
| Setting | Royan's choice | Where |
|---|---|---|
| ★ Bed night | the first night at once, then one at every noon | services/stay_billing.py `nights_between` |
| Daily nursing fee | the day they came in, then every midnight | services/stay_billing.py `nursing_days` |
| Before discharge | a clinical note, a summary with no gaps, nothing owed | queue_discharge |

### Pharmacy
| Setting | Royan's choice | Where |
|---|---|---|
| Brands by payer | on: each payer gets its own products | services/payer_brands.py |
| A private outpatient's drugs | checked by the pharmacy before the cashier | stage_billing, pharmacy_dispensing |
| Pharmacy technician | works as a pharmacist | middleware.py, AuthProvider.tsx |
| Free stock and promo batches | sold at the batch's own price | fin/hospital.py |

### Clinical
| Setting | Royan's choice | Where |
|---|---|---|
| ★ A signed nurses' note | locked; anything more is an addendum (changed 23 Dec) | queue_clinical `mark_mine` |
| Who may change a note | the writer, any doctor, any nurse on a nurses' note | queue_clinical `mark_mine` |
| A note before the consultation ends | not required (a simple consultation may need none) | queue_clinical |
| The doctor who opens a visit | becomes the visit's doctor | services/visit_doctor.py |
| The OPD queue | starts again at midnight, numbers too | pages/ClinicalQueue.tsx |
| An antenatal patient | also on the gynaecology queue | queue_clinical |
| Lab sample | one click: collected at the bench is received (no separate reception) | lab.py |
| Who may remove a lab test ordered wrongly | senior lab staff, lab, nurses | record_cleanup.py |
| Doctors writing on paper | supported (paper clinic, scanned notes) | pharmacy, scanned_notes |

### Access
| Setting | Royan's choice | Where |
|---|---|---|
| Idle sign-out | set per person on User Access (already a setting) | lib/idle.ts |
| Sign in with the username alone | for the people the admin chooses (already a setting) | AdminUsers |
| Who may change prices | given person by person (already data) | services/grants.py |

## 3. Data (per client)

| What | Royan today | For a new client |
|---|---|---|
| **The companies that bill and keep books on their own** | Royan Hospital, Scancare (imaging), Urology, named in 262 places with their bill prefixes (SCR-, URB-) | A companies list: name, short code, bill and receipt prefixes, its own books or not, its own cashier or not, which services it sells. **The biggest single job of stage 3.** |
| Letterhead, address, logo, invoice signatories | partly settings already (`signatory_*`) | the hospital's details page |
| Price lists | Royan's and Scancare's lists, HMO agreed prices | our Excel templates |
| HMOs, plans, cover rules, brand lists | from Hope and the HMO desk | our Excel templates |
| Staff, roles, signatures | loaded from Hope | our Excel template |
| Wards, rooms, beds, nightly rates | set up in Roy | our Excel template |
| Drugs, consumables, batches | from Hope and Sage | our Excel template, or their old system |
| Lab tests, report lines, reference ranges | Hope's, kept as they were | a default set, theirs on top |
| Vaccine schedule, consent forms | Nigeria's schedule; Royan's forms | default set, editable |
| Old records | Hope (10 years) and Sage (the books): one-off converters | a converter for their old system, or Excel |

The Hope and Sage code (carry-over cards, placeholder names, "from Hope" labels) is migration code: it stays for
Royan, does nothing where there is no Hope history, and should sit apart from the product.

## 4. Order of work

1. **A Settings page and one settings store** for the whole hospital, built on `royan_billing_settings`, which already
   holds `pay_first` and the signatories. Start with the three ★ settings, each with a test for both choices.
2. **Companies as data.** Replace the 262 hard-coded ROYAN / SCANCARE / UROLOGY with the companies list. Royan's three
   become three rows; a client with one company has one row and never sees Scancare or Urology.
3. **The Excel templates and one importer** (patients, prices, HMOs and cover, staff, wards and beds, drugs).
4. **The rest of the settings,** in the order clients ask about them.
5. **Starting profiles** ("private hospital with HMOs", "clinic, outpatients only") that set many switches at once.

Every step keeps Royan exactly as it is: its choices are the defaults, and the stage 1 tests must pass at every step.
