# Spec — Reprise, tome suivant, citations, statistiques (module 1.2.1 et serveur)

Ajoutées à la 1.2.1, avec l'anti-doublon et le correctif Wi-Fi. La migration `015` est en production : ne plus la modifier, numéroter à partir de `016`.

Communs : par compte, textes fr/en, synchros automatiques silencieuses, ancien serveur ou ancien module sans erreur, rien de bloquant sur la liseuse.

## 1. Reprise des téléchargements CBZ

- Une synchronisation interrompue reprend le CBZ là où elle s'est arrêtée, au lieu de repartir de zéro.
- Le serveur accepte les requêtes partielles (Range) sur le fichier, avec un identifiant de version : si le livre a changé entre-temps (correction), le téléchargement repart du début.
- Le fichier n'apparaît dans la bibliothèque de la liseuse que complet et vérifié. Les restes abandonnés sont nettoyés.

## 2. Tome suivant automatique

- Réglage par compte, **désactivé par défaut**.
- Quand un livre d'une série passe à « terminé » (liseuse, lecteur web ou à la main), le tome de numéro immédiatement supérieur est marqué à envoyer.
- Rien si ce tome manque, est déjà terminé ou commencé, ou est déjà sur une liseuse du compte.
- Une seule fois par livre terminé : décocher à la main n'est jamais annulé.

## 3. Surlignages et citations

- Le module remonte les surlignages et les notes des livres connus du serveur, à chaque synchronisation. Sens unique : liseuse vers serveur, rien n'est modifié sur la liseuse.
- Une suppression sur la liseuse se répercute. Deux liseuses ne s'effacent pas l'une l'autre. Un livre retiré de la liseuse garde ses citations.
- Web : page « Citations » (par livre, avec recherche), rappel sur la fiche du livre, export Markdown.
- Privées : jamais visibles d'un autre compte, même pour un livre partagé. Les signets simples sont ignorés.

## 4. Statistiques de lecture

- Source : la base de statistiques de KOReader. Module de statistiques désactivé : rien n'est envoyé.
- Le module envoie, par livre et par jour, la durée et le nombre de pages lues ; tout l'historique la première fois, puis les nouveautés. Renvoyer les mêmes jours ne compte jamais deux fois.
- Web : page « Statistiques » (temps lu, calendrier des jours de lecture, livres terminés dans l'année, temps par livre). Privées comme les citations.
- La lecture dans le navigateur n'est pas comptée.
