# Spec — Pas de doublon quand un livre corrigé est renvoyé

## Cause

KOReader nomme chaque téléchargement « Auteur - Titre » d'après le flux. Après une correction, le même livre arrive sous un autre nom et l'ancien fichier reste.

## Correction (module 1.2.1 et serveur)

Un livre renvoyé **remplace le fichier déjà présent**, sous son nom actuel : la progression, les annotations et la fiche de KOReader sont conservées.

1. Le livre est reconnu par son identifiant, contenu dans son adresse de téléchargement.
2. Le module retient, pour chaque identifiant, le fichier qu'il a écrit.
3. Pour les livres déjà sur la liseuse : la réponse d'inventaire ajoute, pour les seuls livres du compte, la correspondance empreinte → identifiant.
4. Fichier retenu absent, déplacé ou devenu un autre livre : nom habituel. En cas de doute, ne rien écraser.

S'applique à « Synchroniser maintenant » et aux synchros automatiques, pour le catalogue Elzevir seulement. Le remplacement reste atomique. Un livre ouvert n'est pas remplacé.

## Hors périmètre

Les doublons déjà présents ne sont pas supprimés. Le nom du fichier sur la liseuse ne suit pas la correction.

## Compatibilité

Ancien serveur : seuls les livres téléchargés par ce module sont reconnus. Ancien module : comportement actuel.

## Critères

- Titre, auteur, série ou tome corrigé puis livre recoché : un seul fichier, même chemin, progression conservée.
- Deux livres différents de même titre ne s'écrasent jamais.
- Serveur réinstallé ou autre compte (identifiants réutilisés) : aucun fichier d'un autre livre écrasé.
