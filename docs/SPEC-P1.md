# SPEC — Phase P1 (Elzevir)

## Objectif de la phase

Socle applicatif complet et testable : Docker, SQLite, authentification (3 schémas), upload EPUB
avec réécriture de l'OPF → hash → alias, édition des métadonnées. UI minimale (3 écrans, sans
recherche de design — le design est en P2). Pas d'OPDS (P3), pas de kosync progress (P4),
pas d'enrichissement API (P5).

## Arborescence imposée

```
/package.json                 (npm workspaces: server, web)
/Dockerfile                   (multi-stage, node:22-bookworm-slim, non-root)
/docker-compose.yml
/.dockerignore
/.env.example                 (PORT, DATA_DIR, ADMIN_USER, ADMIN_PASSWORD, SESSION_TTL_DAYS)
/server/package.json
/server/tsconfig.json
/server/src/index.ts          (bootstrap express)
/server/src/db.ts             (better-sqlite3, WAL, foreign_keys ON)
/server/src/migrations/001_init.sql
/server/src/repos/books.ts    (TOUT accès livre filtre owner_id)
/server/src/repos/users.ts
/server/src/auth/password.ts  (argon2id)
/server/src/auth/session.ts   (cookie httpOnly signé, table sessions)
/server/src/auth/basic.ts     (middleware OPDS, realm Elzevir)
/server/src/auth/kosync.ts    (x-auth-user / x-auth-key MD5)
/server/src/routes/auth.ts
/server/src/routes/books.ts
/server/src/epub/unzip.ts     (lecture ZIP → container.xml → OPF)
/server/src/epub/opf.ts       (parse + réécriture ciblée)
/server/src/epub/normalize.ts (fonctions pures, testées)
/server/src/epub/hash.ts      (MD5 fichier, streaming)
/server/src/epub/cover.ts     (extraction couverture)
/server/src/lib/atomic.ts     (write temp + rename)
/server/test/*.test.ts        (vitest)
/web/package.json, vite.config.ts, tsconfig.json, index.html
/web/src/*                    (login, liste, upload, édition)
```

## 1. Base de données

Appliquer **exactement** le schéma prévu, y compris :

- `books.status_source TEXT NOT NULL DEFAULT 'kosync' CHECK (status_source IN ('manual','kosync'))`
  — colonne posée en P1, **aucune logique associée** (V1.1).
- `document_hashes(book_id, hash_md5 UNIQUE, is_current)`.

Au démarrage : appliquer `001_init.sql` si la table `users` n'existe pas. **Bootstrap** : si
`users` est vide, créer le compte admin depuis `ADMIN_USER` / `ADMIN_PASSWORD` (argon2id),
`salt` de son `sync_key_md5` = `md5(ADMIN_PASSWORD)`. Si les deux variables manquent, refuser
de démarrer avec un message explicite.

## 2. Authentification — trois schémas

| Route | Comportement |
|---|---|
| `POST /api/auth/login` | `{username, password}` → vérif argon2 → crée une session (cookie `elzevir_session`, httpOnly, sameSite=lax, secure si `X-Forwarded-Proto: https`, TTL `SESSION_TTL_DAYS`) |
| `POST /api/auth/logout` | supprime la session |
| `GET /api/auth/me` | utilisateur courant, `sync_key_md5` **masquée** (8 premiers caractères + `…`) |
| `POST /api/auth/sync-key` | exige `{password}` courant → régénère `sync_key_md5` (16 octets aléatoires en hex) → renvoie la valeur **en clair une seule fois** |

- Middleware `requireSession` sur toutes les routes `/api/*` sauf `/api/auth/login` et `/api/health`.
- Middleware `requireAdmin` sur `/api/users*` (non implémenté en P1, mais présent).
- Middleware `basicAuth` exporté (utilisé en P3) : décode `Authorization: Basic`, vérifie
  username + **argon2.verify** (le mot de passe arrive en clair, argon2 est utilisable), `realm="Elzevir"`.
- Middleware `kosyncAuth` : compare `x-auth-key` à `users.sync_key_md5` (comparaison à temps constant).
- Anti-bruteforce : compteur en mémoire, 10 échecs / 15 min / IP → 429.
- Mot de passe : minimum 12 caractères, refus des 1 000 mots de passe les plus courants (liste statique courte).

## 3. Upload EPUB — le cœur de la phase

`POST /api/books` — multipart, champ `file`, **EPUB uniquement**, max 100 Mo.

Pipeline strict :

1. Écrire le corps dans `DATA_DIR/tmp/<uuid>` (jamais en mémoire).
2. Vérifier : magic ZIP (`PK\x03\x04`), présence de `META-INF/container.xml`, `mimetype` = `application/epub+zip`.
3. Lire `container.xml` → chemin du `rootfile` (OPF).
4. Parser l'OPF **en préservant l'ordre et les attributs** (`fast-xml-parser` avec `preserveOrder: true`,
   `ignoreAttributes: false`, `allowBooleanAttributes: true`).
5. Extraire : `dc:title`, `dc:creator` (+ `opf:file-as` et `refines`), `dc:language`,
   `dc:identifier` (ISBN-10/13, nettoyer les préfixes `urn:isbn:`), `dc:publisher`, `dc:date`,
   `dc:description`, série via `meta property="belongs-to-collection"` + `group-position`
   **ou** `calibre:series` / `calibre:series_index`, couverture via `meta name="cover"` → `item href`
   ou `item properties="cover-image"`.
6. Normaliser (`normalize.ts`, fonctions pures) :
   - `normalizeTitle` : NFC, espaces compactés, MAJUSCULES → casse de phrase, suppression des
     parasites (`(French Edition)`, `[EPUB]`, ` - édition française`, `VF`, `(Illustré)`),
     unification des guillemets/tirets/points de suspension.
   - `parseSeries(title)` : détecte `Tome 3`, `T.3`, `T3`, `Livre 3`, `#3`, `- Tome III`, `Vol. 3`,
     en chiffres romains ou arabes → `{series, seriesIndex, cleanTitle}`. Ne jamais écraser une
     série déjà présente dans l'OPF.
   - `splitAuthorName` → `{name: "Prénom Nom", file_as: "Nom, Prénom"}`.
   - `computeSortTitle` : retire l'article initial (`Le, La, Les, L', Un, Une, Des, The, A`), NFC.
7. **Réécrire l'OPF** avec les valeurs normalisées : `dc:title`, chaque `dc:creator` (+ `opf:file-as`),
   `dc:language`, ISBN, et les `meta` de série. Règles :
   - Ne toucher **que** ces nœuds ; tout le reste est conservé à l'identique.
   - Si les métadonnées de série sont ajoutées et que le namespace `calibre` n'est pas déclaré,
     l'ajouter sur `<package>`.
   - Vérifier que l'OPF produit est du XML bien formé avant de continuer.
8. Réécrire l'archive : nouveau fichier ZIP **contenant d'abord `mimetype` en `stored` (sans compression)**,
   puis toutes les autres entrées en `deflate`, avec les mêmes noms. Ne pas recompresser les images.
9. Écriture **atomique** : `DATA_DIR/tmp/<uuid>.epub` → `rename` vers
   `DATA_DIR/books/<slug>.epub` (slug = `Nom, Prénom - Série 01 - Titre.epub`, translittéré,
   sans caractères interdits, suffixe `-2`, `-3` si collision).
10. Calculer le **MD5 du fichier final** (streaming).
11. **Une seule transaction** : `INSERT books` (avec `file_hash_md5`, `file_size`, `status='to_read'`,
    `status_source='kosync'`, `owner_id`) + `INSERT document_hashes(book_id, hash_md5, is_current=1)`.
12. Extraire la couverture vers `DATA_DIR/covers/<book_id>.<ext>` (jpg/png selon le fichier réel).
13. En cas d'échec à n'importe quelle étape : supprimer les fichiers temporaires, ne rien laisser en base.

Doublon : si le MD5 existe déjà **pour cet utilisateur** → `409` avec l'id du livre existant.

## 4. Édition des métadonnées

`PATCH /api/books/:id` — champs : `title`, `authors[]` (`{name, file_as}`), `series`,
`series_index`, `language`, `isbn`, `publisher`, `published_date`, `description`.

Pipeline : valider (zod) → réécrire l'OPF du fichier courant → nouvelle archive temporaire →
nouveau MD5 → **transaction unique** :

```sql
UPDATE books SET ..., file_hash_md5 = :new, file_size = :size, updated_at = datetime('now') WHERE id = :id;
UPDATE document_hashes SET is_current = 0 WHERE book_id = :id;
INSERT INTO document_hashes(book_id, hash_md5, is_current) VALUES (:id, :new, 1);
```

- L'ancien hash **reste** dans `document_hashes` (résolution de la progression).
- Si `:new` existe déjà dans `document_hashes` pour un autre livre → `409` ; pour le même livre, il redevient courant.
- Le nom de fichier sur disque **ne change pas** (nom stable).

`GET /api/books` : filtre `owner_id = session.user.id` **dans le repository**, `deleted_at IS NULL`,
pagination `?page=&perPage=`, filtres `status`, `series`, `q` (LIKE sur titre/auteur).
`GET /api/books/:id`, `GET /api/books/:id/cover`, `DELETE /api/books/:id` (soft delete :
`deleted_at = now`), `PATCH /api/books/:id/status` (`to_read|reading|read|archived`, pose
`status_source='manual'`), `POST /api/books/:id/restore`.

## 5. UI minimale

Trois écrans, français, mobile-first, sans dépendance UI lourde :

1. **Login** — formulaire, message d'erreur clair.
2. **Bibliothèque** — tableau ou grille simple : couverture, titre, auteurs, série/tome, statut ;
   bouton « Importer un EPUB » (drag & drop accepté) ; actions : changer d'état, supprimer.
3. **Fiche livre** — formulaire d'édition (titre, auteurs multiples, série, tome, langue, ISBN,
   éditeur, date, description), bouton « Enregistrer ».

Aucun popup superflu. Les erreurs API s'affichent en texte sous le formulaire.

## 6. Docker

- Multi-stage : `web` build (vite build) → `server` build (tsc) → runtime `node:22-bookworm-slim`.
- `better-sqlite3` est natif : conserver les `node_modules` du stage de build (même image/archi).
- Utilisateur `node` non-root, `DATA_DIR=/data` (volume), `PORT=3000`.
- `HEALTHCHECK` → `GET /api/health` (réponse `{"state":"OK"}`).
- `docker-compose.yml` : volume `./data:/data`, `env_file: .env`, port `3000:3000`.

## 7. Tests (vitest)

- `normalize.test.ts` : cas réels — `Dune - Tome 3 Les Enfants de Dune` → série `Dune`, tome 3,
  titre `Les Enfants de Dune` ; `LA HORDE DU CONTREVENT` → casse correcte ; `Madame Bovary (French Edition)` ;
  `Frank Herbert` → `Herbert, Frank` ; `L'Étranger` → `Étranger, L'`.
- `opf.test.ts` : génère un EPUB fixture en mémoire (ZIP), le passe dans le pipeline, vérifie
  `mimetype` en premier et **non compressé**, OPF bien formé, nœuds non concernés intacts.
- `hash.test.ts` : le MD5 du fichier final est stable et l'alias est bien écrit.

## 8. Critères d'acceptation

1. `npm install` puis `npx tsc --noEmit` (server **et** web) sans erreur.
2. `npm test` : tous les tests verts.
3. Serveur lancé : login OK, upload d'un EPUB fixture OK, `GET /api/books` renvoie le livre,
   `PATCH` change le titre et **produit un nouveau `file_hash_md5`** avec l'ancien conservé
   dans `document_hashes` (`is_current=0`).
4. Isolation : un second compte ne voit pas les livres du premier.
5. Aucun `{false && (` résiduel, aucun import inutilisé, aucun `console.log` de debug.

## 9. Contraintes

- TypeScript `strict: true`, pas de `any` implicite.
- Aucune dépendance de conversion (pas de Calibre), EPUB uniquement.
- Répondre en français dans l'UI et dans les messages d'erreur API.
