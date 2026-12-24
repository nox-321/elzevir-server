# Scripts de test (E2E)

Ils vérifient l'application de bout en bout, contre une instance réelle et **neuve** (`DATA_DIR` vide) : relancés sur une base
déjà utilisée, ils échouent pour de mauvaises raisons (livre en double : `409`).

| Script | Ce qu'il couvre |
|---|---|
| `e2e_p3.sh` | catalogue OPDS : authentification, XML, séries, auteurs, états, recherche, échappement, pagination, téléchargement identique à l'octet près, couvertures, cloisonnement |
| `e2e_p4.sh` | kosync : clé de synchronisation, envoi et lecture de la progression, états automatiques, changement de mot de passe, blocage après échecs |
| `e2e_envoi.sh` | livre décoché après un téléchargement complet par KOReader, et seulement dans ce cas |

```sh
npm run build
PORT=3035 DATA_DIR=/tmp/elzevir-e2e OPDS_ALLOW_HTTP=true TRUST_PROXY=0 \
  ADMIN_USER=admin ADMIN_PASSWORD='MotDePasseAdmin123!' node server/dist/index.js &
DATA_DIR=/tmp/elzevir-e2e BASE=http://127.0.0.1:3035 ./scripts/e2e_p3.sh
```

`make_fixture.py`, `variante.py` et `variante_echappee.py` fabriquent les EPUB de test. `variante.py` écrit le titre brut dans
l'OPF ; `variante_echappee.py` l'échappe, ce qu'il faut pour un titre contenant `&` ou `<`.
