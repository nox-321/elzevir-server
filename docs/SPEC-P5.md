# Spec P5 — enrichissement des métadonnées

Compléter une fiche depuis Open Library et Google Books, **avec validation avant écriture**.

## Serveur

- `POST /api/books/:id/enrich` (session, livre du propriétaire) : **ne modifie pas le livre**. Renvoie des
  propositions par champ (`title`, `authors`, `series`, `series_index`, `language`, `isbn`, `publisher`,
  `published_date`, `description`, couverture), chacune avec sa source et une confiance 0-100, et l'état de
  chaque source (ok, sans résultat, indisponible, non configurée).
- Chaîne : ISBN → Open Library puis Google Books ; sans ISBN ou sans résultat, titre + auteur. Série et tome :
  expression régulière sur les titres. Auteurs Google : croisés avec l'OPF, on ne garde pas les préfaciers.
- Confiance : correspondance par ISBN élevée ; par titre et auteur, moyenne ; titre seul, faible.
- L'application d'une proposition passe par le `PATCH /api/books/:id` existant (réécriture EPUB, alias).
- Couverture : proposée **seulement si le livre n'en a pas**. Route dédiée qui télécharge l'URL mise en cache
  (jamais une URL fournie par le client), hôtes et redirections limités aux deux sources, taille et type vérifiés.
- Cache dans la table existante `metadata_sources`, 30 jours, avec « Actualiser ».
- Variables : `GOOGLE_BOOKS_API_KEY` (facultative ; sans elle, Open Library seul, et Google « non configuré »).
  La clé n'est ni journalisée ni renvoyée. Adresses des sources remplaçables pour les tests.
- Délai maximal 8 s par source ; une source en panne n'empêche pas l'autre. Limite d'appels par utilisateur.

## Interface

Fiche → « Compléter la fiche » : écran (sans popup) avec, champ par champ, valeur actuelle et proposée, case à
cocher, source et confiance. Précochés : les champs vides dont la confiance est ≥ 70. Rien n'est écrit sans
« Appliquer ». Mention visible : l'ISBN, le titre et l'auteur sont envoyés à Open Library et Google.
Aucun appel automatique, ni à l'import ni en tâche de fond.

## Vérifications

Réponses simulées (les tests n'appellent jamais les services). Cloisonnement, panne, délai, 429, réponse
malformée, redirection hors liste, image trop grosse, HTML dans les champs (affiché comme texte).
Critère du plan « diff proposé sur 10 EPUB réels » : **à faire avec de vrais livres et un accès aux services**.

## Hors périmètre

Enrichissement en masse, remplacement d'une couverture existante, autres sources.
