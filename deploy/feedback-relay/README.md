# Patient feedback relay (Google Apps Script + Google Sheet)

Patient feedback links never contain the hospital system's address. The flow is:

1. A patient opens the link. It points to a small Google web app (`script.google.com/.../exec?t=...`).
2. They answer the form there.
3. Their answers wait in a Google Sheet.
4. Every 2 minutes the hospital system calls Google (outbound only), collects the new answers, and saves them in its own database.
5. Google then deletes those rows.

The Sheet never holds a name, phone number or MRN. It holds only a request number, the answers and a time.

Setup takes about 15 minutes. Do it once per server; see the warning below.

> **Use one relay per server.** Each hospital server (the client server, a test laptop) needs its **own** Sheet, script and secret. Request numbers on two servers overlap. If two servers share one relay, each one picks up the other's answers.

## What you need

- A Google account that **the hospital** controls, for example the hospital's own Gmail. Avoid a personal account: whoever owns it owns the feedback page.
- Access to the server's `deploy/.env` file.
- The three files in this folder: `Code.gs`, `Form.html`, `appsscript.json`.

## Steps

### 1. Create the Sheet

1. Sign in to the hospital's Google account and open <https://sheets.new>.
2. Name the sheet **Royan Patient Feedback (relay)**.
3. Copy the sheet's ID from the address bar: the long part between `/d/` and `/edit`.
   ```
   https://docs.google.com/spreadsheets/d/  1AbC...xyz  /edit
                                            ^^^^^^^^^^ this is SHEET_ID
   ```
4. Don't share the sheet with anyone.

### 2. Add the script

1. In the sheet, open **Extensions > Apps Script**.
2. Rename the project (top left) to **Royan Feedback Relay**.
3. Open `Code.gs`. Delete everything in it and paste in the whole of this folder's `Code.gs`.
4. Click **+** next to Files, choose **HTML** and name it `Form`. Apps Script adds the `.html`. Replace its contents with this folder's `Form.html`.
5. Click the gear (**Project Settings**) and tick **Show "appsscript.json" manifest file in editor**. Go back to the Editor, open `appsscript.json` and replace its contents with this folder's `appsscript.json`.
6. Save with Ctrl+S.

### 3. Add the two secret settings

Go to **Project Settings > Script Properties > Add script property** and add both:

| Property       | Value                                                            |
|----------------|------------------------------------------------------------------|
| `SHEET_ID`     | the ID from step 1                                                |
| `RELAY_SECRET` | the value of `FEEDBACK_RELAY_SECRET` in the server's `deploy/.env` |

If `.env` has no `FEEDBACK_RELAY_SECRET` yet, make one with at least 32 random letters and digits, for example from a password manager. Put the same value in both places.

Never paste the secret into the code itself.

### 4. Run setup once

1. In the Editor, choose **setup** in the function list at the top and click **Run**.
2. Google asks for permission:
   1. Click **Review permissions** and choose the hospital account.
   2. Google shows "Google hasn't verified this app". Click **Advanced**, then **Go to Royan Feedback Relay (unsafe)**, then **Allow**.

   This is normal for a script you wrote yourself. The only permission it asks for is to manage your spreadsheets.
3. The log should end with `Ready: https://docs.google.com/...`. The sheet now has five tabs: Forms, Responses, Opens, Used and Log.

### 5. Deploy it as a web app

1. Go to **Deploy > New deployment**. Click the gear next to "Select type" and choose **Web app**.
2. Fill in the deployment:
   - Description: `v1`
   - **Execute as: Me**
   - **Who has access: Anyone**. Not "Anyone with a Google account": patients don't sign in.
3. Click **Deploy** and copy the **Web app URL**. It ends in `/exec`.

### 6. Connect the hospital system

1. In the server's `deploy/.env`, set:
   ```
   FEEDBACK_PUBLIC_URL=https://script.google.com/macros/s/AKfy.../exec
   FEEDBACK_RELAY_SECRET=<the same value as RELAY_SECRET>
   ```
2. Recreate the backend so it reads the new settings. A plain restart is not enough:
   ```
   cd deploy
   docker compose up -d backend        # with the same -f files the server normally uses
   ```
3. Within about 3 minutes the system sends the forms to Google. The Forms tab in the sheet fills in.

### 7. Test it

1. Open the `/exec` URL on its own, without `?t=`. You should see **"This link is not valid"**. That is correct.
2. In the app, open **Quality & Compliance > Digital Engagement > Feedback**. The grey strip at the top should say "Patients answer on Google" and show the last collection time, with no red error.
3. Send the form to a test patient whose phone or email is your own. Open the link on your phone and answer the form.
4. Click **Collect answers now**, or wait up to 2 minutes. The answer appears under Results, and the row disappears from the sheet's Responses tab on the next collection.

## Short SMS links (optional, about 10 minutes)

Emails already hide the link behind a "Click here to share your feedback" button. An SMS can't do that: the phone shows exactly the link that was sent. Without this step, an SMS shows the long Google address.

This step makes the SMS link short and neutral, with no Google address in it. It also usually keeps the message to 1 SMS unit instead of 2. Example:

```
https://royan-feedback.<your-name>.workers.dev/7.1.20823.j34PrcENGQJV-naSYojm4_
```

How it works: a free Cloudflare "Worker" forwards the patient's phone straight to the Google form. It stores nothing, and it never sees or contacts the hospital system.

1. Create a free account at <https://dash.cloudflare.com/sign-up>, using the hospital's email. Cloudflare asks you to pick a `workers.dev` name once. That name appears in every link, so choose it with care, for example `royanhospital`.
2. Go to **Workers & Pages > Create > Create Worker**. Name it `royan-feedback` and click **Deploy**.
3. Click **Edit code**. Delete everything in the editor and paste in this folder's `short-link-worker.js`. Click **Deploy**.
4. Go to **Settings > Variables and Secrets > Add**. Name it `RELAY_URL` and set its value to the Google web app URL that ends in `/exec`. Save and deploy.
5. Copy the worker's address, for example `https://royan-feedback.royanhospital.workers.dev`. Add it to the server's `deploy/.env`, then recreate the backend:
   ```
   FEEDBACK_SHORT_URL=https://royan-feedback.royanhospital.workers.dev
   ```
6. To test, send yourself a form by SMS. The text should show the short address, and tapping it should open the Google form.

If you later buy a short domain, for example `royan.ng`, you can attach it to the worker under **Settings > Domains & Routes**. Then change `FEEDBACK_SHORT_URL` to that domain.

## Changing the script later

After you edit `Code.gs` or `Form.html`:

1. Go to **Deploy > Manage deployments**, click the pencil, then set **Version: New version**.
2. Click **Deploy**.

The URL stays the same, so links that were already sent keep working.

Don't use "New deployment" again. That makes a new URL.

## Changing the secret

Change `RELAY_SECRET` in Script Properties and `FEEDBACK_RELAY_SECRET` in `.env` at the same time, then recreate the backend.

Links that were already sent stop working, because they were signed with the old secret.

## If something goes wrong

The Feedback tab shows the last error in red. The relay's **Log** tab shows what Google refused.

| Error | Meaning |
|---|---|
| `relay refused: unauthorized` | The secret in `.env` and in Script Properties differ. |
| `relay refused: locked` | 10 wrong-secret attempts were made. The relay waits 15 minutes, then accepts syncs again. |
| `relay refused: error` | See the Log tab. Usually `SHEET_ID` is wrong or the sheet was deleted. |
| An HTML page, or "Expecting value" | The URL is wrong, or the deployment's access is not "Anyone". |
| A patient sees "This survey has closed" | The form is switched off in the app, or the first sync hasn't happened yet. Wait 3 minutes after setup. |

## What patients see

- On free Gmail accounts, Google puts a small grey line above the form: "This application was created by a Google Apps Script user". This can't be removed. A Google Workspace account on the hospital's domain shows the domain instead.
- Without short links, an SMS link is about 145 characters, so the message usually costs **2 SMS units**. With short links it is about 70 characters, usually **1 unit**. The campaign preview counts this for you. Emails show a button instead of the link.
- Each link works for 30 days and accepts one set of answers.

## Limits

- Google allows about 30 people to use the form at the very same moment. Campaigns send in batches, so patients open links at different times. Bursts beyond that limit are refused politely, and the patient is asked to try again in a moment.
- The script limits itself to 900 form opens a minute, 300 answers per 10 minutes overall, and 5 tries per link.
