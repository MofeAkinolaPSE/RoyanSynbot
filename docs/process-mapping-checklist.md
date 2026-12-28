# Process-mapping checklist for a new hospital

For the consultants who set up Roy for a new client. Work through it with the hospital's managers, then with the
staff who do each job, ideally while watching them do it. Every question says where its answer goes in Roy:

| Tag | Where the answer goes | Who does it |
|---|---|---|
| **S** | A setting: Settings › Hospital identity, Hospital rules, Modules | Consultant, in Settings |
| **P** | The process map: Settings › Processes (move, add or remove a step) | Consultant, in Settings |
| **D** | Data: lists, prices, staff, forms (Excel templates, then import) | Consultant with the client's staff |
| **G** | A gap: Roy cannot do it yet | Write it on the gap list for the product team |

Roy's defaults are how Royan Hospital works. A question that the client answers "the same as Royan" needs no work.

**The rule for gaps:** a gap is never built for one client alone. The product team builds it as a general feature,
switched off by default, in the one codebase that every client runs, and only the clients who need it switch it on.
Write each gap as: what the hospital does, who does it, how often, and what goes wrong without it.

---

## 1. The organisation

1. What is the hospital's name as patients see it, and as it appears on letterheads? Logo, address, phones, email, website? **S** (Hospital identity › Companies)
2. Are there other companies, subsidiaries or departments that bill on their own (a diagnostics centre, a pharmacy, a specialist clinic)? **S** (Add company)
   - For each: does its money go into the hospital's books, or into books of its own? **S**
   - Does it number its own bills and receipts? Which prefixes? **S**
   - Which services does it bill? **S** (the company's "Services it bills")
   - Does it take the patient's card? Do HMO cover and HMO prices apply to it? Can the cashier change its bills? **S**
3. What should the assistant be called, and what colour should the app be? **S** (Branding)
4. Which parts of the hospital exist at all: wards, theatre, lab, imaging, pharmacy, immunisation, antenatal, physiotherapy, specialist clinics? Switch off what they do not have. **S** (Modules)

## 2. Front desk and registration

1. What does the front desk collect from a new patient? Which fields are required? **D** / **G** if a field is missing
2. How are hospital numbers formed today? Do existing patients keep their numbers? **D**
3. Is there a registration fee? A card or folder fee? How much, and who is exempt? **D**
4. What kinds of visit does the desk book (consultation, follow-up, review, procedure, lab only, scan only, antenatal, immunisation)? **D** (visit purposes)
5. How does the desk find an existing patient (name, phone, number, card)? Are duplicates a problem? **G** if they need something new
6. Who decides which doctor or clinic the patient sees? **P**

## 3. The outpatient visit (the main process map)

Draw the visit on paper with the staff first, then build it in Settings › Processes.

1. What happens, in order, from the moment a patient walks in until they leave? **P**
2. Are vitals taken for every patient? Before or after payment? **P**
3. Where does the patient pay?
   - before seeing the doctor (the consultation fee)? **P** (a Payment step before Consultation)
   - before each test, scan or drug? **P** (a Payment step between Consultation and Services)
   - once, at the end of the visit? **P** (one Payment step after Services)
4. Who pays first: every private patient, or everyone except HMO patients? **S** (pay first)
5. Does the pharmacy check a prescription (stock, strength, quantity, price) before the patient pays for it? **P** (Pharmacy check step)
6. Are emergencies ever held for payment? (Roy never holds an emergency.) **G** if they want something else
7. Does the patient come back for results on another day? Is the results review charged? **P** (Results review step) / **D**
8. Is there a step Royan does not have (a counselling session, an insurance check, a social worker)? **P** (add a custom step), and **G** if Roy must do something at that step

## 4. Payments, billing and money

1. Payment methods taken: cash, POS, transfer, cheque, patient card (deposit)? **D**
2. Do patients keep a deposit on a card that is drawn down? **S** (patient card, per company)
3. Who may give a discount, and who approves it? **D** (roles) / **G**
4. Can a patient leave owing? Who decides, and how is it followed up? **S** / **P**
5. Are there corporate clients billed monthly? **D**
6. How are refunds handled and approved? **D** (roles)
7. What does the cashier's end-of-day report look like today? Who checks it? **G** if different from Roy's
8. Which prices list: one list, or several (private, HMO, staff, corporate)? **D**
9. How is a night in a bed charged: at 12 noon, or every 24 hours? **S** (Hospital rules)

## 5. HMOs and insurance

1. Which HMOs, with which plans and negotiated prices? **D**
2. Are some services not covered, or covered only with approval (pre-authorisation)? **D**
3. Does an HMO member who pays privately pay the hospital's list price or the HMO's price? **S** (Hospital rules)
4. How and when are claims sent (monthly, per visit)? What does each HMO want on the claim form? **D** / **G**
5. Who chases unpaid claims? **D** (roles)

## 6. Pharmacy

1. One pharmacy or several (outpatient, inpatient, store)? **D** (stores)
2. Does the pharmacy check prescriptions before payment? **P**
3. Are drugs sold over the counter without a prescription? **S** (visit purpose) / **D**
4. How are expiries, returns and stock counts handled? **G** if different from Roy's
5. Drug list with prices, strengths and pack sizes. **D**

## 7. Laboratory and imaging

1. Which tests and scans are done in-house, and which are sent out? **D**
2. Is the sample taken before or after payment? **P**
3. Who verifies and releases a result? **D** (roles)
4. How are results given to patients: printed, email, WhatsApp? **S** / **G**
5. Are there imaging machines that send images to Roy (PACS)? **G** (needs a site visit)

## 8. Wards, admission and discharge

1. Wards, rooms and beds, with their daily prices. **D**
2. Is a deposit taken on admission? How much? **D** / **P**
3. What do nurses record (notes, drug charts, fluid charts)? Can a signed note be changed? **S** (Hospital rules)
4. Can a patient be discharged while owing? **P**
5. Who writes the discharge summary, and what goes in it? **D** (template)

## 9. Theatre and procedures

1. Which procedures, at what prices, with which consumables? **D**
2. Is a procedure paid for before it is done? **P**
3. Who books the theatre? **D** (roles)

## 10. Specialist clinics and departments

For each clinic (urology, eye, dental, fertility, physiotherapy and so on):

1. Is it part of the hospital, or a company of its own? **S** (Add company)
2. Its consultation fees, procedures and prices. **D**
3. What does its consultation form ask, beyond the general one? **D** (form template) / **G** until clinic templates exist
4. Does it keep its own stock? **D** (department store)
5. Does its visit follow the main process map, or one of its own? **P**

## 11. Stores, procurement and finance

1. How is stock bought: request, approval, order, receipt? **D** (roles) / **G**
2. Which stores exist, and who may issue from each? **D**
3. Chart of accounts, banks and opening balances. **D**
4. Which reports do the owners and finance read every week? **G** if Roy does not have them

## 12. Staff and access

1. Every member of staff with their role (and second roles). **D**
2. Who may see what? Start from the role templates, then untick pages per person on User Access. **D**
3. Who approves leave, discounts, refunds, write-offs? **D**

## 13. Moving their data in

1. What system do they use today (paper, Excel, another system)? **D**
2. Which records come across: patients, prices, HMOs, drug list, stock, balances owed? **D**
3. From what date does Roy take over? **D**

---

## After the visit

1. Set the answers tagged **S** and **P** in Settings, with the hospital's manager watching.
2. Fill the Excel templates for the **D** answers and import them.
3. Send the **G** list to the product team, each gap with what the hospital does, who does it, how often, and what goes wrong without it.
4. Walk through a whole visit with the staff on a test patient before go-live.
