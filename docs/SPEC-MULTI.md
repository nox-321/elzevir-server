# Spec — Multi-compte : partage, doublons, gestion des comptes

## 1. Décisions prises

- Réglage serveur dans `.env` : bibliothèque **commune**, ou **séparée** avec partage livre par livre.
- Un livre partagé est visible par **tous les comptes**.
- Un même fichier n'est stocké qu'**une fois**, avec une **fiche commune**.
- Un administrateur crée les comptes et réinitialise les mots de passe.

## 2. Modèle

| Commun au livre | Personnel à chaque compte |
|---|---|
| fichier, couverture, titre, auteurs, série, description, sources de métadonnées | statut, étagères, progression, envoi à la liseuse, corbeille, date d'ajout, partage |

- `books` garde la partie commune. Une table `library_entries (user_id, book_id, …)` porte la partie personnelle ; un compte « détient » un livre quand il a une entrée.
- `LIBRARY_MODE=private` (défaut, comportement actuel) ou `shared`. Le mode ne change que ce qui est **visible** : on peut basculer dans les deux sens sans rien perdre.
- Migration : chaque livre devient une entrée de son propriétaire. L'unicité actuelle de l'empreinte garantit qu'il n'existe aucun doublon à fusionner. La base est copiée avant migration.

## 3. Droits

| | Séparée : détenteur | Séparée : livre partagé par un autre | Commune |
|---|---|---|---|
| Lire, envoyer à la liseuse, étagères, statut | oui | oui | oui |
| Modifier la fiche | oui | non | oui |
| Partager / ne plus partager | oui | non | sans objet |
| Supprimer | retire de sa bibliothèque | non | qui l'a ajouté, ou un admin : retiré pour tous |

- Un administrateur ne voit pas les livres privés des autres.
- Partage : menu « … » du livre et sélection multiple. Les livres reçus portent un repère « Partagé » et un filtre.
- Ne plus partager, ou supprimer le dernier exemplaire détenu : le livre disparaît chez les autres (la confirmation le dit). Leur progression est conservée s'il revient.
- Le fichier n'est effacé que lorsque plus aucun compte ne détient le livre (purge de la corbeille comprise).
- OPDS, synchronisation de progression, lecteur web et téléchargements appliquent les mêmes règles de visibilité.

## 4. Doublons

- À l'envoi, le fichier est comparé à l'empreinte d'origine (nouvelle colonne), à l'empreinte courante et aux anciennes empreintes.
- Déjà dans sa bibliothèque : refus, comme aujourd'hui.
- Détenu par un autre compte : ajouté à sa bibliothèque, sans second fichier. La réponse est la même que pour un ajout normal et **ne nomme pas** l'autre compte.
- Conséquence assumée : les deux comptes partagent la fiche, même si le livre reste privé ; une correction de l'un se voit chez l'autre.
- Une correction peut redonner au livre une version antérieure : l'ancienne empreinte redevient l'empreinte courante, et la progression envoyée sous chacune reste rattachée.
- Livres importés avant cette version : l'empreinte d'origine est inconnue. Un fichier corrigé depuis son import peut ne pas être reconnu et serait alors stocké deux fois.

## 5. Comptes (administrateurs)

Réglages → **Comptes** :

- Liste (identifiant, rôle, nombre de livres).
- Créer : identifiant, rôle ; mot de passe **temporaire** généré, affiché une seule fois.
- Réinitialiser le mot de passe : nouveau mot de passe temporaire, sessions fermées. La liseuse doit alors être reconfigurée pour le catalogue OPDS.
- Changer le mot de passe temporaire est obligatoire à la première connexion (le catalogue OPDS le refuse tant que ce n'est pas fait).
- Changer le rôle, supprimer un compte. Impossible sur soi-même ou sur le dernier administrateur.
- Suppression : les livres que personne d'autre ne détient sont, au choix, **repris** par l'administrateur (défaut) ou **supprimés** ; le nombre est affiché avant.

## 6. Lots

| Lot | Contenu | Dépend de |
|---|---|---|
| A | Gestion des comptes (serveur, web) | — |
| B | Entrées de bibliothèque, migration, doublons | — |
| C | `LIBRARY_MODE`, partage, droits, OPDS et synchronisation, web | B |

Chaque lot : textes en français et anglais, tests, README et `DEPLOY.md`.

## 7. Critères d'acceptation

- Après migration, un compte unique voit exactement la même bibliothèque (statuts, étagères, progression, envois).
- En mode séparé, aucun chemin (API, OPDS, fichier, couverture, kosync) ne donne accès au livre privé d'un autre : testé route par route.
- Le même EPUB envoyé par deux comptes : un seul fichier sur le disque ; la suppression par l'un ne touche pas l'autre.
- Bascule `private` → `shared` → `private` : visibilité d'origine retrouvée.

## 8. Points à confirmer (proposition retenue par défaut ci-dessus)

1. Mode commun : suppression réservée à qui a ajouté le livre ou à un admin.
2. Mode séparé : un livre partagé par un autre est en lecture seule pour sa fiche.
3. Un livre partagé apparaît directement dans la bibliothèque des autres, sans « l'ajouter ».
