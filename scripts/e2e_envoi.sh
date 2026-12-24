#!/usr/bin/env bash
# E2E « envoyé à la liseuse » : le livre se décoche après un téléchargement complet par KOReader.
# Instance NEUVE démarrée avec OPDS_ALLOW_HTTP=true ; DATA_DIR = celui de l'instance (création du second compte).
#
#   npm run build
#   PORT=3047 DATA_DIR=/tmp/elzevir-envoi OPDS_ALLOW_HTTP=true TRUST_PROXY=0 \
#     ADMIN_USER=admin ADMIN_PASSWORD='MotDePasseAdmin123!' node server/dist/index.js &
#   DATA_DIR=/tmp/elzevir-envoi ./scripts/e2e_envoi.sh
set -uo pipefail
cd "$(dirname "$0")/.."
BASE="${BASE:-http://127.0.0.1:3047}"
U="${EZ_USER:-admin}"; P="${EZ_PASS:-MotDePasseAdmin123!}"
MU=lectrice; MP='MotDePasseMembre456!'
DATA_DIR="${DATA_DIR:?DATA_DIR est requis (celui de l instance testée)}"
KO='KOReader/2026.07.1 (https://koreader.rocks/) LuaSocket/3.0-rc1'
W="$(mktemp -d)"; trap 'rm -rf "$W"' EXIT
JAR="$W/admin.jar"
F=0
pass() { echo "  ✅ $1"; }
fail() { echo "  ❌ $1"; F=1; }
check() { if [ "$2" = "$3" ]; then pass "$1"; else fail "$1 (attendu « $3 », reçu « $2 »)"; fi; }
code() { curl -sS --max-time 60 -o "$W/out" -w '%{http_code}' "$@"; }
field() { python3 -c "import json,sys;print(json.load(open(sys.argv[1])).get(sys.argv[2]))" "$1" "$2"; }
book() { curl -sS -b "$JAR" -o "$W/book.json" "$BASE/api/books/$ID"; field "$W/book.json" "$1"; }
cocher() { code -b "$JAR" -X PATCH -H 'Content-Type: application/json' -d '{"enabled":true}' "$BASE/api/books/$ID/sync"; }
entrees() { curl -sS -u "$U:$P" -A "$KO" "$BASE/opds/recent" | grep -c '<entry>'; }
URL_DL() { echo "$BASE/opds/download/$ID.epub"; }

echo "== 1. Préparation =="
check "connexion" "$(code -c "$JAR" -H 'Content-Type: application/json' -d "{\"username\":\"$U\",\"password\":\"$P\"}" "$BASE/api/auth/login")" 200
python3 scripts/make_fixture.py "$W/f.epub" >/dev/null
python3 - "$W/f.epub" <<'PY'
import random, sys, zipfile
# 30 Mo incompressibles : bien plus que les tampons réseau, pour que l'interruption tombe pendant l'envoi.
with zipfile.ZipFile(sys.argv[1], "a") as z:
    z.writestr("OEBPS/annexe.bin", random.Random(5).randbytes(30_000_000))
PY
check "upload" "$(code -b "$JAR" -F "file=@$W/f.epub;type=application/epub+zip" "$BASE/api/books")" 201
ID=$(field "$W/out" id)
check "jamais envoyé" "$(field "$W/out" sent_at)" None
check "coché" "$(cocher)" 200
STAMP=$(book updated_at); sleep 1.1

echo "== 2. Sans effet =="
check "HEAD KOReader" "$(code -I -u "$U:$P" -A "$KO" "$(URL_DL)")" 200
check "téléchargement par un navigateur" "$(code -u "$U:$P" -A 'Mozilla/5.0' "$(URL_DL)")" 200
check "téléchargement sans authentification" "$(code -A "$KO" "$(URL_DL)")" 401
python3 - "$(URL_DL)" "$U:$P" "$KO" <<'PY' && pass "transfert interrompu après 64 ko" || fail "interruption"
import base64, socket, struct, sys, urllib.parse
url, cred, ua = urllib.parse.urlsplit(sys.argv[1]), sys.argv[2], sys.argv[3]
s = socket.create_connection((url.hostname, url.port), timeout=20)
auth = base64.b64encode(cred.encode()).decode()
s.sendall(f"GET {url.path} HTTP/1.1\r\nHost: {url.netloc}\r\nUser-Agent: {ua}\r\nAuthorization: Basic {auth}\r\n\r\n".encode())
data = b""
while len(data) < 65536:
    data += s.recv(65536)
assert data.startswith(b"HTTP/1.1 200")
s.setsockopt(socket.SOL_SOCKET, socket.SO_LINGER, struct.pack("ii", 1, 0))  # fermeture brutale
s.close()
PY
sleep 1
check "toujours coché, jamais envoyé" "$(book sync_enabled)/$(book sent_at)" True/None

echo "== 3. Téléchargement complet par KOReader =="
check "présent dans /opds/recent" "$(entrees)" 1
check "GET" "$(code -u "$U:$P" -A "$KO" -H 'Connection: close, TE' "$(URL_DL)")" 200
check "fichier intact" "$(md5sum "$W/out" | cut -d' ' -f1)" "$(book file_hash_md5)"
check "décoché" "$(book sync_enabled)" False
SENT=$(book sent_at)
[ "$SENT" != None ] && pass "sent_at = $SENT" || fail "sent_at absent"
check "updated_at inchangé" "$(book updated_at)" "$STAMP"
check "retiré de /opds/recent" "$(entrees)" 0
check "nouveau téléchargement" "$(code -u "$U:$P" -A "$KO" "$(URL_DL)")" 404

echo "== 4. Recocher =="
check "PATCH" "$(cocher)" 200
check "de retour dans le flux" "$(entrees)" 1
check "sent_at conservé" "$(book sent_at)" "$SENT"

echo "== 5. Cloisonnement =="
DATA_DIR="$DATA_DIR" NEW_USER_PASSWORD="$MP" npm run create-user --workspace server --silent -- "$MU" member >/dev/null || fail "création du second compte"
check "téléchargement par un autre compte" "$(code -u "$MU:$MP" -A "$KO" "$(URL_DL)")" 404
check "toujours coché" "$(book sync_enabled)" True
check "second envoi" "$(code -u "$U:$P" -A "$KO" "$(URL_DL)")" 200
check "décoché à nouveau" "$(book sync_enabled)" False

echo
[ "$F" = "0" ] && echo "== ENVOI : TOUT VERT ==" || echo "== ENVOI : ÉCHECS =="
exit "$F"
