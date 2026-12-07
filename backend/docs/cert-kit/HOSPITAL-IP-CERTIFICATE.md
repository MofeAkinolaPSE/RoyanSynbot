# No security warning on the IP shortcut (https://172.16.0.26)

Staff PCs open the app with a shortcut to the server's IP. Let's Encrypt only certifies the domain name, so the IP
showed a warning. The hospital now has its own certificate authority, made with `deploy/make-hospital-ca.sh`. It is
limited to vouching for 172.16.0.26 only.

- **Opened by IP:** nginx shows the hospital certificate (`ip-cert.pem`). PCs that have the hospital authority
  installed open it with no warning.
- **Opened by domain** (`royanhospitalaiapp.online:9443`): nginx shows the Let's Encrypt certificate, as before.

## The files (made 7 Dec 2026, in `deploy/hospital-ca/` on the developer laptop, never in git)

| File | Goes to |
|---|---|
| `Royan-Hospital-Certificate.zip` (certificate, one-click installer, README) | the hospital's IT, for every staff PC |
| `for-server/ip-cert.pem`, `for-server/ip-key.pem` | the server's nginx certificate volume (steps below) |
| `keep-private/royan-hospital-ca.key` | stays private. It is needed only to remake the server certificate. |

The server certificate expires **11 March 2029**. Before then, run `bash deploy/make-hospital-ca.sh` again. It reuses
the authority, so the PCs need nothing new. Then repeat the server steps.

## Server steps (from `/opt/royan/RoyanSynbot/deploy`)

1. Copy `ip-cert.pem` and `ip-key.pem` to the server, for example to `/opt/royan/`.
2. Get the code: `git pull`
3. Put the two files into nginx's certificate folder. Do this **before** step 4:
   ```bash
   docker compose cp /opt/royan/ip-cert.pem certbot:/etc/nginx/ssl/ip-cert.pem
   docker compose cp /opt/royan/ip-key.pem  certbot:/etc/nginx/ssl/ip-key.pem
   docker compose exec certbot sh -c "chmod 644 /etc/nginx/ssl/ip-cert.pem && chmod 640 /etc/nginx/ssl/ip-key.pem"
   rm /opt/royan/ip-cert.pem /opt/royan/ip-key.pem
   ```
4. Restart nginx with the new settings: `docker compose up -d --force-recreate nginx`
5. Check it:
   - On a PC with the certificate installed, the IP shortcut opens with no warning.
   - `royanhospitalaiapp.online:9443` still shows its padlock.

## Staff PCs

Unzip `Royan-Hospital-Certificate.zip`, double-click `Install-Royan-Certificate.bat`, and click Yes. Restart the
browser. Domain IT can push `royan-hospital-ca.crt` to all PCs at once through Group Policy, under Trusted Root
Certification Authorities. The README in the zip has both ways.

Tested on the laptop with a copy of this nginx setup:

- **By IP:** the hospital certificate, trusted, and the app loads.
- **Without the authority:** the usual warning.
- **By domain:** the Let's Encrypt certificate.

On Windows, Chrome and Edge do not do online revocation checks by default, so the certificate needs none. Strict
command-line tools such as curl report "revocation status unknown" unless they are run with `--ssl-no-revoke`.
