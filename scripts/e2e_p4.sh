#!/usr/bin/env bash
# E2E de la phase P4 (kosync) — instance NEUVE démarrée avec OPDS_ALLOW_HTTP=true.
# DATA_DIR doit être celui de l'instance : il sert à créer un second compte.
set -uo pipefail
cd "$(dirname "$0")/.."
BASE="${BASE:-http://127.0.0.1:3044}"
U="${EZ_USER:-admin}"; P="${EZ_PASS:-MotDePasseAdmin123!}"
NEW_PASS='UnAutreMotDePasse789!'
MU=lectrice; MP='MotDePasseMembre456!'
DATA_DIR="${DATA_DIR:?DATA_DIR est requis (celui de l instance testée)}"
W="$(mktemp -d)"; trap 'rm -rf "$W"' EXIT
JAR="$W/admin.jar"; JAR2="$W/admin2.jar"; MJAR="$W/membre.jar"
F=0
pass() { echo "  ✅ $1"; }
fail() { echo "  ❌ $1"; F=1; }
check() { if [ "$2" = "$3" ]; then pass "$1"; else fail "$1 (attendu « $3 », reçu « $2 »)"; fi; }
field() { python3 -c "
import json, sys
value = json.load(open(sys.argv[1]))
for key in sys.argv[2].split('.'):
    value = value.get(key) if isinstance(value, dict) else None
print('' if value is None else value)" "$1" "$2"; }
code() { curl -sS --max-time 20 -o "$W/out.json" -w '%{http_code}' "$@"; }
login() { rm -f "$1"; code -c "$1" -H 'Content-Type: application/json' -d "{\"username\":\"$2\",\"password\":\"$3\"}" "$BASE/api/auth/login"; }
newkey() { curl -sS -b "$1" -o "$W/key.json" -H 'Content-Type: application/json' -d "{\"password\":\"$2\"}" "$BASE/api/auth/sync-key"; field "$W/key.json" sync_key; }
md5() { printf '%s' "$1" | md5sum | cut -d' ' -f1; }
sync() { local user="$1" key="$2"; shift 2; code -H "x-auth-user: $user" -H "x-auth-key: $key" -H 'Accept: application/vnd.koreader.v1+json' "$@"; }
put() { sync "$1" "$2" -X PUT -H 'Content-Type: application/json' \
  -d "{\"document\":\"$3\",\"progress\":\"$4\",\"percentage\":$5,\"device\":\"PB InkPad 4\",\"device_id\":\"E2E\",\"metadata\":{\"x\":1}}" "$BASE/syncs/progress"; }
book() { curl -sS -b "$JAR" -o "$W/book.json" "$BASE/api/books/$ID"; field "$W/book.json" "$1"; }
download() { code -u "$U:$P" "$BASE/opds/download/$ID.epub" >/dev/null; cp "$W/out.json" "$1"; }
# Réimplémentation indépendante de util.partialMD5 (KOReader).
partial() { python3 - "$1" <<'PY'
import hashlib, sys
h = hashlib.md5()
with open(sys.argv[1], "rb") as f:
    for offset in [0] + [1024 * 4 ** i for i in range(11)]:
        f.seek(offset)
        sample = f.read(1024)
        if not sample:
            break
        h.update(sample)
print(h.hexdigest())
PY
}

echo "== 1. Routes publiques =="
check "/healthcheck" "$(code "$BASE/healthcheck")" 200
check "corps de /healthcheck" "$(field "$W/out.json" state)" OK
check "/robots.txt" "$(code "$BASE/robots.txt")" 200
check "contenu de /robots.txt" "$(grep -c '^Disallow: /$' "$W/out.json")" 1
check "inscription refusée" "$(code -X POST -H 'Content-Type: application/json' -d '{"username":"x","password":"y"}' "$BASE/users/create")" 402
check "code 2005" "$(field "$W/out.json" code)" 2005
check "suppression de compte absente" "$(sync "$U" "$(md5 "$P")" -X DELETE "$BASE/users/me")" 404

echo "== 2. Clé de synchronisation =="
check "connexion web" "$(login "$JAR" "$U" "$P")" 200
check "sans identifiants" "$(code "$BASE/users/auth")" 401
check "md5(mot de passe web) refusé" "$(sync "$U" "$(md5 "$P")" "$BASE/users/auth")" 401
check "code 2001" "$(field "$W/out.json" code)" 2001
KEY=$(newkey "$JAR" "$P"); K=$(md5 "$KEY")
check "md5(clé générée) accepté" "$(sync "$U" "$K" "$BASE/users/auth")" 200
check "réponse authorized" "$(field "$W/out.json" authorized)" OK

echo "== 3. Import et hash partiel =="
python3 scripts/make_fixture.py "$W/f.epub" >/dev/null
python3 - "$W/f.epub" <<'PY'
import random, sys, zipfile
# 300 ko incompressibles : le hash partiel lit alors 6 positions, le fichier n'est pas couvert en entier.
with zipfile.ZipFile(sys.argv[1], "a") as z:
    z.writestr("OEBPS/annexe.bin", random.Random(4).randbytes(300_000))
PY
check "upload" "$(code -b "$JAR" -F "file=@$W/f.epub;type=application/epub+zip" "$BASE/api/books")" 201
ID=$(field "$W/out.json" id)
code -b "$JAR" -X PATCH -H 'Content-Type: application/json' -d '{"enabled":true}' "$BASE/api/books/$ID/sync" >/dev/null
download "$W/v1.epub"; D1=$(partial "$W/v1.epub")
echo "  livre #$ID, document=$D1"
[ "$D1" != "$(md5sum "$W/v1.epub" | cut -d' ' -f1)" ] && pass "hash partiel ≠ MD5 complet" || fail "hash partiel = MD5 complet"
check "aucune progression" "$(sync "$U" "$K" "$BASE/syncs/progress/$D1")" 200
check "corps vide" "$(cat "$W/out.json")" "{}"
check "fiche sans progression" "$(book progress)" ""

echo "== 4. Envoi, récupération et états =="
STAMP=$(book updated_at); sleep 1.1
check "PUT 0,2 %" "$(put "$U" "$K" "$D1" /body/a 0.002)" 200
check "toujours « à lire »" "$(book status)" to_read
check "PUT 42 %" "$(put "$U" "$K" "$D1" /body/b 0.42)" 200
check "document renvoyé" "$(field "$W/out.json" document)" "$D1"
check "« en cours »" "$(book status)/$(book status_source)" reading/kosync
check "progression sur la fiche" "$(book progress.percentage)/$(book progress.device)" "0.42/PB InkPad 4"
check "GET" "$(sync "$U" "$K" "$BASE/syncs/progress/$D1")" 200
check "position relue" "$(field "$W/out.json" progress)/$(field "$W/out.json" percentage)" /body/b/0.42
check "PUT 99 %" "$(put "$U" "$K" "$D1" /body/c 0.99)" 200
check "« lu »" "$(book status)" read
check "PUT 10 % ensuite" "$(put "$U" "$K" "$D1" /body/d 0.1)" 200
check "« lu » ne recule pas" "$(book status)" read
check "updated_at inchangé" "$(book updated_at)" "$STAMP"
code -b "$JAR" -X PATCH -H 'Content-Type: application/json' -d '{"status":"archived"}' "$BASE/api/books/$ID/status" >/dev/null
put "$U" "$K" "$D1" /body/e 1 >/dev/null
check "« archivé » préservé" "$(book status)/$(book status_source)" archived/manual

echo "== 5. Édition des métadonnées =="
check "PATCH titre" "$(code -b "$JAR" -X PATCH -H 'Content-Type: application/json' -d '{"title":"Les Enfants de Dune (édition P4)"}' "$BASE/api/books/$ID")" 200
download "$W/v2.epub"; D2=$(partial "$W/v2.epub")
[ "$D1" != "$D2" ] && pass "le hash partiel a changé" || fail "hash partiel identique"
sync "$U" "$K" "$BASE/syncs/progress/$D2" >/dev/null
check "relue avec le nouveau hash" "$(field "$W/out.json" progress)/$(field "$W/out.json" document)" "/body/e/$D2"
put "$U" "$K" "$D2" /body/f 0.5 >/dev/null
sync "$U" "$K" "$BASE/syncs/progress/$D1" >/dev/null
check "ancien hash : dernière position" "$(field "$W/out.json" progress)/$(field "$W/out.json" document)" "/body/f/$D1"

echo "== 6. Documents inconnus et requêtes invalides =="
X=0123456789abcdef0123456789abcdef
check "document inconnu accepté" "$(put "$U" "$K" $X 12 0.3)" 200
sync "$U" "$K" "$BASE/syncs/progress/$X" >/dev/null
check "puis relu" "$(field "$W/out.json" progress)" 12
check "document manquant" "$(sync "$U" "$K" -X PUT -H 'Content-Type: application/json' -d '{"progress":"1"}' "$BASE/syncs/progress")/$(field "$W/out.json" code)" 403/2004
check "pourcentage hors bornes" "$(put "$U" "$K" "$D1" x 1.5)/$(field "$W/out.json" code)" 403/2003
[ -n "$(field "$W/out.json" message)" ] && pass "message affichable par KOReader" || fail "message absent"
check "identifiant non MD5 accepté" "$(put "$U" "$K" Mon_Document_1 7 0.2)" 200
sync "$U" "$K" "$BASE/syncs/progress/Mon_Document_1" >/dev/null
check "relu sans changer la casse" "$(field "$W/out.json" document)/$(field "$W/out.json" progress)" Mon_Document_1/7
check "GET sans document" "$(sync "$U" "$K" "$BASE/syncs/progress")" 404
check "identifiant invalide" "$(put "$U" "$K" pas-un-identifiant x 0.5)/$(field "$W/out.json" code)" 403/2003
check "JSON illisible" "$(sync "$U" "$K" -X PUT -H 'Content-Type: application/json' -d '{' "$BASE/syncs/progress")/$(field "$W/out.json" code)" 403/2003

echo "== 7. Cloisonnement =="
DATA_DIR="$DATA_DIR" NEW_USER_PASSWORD="$MP" npm run create-user --workspace server --silent -- "$MU" member >/dev/null || fail "création du second compte"
check "connexion du second compte" "$(login "$MJAR" "$MU" "$MP")" 200
MK=$(md5 "$(newkey "$MJAR" "$MP")")
sync "$MU" "$MK" "$BASE/syncs/progress/$D1" >/dev/null
check "progression d'autrui invisible" "$(cat "$W/out.json")" "{}"
code -b "$JAR" -X PATCH -H 'Content-Type: application/json' -d '{"status":"to_read"}' "$BASE/api/books/$ID/status" >/dev/null
check "PUT du second compte" "$(put "$MU" "$MK" "$D1" /autre 0.9)" 200
check "état et progression intacts" "$(book status)/$(book progress.percentage)" to_read/0.5
check "clé d'un compte refusée pour l'autre" "$(sync "$U" "$MK" "$BASE/users/auth")" 401

echo "== 8. Changement de mot de passe =="
login "$JAR2" "$U" "$P" >/dev/null
passwd() { code -b "$JAR" -H 'Content-Type: application/json' -d "{\"current\":\"$1\",\"next\":\"$2\"}" "$BASE/api/auth/password"; }
check "mot de passe actuel erroné" "$(passwd faux "$NEW_PASS")" 403
check "nouveau trop faible" "$(passwd "$P" court)" 400
check "changement" "$(passwd "$P" "$NEW_PASS")" 204
check "session courante conservée" "$(code -b "$JAR" "$BASE/api/auth/me")" 200
check "autre session fermée" "$(code -b "$JAR2" "$BASE/api/auth/me")" 401
check "ancien mot de passe refusé" "$(login "$JAR2" "$U" "$P")" 401
check "nouveau accepté" "$(login "$JAR2" "$U" "$NEW_PASS")" 200
check "clé de sync inchangée" "$(sync "$U" "$K" "$BASE/users/auth")" 200

echo "== 9. Journal et anti-bruteforce =="
code -b "$JAR" "$BASE/api/admin/opds-log?limit=200" >/dev/null
grep -q '/syncs/progress' "$W/out.json" && pass "requêtes kosync journalisées" || fail "journal sans kosync"
grep -q "$K\|$MK" "$W/out.json" && fail "clé présente dans le journal" || pass "aucune clé dans le journal"
for _ in $(seq 1 10); do C=$(sync "$U" "$(md5 faux)" "$BASE/users/auth"); done
check "blocage kosync" "$(sync "$U" "$K" "$BASE/users/auth")" 429
check "connexion web non affectée" "$(login "$JAR2" "$U" "$NEW_PASS")" 200
check "OPDS non affecté" "$(code -u "$U:$NEW_PASS" "$BASE/opds/")" 200

echo
[ "$F" = "0" ] && echo "== P4 KOSYNC : TOUT VERT ==" || echo "== P4 KOSYNC : ÉCHECS =="
exit "$F"
