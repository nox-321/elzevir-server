# Spec — Envoyer des polices vers la liseuse (1.4.2, serveur et module)

**Statut : proposition. Rien n'est développé.**

## But

Déposer une police dans Elzevir et la retrouver dans KOReader, sans câble.

## Serveur et web

- Réglages → Liseuse → **Polices** : déposer un ou plusieurs fichiers, voir la liste (famille, style, taille), supprimer.
- Polices **par compte**, jamais visibles d'un autre compte.
- Formats : `.ttf` et `.otf`. Vérifiés sur le contenu (signature et table des noms), pas sur l'extension. Les collections (`.ttc`) et les polices web (`.woff`, `.woff2`) sont refusées.
- Limites : 10 Mo par fichier, 40 polices et 100 Mo par compte.
- Le nom de fichier est assaini ; deux fichiers identiques ne sont gardés qu'une fois.
- Une phrase rappelle de vérifier que la licence permet la copie sur la liseuse.

## Module

- À chaque synchronisation (manuelle ou automatique), après les livres : la liste des polices du compte est comparée à ce que le module a installé.
- Installation dans `<KOReader>/fonts/elzevir/`, écriture complète et vérifiée (empreinte) avant de ranger le fichier.
- Une police supprimée d'Elzevir est retirée de la liseuse **seulement si le module l'y a mise** et qu'elle n'a pas été remplacée à la main. Aucun autre dossier de polices n'est touché.
- Une police en cours d'utilisation peut être retirée : KOReader reprend alors sa police par défaut.
- Après un changement, la synchronisation **manuelle** propose de redémarrer KOReader. La synchronisation automatique ne redémarre rien et ne dit rien.
- Réglage du module « Synchroniser les polices », activé par défaut.
- Ancien serveur ou ancien module : aucune erreur, rien ne change.

## Hors périmètre

Polices dans le lecteur web, réglage à distance de la police d'un livre, polices partagées entre comptes, polices d'interface de KOReader ou du système.

## À prouver avant de livrer

- Sur l'émulateur : une police installée par le module apparaît dans le menu des polices après redémarrage, et s'applique à un EPUB.
- Est-il possible de l'ajouter **sans redémarrer** (`cre.registerFont`) ? Si oui et de façon sûre, ne pas proposer de redémarrage.
- Le dossier réel des polices sur PocketBook, puis l'essai sur la Vivlio.

## Critères

- Un fichier qui n'est pas une police, trop gros ou au-delà des limites est refusé sans rien garder.
- Un fichier de police abîmé n'empêche jamais KOReader de démarrer (vérifié sur l'émulateur).
- Aucun fichier n'est écrit hors de `fonts/elzevir/`.
- Version 1.4.2 pour le serveur et le module.
