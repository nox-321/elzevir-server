# Spec P6 — lecteur web

Lire depuis un téléphone ou un ordinateur, en complément de la liseuse.

## Moteur

foliate-js (MIT), version exacte épinglée, servie par l'application. Vérifier l'origine du paquet npm avant de
l'utiliser. Chargé seulement à l'ouverture du lecteur.

## Sécurité (non négociable)

Un EPUB est du HTML non fiable.

- `GET /api/books/:id/file` : session, propriétaire, livre hors corbeille, `application/epub+zip`, `nosniff`.
- **Aucun script venant d'un EPUB ne doit s'exécuter**, et aucune requête externe ne doit partir. Iframe sans
  `allow-scripts` si le moteur le permet ; sinon la politique de sécurité du contenu doit l'interdire seule.
- La CSP n'est élargie que du nécessaire (`blob:` pour cadres, styles, polices), jamais `unsafe-inline` ni
  `unsafe-eval` pour les scripts.
- Preuve exigée : un EPUB piégé (`<script>`, `onerror`, `javascript:`, SVG, ressource et lien externes) reste
  inerte, dans Chromium.
- Lien externe dans le livre : non suivi sans geste explicite.

## Positions

- La position web est enregistrée **à part** (migration 005 : `web_progress(user_id, book_id, percentage,
  locator, updated_at)`). Elle n'est **pas** envoyée à la liseuse : KOReader attend une position crengine et
  sauterait n'importe où.
- Fiche et liste affichent la progression la plus récente des deux (appareil « Web » le cas échéant).
- Reprise web : si la liseuse est plus récente, saut à son pourcentage ; sinon position exacte (CFI).
- États : mêmes règles automatiques qu'avec kosync.

## Interface

Adresse `/books/:id/read`, plein écran ; « Lire » sur la fiche et dans le menu « ⋯ ». Pagination (tap sur les
côtés, balayage, flèches), table des matières, taille de police, thèmes de l'application, pourcentage, retour.
Enregistrement automatique (groupé, et à la fermeture ou au passage en arrière-plan). Lot 3 : mode défilement
et raccourcis clavier. 320 à 1280 px, clair et sombre.

## Hors périmètre

Annotations, surlignages, recherche dans le texte, LCP, hors ligne, autres formats que l'EPUB.
