# X-ray and CT images in the Royan app (PACS)

Added Dec 2026. The app now has its own image server built in, so no separate PACS machine is needed.

## How it works

The X-ray and CT machines send finished images to the Royan server. The app files them under the patient whose
**MRN** matches the study's **Patient ID**, and staff open them in a viewer in the browser.

```
X-ray console (172.16.1.20) ──┐
                              ├──► Royan server 172.16.0.26, port 4242, AE title ROYAN_PACS
CT console ───────────────────┘          │  (the "orthanc" container: free DICOM image server)
                                         ▼
                Royan app: patient record, Scancare order, viewer
```

- **The image server** is the `orthanc` container in `deploy/docker-compose.yml`, using the official Orthanc image. Its
  images live in the Docker volume `orthanc_storage`. Its web API is reachable only by the app, inside Docker, and
  is protected by `ORTHANC_PASSWORD`.
- **Port 4242** is the only port opened to the hospital network. The machines use it to send images (DICOM).
- **Viewing.** The app opens the viewer (Orthanc's Stone Web Viewer) at `/radiology/viewer/...`. A short-lived viewer
  cookie lets in only signed-in staff with a clinical role, and only for reading.

## Where staff see the images

| Where | Who | What |
|---|---|---|
| Patient record > "X-ray & CT images" | admin, management, ops, doctor, nurse, radiology, physiotherapist | Every study for that MRN, newest first, with a **View images** button |
| Scancare > an order > "Images" | the same roles | The patient's studies. The one for this order is marked. Radiology or a doctor can **Link to order** |
| Scancare > **Image server** tab | admin, management | Running status, the settings to give a console, image counts, studies whose Patient ID matched no patient (with a **Move** button), and old servers to fetch history from |

## Server set-up (once)

Run these on the server from `/opt/royan/RoyanSynbot`:

1. **Get the code.**
   ```
   git pull
   ```
2. **Add the settings.** Open `deploy/.env` and add these lines:
   ```
   PACS_AE_TITLE=ROYAN_PACS
   PACS_DICOM_PORT=4242
   PACS_SERVER_IP=172.16.0.26
   ORTHANC_PASSWORD=<paste the output of: openssl rand -hex 24>
   ```
   Nobody types the password; only the app uses it. Set it once. If you change it later, recreate both `orthanc` and
   `backend`.
3. **Start the image server, then rebuild the app.**
   ```
   cd deploy
   docker compose up -d orthanc
   docker compose up -d --build backend frontend
   docker compose up -d --force-recreate nginx
   ```
4. **Open the port to the hospital network.** The hospital server is Windows with Docker Desktop: the Linux window
   (`roy@DESKTOP-...`) is WSL, and its `ufw` firewall does not guard the network. The **Windows** firewall does. In a
   PowerShell window opened with **Run as administrator** on the server:
   ```
   New-NetFirewallRule -DisplayName "Royan DICOM images (X-ray/CT) 4242" -Direction Inbound -Protocol TCP -LocalPort 4242 -RemoteAddress 172.16.0.0/16 -Action Allow -Profile Any
   ```
   (On a plain Linux server use `deploy/setup-firewall.sh`, which now includes the 4242 rule.)
5. **Check.** Run `docker compose ps orthanc`; it should show `Up`. Then, in the app, go to Scancare > Image server.
   It should show **Running** with 0 studies.

## Connecting a machine (done with the hospital's IT or the vendor engineer)

On the console, add a network destination (it may be called "DICOM node", "Storage SCP", "Delivery destination" or
"Remote AE"):

| Setting | Value |
|---|---|
| IP / host | `172.16.0.26` |
| Port | `4242` |
| AE title (called AE / remote AE) | `ROYAN_PACS` (capital letters) |

The console's own AE title can be anything. The image server accepts every sender on the hospital network.

**Test it.**
- Press the console's **Verify / Echo / Test** button, if it has one.
- Send one study to the new destination.
- Within about a minute it appears under that patient's MRN in the app. If the Patient ID typed on the console
  matches no patient, it appears under Image server > "Not matched to a patient". Use **Move** to put it on the
  right patient.

## Getting old images in (history)

Pick whichever is available. Running any of them twice is safe: an image already stored is replaced, never doubled.

1. **From the console's own storage.** Select the old studies in the console's study list and send them to
   `ROYAN_PACS`. The Fujifilm console held 1,481 studies on 7 Dec 2026.
2. **From the old PACS server, if it can be reached.**
   - In Image server > "Old images: sources to fetch from", add it (**Add source**): a name, its AE title, its IP and its port. Then press **Test connection**.
   - Pick a date range and press **See what it has**, then **Fetch into the app**.
   - There are two fetch methods:
     - **It sends them to us (C-MOVE)**: the old server must also know `ROYAN_PACS` at 172.16.0.26:4242.
     - **We pull them (C-GET)**: no set-up on the old server, but some servers do not support it.
   - Fetch a month or a year at a time. Progress shows under "Fetches of old images".
3. **From a folder of DICOM files** (a CD/USB export, or a copy of the old server's image folder). Put the folder on
   the server at `/opt/royan/RoyanSynbot/data-dump/old-images`, then run from `deploy/`:
   ```
   docker compose cp ../data-dump/old-images backend:/tmp/old-images
   docker compose exec -w /backend -e PYTHONPATH=/backend backend python scripts/pacs_import_folder.py /tmp/old-images
   docker compose exec backend rm -rf /tmp/old-images
   ```

Old studies are matched by Patient ID in the same way. Patient IDs from before the Royan MRN format will show up
under "Not matched to a patient".

## Disk and backup

Images are large: an X-ray is roughly 10–30 MB and a CT several hundred MB. Watch the **Space used** figure on the Image
server tab.

The nightly database backup does **not** include images. To back up the images volume:

```
docker volume ls | grep orthanc          # its full name, e.g. deploy_orthanc_storage
docker run --rm -v deploy_orthanc_storage:/data:ro -v /opt/royan/backups:/b alpine \
  tar czf /b/images-$(date +%F).tgz -C /data .
```

Copy the file off the server, or onto a separate disk.

## When something is wrong

| What you see | Likely cause | What to do |
|---|---|---|
| Image server tab says **Not reachable** | The container is down | `docker compose up -d orthanc`, then `docker compose logs --tail 50 orthanc` |
| "The image server refused the app's password" | `ORTHANC_PASSWORD` was changed | `docker compose up -d --force-recreate orthanc backend` |
| The console's test or send fails with "connection refused" or a timeout | The port is not open, or there is no route | `ping 172.16.0.26` from the console PC; check the Windows firewall rule exists: `Get-NetFirewallRule -DisplayName "Royan DICOM*"` |
| The console says "association rejected" | Wrong AE title typed | It must be exactly `ROYAN_PACS` |
| The study arrived but is not on the patient | The Patient ID was not the MRN | Image server > "Not matched to a patient" > **Move** |
| The viewer opens blank | The browser blocked the pop-up, or the session expired | Allow pop-ups for the app; press View images again |

## Code

- `backend/src/services/pacs.py`: talks to Orthanc (status, a patient's studies, unmatched studies, old servers, fetch).
- `backend/src/routers/pacs.py`: the API under `/radiology/images`, `/radiology/image-server/*` and the viewer proxy
  under `/radiology/viewer/*`.
- `backend/scripts/pacs_import_folder.py`: the folder import.
- `SynbotUI/client/components/radiology/PatientImages.tsx` and `ImageServerCard.tsx`.
- `deploy/nginx/royan-app.conf`: the `/radiology/viewer/` location, with the content policy the viewer needs.
