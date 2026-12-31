#!/bin/bash
# A certificate for https://localhost, trusted only by the simulator that is told to (see the workflow).
set -euo pipefail
export MSYS_NO_PATHCONV=1 # Git Bash would turn /CN=... into a folder
out="${TEST_CERTIFICATES:-$(cd "$(dirname "$0")/.." && pwd)/build/certificates}"
mkdir -p "$out" && cd "$out"
openssl req -x509 -newkey rsa:2048 -nodes -sha256 -days 30 -keyout ca.key -out ca.pem -subj "/CN=Healthfield test" -addext "basicConstraints=critical,CA:TRUE" -addext "keyUsage=critical,keyCertSign" 2>/dev/null
openssl req -newkey rsa:2048 -nodes -sha256 -keyout site.key -out site.csr -subj "/CN=localhost" 2>/dev/null
printf 'subjectAltName=DNS:localhost\nextendedKeyUsage=serverAuth\nbasicConstraints=CA:FALSE\n' > site.ext
openssl x509 -req -in site.csr -CA ca.pem -CAkey ca.key -CAcreateserial -sha256 -days 30 -extfile site.ext -out site.pem 2>/dev/null
rm -f ca.key site.csr site.ext ca.srl
echo "Certificates in $out"
