# SPEC — Flag « Synchroniser » (exposition OPDS sélective)

## État actuel (P1→P3 livrées, 103 tests verts)

- `openDatabase()` (`server/src/db.ts`) applique `001_init.sql` **uniquement si la table `users` n'existe pas**.
  Il n'y a **aucun système de migration incrémentale** : c'est le prérequis de cette évolution.
- OPDS exposé sur `/opds/**` (navigation, `recent`, `series`, `authors`, `status`, `search`, `download`, `cover`).
- Des bases existent déjà : la migration doit être **additive** et **sans perte**.

## Objectif

Permettre, depuis l'interface web, de cocher un livre comme « Synchroniser ». **Seuls les livres cochés
apparaissent dans le catalogue OPDS** (toutes les routes `/opds/**`), donc seuls ceux-là sont récupérés
par la synchro KOReader.

## 1. Runner de migrations (prérequis)

Remplacer la logique actuelle par un vrai runner, dans `server/src/db.ts` :

1. Table de suivi : `CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT (datetime('now')))`.
2. **Baseline** : si la table `users` existe déjà mais que `schema_migrations` est vide
   (base créée avant ce runner) → enregistrer `001_init.sql` comme appliquée **sans la rejouer**.
3. Sinon, si `users` n'existe pas → appliquer `001_init.sql` puis l'enregistrer.
4. Appliquer ensuite, **dans l'ordre lexicographique**, chaque fichier `migrations/*.sql` non enregistré,
   chacun dans une **transaction** (`BEGIN`/`COMMIT`, rollback en cas d'erreur), puis l'enregistrer.
5. Idempotent : relancer `openDatabase()` deux fois ne doit rien rejouer.
6. `:memory:` (tests) doit fonctionner à l'identique.

Ajouter `server/test/migrations.test.ts` :

- base neuve → colonne `sync_enabled` présente, `schema_migrations` contient 001 et 002 ;
- base « legacy » (créée avec 001 seul, un livre inséré, puis rouverte) → migration appliquée,
  livre conservé, `sync_enabled = 1` (cf. §2) ;
- double appel → aucune erreur, aucun doublon dans `schema_migrations`.

## 2. Migration `server/src/migrations/002_sync_flag.sql`

```sql
ALTER TABLE books ADD COLUMN sync_enabled INTEGER NOT NULL DEFAULT 0
  CHECK (sync_enabled IN (0, 1));
-- Les livres déjà présents restent exposés en OPDS : la fonctionnalité est opt-in
-- pour les nouveaux livres, mais la mise à jour ne doit rien faire disparaître.
UPDATE books SET sync_enabled = 1;
CREATE INDEX IF NOT EXISTS idx_books_sync ON books(owner_id, sync_enabled, deleted_at);
```

Conséquences assumées : **nouveaux imports = non cochés** (`0`), **livres existants = cochés** (`1`).

## 3. Backend

- `BookRecord` / `BookRow` : ajouter `sync_enabled`, exposé en JSON sous la forme `sync_enabled: boolean`.
- `BooksRepo` :
  - `setSyncEnabled(ownerId: number, bookId: number, enabled: boolean): boolean` (false si livre absent / hors périmètre / en corbeille) ;
  - option `onlySync?: boolean` sur `list()` **et** sur les requêtes OPDS (`searchOpds`, `listOpdsSeries`,
    `listOpdsAuthors`, `opdsStats`) : `AND sync_enabled = 1`. Le filtrage reste **dans le repository**.
- Route : `PATCH /api/books/:id/sync` — corps `{ "enabled": true|false }` (booléen strict, sinon `400`),
  réponse `200` avec le livre mis à jour, `404` si hors périmètre, `401` sans session.
  La route applique le flag **manuellement** (`status_source` n'est pas concerné).
- Routes OPDS : toutes les lectures de livres passent `onlySync: true`. Le téléchargement
  (`GET /opds/download/:id.epub`), la couverture (`GET /opds/cover/:id`) et **kosync (P4, non concerné)**
  doivent aussi refuser un livre non coché (`404`), sinon un lien direct contournerait le filtre.

## 4. Front (React, mobile d'abord, 390 px)

- **Carte livre** : indicateur « Synchroniser » visible et actionnable (case à cocher + libellé,
  cible ≥ 44 px). Coché = exposé en OPDS. Retour visuel immédiat (optimiste, rollback si erreur).
- **Fiche livre** : même case, avec une phrase d'explication :
  « Coché : ce livre apparaît dans le catalogue OPDS et sera récupéré par la synchro KOReader. »
- **Barre de filtres** : pastille **« Synchronisés »** (filtre client, pas de requête supplémentaire).
- Aucune popup (confirmation en ligne uniquement), aucun débordement horizontal à 390 px.

## 5. Tests (vitest) — ne pas modifier les 103 existants

`server/test/sync-flag.test.ts` :

1. `PATCH /api/books/:id/sync` bascule le flag (200 puis vérification dans la liste).
2. `404` pour le livre d'un autre utilisateur ; `400` si `enabled` n'est pas un booléen.
3. OPDS : un livre `sync_enabled = 0` est absent de `/opds/recent`, `/opds/search`, `/opds/series`,
   `/opds/authors`, `/opds/status/...`, et `GET /opds/download/:id.epub` renvoie `404`.
4. Après `PATCH enabled=true`, le livre réapparaît dans `/opds/recent` et le téléchargement fonctionne
   (md5 du corps = `file_hash_md5`).
5. `/api/books` expose bien `sync_enabled` (booléen) pour chaque livre.

## 6. Critères d'acceptation

1. `cd server && npx tsc --noEmit` → 0 erreur.
2. `cd server && npx vitest run` → **tous verts** (103 + nouveaux).
3. `cd web && npx tsc --noEmit && npx vite build` → 0 erreur.
4. Parcours curl (upload → absent de `/opds/recent` → `PATCH sync` → présent →
   `download` OK), avec la commande `curl -X PATCH`.
5. À 390 px : `document.documentElement.scrollWidth === 390`.

## 7. Contraintes

- TypeScript `strict`, aucun `any` implicite, aucun code mort, aucun `console.log` de debug.
- Aucune nouvelle dépendance.
- Messages d'erreur en français.
- La migration ne doit **jamais** supprimer de données ni échouer sur une base déjà migrée.
