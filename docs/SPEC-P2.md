# SPEC — Phase P2 (Elzevir)

## État du code (P1 livrée)

Le backend P1 fonctionne : **82 tests verts**, `tsc` propre, build OK. Ne pas le réécrire.
Ce qui **existe déjà** et ne doit pas être redéveloppé :

- `users`, `sessions`, `books` (avec `deleted_at`, `status`, `status_source`), `document_hashes`,
  `progress`, `shelves`, `shelf_books`, `metadata_sources` — **toutes les tables sont créées** (migration `001_init.sql`).
- Routes livres : `GET /api/books` (filtres `status`, `series`, `q`, pagination), `POST /api/books` (upload),
  `GET /api/books/:id`, `PATCH /api/books/:id`, `DELETE /api/books/:id` (soft delete → `deleted_at`),
  `POST /api/books/:id/restore`, `PATCH /api/books/:id/status`, `GET /api/books/:id/cover`.
- `BooksRepo.list()` accepte déjà `includeDeleted`. Filtrage `owner_id` **dans le repository**.
- Auth 3 schémas + sessions + anti-bruteforce.

## Objectif de la phase

1. **Étagères** (CRUD + ajout/retrait de livres + ordre) — les tables existent, rien ne les utilise.
2. **Corbeille** : lister, restaurer, purger (manuelle admin + automatique après 30 jours, fichiers compris).
3. **Passe de design / UX mobile** sur la bibliothèque (trois défauts mesurés en P1, cf. §4).
4. Tests pour tout ce qui précède, **sans casser les 82 existants**.

---

## 1. Étagères — backend

Nouvelles routes, toutes filtrées par `owner_id` de la session :

| Méthode | Route | Corps / retour |
|---|---|---|
| GET | `/api/shelves` | `[{id, name, position, book_count}]` triées par `position` |
| POST | `/api/shelves` | `{name}` → `201` + étagère créée ; nom vide ou > 60 car. → `400` ; doublon de nom (même user) → `409` |
| PATCH | `/api/shelves/:id` | `{name?, position?}` → étagère ; `404` si pas au user |
| DELETE | `/api/shelves/:id` | `204` ; supprime l'étagère **et ses liens**, jamais les livres |
| GET | `/api/shelves/:id/books` | livres de l'étagère, triés par `shelf_books.position` |
| POST | `/api/shelves/:id/books` | `{book_id}` → `204` ; `404` si livre ou étagère hors périmètre |
| DELETE | `/api/shelves/:id/books/:bookId` | `204` |
| PUT | `/api/shelves/:id/order` | `{book_ids: [..]}` → réécrit `position` en une transaction |

Règles :

- Un livre **supprimé (corbeille)** disparaît des étagères dans l'UI, mais son lien reste en base
  (restauration → il réapparaît). `GET /api/shelves/:id/books` filtre `deleted_at IS NULL`.
- `position` à la création = `MAX(position)+1` pour ce user.
- Aucune étagère « commune » : tout appartient à un utilisateur (bibliothèques cloisonnées).

## 2. Corbeille — backend

| Méthode | Route | Comportement |
|---|---|---|
| GET | `/api/trash` | livres du user avec `deleted_at IS NOT NULL` : `{id, title, authors, deleted_at, purge_at}` (`purge_at` = `deleted_at + TRASH_RETENTION_DAYS`) |
| POST | `/api/books/:id/restore` | **existe déjà** — vérifier qu'il fonctionne depuis la corbeille |
| DELETE | `/api/trash/:id` | purge définitive d'un livre, **admin uniquement** (`403` sinon) |
| POST | `/api/trash/purge` | purge toutes les entrées échues, **admin uniquement** |

Purge d'un livre (fonction unique réutilisée) :

1. supprimer le fichier `DATA_DIR/books/<file_path>` et la couverture si présents (ignorer `ENOENT`) ;
2. supprimer la ligne `books` (les `document_hashes`, `progress`, `shelf_books` partent en cascade —
   vérifier que `PRAGMA foreign_keys = ON` est bien actif) ;
3. être idempotent (deux appels = pas d'erreur).

**Purge automatique** : au démarrage puis toutes les 24 h (`setInterval`, `unref()` pour ne pas bloquer
l'arrêt du process), purge des livres dont `deleted_at < datetime('now', '-N days')`.
Nouvelle variable d'environnement **`TRASH_RETENTION_DAYS`** (entier 1-365, défaut **30**),
ajoutée à `config.ts` + `.env.example`. Log d'une ligne par purge effectuée.

## 3. Filtres et séries — backend

- `GET /api/books` : ajouter le filtre `shelf_id` (livres de cette étagère, tri `shelf_books.position`).
- Nouvelle route `GET /api/series` → `[{series, count}]` des séries du user (hors corbeille), tri alphabétique.
- `GET /api/books` doit renvoyer aussi `shelves: [{id, name}]` par livre (pour l'UI), sans N+1 :
  une requête agrégée, pas une requête par livre.

## 4. Passe de design / UX (mobile d'abord, 390 px de référence)

Trois défauts **mesurés** en P1, à corriger :

1. **Recherche** : champ + bouton côte à côte → placeholder tronqué (`Rechercher un titre c…`).
   → champ **pleine largeur** avec icône loupe intégrée, recherche au `debounce` 300 ms,
   plus de bouton séparé. Touche `Entrée` = recherche immédiate.
2. **Carte livre** : `Modifier` / `Supprimer` débordent sur deux lignes, aspect cassé.
   → actions regroupées dans un menu `⋯` (Modifier · Étagères… · Supprimer). Statut = **badge** cliquable
   (cycle à lire → en cours → lu) plutôt qu'un sélecteur à 4 boutons.
3. **Bloc d'import** : bouton bleu redondant avec son titre, et il occupe l'écran.
   → zone d'import **repliable** : un bouton « Importer » ouvre le dépôt ; glisser-déposer actif
   quand la zone est ouverte. Après import, refermer automatiquement.

Ajouts attendus :

- **Barre de filtres** : pastilles d'état (Tous · À lire · En cours · Lu · Archivé), sélecteur de série,
  sélecteur d'étagère. Sur 390 px : défilement horizontal des pastilles, pas de retour à la ligne qui casse.
- **Vue grille / liste** : bascule mémorisée dans `localStorage`.
- **Corbeille** : accessible depuis l'en-tête, liste avec « Restaurer » et « Supprimer définitivement »
  (cette dernière seulement pour un `admin`), affichage de la date de purge.
- **Étagères** : créer / renommer / supprimer, et « Ajouter à une étagère » depuis le menu `⋯` de la carte.
- **Zéro popup** : confirmations destructives **en ligne** (le bouton devient « Confirmer ? » au second appui,
  annulation après 4 s). Aucune modale bloquante.

Contraintes : aucun débordement horizontal à 390 px (`document.documentElement.scrollWidth ≤ 390`),
contraste texte ≥ 4.5:1, cibles tactiles ≥ 44 px, libellés en français, icônes Lucide ou SVG inline
(pas de nouvelle dépendance UI lourde).

## 5. Tests (vitest)

Ajouter des tests, sans modifier les 82 existants :

- **Étagères** : création, nom en doublon → 409, renommage, suppression (les livres survivent),
  ajout/retrait de livre, ordre (`PUT /order`), **isolation** (l'étagère d'un user est invisible pour l'autre).
- **Corbeille** : soft delete → absent de `GET /api/books`, présent dans `GET /api/trash`,
  restauration → de retour, purge → fichier supprimé du disque et ligne absente, double purge sans erreur.
- **Rétention** : `TRASH_RETENTION_DAYS=1` + un livre supprimé il y a 2 jours (insérer `deleted_at` en base)
  → purgé par la fonction, pas celui supprimé aujourd'hui.
- **Non-régression** : `GET /api/books?status=reading` et `?q=` inchangés.

## 6. Critères d'acceptation

1. `cd server && npx tsc --noEmit` → 0 erreur.
2. `cd web && npx tsc --noEmit && npx vite build` → 0 erreur, `web/dist` produit.
3. `cd server && npx vitest run` → **tous verts, et au moins 82 existants + les nouveaux**.
4. Parcours manuel (curl) : deux comptes, un livre, une étagère,
   soft delete → corbeille → restauration → purge définitive.
5. À 390 px : `scrollWidth === 390` sur la bibliothèque (vérifiable via l'inspecteur ou une capture).

## 7. Contraintes

- TypeScript `strict: true`, pas de `any` implicite, pas de code mort, pas de `console.log` de debug,
  aucun `{false && (` résiduel.
- Aucune nouvelle dépendance backend hormis ce qui est déjà installé ; aucune librairie UI.
- Messages d'erreur API en français, cohérents avec l'existant.
