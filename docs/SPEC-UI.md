# SPEC — Refonte de l'interface (direction A, thèmes clair et sombre)

## Référence visuelle

Canevas « Elzevir — propositions d'interface », écrans de la **direction A** (les écrans « B » ne sont pas à
développer). Le canevas fait foi pour la disposition et la hiérarchie ; la présente spec fait foi pour le
comportement. Toute fonction existante absente des maquettes est **conservée**.

## Thèmes

- Choix **Système** (défaut), **Clair**, **Sombre** dans Réglages, mémorisé sur l'appareil (`localStorage`).
  « Système » suit `prefers-color-scheme` en direct.
- Appliqué avant le premier affichage (pas de flash), sans enfreindre la politique de sécurité du contenu.
  `color-scheme` et `theme-color` suivent le thème.
- Toutes les couleurs passent par des variables CSS. Aucune couleur en dur dans les composants.

| Jeton | Clair | Sombre |
|---|---|---|
| fond | `#F4F5F8` | `#0E1117` |
| surface | `#FFFFFF` | `#181D26` |
| surface secondaire | `#E9EBF1` | `#222836` |
| bordure | `#DADDE5` | `#2E3546` |
| texte | `#161A23` | `#ECEFF6` |
| texte atténué | `#505868` | `#A9B1C3` |
| accent / texte sur accent | `#3142C4` / `#FFFFFF` | `#A3B0FF` / `#0E1117` |
| accent doux / son texte | `#E4E7FB` / `#2A38A8` | `#262D55` / `#C3CBFF` |
| succès / fond | `#146B45` / `#DDF2E7` | `#7FDBAE` / `#153B2C` |
| danger / texte sur danger | `#A81F2D` / `#FFFFFF` | `#FF9DA4` / `#0E1117` |

Polices : Literata (titres), Inter (interface), **servies par l'application** (`@fontsource/inter`,
`@fontsource/literata` : seules dépendances ajoutées), aucun appel à un service externe.

## Navigation

- Sous 900 px : barre en bas — Bibliothèque, Étagères, Corbeille, Réglages. Au-delà : colonne à gauche.
- L'en-tête actuel disparaît. La déconnexion passe dans Réglages → Compte.
- Étagères devient un écran (`/shelves`). Retour arrière et rechargement fonctionnent sur chaque écran.
- Zones tactiles d'au moins 44 px ; marges de sécurité iOS (`env(safe-area-inset-bottom)`).

## Bibliothèque

- Titre, bouton « Ajouter des livres », recherche, bouton filtres, pastilles d'état (Tous, En cours, À lire,
  Lu). « Archivé » reste accessible dans les filtres.
- Grille : couverture, barre de progression si connue, titre, auteur, « ⋯ ». La vue **liste** reste.
  Pagination conservée.
- **Marqué pour la liseuse** (`sync_enabled`) : icône sur la couverture, avec nom accessible. Rien sinon.
  Aucune case ni bouton de synchronisation sur la carte.
- Filtres : volet dans la page (état, liseuse, série, étagère, affichage), « Réinitialiser », « Voir N livres ».
- Ajout : fichiers choisis ou glissés, un état par fichier, erreurs lisibles (écran actuel restylé).

### Menu « ⋯ »

- Remplace la couverture (grille) ou s'ouvre sous la ligne (liste) ; **aucun popup**. Échap et appui à
  l'extérieur le ferment ; le focus revient au « ⋯ ».
- Envoyer à la liseuse / Retirer de la liseuse (en premier), Changer le statut, Étagères, Modifier la fiche,
  Mettre à la corbeille (confirmation en ligne).

### Action rapide

- Appui long (500 ms) sur « ⋯ » : bascule le marquage sans ouvrir le menu. Un défilement ou un relâchement
  anticipé l'annule ; le menu contextuel du navigateur est neutralisé sur ce bouton seulement.
- Barre en bas « Marqué pour la liseuse » / « Retiré de la liseuse » avec **Annuler**, annoncée aux lecteurs
  d'écran (`role="status"`), visible 6 s et tant qu'elle a le focus.
- Clavier et souris : l'action reste disponible en tête du menu.

### Sélection multiple (lot 2)

- Entrée : bouton « Sélectionner » de la bibliothèque, ou appui long sur une couverture. L'appui long sur
  « ⋯ » reste l'action rapide.
- En sélection : un appui coche ou décoche ; « ⋯ » disparaît ; l'en-tête donne le nombre, « Tout » (les livres
  de la page) et la sortie (aussi par Échap ou retour arrière).
- La sélection survit au changement de page et de filtre.
- Une barre d'actions remplace la navigation : Liseuse (envoyer ou retirer), Statut, Étagère (ajouter ou
  retirer), Corbeille (confirmation en ligne avec le nombre). Aucun popup.
- Les actions passent par l'API existante, livre par livre. Un échec partiel est annoncé (« 4 sur 5 ») et les
  livres en échec restent sélectionnés.
- Bibliothèque seulement (grille et liste) ; la corbeille est inchangée.

### Évolution : vue par couvertures (variante 1 retenue ; la vue liste ne change pas)

Maquettes : `Grille1-clair`, `Grille1-sombre`.

- **Tome**, s'il est renseigné, en haut à gauche de la couverture (« T. 2 »).
- **Liseuse**, en haut à droite : flèche sur fond d'accent si le livre est marqué pour l'envoi ; sinon coche sur
  fond blanc s'il a déjà été envoyé (`sent_at`) ; sinon rien. « Sur la liseuse » signifie téléchargé par
  KOReader, pas présent à coup sûr sur l'appareil.
- **Série** en bas de la couverture, bandeau semi-transparent, une ligne.
- Sous la couverture : **titre** sur deux lignes au plus (place toujours réservée), **auteur** sur une ligne,
  puis une ligne avec le **statut** (icône et libellé : « À lire », « En cours · 62 % », « Lu », « Archivé ») et « ⋯ ».
- La barre de progression disparaît de la grille, remplacée par le pourcentage.
- En sélection, la coche prend la place du tome ; le bandeau de série reste.
- Icônes accompagnées d'un nom accessible.

## Fiche, édition, autres écrans

- Fiche : couverture, titre, auteur, progression (appareil et date), bouton principal « Envoyer à la
  liseuse » / « Retirer de la liseuse », date du dernier envoi, statut, « Modifier la fiche », étagères,
  langue, « Informations du fichier » repliées (taille, hashs).
- Édition : écran à part avec **tous les champs actuels**, « Annuler » / « Enregistrer » fixes en bas.
- Réglages : Apparence, Liseuse (OPDS, clé de synchronisation), Compte (mot de passe, déconnexion).
- Étagères (créer, renommer, supprimer), Corbeille (restaurer, supprimer, purger : droits inchangés),
  Connexion : selon les maquettes.

## Serveur (seul changement)

`GET /api/books` ajoute à chaque livre `progress` (`{ percentage, device, updated_at }` ou `null`), comme la
fiche, filtré par propriétaire, **sans une requête par livre**. Aucune migration.

## Lots (un rapport et une relecture par lot)

1. Thèmes, jetons, polices, navigation, Connexion et Réglages.
2. Bibliothèque, filtres, menu, action rapide, sélection multiple, ajout ; `progress` dans la liste.
3. Fiche, édition, Étagères, Corbeille.

## Critères d'acceptation

- `tsc`, `vitest`, build verts.
- 320, 390, 900 et 1280 px sans défilement horizontal, dans les deux thèmes.
- Contraste AA, navigation au clavier, focus visible, `prefers-reduced-motion` respecté.
- Captures de chaque écran, clair et sombre, jointes au rapport.
- Chaque lot laisse l'application entièrement utilisable.
