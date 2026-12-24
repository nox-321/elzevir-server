# Spec — Accusé de réception des livres téléchargés

## Défaut

Le serveur décoche un livre dès que la réponse est remise au système (`finish`). Sur un petit fichier, une coupure à la fin le perd : décoché, jamais arrivé.

## Correction

La liseuse confirme ce qu'elle a reçu. Aucune migration.

1. Le module ajoute l'en-tête `X-Elzevir-Ack: 1` à ses téléchargements. Le serveur note alors la réception comme aujourd'hui mais **ne décoche pas**.
2. Une fois le fichier complet et en place, le module envoie `POST /device/received` avec les empreintes partielles. Le serveur décoche les livres marqués correspondants, pour ce compte seulement.
3. Accusé non parti (coupure) : le module le garde et le renvoie **avant** la synchronisation suivante, pour ne pas retélécharger.

« Synchroniser maintenant » et les synchros automatiques suivent ce chemin pour le catalogue Elzevir. Les autres catalogues OPDS gardent le comportement de KOReader.

## Compatibilité

- Sans en-tête (ancien module, OPDS de KOReader seul) : comportement actuel.
- Ancien serveur (`/device/received` en 404) : il a déjà décoché ; le module abandonne l'accusé sans erreur.

## Critères

- Coupure pendant un téléchargement, même à la fin : le livre reste coché.
- Téléchargement complet : décoché, « Sur la liseuse ».
- Accusé perdu puis renvoyé : pas de second téléchargement.
- Un compte ne peut ni décocher ni découvrir les livres d'un autre.
