# Connecting the X-ray and CT machines to the Royan app: meeting guide (8 Dec 2026)

A plain-language guide for the remote meeting with the hospital's IT. Server steps are in `backend/docs/PACS.md`.

---

## 1. The whole idea in one minute

Today the X-ray machine takes a picture and keeps it on its own PC. It can **send** the picture somewhere: to the
film printer, to a CD, or to an old image server that nobody can reach any more.

We have added a **mailbox for images** to the Royan server. Once IT tells the X-ray machine where that mailbox is,
every X-ray the radiographer sends goes straight into the Royan app. It lands on the right patient because the
radiographer types the patient's **MRN** as the Patient ID.

So the meeting has one goal: **IT adds the Royan mailbox as a destination on the X-ray machine (and later the CT),
and we send one test X-ray together.**

## 2. Words you will hear (and what they mean)

| Word | What it means in plain terms |
|---|---|
| **DICOM** | The standard "language" all medical imaging machines use to send images. Like email, but for X-rays. |
| **PACS** | An image server: the big storage where all X-rays and CTs are kept and viewed. The hospital's old one is unreachable; the Royan app now has its own. |
| **AE title** | The **name tag** of a machine on the imaging network. Ours is `ROYAN_PACS`. Like the name on a mailbox. |
| **IP address** | The **street address** of a computer on the network. Ours is `172.16.0.26`. The X-ray PC is `172.16.1.20`. |
| **Port** | The **door number** at that address. Our image door is `4242`. |
| **Destination / node / remote AE** | An entry in the X-ray machine's address book: "send images here". |
| **Send / Store / C-STORE** | The machine pushing images to a destination. This is what we want. |
| **Echo / Verify / C-ECHO** | A "can you hear me?" test between two machines. No images are sent. |
| **Patient ID** | The number typed on the X-ray for the patient. It must be the **Royan MRN** (`RH26-…`). |
| **Accession number** | A number for one specific request. It is optional, and helpful later. |
| **Orthanc** | The free image server software we put inside the Royan app. You don't need to mention it; "our image receiver" is enough. |

## 3. What is already done (before the meeting)

The app side is built and was tested end to end on the development laptop:
- A fake X-ray machine sent images, and they appeared on the right patient.
- Old images were fetched from a fake old server.
- A folder of old images was imported.
- The viewer opened the images in the browser.

**Where staff will see images**
- **Patient record:** an "X-ray & CT images" box with a **View images** button.
- **Scancare > an order:** an "Images" section. The order's own X-ray is marked **This order**.
- **Scancare > Image server tab** (admin and management only). It shows:
  - whether the receiver is running;
  - the three settings to give IT;
  - how many images have arrived;
  - any studies whose Patient ID didn't match a patient, with a button to move each one to the right patient;
  - the tools for pulling in old images.

**You must do this before the meeting:** put the update on the server (section 2 of `backend/docs/PACS.md`).
- Pull the code.
- Add 4 lines to `.env`.
- Start the receiver and rebuild.
- Open door 4242 in the firewall.

Afterwards, Scancare > Image server must say **Running**. If it doesn't, the test in the meeting cannot work.

## 4. The three things IT needs from you

Have these ready to read out or paste into the chat:

> **Please add a new DICOM destination on the X-ray console (and later the CT):**
> - **IP address:** 172.16.0.26
> - **Port:** 4242
> - **AE title:** ROYAN_PACS (all capitals, underscore)
>
> It's our image receiver on the Royan server. It accepts images from any machine on the hospital network.
> No password is needed on the console side.

That is all IT needs. If they ask "what is *your* calling AE title?": the console keeps its own; we accept any.

## 5. The meeting, step by step

Keep the Royan app open on **Scancare > Image server** the whole time. "Studies" and "Last study received" change
when an image arrives. Press the browser's refresh if needed.

**Step 1. Can the X-ray PC reach our server?**
- **Ask:** "Could you open a command window on the X-ray PC and type `ping 172.16.0.26`?"
- **Good:** "Reply from 172.16.0.26…"
- **Bad:** "Request timed out" or "unreachable". The network between them is blocked. Ask IT whether the 172.16.1.x
  and 172.16.0.x networks can talk, or whether a switch or firewall separates them. Stop here until they fix it;
  nothing else can work.

**Step 2. Who can change the console's settings?**
- **Ask:** "Can you open the delivery destinations on Console Advance, or does it need the Fujifilm engineer's
  password?"
- **If it needs Fujifilm:** ask IT to book the engineer and forward them section 4. Then skip to step 6 for the old
  images and the remaining questions.

**Step 3. Look at the existing "AE_TITLE" destination first**
- **Ask:** "Before you change anything, could you open the one called AE_TITLE and read me its IP, port and AE
  title?" Write them down, or ask for a screenshot.
- **Why:** it probably points to the old image server. That address is how we may get the old images back later
  (section 6). Don't lose it.

**Step 4. Add our destination**
- **Ask:** "Could you add a new destination with the three settings I sent? Please leave the old one as it is."
  Adding a new one is safer than overwriting.
- If there is a **Verify / Echo / Test** button, press it. **Good:** "success" or "OK".
- **If it fails:**
  - "Association rejected" means the AE title is mistyped. It must be exactly `ROYAN_PACS`.
  - "Connection refused" or a timeout means door 4242 is closed on our server. Check `sudo ufw status`.

**Step 5. Send one test X-ray**
- **Ask:** "Could you send one recent X-ray to ROYAN_PACS?" Pick one whose patient exists in the app with that MRN.
- Within about a minute, "Studies" on the Image server tab goes up.
- Open that patient's record. The image is under "X-ray & CT images". Press **View images** to confirm it opens.
- **If it arrived but isn't on the patient,** the Patient ID on the X-ray wasn't the MRN. It shows under "Not
  matched to a patient". Use **Move**, and note it for the Patient ID question below.

**Step 6. Ask the remaining questions** (section 7), then go through the checklist (section 8).

**Then the CT:** the same three settings on the CT's software. If the CT person isn't in the meeting, send IT
section 4 to pass on.

## 6. Getting the old images in

You told us they need **historical images, not just new ones**. The app can take them in three ways. Which one we
use depends on IT's answers.

| Way | What happens | What we need |
|---|---|---|
| **A. Resend from the X-ray console** | The radiographer selects old studies on the console and sends them to ROYAN_PACS, just like the test. The console held **1,481 studies** on 7 Dec. | Only step 4 done. Do it in batches, out of hours. This covers what the console still holds. |
| **B. Pull from the old image server** | We add the old server on the Image server tab and press "Fetch into the app". It copies everything across, year by year. | The old server switched on and reachable, plus its **IP, port and AE title** (often the "AE_TITLE" entry from step 3). |
| **C. Copy a folder of image files** | IT copies the old server's image folder, or CDs or USBs, onto our server. We run one command to import it. | A copy of the files (a USB disk is fine). |

Re-sending the same image never makes duplicates, so it's safe to combine ways.

## 7. The questions, and why each one matters

**Must ask**

1. **"Is the Patient ID typed on the X-ray always the patient's Royan MRN, the RH26 number? Walk-ins too?"**
   *Why:* this is how the app knows whose X-ray it is. A wrong or missing ID means the image needs moving by hand.
2. **"Where is the old image server, and can it be switched on?"** Also ask: "What brand or software is it, and from
   what year do the images go back?"
   *Why:* it decides between ways B and C for the old images.
3. **"Can the console send each X-ray automatically when it's finished, or does someone press send?"**
   *Why:* automatic means nobody forgets. Manual is fine too; it becomes part of the radiographer's routine.
4. **"Which machines make images: X-ray, CT, ultrasound, mammography?"** For each one, ask "who can set where it
   sends?"
   *Why:* each machine needs the same three settings once.

**Good to ask**

5. **"About how many X-rays and CTs a day, and how many years must images be kept?"**
   *Why:* CTs are big, so this tells us how much disk space the server needs.
6. **"Could the radiographer type the app's order number in the Accession No. box?"**
   *Why:* the app then knows exactly which request an X-ray answers, not just which patient. It's optional; staff
   can also click "Link to order".
7. **"Do radiologists need a special reporting screen, or is a viewer in the browser enough?"**
   *Why:* the browser viewer is ready now. Special workstations would be a separate project.

**Mention, don't push**

8. The X-ray PC runs Windows 7 with TeamViewer. Suggest it stays on the internal network only, and that TeamViewer
   is switched off when not in use.

## 8. Leave the meeting with

- [ ] Ping result from the X-ray PC (step 1).
- [ ] A photo or screenshot of the old "AE_TITLE" destination: its IP, port and AE title (step 3).
- [ ] Our destination added, and the test X-ray showing on the patient (steps 4–5). Or a booked date with the
      Fujifilm engineer.
- [ ] Answers on the old images: where the old server is, whether it can be switched on, and how far back it goes.
- [ ] Who will set up the CT, and when.
- [ ] Patient ID = MRN confirmed with the radiographers.

---

## Background: what we saw on the 7 Dec site visit

- **The X-ray machine:**
  - a Fujifilm digital X-ray, run from an old HP PC on Windows 7 with **Console Advance**;
  - its IP is 172.16.1.20, with mask 255.255.0.0, on the same network as the Royan server (172.16.0.26);
  - it held 1,481 studies.
- **Patient IDs** on the studies looked like `RH26-#####`, the Royan MRN format. The Accession No. column looked
  empty.
- **The console's send destinations:**
  - `DRYPIX4000`, the film printer;
  - `MEDIA`, a CD or USB copy;
  - `AE_TITLE`, a network destination, probably the old image server.
- **The CT** uses different software but the same send-by-IP-and-AE-title method.
- **Old set-up:** a separate PACS server, viewed in "Radiology Manager". It can't be reached now.
- **IT's wish:** no separate server; link the app straight to the machines. This plan does exactly that.
