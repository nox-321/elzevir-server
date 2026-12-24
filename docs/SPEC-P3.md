# SPEC — Phase P3 (Elzevir) : catalogue OPDS 1.2

## État du code (P1 + P2 livrées)

- **91 tests verts**, `tsc` serveur et client propres, build OK.
- Tables : `users`, `sessions`, `books` (avec `deleted_at`, `status`, `status_source`), `document_hashes`,
  `progress`, `shelves`, `shelf_books`, `metadata_sources`.
- Existant réutilisable : `BooksRepo` (filtrage `owner_id` **dans le repository**), middleware
  `basicAuth` (déjà écrit en P1, vérifie le mot de passe en **argon2** — le mot de passe arrive en
  clair dans l'en-tête Basic), `GET /api/books/:id/cover`.
- Aucune route `/opds` n'existe. Une dépendance XML est déjà présente (`fast-xml-parser`, utilisée
  pour l'OPF) : l'utiliser (XMLBuilder + échappement) ou générer le XML à la main avec échappement
  correct. **Aucune nouvelle dépendance.**

## Objectif

Servir un **catalogue OPDS 1.2 (Atom/XML)** que KOReader consomme : navigation, recherche,
téléchargement des EPUB et vignettes. C'est ce qui remplace tout « push » vers la liseuse :
la liseuse **tire** ses livres en Wi-Fi.

## 1. Authentification et transport

- Toutes les routes `/opds/**` exigent **HTTP Basic**, `realm="Elzevir"`, vérifié avec argon2
  sur l'utilisateur correspondant (`username`), comme `basicAuth` en P1.
- Échec → `401` + en-tête `WWW-Authenticate: Basic realm="Elzevir"`. Ne jamais révéler si
  l'utilisateur existe.
- **HTTPS obligatoire** : si la requête n'est pas considérée comme sécurisée
  (`req.secure` ou `X-Forwarded-Proto: https`, `trustProxy` déjà configuré) → `403` avec un
  message en français expliquant d'utiliser HTTPS.
  Exception pour le développement local : si `OPDS_ALLOW_HTTP=true` dans l'environnement,
  servir quand même (documenter clairement dans `.env.example`, défaut **false**).
- Toutes les données sont **filtrées par l'utilisateur du Basic** : `owner_id`, et
  `deleted_at IS NULL` (un livre en corbeille n'apparaît **jamais** dans un flux OPDS).

## 2. Routes

| Méthode | Route | Type de flux | Contenu |
|---|---|---|---|
| GET | `/opds/` (et `/opds` → `301` vers `/opds/`) | navigation | racine : Récents · Séries · Auteurs · États · Recherche |
| GET | `/opds/recent` | acquisition | 50 derniers ajouts (tri `added_at DESC`) |
| GET | `/opds/series` | navigation | une entrée par série, avec le nombre de tomes |
| GET | `/opds/series/:slug` | acquisition | tomes de la série, triés par `series_index` puis titre |
| GET | `/opds/authors` | navigation | une entrée par auteur (`file_as`) |
| GET | `/opds/authors/:slug` | acquisition | livres de cet auteur, triés par `sort_title` |
| GET | `/opds/status/:status` | acquisition | `to_read` \| `reading` \| `read` \| `archived`, `400` sinon |
| GET | `/opds/search?q=` | acquisition | recherche titre / auteur / série (`LIKE`, `q` vide → `400`) |
| GET | `/opds/download/:id.epub` | — | le fichier, `application/epub+zip` |
| GET | `/opds/cover/:id` | — | la couverture stockée, `image/jpeg` ou `image/png` |
| GET | `/opds/opensearch.xml` | — | description OpenSearch (`application/opensearchdescription+xml`) |

- **Pagination** : 50 entrées par page pour les flux d'acquisition, paramètre `?page=` (1-based).
  Si une page suivante existe, ajouter `<link rel="next" type="application/atom+xml;profile=opds-catalog;kind=acquisition" href="…?page=2"/>`.
- **Slugs** : `slugify(texte)` → minuscules, accents translittérés (`é`→`e`), tout caractère non
  `[a-z0-9]` remplacé par `-`, tirets multiples compactés, pas de tiret aux extrémités, longueur max 80.
  Deux séries différentes ne doivent pas produire le même slug (suffixe `-2`, `-3`).
  La résolution slug → série/auteur se fait en base (aucun slug stocké : on retrouve l'entité en
  recalculant le slug de chaque valeur distincte, avec cache mémoire).

## 3. Structure Atom exigée

En-tête de réponse :

```
Content-Type: application/atom+xml;profile=opds-catalog;kind=navigation     (ou kind=acquisition)
Cache-Control: private, max-age=60
```

Chaque flux (même un flux vide) doit être du **XML bien formé** avec :

```xml
<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom" xmlns:opds="http://opds-spec.org/2010/catalog"
      xmlns:dc="http://purl.org/dc/terms/">
  <id>urn:elzevir:opds:recent</id>
  <title>Elzevir — Ajouts récents</title>
  <updated>2026-12-23T10:15:00Z</updated>          <!-- ISO 8601 UTC -->
  <link rel="self" href="…" type="application/atom+xml;profile=opds-catalog;kind=acquisition"/>
  <link rel="start" href="/opds/" type="application/atom+xml;profile=opds-catalog;kind=navigation"/>
  <link rel="search" href="/opds/opensearch.xml" type="application/opensearchdescription+xml"/>
  <entry> … </entry>
</feed>
```

Entrée d'un livre (flux d'acquisition) :

```xml
<entry>
  <title>Série 03 — Titre</title>              <!-- titre lisible ; ne pas inclure de HTML -->
  <id>urn:elzevir:book:42</id>
  <updated>2026-12-20T09:00:00Z</updated>
  <author><name>Nom, Prénom</name></author>     <!-- un <author> par auteur -->
  <dc:language>fr</dc:language>
  <dc:publisher>Éditeur</dc:publisher>
  <dc:identifier>urn:isbn:9782266320481</dc:identifier>   <!-- omis si ISBN absent -->
  <dc:issued>2020-09-24</dc:issued>                        <!-- omis si date absente -->
  <category term="Série" label="Série"/>                   <!-- facultatif -->
  <summary type="text">Description…</summary>              <!-- omis si vide, texte échappé -->
  <link rel="http://opds-spec.org/image" href="/opds/cover/42" type="image/jpeg"/>
  <link rel="http://opds-spec.org/image/thumbnail" href="/opds/cover/42" type="image/jpeg"/>
  <link rel="http://opds-spec.org/acquisition" href="/opds/download/42.epub"
        type="application/epub+zip" length="1848"/>
</entry>
```

Entrée de navigation (séries, auteurs, racine) : `<link rel="subsection" href="…" type="application/atom+xml;profile=opds-catalog;kind=acquisition"/>`,
plus `<content type="text">N livres</content>`.

Tout texte inséré (titres, auteurs, séries, descriptions) doit être **échappé** (`&`, `<`, `>`, `"`).
Un titre contenant `<script>` doit ressortir échappé, jamais interprété.

## 4. Téléchargement et couverture

`GET /opds/download/:id.epub` :

- vérifie `owner_id` + `deleted_at IS NULL` → sinon `404` ;
- **streame le fichier tel quel** (aucune transformation) : `Content-Type: application/epub+zip`,
  `Content-Length` = `file_size`, `ETag: "<file_hash_md5>"`, `Last-Modified` = `updated_at`,
  `Content-Disposition: attachment; filename="<nom-du-fichier>"` ;
- **le MD5 du corps de la réponse doit être identique à `books.file_hash_md5`** (kosync en dépend
  en P4 — c'est le critère le plus important de la phase) ;
- `HEAD` supporté (mêmes en-têtes, sans corps).

`GET /opds/cover/:id` : sert le fichier de couverture stocké (`cover_path`), `Content-Type` selon
l'extension réelle (`.jpg` → `image/jpeg`, `.png` → `image/png`), `Cache-Control: private, max-age=86400`,
`404` si absente ou hors périmètre.

## 5. Recherche OpenSearch

`/opds/opensearch.xml` : `ShortName` = Elzevir, un `<Url type="application/atom+xml" template="/opds/search?q={searchTerms}"/>`.
Le lien `rel="search"` doit être présent dans tous les flux (KOReader s'en sert pour proposer la recherche).

## 6. Tests (vitest)

Ajouter `server/test/opds.test.ts` (ne pas modifier les 91 tests existants) :

1. **401** sans en-tête Basic, avec `WWW-Authenticate` correct.
2. **Flux bien formé** : parsing XML du corps, racine `feed`, `<id>`, `<title>`, `<updated>` présents ;
   `Content-Type` exact pour navigation et acquisition.
3. **Isolation** : le flux d'un utilisateur ne contient aucun livre d'un autre (`owner_id`).
4. **Corbeille** : un livre supprimé n'apparaît dans aucun flux.
5. **Téléchargement** : corps **byte-identique** (MD5 recalculé = `file_hash_md5`), `Content-Length`,
   `ETag`, `Content-Type` corrects ; `404` pour le livre d'un autre utilisateur.
6. **Séries** : flux de la série trié par `series_index` ; slug stable et translittéré (`Série Étrange` → `serie-etrange`).
7. **Recherche** : `?q=` filtre ; `q` vide → `400` ; un titre contenant `<script>` ressort **échappé**.
8. **HTTPS** : sans `X-Forwarded-Proto: https` et sans `OPDS_ALLOW_HTTP=true` → `403`.
9. **Pagination** : 51 livres → page 1 contient 50 entrées + `rel="next"` ; page 2 en contient 1.

## 7. Critères d'acceptation

1. `cd server && npx tsc --noEmit` → 0 erreur.
2. `cd server && npx vitest run` → **tous verts** (91 + nouveaux).
3. `cd web && npx tsc --noEmit && npx vite build` → 0 erreur (le front ne change pas, mais ne pas le casser).
4. Parcours curl complet **avec un vrai EPUB** (créer un compte, uploader, puis
   parcourir `/opds/`, `/opds/recent`, `/opds/series/<slug>`, télécharger, comparer le MD5 du
   téléchargement avec `md5sum` du fichier source) + la procédure exacte à suivre dans KOReader
   (menu Explorateur → OPDS → ajouter un catalogue : URL `http://<hôte>:<port>/opds/`, identifiant,
   mot de passe, puis vérifier que le livre se télécharge).

## 8. Contraintes

- TypeScript `strict: true`, aucun `any` implicite, aucun code mort, aucun `console.log` de debug.
- Aucune nouvelle dépendance.
- Messages d'erreur en français.
- Ne pas casser les 91 tests existants ; ne pas modifier les tests existants.
