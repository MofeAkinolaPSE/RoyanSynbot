#!/usr/bin/env bash
# The hospital's own certificate authority, so staff PCs open https://172.16.0.26 (the IP shortcut) with no warning.
#
# Let's Encrypt will not certify a private address, so the hospital vouches for it itself:
#   1. A "Royan Hospital" authority (made once). It is limited to vouching for the server's IP and nothing else
#      (X.509 name constraint), so even if its key leaked it could not be used to fake any other website.
#   2. The server's certificate for that IP, signed by the authority (remade with this script before it expires).
#   3. IT installs the authority's public certificate (royan-hospital-ca.crt) once on each hospital PC.
# nginx shows this certificate when someone opens the IP, and the Let's Encrypt one for the domain name.
#
#   bash deploy/make-hospital-ca.sh [IP]          (default 172.16.0.26)
#
# Output, in deploy/hospital-ca/ (never in git - .gitignore):
#   for-client-IT/   the zip to send to the hospital's IT: the certificate, a one-click installer, instructions
#   for-server/      ip-cert.pem and ip-key.pem, copied into the nginx certificate volume on the server
#   keep-private/    the authority's key. Needed only to remake the server certificate. Keep it off shared drives.
set -euo pipefail
IP="${1:-172.16.0.26}"
cd "$(dirname "$0")"
OUT=hospital-ca
mkdir -p "$OUT/for-client-IT" "$OUT/for-server" "$OUT/keep-private"
CA_KEY="$OUT/keep-private/royan-hospital-ca.key"
CA_CRT="$OUT/for-client-IT/royan-hospital-ca.crt"
export MSYS_NO_PATHCONV=1 MSYS2_ARG_CONV_EXCL='*'   # Git Bash: leave "/CN=..." alone

if [ ! -f "$CA_KEY" ]; then
  echo "Making the Royan Hospital authority (limited to $IP)"
  openssl req -x509 -new -newkey rsa:3072 -nodes -sha256 -days 3650 \
    -keyout "$CA_KEY" -out "$CA_CRT" \
    -subj "/C=NG/O=Royan Hospital/CN=Royan Hospital Local Authority" \
    -addext "basicConstraints=critical,CA:TRUE,pathlen:0" \
    -addext "keyUsage=critical,keyCertSign,cRLSign" \
    -addext "nameConstraints=critical,permitted;IP:$IP/255.255.255.255" \
    -addext "subjectKeyIdentifier=hash"
else
  echo "Using the existing authority (PCs that already trust it need nothing new)"
fi

echo "Making the server's certificate for $IP (valid 825 days)"
EXT="$OUT/ip.ext"
cat > "$EXT" <<EOF
basicConstraints=critical,CA:FALSE
keyUsage=critical,digitalSignature,keyEncipherment
extendedKeyUsage=serverAuth
subjectAltName=IP:$IP
authorityKeyIdentifier=keyid
subjectKeyIdentifier=hash
EOF
openssl req -new -newkey rsa:2048 -nodes -keyout "$OUT/for-server/ip-key.pem" -out "$OUT/ip.csr" \
  -subj "/C=NG/O=Royan Hospital/CN=$IP"
openssl x509 -req -in "$OUT/ip.csr" -CA "$CA_CRT" -CAkey "$CA_KEY" -CAcreateserial -CAserial "$OUT/keep-private/serial" \
  -days 825 -sha256 -extfile "$EXT" -out "$OUT/ip-only.pem"
# nginx sends the chain: the server's certificate, then the authority's
cat "$OUT/ip-only.pem" "$CA_CRT" > "$OUT/for-server/ip-cert.pem"
rm -f "$EXT" "$OUT/ip.csr" "$OUT/ip-only.pem"
openssl verify -CAfile "$CA_CRT" "$OUT/for-server/ip-cert.pem"
openssl x509 -in "$OUT/for-server/ip-cert.pem" -noout -subject -enddate -ext subjectAltName
echo "Done: $OUT/"
