#!/usr/bin/env bash
# E2E P3 Elzevir — catalogue OPDS 1.2
# Instance NEUVE démarrée avec OPDS_ALLOW_HTTP=true ; DATA_DIR = celui de l'instance (second compte, lecture des hashs).
#
#   npm run build
#   PORT=3035 DATA_DIR=/tmp/elzevir-p3 OPDS_ALLOW_HTTP=true TRUST_PROXY=0 \
#     ADMIN_USER=admin ADMIN_PASSWORD='MotDePasseAdmin123!' node server/dist/index.js &
#   DATA_DIR=/tmp/elzevir-p3 ./scripts/e2e_p3.sh
set -uo pipefail
cd "$(dirname "$0")/.."
BASE="${BASE:-http://127.0.0.1:3035}"
DATA="${DATA_DIR:?DATA_DIR est requis (celui de l instance testée)}"
U="${EZ_USER:-admin}"; P="${EZ_PASS:-MotDePasseAdmin123!}"
AUTH="$U:$P"
W="$(mktemp -d)"; trap 'rm -rf "$W"' EXIT
AJ="$W/admin.jar"
EPUB="$W/fixture.epub"
V1="$W/v1.epub"
V2="$W/v2.epub"
XSS="$W/xss.epub"

FAILED=0
pass() { echo "  ✅ $1"; }
fail() { echo "  ❌ $1"; FAILED=1; }
jq_() { python3 -c "import sys,json;d=json.load(sys.stdin);print($1)" 2>/dev/null; }
code() { curl -sS -o "$W/last.out" -w '%{http_code}' "$@"; }

echo "== 0. Sans authentification =="
H=$(curl -sS -D "$W/h0.txt" -o "$W/b0.xml" -w '%{http_code}' "$BASE/opds/")
echo "  HTTP $H"
[ "$H" = "401" ] && pass "401 sans Basic" || fail "attendu 401, reçu $H"
grep -qi "WWW-Authenticate: Basic realm=\"Elzevir\"" "$W/h0.txt" && pass "en-tête WWW-Authenticate correct" || fail "WWW-Authenticate absent/incorrect"

echo "== 1. Préparation des données =="
curl -sS -c "$AJ" -H 'Content-Type: application/json' -d "{\"username\":\"$U\",\"password\":\"$P\"}" "$BASE/api/auth/login" >/dev/null
DATA_DIR="$DATA" NEW_USER_PASSWORD='MotDePasseMembre456!' npm run create-user --workspace server --silent -- lectrice member >/dev/null 2>&1
python3 scripts/make_fixture.py "$EPUB" >/dev/null
python3 scripts/variante.py "$EPUB" "$V1" "dune - tome 1 dune" >/dev/null
python3 scripts/variante.py "$EPUB" "$V2" "dune - tome 2 le messie de dune" >/dev/null
python3 scripts/variante_echappee.py "$EPUB" "$XSS" 'Titre <script>alert(1)</script> & "fin"' >/dev/null
for f in "$V1" "$V2" "$EPUB" "$XSS"; do
  R=$(curl -sS -b "$AJ" -F "file=@$f;type=application/epub+zip" "$BASE/api/books")
  echo "  $(basename "$f") -> id=$(echo "$R" | jq_ 'd.get("id")') «$(echo "$R" | jq_ 'd.get("title")')»"
  # Un import n'est exposé en OPDS qu'une fois « Synchroniser » coché.
  C=$(code -b "$AJ" -X PATCH -H 'Content-Type: application/json' -d '{"enabled":true}' "$BASE/api/books/$(echo "$R" | jq_ 'd["id"]')/sync")
  [ "$C" = "200" ] && pass "« Synchroniser » coché" || fail "coche ($C)"
done
ID1=$(curl -sS -b "$AJ" "$BASE/api/books?q=dune&perPage=50" | jq_ 'd["items"][0]["id"]')
echo "  id de référence : $ID1"

echo "== 2. Flux racine (navigation) =="
C=$(curl -sS -o "$W/root.xml" -w '%{http_code}|%{content_type}' -u "$AUTH" "$BASE/opds/")
echo "  $C"
echo "$C" | grep -q "kind=navigation" && pass "Content-Type kind=navigation" || fail "Content-Type navigation ($C)"
python3 - "$W" <<'PY'
import xml.etree.ElementTree as ET, sys
try:
    t = ET.parse(sys.argv[1] + '/root.xml'); r = t.getroot()
    ns = {'a': 'http://www.w3.org/2005/Atom'}
    assert r.tag.endswith('feed'), r.tag
    assert r.find('a:id', ns) is not None and r.find('a:title', ns) is not None
    assert r.find('a:updated', ns) is not None
    links = [l.get('rel') for l in r.findall('a:link', ns)]
    assert 'self' in links and 'start' in links and 'search' in links, links
    subs = [e for e in r.findall('a:entry', ns)]
    print(f"  ✅ XML bien formé, {len(subs)} entrées de navigation, liens {links}")
except Exception as e:
    print("  ❌ XML invalide :", e); sys.exit(1)
PY
[ $? -ne 0 ] && FAILED=1

echo "== 3. /opds → 301 =="
C=$(curl -sS -o /dev/null -w '%{http_code}' -u "$AUTH" "$BASE/opds")
echo "  HTTP $C"; [ "$C" = "301" ] && pass "redirection /opds → /opds/" || fail "pas de 301 ($C)"

echo "== 4. Récents (acquisition) =="
C=$(curl -sS -o "$W/recent.xml" -w '%{http_code}|%{content_type}' -u "$AUTH" "$BASE/opds/recent")
echo "  $C"
echo "$C" | grep -q "kind=acquisition" && pass "kind=acquisition" || fail "content-type ($C)"
python3 - "$W" <<'PY'
import xml.etree.ElementTree as ET, sys
ns = {'a': 'http://www.w3.org/2005/Atom'}
r = ET.parse(sys.argv[1] + '/recent.xml').getroot()
entries = r.findall('a:entry', ns)
print(f"  {len(entries)} entrées")
ok = len(entries) == 4
if not ok:
    print("  ❌ 4 livres cochés attendus dans le flux")
for e in entries:
    links = {l.get('rel'): l for l in e.findall('a:link', ns)}
    if 'http://opds-spec.org/acquisition' not in links:
        print("  ❌ entrée sans lien d'acquisition :", e.find('a:title', ns).text); ok = False
    acq = links.get('http://opds-spec.org/acquisition')
    if acq is not None and (acq.get('type') != 'application/epub+zip' or not acq.get('length')):
        print("  ❌ lien d'acquisition incomplet"); ok = False
    if 'http://opds-spec.org/image' not in links:
        print("  ❌ pas de vignette"); ok = False
print("  ✅ entrées conformes (acquisition + vignette + length)" if ok else "  ❌ entrées non conformes")
sys.exit(0 if ok else 1)
PY
[ $? -ne 0 ] && FAILED=1

echo "== 5. Séries et slugs =="
curl -sS -o "$W/series.xml" -u "$AUTH" "$BASE/opds/series"
python3 - "$W" <<'PY'
import xml.etree.ElementTree as ET, sys
ns = {'a': 'http://www.w3.org/2005/Atom'}
r = ET.parse(sys.argv[1] + '/series.xml').getroot()
for e in r.findall('a:entry', ns):
    t = e.find('a:title', ns).text
    href = [l.get('href') for l in e.findall('a:link', ns) if l.get('rel') == 'subsection']
    print(f"  série « {t} » -> {href[0] if href else 'AUCUN LIEN'}")
PY
C=$(curl -sS -o "$W/serie.xml" -w '%{http_code}' -u "$AUTH" "$BASE/opds/series/dune")
echo "  /opds/series/dune -> $C"; [ "$C" = "200" ] && pass "flux de série" || fail "flux série ($C)"
python3 - "$W" <<'PY'
import xml.etree.ElementTree as ET, sys
ns = {'a': 'http://www.w3.org/2005/Atom'}
r = ET.parse(sys.argv[1] + '/serie.xml').getroot()
print(f"  {len(r.findall('a:entry', ns))} tomes dans la série")
PY

echo "== 6. Recherche =="
C=$(code -u "$AUTH" "$BASE/opds/search?q=dune"); echo "  q=dune -> $C"; [ "$C" = "200" ] && pass "recherche" || fail "recherche ($C)"
C=$(code -u "$AUTH" "$BASE/opds/search?q="); echo "  q vide -> $C"; [ "$C" = "400" ] && pass "q vide refusé" || fail "q vide ($C)"

echo "== 7. Échappement XML =="
curl -sS -o "$W/search.xml" -u "$AUTH" "$BASE/opds/search?q=script"
if grep -q "&lt;script&gt;" "$W/search.xml" && ! grep -q "<script>" "$W/search.xml"; then
  pass "titre contenant <script> échappé"
else
  fail "échappement XML"; head -c 300 "$W/search.xml"
fi

echo "== 8. Téléchargement byte-identique =="
HASH=$(DATA_DIR="$DATA" ID="$ID1" python3 -c "
import sqlite3,os
db=sqlite3.connect(os.environ['DATA_DIR']+'/elzevir.db')
print(db.execute('SELECT file_hash_md5 FROM books WHERE id=?',(int(os.environ['ID']),)).fetchone()[0])")
echo "  hash en base : $HASH"
C=$(curl -sS -u "$AUTH" -D "$W/hdl.txt" -o "$W/dl.epub" -w '%{http_code}' "$BASE/opds/download/$ID1.epub")
echo "  HTTP $C"
DL=$(md5sum "$W/dl.epub" | cut -d' ' -f1)
echo "  md5 téléchargé : $DL"
[ "$DL" = "$HASH" ] && pass "corps byte-identique au hash kosync" || fail "hash différent !"
grep -qi "content-type: application/epub+zip" "$W/hdl.txt" && pass "Content-Type epub+zip" || fail "content-type"
grep -qi "etag: \"$HASH\"" "$W/hdl.txt" && pass "ETag = hash" || fail "ETag"
SIZE=$(stat -c %s "$W/dl.epub")
grep -qi "content-length: $SIZE" "$W/hdl.txt" && pass "Content-Length cohérent ($SIZE o)" || fail "Content-Length"
C=$(curl -sS -u "$AUTH" -I -o "$W/head.txt" -w '%{http_code}' "$BASE/opds/download/$ID1.epub")
echo "  HEAD -> $C"; [ "$C" = "200" ] && pass "HEAD supporté" || fail "HEAD ($C)"

echo "== 9. Couverture =="
C=$(curl -sS -o "$W/cov" -u "$AUTH" -w '%{http_code}|%{content_type}' "$BASE/opds/cover/$ID1")
echo "  $C"; echo "$C" | grep -qE "image/(jpeg|png)" && pass "vignette servie" || fail "vignette ($C)"

echo "== 10. Cloisonnement =="
C=$(code -u "lectrice:MotDePasseMembre456!" "$BASE/opds/download/$ID1.epub")
echo "  téléchargement du livre d'autrui -> $C"; [ "$C" = "404" ] && pass "cloisonné" || fail "fuite ($C)"
N=$(curl -sS -u "lectrice:MotDePasseMembre456!" "$BASE/opds/recent" | grep -c "<entry>" || true)
echo "  entrées visibles par le membre : $N"; [ "$N" = "0" ] && pass "flux vide pour l'autre compte" || fail "fuite de flux ($N)"

echo "== 11. Corbeille exclue =="
curl -sS -b "$AJ" -X DELETE "$BASE/api/books/$ID1" >/dev/null
N=$(curl -sS -u "$AUTH" "$BASE/opds/recent" | grep -c "<entry>" || true)
echo "  entrées après suppression : $N"
[ "$N" = "3" ] && pass "une entrée de moins" || fail "3 entrées attendues ($N)"
python3 - "$BASE" "$AUTH" "$ID1" <<'PY'
import sys, base64, urllib.request
base, auth, book_id = sys.argv[1:4]
req = urllib.request.Request(base + '/opds/recent')
req.add_header('Authorization', 'Basic ' + base64.b64encode(auth.encode()).decode())
body = urllib.request.urlopen(req).read().decode()
gone = f"download/{book_id}.epub" not in body
print("  ✅ livre supprimé absent du flux" if gone else "  ❌ livre supprimé encore dans le flux")
sys.exit(0 if gone else 1)
PY
[ $? -ne 0 ] && FAILED=1
grep -q "kind=acquisition" <(curl -sS -u "$AUTH" "$BASE/opds/recent") && pass "flux toujours valide après suppression" || fail "flux cassé"
curl -sS -b "$AJ" -X POST "$BASE/api/books/$ID1/restore" >/dev/null

echo "== 12. OpenSearch =="
C=$(curl -sS -u "$AUTH" -o "$W/os.xml" -w '%{http_code}|%{content_type}' "$BASE/opds/opensearch.xml")
echo "  $C"
echo "$C" | grep -q "opensearchdescription" && pass "OpenSearch servi" || fail "OpenSearch ($C)"
grep -q "{searchTerms}" "$W/os.xml" && pass "template de recherche présent" || fail "template absent"

echo
[ "$FAILED" = "0" ] && echo "== E2E P3 : TOUT VERT ==" || echo "== E2E P3 : ÉCHECS =="
exit "$FAILED"
