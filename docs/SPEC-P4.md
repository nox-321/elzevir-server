# SPEC — Phase P4 : kosync (progression de lecture)

## État actuel

- P1 à P3 et le flag « Synchroniser » livrés, **111 tests verts** (11 fichiers).
- Déjà là : middleware `createKosyncAuth` (non monté), `POST /api/auth/sync-key` (sans écran),
  tables `document_hashes` et `progress`, colonnes `status` / `status_source`, `PATCH /api/books/:id/status`.
- Production existante : la migration doit être **sans perte**.

## Objectif

KOReader (`v2026.07.1`, plugin « Progress sync ») se connecte à Elzevir, envoie et récupère sa
progression ; les états « En cours » et « Lu » se mettent à jour seuls.

## 0. Écarts par rapport au plan initial

| # | Plan | Cette spec | Raison |
|---|---|---|---|
| 1 | le document = MD5 du fichier entier | **MD5 partiel** de KOReader | méthode « Binary » par défaut, vérifiée dans `frontend/util.lua` (`util.partialMD5`) |
| 2 | progression rangée par livre (`progress`) | rangée par **(utilisateur, document)** | accepter les documents inconnus d'Elzevir, rattacher au livre à la lecture |
| 3 | réinjection par recopie après réécriture OPF | **aucune recopie** : on cherche sur tous les alias du livre | découle de l'écart 2 |
| 4 | `/users/create` crée un compte, `DELETE /users/me` le supprime | inscription **refusée**, suppression **absente** | un appel kosync ne doit ni créer ni détruire un compte |
| 5 | clé de sync initiale = `md5(mot de passe web)` (code actuel, contraire au plan) | clé **aléatoire** | MD5 non salé |

## 1. Hash partiel

### 1.1 Algorithme (`server/src/epub/hash.ts`, `partialMd5File`)

MD5 de la concaténation d'au plus 12 échantillons de **1 024 octets**, lus aux positions :

```
0, 1024, 4096, 16384, 65536, 262144, 1048576, 4194304, 16777216, 67108864, 268435456, 1073741824
```

On s'arrête à la première position ≥ taille du fichier ; le dernier échantillon peut être court.
La première position vaut bien **0** : le Lua écrit `lshift(1024, -2)`, que LuaJIT évalue à 0.

Tests : fichiers de 0, 1, 1 024, 1 025, 5 000 et 70 000 octets, comparés à une valeur construite à la
main à partir de la liste ci-dessus. La preuve finale est faite avec un vrai KOReader (§7).

`md5File` reste en place : il sert à l'ETag OPDS, à la détection de doublons et aux alias.

### 1.2 Stockage et calcul

- `document_hashes` gagne `partial_md5 TEXT` (nullable, **non unique** : deux versions d'un fichier
  peuvent partager le même hash partiel). Index sur `partial_md5`.
- Import (`ingest.ts`) et édition (`edit.ts`) : calculer les deux hashs et les écrire **dans la même
  transaction**.
- **Rattrapage** au démarrage, avant `listen` : pour chaque livre (corbeille comprise) dont le hash
  courant n'a pas de `partial_md5`, le calculer depuis le fichier. Idempotent. Un fichier absent ou
  illisible est journalisé et n'empêche pas le démarrage.
- Limite assumée : les alias **antérieurs** à P4 n'ont pas de hash partiel (les fichiers n'existent plus).

## 2. Migration `server/src/migrations/003_kosync.sql`

```sql
ALTER TABLE document_hashes ADD COLUMN partial_md5 TEXT;
CREATE INDEX idx_hashes_partial ON document_hashes(partial_md5);

CREATE TABLE kosync_progress (
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  document   TEXT    NOT NULL,          -- hash envoyé par la liseuse
  progress   TEXT    NOT NULL,          -- XPointer ou numéro de page, opaque
  percentage REAL    NOT NULL CHECK (percentage BETWEEN 0 AND 1),
  device     TEXT    NOT NULL,
  device_id  TEXT    NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL,          -- epoch en secondes
  PRIMARY KEY (user_id, document)
);

-- Les clés actuelles dérivent du mot de passe web : on les rend inutilisables.
-- L'utilisateur en génère une depuis l'écran Réglages.
UPDATE users SET sync_key_md5 = lower(hex(randomblob(16)));
```

La table `progress` (001) reste en place, inutilisée. Le champ `locator` de P6 ira dans `kosync_progress`
ou dans une table dédiée, à trancher en P6.

`bootstrap.ts` et `cli/create-user.ts` : initialiser `sync_key_md5` avec une valeur aléatoire.

## 3. Protocole kosync

Routes **à la racine**, montées **avant** le service du front. Nouveau routeur `routes/kosync.ts`,
accès SQL dans `repos/progress.ts` (tout est filtré par `user_id`).

| Route | Auth | Succès | Erreurs |
|---|---|---|---|
| `GET /healthcheck` | non | `200 {"state":"OK"}` | |
| `GET /robots.txt` | non | `200`, `Disallow: /` | |
| `POST /users/create` | non | jamais | `402 {"code":2005,"message":"L'inscription est désactivée. Créez le compte dans Elzevir."}` |
| `GET /users/auth` | oui | `200 {"authorized":"OK"}` | `401` |
| `PUT /syncs/progress` | oui | `200 {"document","timestamp"}` | `401`, `403` |
| `GET /syncs/progress/:document` | oui | `200` (voir ci-dessous), `200 {}` si rien | `401`, `403` |

Format des réponses et codes d'erreur : reproduits de mémoire du serveur de référence KOReader, **à
confirmer par la conformité** (§7). Ce qui est vérifié côté client : il attend exactement `200` pour
l'authentification et l'envoi, il affiche `body.message`, et il met en file d'attente tout envoi échoué
autre que `401`.

- **Erreurs** : corps `{"code": n, "message": "…"}` en français (le champ `error` de l'API web ne serait
  pas affiché). `401` = code 2001, champ invalide = `403` code 2003, document manquant = `403` code 2004.
- **Corps du PUT** (JSON, 16 ko max) : `document` (1 à 128 caractères parmi `A-Z a-z 0-9 _`, comme le serveur de référence ; KOReader envoie un MD5), `progress` (chaîne,
  1 à 2 000), `percentage` (nombre de 0 à 1), `device` (1 à 200), `device_id` (0 à 200, facultatif).
  Les champs inconnus, dont `metadata`, sont ignorés.
- **Document inconnu d'Elzevir** : accepté et enregistré (`200`). Sinon la liseuse réessaie sans fin.
- `GET /syncs/progress` sans document n'est pas une route du protocole : `404`.
- **Borne** : au plus 5 000 documents par utilisateur, au-delà `403`.
- **En-tête `Accept`** : ne pas l'exiger.
- **HTTPS** : même règle qu'OPDS (`isSecureRequest`, dérogation `OPDS_ALLOW_HTTP=true`), à déplacer dans
  un module commun. `/healthcheck` et `/robots.txt` restent accessibles en HTTP.
- **Anti-bruteforce** : une instance d'`AttemptLimiter` **séparée**. Une liseuse mal configurée ne doit
  pas bloquer la connexion web ou OPDS de la même adresse IP.
- **Journal** : ces routes alimentent le journal existant (`/api/admin/opds-log`), sans jamais écrire
  `x-auth-key`.

### 3.1 Résolution d'un document (`GET`)

1. Trouver le livre de cet utilisateur dont `document_hashes.partial_md5` **ou** `hash_md5` vaut
   `:document`. S'il y en a plusieurs, prendre le livre modifié le plus récemment.
2. Si un livre est trouvé : renvoyer la ligne `kosync_progress` la plus récente parmi **tous** ses hashs
   (complets et partiels). Sinon : la ligne du document lui-même.
3. Réponse : `{document, progress, percentage, device, device_id, timestamp}`, avec `document` égal à
   celui demandé.

`hash_md5` est aussi accepté pour un futur client qui enverrait le MD5 complet. La méthode KOReader
« Filename » n'est **pas** prise en charge.

Le flag « Synchroniser » **ne filtre pas** kosync : il règle ce qu'OPDS distribue. Un livre décoché après
téléchargement, ou copié par USB à l'identique, continue de remonter sa progression. Cela remplace la
mention « kosync … non concerné / `404` » de `SPEC-SYNC.md` §3.

## 4. États de lecture

Appliqués à la réception d'un `PUT`, si le document correspond à un livre hors corbeille.

| Progression reçue | Effet |
|---|---|
| `percentage >= 0.99` | `to_read` ou `reading` → `read` |
| `0.005 <= percentage < 0.99` | `to_read` → `reading` |
| `percentage < 0.005` | aucun |

- Le changement automatique **n'avance que** : jamais de `read` → `reading`, et `archived` n'est jamais
  modifié.
- Un changement automatique écrit `status_source = 'kosync'`. La règle s'applique aussi à un état posé à
  la main (`to_read` manuel puis lecture → `reading`).
- **Ne pas toucher `books.updated_at`** : il alimente `updated` et `Last-Modified` côté OPDS et pourrait
  faire croire à la liseuse que le fichier a changé.

## 5. Interface web (mobile d'abord, 390 px)

**Nouvel écran « Réglages »**, accessible depuis la bibliothèque :
- adresse du serveur à saisir dans KOReader (origine de la page) et nom d'utilisateur, copiables ;
- « Générer une clé de synchronisation » : demande le mot de passe web (route existante), affiche la clé
  **une seule fois**, avec un bouton copier ;
- avertissement : générer une nouvelle clé déconnecte les liseuses configurées ;
- marche à suivre KOReader : Outils → Synchronisation de la progression → serveur personnalisé →
  **Connexion** (pas « Inscription ») avec la clé comme mot de passe ; méthode de correspondance
  « Binary » ; synchronisation automatique (exige « Action quand le Wi-Fi est coupé » = « activer »).

**Changement de mot de passe** (même écran) : il n'existe aujourd'hui aucun moyen de le faire.
`POST /api/auth/password` `{current, next}` : vérifie `current` (échec `403`, compté par l'anti-bruteforce),
applique à `next` les règles de `validatePasswordStrength`, met à jour `password_hash`, supprime les
**autres** sessions de l'utilisateur, répond `204`. La clé de sync n'est pas touchée. Penser ensuite à
mettre à jour le mot de passe du catalogue OPDS sur la liseuse.

**Fiche livre** : « Lu à 42 % — PB InkPad 4, le 23/12 à 14 h 10 », ou rien sans progression.
`GET /api/books/:id` renvoie `progress: {percentage, device, updated_at} | null`.

## 6. Tests (vitest)

Nouveaux : `partial-hash.test.ts` et `kosync.test.ts`, couvrant :

1. `/healthcheck`, inscription refusée, `401` sans clé ou avec une mauvaise clé, `429` sans effet sur
   `/api/auth/login`.
2. Clé générée par `/api/auth/sync-key` → `md5(clé)` accepté par `/users/auth`.
3. `PUT` puis `GET` par hash partiel ; document inconnu accepté puis relu.
4. Édition des métadonnées → la progression reste lisible avec l'ancien et le nouveau hash.
5. Deux utilisateurs : aucune progression ni aucun état ne traverse.
6. Chaque ligne du tableau §4, `archived` et `read` préservés, `updated_at` inchangé.
7. `403` sur les champs invalides, corps avec `message`.
8. Rattrapage des hashs partiels : idempotent, tolère un fichier absent.
9. HTTPS exigé quand `OPDS_ALLOW_HTTP=false`.
10. Changement de mot de passe : mauvais mot de passe actuel, nouveau trop faible, ancien refusé ensuite,
    autres sessions fermées, clé de sync inchangée.

**Seules modifications autorisées aux tests existants** : `auth.test.ts` (la clé initiale n'est plus
`md5(mot de passe)`) et `migrations.test.ts` (ajout de `003_kosync.sql`). Toute autre est à signaler.

## 7. Critères d'acceptation

1. `cd server && npx tsc --noEmit` → 0 erreur ; `npx vitest run` → tout vert.
2. `cd web && npx tsc --noEmit && npx vite build` → 0 erreur ; à 390 px,
   `document.documentElement.scrollWidth === 390`.
3. `scripts/e2e_p4.sh` : parcours complet en curl.
4. Migration d'une base existante : livres, comptes et états conservés.
5. Conformité `pid1/kosync-conformance` : résultats joints ; chaque échec est corrigé ou justifié (les
   écarts 4 du §0 en provoqueront).
6. **Vrai KOReader `v2026.07.1`** (émulateur puis liseuse) : connexion, envoi, récupération, et le
   `document` reçu est égal au `partial_md5` en base pour un livre téléchargé par OPDS. Sans cette
   vérification, la phase n'est pas terminée.

## 8. Contraintes et déploiement

- TypeScript `strict`, aucun `any` implicite, aucune nouvelle dépendance, messages en français.
- Avant de pousser sur `main` (= mise en production) : sauvegarder le volume `/data`.
- Après déploiement : générer la clé de sync, configurer la synchronisation.
- **Hors périmètre** : gestion des comptes, envoi de position depuis le serveur, méthode « Filename »,
  lecteur web (P6).
