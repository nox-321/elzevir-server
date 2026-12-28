# Envoi ciblé par liseuse (1.5.2, après la passe de correction)

Statut : validé pour développement.

## Constat
`library_entries.sync_enabled` est par compte : la première liseuse qui synchronise reçoit le livre et retire la marque.

## Comportement
- Une liseuse est **reconnue** si elle est associée par code (accès propre). Le choix n'apparaît qu'à partir de
  deux liseuses reconnues ; sinon rien ne change.
- « Envoyer à la liseuse » (fiche, liste, sélection multiple) : une ou plusieurs liseuses, ou « Toutes »
  (celles associées au moment de l'envoi). Dernier choix proposé par défaut.
- Un seul bouton « Envoyer à la liseuse » ouvre la liste des liseuses : menu sous le bouton, panneau en bas d'écran sur
  téléphone. Par liseuse : case, état (reçu le, en attente depuis, jamais envoyé) et bouton pour elle seule (envoyer,
  renvoyer, annuler). « Tout cocher » vaut « Toutes ». Pour plusieurs livres, pas d'état par liseuse.
- Chaque cible a son état : en attente, ou reçu le… La marque du livre reste tant qu'une cible est en attente.
  Annuler vaut pour une cible ou toutes ; « Renvoyer » recrée l'attente.
- Catalogue OPDS et accusés de réception : une liseuse reconnue ne voit et n'acquitte que ses attentes.
- Liseuse non reconnue (mot de passe) : ne voit que les envois à « Toutes » ; son accusé ne retire pas
  l'attente des liseuses reconnues. Sans aucune liseuse reconnue, comportement actuel inchangé.
- Tome suivant : vers la liseuse reconnue qui a terminé le précédent (progression kosync) ; sinon « Toutes ».
- Accès révoqué ou mot de passe changé : ses attentes disparaissent ; s'il n'en reste aucune, la marque est retirée.
  Une liseuse réassociée (même identifiant) ne récupère pas les anciennes attentes.
- Livres déjà marqués à la migration : traités comme « Toutes » au sens « première liseuse servie ».
- Partage : les cibles sont propres à chaque compte.

## À vérifier avec un vrai KOReader
La synchro OPDS de KOReader s'arrête au dernier livre déjà téléchargé. Avec un catalogue différent par liseuse,
et un livre ancien envoyé après un récent, aucun envoi ne doit être sauté ni téléchargé deux fois. Deux
émulateurs associés au même compte, plus un configuré par mot de passe.

## Compatibilité
Aucune mise à jour du module exigée pour les liseuses déjà associées (1.5.0 et suivantes) ; à confirmer.
Migration nouvelle (024), les précédentes sont en production.
