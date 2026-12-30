# Déploiement — Elzevir

Cible : **Dokploy** (Traefik intégré + Let's Encrypt), image construite depuis ce dépôt.
Domaine d'exemple : `elzevir.example.com`. Installation courte avec Docker Compose, en anglais : [`INSTALL.md`](INSTALL.md).

> **État de vérification** — l'image a été **réellement construite** (podman 5, 261 Mo) et le
> conteneur **réellement exécuté** : health `{"state":"OK"}`, front `200`, OPDS `403` en HTTP /
> `401` sans identifiants en HTTPS / `200` avec, upload d'un EPUB, téléchargement
> **byte-identique** (md5 = hash kosync), exécution en **uid 1000**, `/data` appartenant à
> `node:node`. Le piège du bind mount root a été reproduit puis confirmé corrigé par un
> volume nommé.

---

## 0. Ce qu'il faut avant de commencer

| Élément | Détail |
|---|---|
| Dépôt | `https://github.com/nox-321/elzevir-server`, branche `main` |
| Dokploy | installé, Traefik actif, ports 80/443 ouverts |
| DNS | enregistrement `A` : `elzevir.example.com` → IP du serveur (avant le 1er certificat) |

---

## 1. Créer l'application

1. Dokploy → **Project** → **Create Application**
2. **Provider** : dépôt `nox-321/elzevir-server` (ou votre copie), branche `main`
3. **Build Type** : `Dockerfile` (chemin : `Dockerfile`, contexte : racine du dépôt)
4. Ne pas activer Nixpacks : le dépôt contient un build multi-étapes fait pour ça.

---

## 2. Variables d'environnement (production)

| Variable | Valeur | Rôle |
|---|---|---|
| `PORT` | `3000` | port d'écoute interne |
| `DATA_DIR` | `/data` | **doit** correspondre au montant du volume |
| `ADMIN_USER` | `admin` | compte créé **au premier démarrage seulement** |
| `ADMIN_PASSWORD` | `openssl rand -base64 24` | ≥ 12 caractères, non trivial, sinon le serveur **refuse de démarrer** |
| `SESSION_TTL_DAYS` | `30` | durée de vie d'une session web |
| `TRASH_RETENTION_DAYS` | `30` | purge auto de la corbeille |
| `DEFAULT_LANGUAGE` | `fr` | langue du catalogue OPDS et des messages à la liseuse, pour les comptes en langue « Automatique » (`fr` ou `en`) ; toute autre valeur empêche le démarrage |
| `OPDS_ALLOW_HTTP` | `false` | **jamais** `true` en production (Basic auth en clair) |
| `TRUST_PROXY` | `1` | un proxy (Traefik) devant l'app : rend `X-Forwarded-Proto` crédible. `0` sans proxy ([pourquoi](INSTALL.md#who-can-reach-port-3000)) |
| `LIBRARY_MODE` | `private` | `private` : bibliothèques séparées, partage livre par livre ; `shared` : bibliothèque commune (cf. « Bibliothèque commune ou séparée ») ; toute autre valeur empêche le démarrage |
| `MODULES_ENABLED` | `false` | `true` autorise les modules (cf. « Modules ») ; toute autre valeur que `true` ou `false` empêche le démarrage |
| `GOOGLE_BOOKS_API_KEY` | (facultative) | enrichissement des fiches via Google Books ; sans elle, Open Library seul |

Après le premier démarrage réussi, `ADMIN_USER` / `ADMIN_PASSWORD` peuvent être retirés
(ils sont ignorés si un utilisateur existe déjà : un redémarrage ne recrée pas ce compte s'il a été
supprimé et n'écrase pas son mot de passe).

### Les autres comptes

Ils se gèrent dans **Réglages → Comptes** (administrateurs) :

- **Créer** ou **réinitialiser** donne un mot de passe temporaire, affiché une seule fois et jamais
  journalisé. Il doit être changé à la première connexion web ; d'ici là, le catalogue OPDS, les
  sauvegardes et l'inventaire de la liseuse le refusent (`403`).
- **Réinitialiser** ferme les sessions du compte. La clé de synchronisation ne change pas : la
  progression continue d'arriver. Seul le mot de passe du catalogue OPDS est à ressaisir sur la liseuse.
  Une liseuse associée par code perd son accès, progression comprise : l'associer de nouveau.
  Si la liseuse est perdue, générer aussi une nouvelle clé (Réglages → Clé de synchronisation).
- **Supprimer** : les livres que personne d'autre ne détient, corbeille comprise, sont **repris** par
  l'administrateur (défaut) ou **effacés** avec leurs fichiers ; les autres restent à leurs détenteurs. Étagères, progression,
  sauvegardes, inventaires, citations, statistiques et polices de liseuse disparaissent dans les deux cas. Irréversible : faire une sauvegarde du volume avant (§8).

Un livre repris garde son partage : il reste visible chez les autres. Un livre effacé l'est pour tous les comptes.

### Bibliothèque commune ou séparée

`LIBRARY_MODE` est lu au démarrage : modifier la variable puis redémarrer. Il ne change que ce qui est
**visible**, dans les deux sens et sans perte : au retour en `private`, chacun retrouve ses livres, ses
partages et sa corbeille ; ses états et étagères sur les livres des autres l'attendent.

- Passer à `shared` montre **aussitôt** à tous les comptes les livres jusque-là privés : les prévenir avant.
- En `shared`, seuls le compte qui a ajouté un livre et les administrateurs peuvent le supprimer et le
  restaurer, pour tous. Si plusieurs comptes ont envoyé le même fichier, c'est le premier qui compte ; quand il
  part, le suivant prend sa place.
- Un livre supprimé en `shared` se retrouve, au retour en `private`, dans la corbeille de ceux qui l'avaient ajouté.
- La purge automatique suit le mode en cours : en `shared`, un livre n'est purgé que s'il est supprimé pour tous.

### Modules

Un module est un programme installé par zip dans **Réglages → Modules** et exécuté **dans le serveur, sans isolation** : il peut
lire et modifier la base, les livres, les empreintes de mots de passe et les variables d'environnement. Laisser
`MODULES_ENABLED=false` si l'on ne s'en sert pas : une session administrateur volée ne permet alors pas d'exécuter du code.
Installation, réglages et écriture d'un module : [`MODULES.md`](MODULES.md) (en anglais).

- Un module qui arrête brutalement le serveur est désactivé au démarrage suivant ; Dokploy et Docker relancent le conteneur. Si un
  module fige le serveur, redémarrer le conteneur à la main.
- Pour démarrer sans aucun module : `MODULES_ENABLED=false`, puis redéployer. Rien n'est effacé.
- Un module qui lit un dossier de l'hôte a besoin d'un second montage, lisible par l'uid 1000. La lecture seule suffit pour l'exemple
  `examples/import-dossier` : `/srv/depot:/depot:ro`.
- Le panneau d'un module (Réglages → Modules → Ouvrir) s'affiche dans un cadre. Un proxy qui impose `X-Frame-Options: DENY` ou
  `frame-ancestors 'none'` le laisse vide. Une action peut durer 5 minutes : un proxy au délai plus court la coupe avant.
- Les secrets saisis pour un module sont en clair dans la base, donc dans les sauvegardes.

Un programme qui tourne ailleurs n'a pas besoin de module : il envoie ses livres avec un jeton, voir [`PROVIDER-API.md`](PROVIDER-API.md)
(en anglais). Cette route exige HTTPS, comme le catalogue OPDS.

**Plus aucun administrateur ne peut se connecter** : créer un compte de secours depuis le serveur, puis
réinitialiser l'autre dans l'interface.

```sh
docker exec -e NEW_USER_PASSWORD='…12 caractères minimum…' <conteneur> \
  node server/dist/cli/create-user.js secours admin
```

---

## 3. Volume — le piège n°1

**Mount path : `/data`** (impératif, c'est `DATA_DIR`).

Le conteneur tourne en **uid 1000 (`node`)**, pas en root. Un bind mount créé par Dokploy
appartient à `root` → SQLite ne peut pas écrire → l'app démarre mais renvoie des erreurs
`SQLITE_CANTOPEN` / `EACCES`.

Deux solutions :

- **Volume nommé Docker** (recommandé) : Docker initialise le volume avec les droits de
  l'image (`node`), donc ça fonctionne du premier coup.
- **Bind mount sur un dossier hôte** : faire **avant** le premier démarrage
  ```sh
  sudo mkdir -p /srv/elzevir/data && sudo chown -R 1000:1000 /srv/elzevir/data
  ```

Contenu du volume (à sauvegarder) — **vérifié sur le conteneur réel** :

```
/data/elzevir.db  (+ -wal, -shm)   base SQLite
/data/elzevir.avant-NNN.db         copie faite avant une migration (cf. §9), à supprimer une fois la version validée
/data/backups/                      copies automatiques du serveur, si elles sont activées
/data/avant-restauration-…/         données remplacées par une restauration, à supprimer une fois le serveur vérifié
/data/session.secret               secret de signature des sessions
/data/books/                       EPUB réécrits et CBZ, prolongés à chaque correction (source de vérité kosync)
/data/covers/                      couvertures extraites
/data/fonts/                       polices des comptes, pour leurs liseuses
/data/modules/                     code et données des modules installés (absent sans module)
/data/tmp/                         écritures atomiques (transitoire)
```

> Le conteneur tourne bien en **uid 1000** et `/data` appartient à `node:node` quand le volume
> est nommé. Testé pour de vrai : bind mount root → `EACCES: permission denied, mkdir '/data/tmp'`.

---

## 4. Domaine et TLS

- Dokploy → onglet **Domains** : `elzevir.example.com`, **Path** `/`, **Container port 3000**,
  **HTTPS** activé, certificat Let's Encrypt.
- Traefik enverra `X-Forwarded-Proto: https`. Sans cet en-tête, `/opds/**` répond **403** :
  c'est volontaire (Basic auth sans TLS = mot de passe en clair).

### Envoi de gros fichiers

Un EPUB fait 100 Mo au plus, un CBZ 300 Mo. Elzevir accorde **1 heure** à la réception d'un livre (soit 0,7 Mbit/s pour
300 Mo) et l'abandonne après 1 à 2 minutes de silence. Toute autre requête doit arriver en 5 minutes, comme avant ; un envoi sans
identifiants valables aussi.

Traefik 3 est plus strict : par défaut, il coupe une requête qui met plus de **60 secondes** à arriver, corps compris. 300 Mo en
60 secondes demandent 40 Mbit/s. Relever ce délai sur l'entrée HTTPS, dans la configuration **statique** de Traefik (Dokploy :
`/etc/dokploy/traefik/traefik.yml`), puis redémarrer Traefik :

```yaml
entryPoints:
  websecure:
    transport:
      respondingTimeouts:
        readTimeout: 3600s
```

Ce réglage vaut pour toutes les applications derrière ce Traefik. Il ne limite pas la taille des requêtes, sauf si un middleware
`buffering` a été ajouté (`maxRequestBodyBytes`). Avec nginx : `client_max_body_size 310m;`.

---

## 5. Vérifications après déploiement

```sh
# 1. Le conteneur est vivant (healthcheck Docker + route applicative)
curl -fsS https://elzevir.example.com/api/health          # {"state":"OK"}

# 2. Le front est servi
curl -s -o /dev/null -w '%{http_code}\n' https://elzevir.example.com/            # 200

# 3. OPDS protégé
curl -s -o /dev/null -w '%{http_code}\n' https://elzevir.example.com/opds/       # 401

# 4. OPDS avec identifiants (doit renvoyer le bon Content-Type)
curl -s -u admin:MOT_DE_PASSE -o /dev/null \
  -w '%{http_code} %{content_type}\n' https://elzevir.example.com/opds/
# attendu : 200 application/atom+xml;profile=opds-catalog;kind=navigation

# 5. Le flux contient tes livres
curl -s -u admin:MOT_DE_PASSE https://elzevir.example.com/opds/recent | grep -c '<entry>'
```

Si (3) renvoie 403 au lieu de 401 → `TRUST_PROXY` est à 0 alors qu'un proxy est devant.
Si (2) et (4) renvoient tous deux 403 → la requête n'est pas vue comme HTTPS :
vérifier que Traefik transmet bien `X-Forwarded-Proto` et que `TRUST_PROXY >= 1`.

> Ordre des contrôles (volontaire) : **le HTTPS est vérifié avant l'authentification**.
> En HTTP simple, l'API répond `403` avec un message explicite plutôt que de réclamer
> un mot de passe en clair. En HTTPS, l'absence d'identifiants donne bien `401`
> avec `WWW-Authenticate: Basic realm="Elzevir"`.

---

## 6. Brancher KOReader

1. KOReader → **Explorateur de fichiers** → menu → **Catalogue OPDS**
2. **+ Ajouter un catalogue** :
   - Nom : `Elzevir`
   - URL : `https://elzevir.example.com/opds/`
   - Identifiant / mot de passe : ceux de ton compte Elzevir
3. **Paramètres du catalogue → Dossier de téléchargement** : `/mnt/ext1/Books`
   (sinon les livres partent dans `Downloads`)
4. Vérifier : le flux « Ajouts récents » liste les livres, la vignette s'affiche,
   le téléchargement aboutit, et le livre apparaît dans la bibliothèque KOReader.

---

## 7. Variante : image GHCR + GitHub Actions

Utile si tu veux des déploiements reproductibles (image figée par SHA) plutôt qu'un build
à chaque redéploiement.

- Aucune image n'est publiée par ce dépôt : dans votre copie, ajouter un workflow `docker/build-push-action` →
  `ghcr.io/<compte>/elzevir-server:latest` (+ tag `sha`)
- Dokploy : **Provider : Docker**, image `ghcr.io/<compte>/elzevir-server:latest`,
  identifiants de registre = PAT GitHub avec `read:packages` si l'image est privée
- Le volume, les variables et le domaine restent identiques.

---

## 8. Sauvegarde et restauration

SQLite tourne en **WAL** : copier uniquement `elzevir.db` peut donner une base incohérente.

**Depuis le site** : Réglages → Sauvegarde du serveur, avec un compte administrateur. L'archive contient tout le volume utile
(base, livres, couvertures, polices, modules, secret de session), serveur en marche ; les variables d'environnement sont à garder à
part. Copie automatique possible dans `BACKUP_DIR` (`/data/backups` par défaut). Restauration, application **arrêtée** dans Dokploy,
depuis l'hôte :
```sh
docker run --rm -v <volume ou /srv/elzevir/data>:/data -v "$PWD:/backup:ro" <image> \
  node server/dist/cli/restore-backup.js /backup/elzevir-AAAAMMJJ-HHMMSS.zip   # --check : vérifie seulement
```
L'archive est vérifiée avant de toucher aux données, qui sont ensuite gardées dans `/data/avant-restauration-…`. Détails :
[`INSTALL.md`](INSTALL.md#backup-and-restore) (en anglais).

**Sauvegarde à froid du volume**
```sh
docker stop <conteneur>
tar czf elzevir-$(date +%F).tar.gz -C /srv/elzevir data
docker start <conteneur>
```

**Sauvegarde à chaud (sans arrêt)**
```sh
docker exec <conteneur> node -e "
  const db = require('/app/node_modules/better-sqlite3')('/data/elzevir.db', { readonly: true });
  db.backup('/data/backup-' + Date.now() + '.db').then(() => process.exit(0));
"
```
puis copier les fichiers `backup-*.db` produits.

**Restauration** : arrêter le conteneur, supprimer `elzevir.db-wal` et `elzevir.db-shm`
(ils appartiennent à la base remplacée), remettre `elzevir.db`, `books/`, `covers/`, `fonts/`, `modules/` et `session.secret`
(sinon tout le monde est déconnecté), redémarrer. La base et les fichiers vont ensemble : corriger une fiche
réécrit l'EPUB ou prolonge le CBZ, dont l'empreinte est en base.

**Correction d'un CBZ interrompue** : le fichier est modifié sur place. Sa fin est d'abord gardée dans la base ; si le serveur
s'arrête en pleine écriture, il la remet au démarrage suivant (`Écriture interrompue annulée` dans les journaux) et la
correction est à refaire. Si le fichier ne correspond plus à son empreinte, il n'y touche pas et l'indique
(`Écriture interrompue non annulée`) : remettre ce fichier depuis une sauvegarde.

---

## 9. Mise à jour

1. Lire les changements depuis la version installée, et sauvegarder le volume (§8)
2. Dokploy → **Redeploy** (reconstruit l'image depuis `main`)
3. Au démarrage, le serveur applique les migrations en attente (`server/src/migrations/`), toutes dans une
   seule transaction : si l'une échoue, le serveur s'arrête et la base reste celle d'avant.

Avant de migrer, il copie la base dans `/data/elzevir.avant-NNN.db` (`NNN` : première migration appliquée ;
chemin indiqué dans les journaux). Seule la base est copiée, pas les livres : **faire quand même une sauvegarde
à froid du volume (§8)** avant une version qui migre. Prévoir la place d'une seconde base ; si la copie
échoue, rien n'est migré. L'ancien conteneur doit être arrêté avant que le nouveau démarre : il ne sait pas
écrire dans une base migrée.

### Bases antérieures à la publication du dépôt

`001_init.sql` réunit les migrations 001 à 014 d'avant la publication. Une base qui les a **toutes** reçues démarre telle
quelle : rien n'est rejoué, aucune copie n'est faite. **Une nouvelle migration prend le numéro qui suit
le dernier fichier de `server/src/migrations/`** (015 au moins) ; une migration publiée ne change plus.

Une base plus ancienne est **refusée au démarrage**, sans être modifiée (« Base … trop ancienne ») : cette version ne sait plus
la mettre à jour. Il faut d'abord l'ouvrir avec la dernière version qui avait les quatorze migrations. Pour vérifier avant de
changer de version, sur l'ancien conteneur :

```sh
docker exec <conteneur> node -e "
  const db = require('/app/node_modules/better-sqlite3')('/data/elzevir.db', { readonly: true });
  console.log(db.prepare('SELECT count(*) AS n, max(name) AS derniere FROM schema_migrations').get());
"
# attendu : { n: 14, derniere: '014_removal_adder.sql' }
```

Pour passer une application Dokploy existante à ce dépôt : garder la **même application**, son volume sur `/data` et ses
variables, ne changer que le dépôt source, puis redéployer. Une nouvelle application aurait un volume vide.

### Revenir en arrière

**Une version antérieure ne fonctionne pas sur une base migrée depuis.** Pour revenir en arrière :

1. Arrêter le conteneur.
2. Remettre la base d'avant :
   - rien n'a été ajouté, corrigé ni purgé depuis (purge automatique de la corbeille comprise) : la copie suffit ;
     ```sh
     cd /srv/elzevir/data
     rm -f elzevir.db-wal elzevir.db-shm
     cp elzevir.avant-NNN.db elzevir.db && chown 1000:1000 elzevir.db
     ```
   - sinon : restaurer la sauvegarde complète du volume (§8), car les EPUB ne correspondent plus à la copie.
3. Redéployer la version précédente.

Tout ce qui a été fait depuis la migration (progressions, états, ajouts) est perdu.

---

## 10. Pièges connus

| Piège | Conséquence |
|---|---|
| Bind mount appartenant à `root` | `SQLITE_CANTOPEN`, bibliothèque vide, 500 |
| `ADMIN_PASSWORD` vide au premier démarrage | le serveur refuse de démarrer |
| `OPDS_ALLOW_HTTP=true` en production | mot de passe KOReader transmis en clair |
| `TRUST_PROXY=0` derrière Traefik | OPDS en 403, cookies de session non `secure` |
| Plusieurs réplicas / scale > 1 | SQLite + fichiers = **un seul conteneur**. Pas de scale horizontal. |
| Retour à une version antérieure sans restaurer la base | erreurs 500 : schéma inconnu (cf. §9) |
| `readTimeout` de Traefik laissé à 60 s | gros envois coupés sur une connexion lente (cf. §4) |
| `DATA_DIR` ≠ chemin du volume | les livres sont écrits hors volume et disparaissent au redéploiement |
