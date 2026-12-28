# Sauvegarde du serveur entier (1.5.0)

Statut : validé pour développement.

## Contenu
Tout ce que porte `/data` : base (comptes, réglages des utilisateurs, progression, sauvegardes de liseuse),
livres, couvertures, polices, **modules (code et données)**, secret de session. Sont exclus : `tmp`, les copies
`elzevir.avant-*.db`, les sauvegardes elles-mêmes. Les variables d'environnement ne sont pas dans `/data`.

## Sur le site (administrateur seulement)
- « Télécharger une sauvegarde », serveur en marche, avec confirmation du mot de passe ; envoi en flux.
- Au choix : complète, ou sans les fichiers des livres (indiqué clairement à la restauration).
- Copie automatique : désactivée par défaut, quotidienne ou hebdomadaire, nombre conservé (3 par défaut),
  liste avec taille et date, téléchargement et suppression. Dossier `BACKUP_DIR` (défaut `/data/backups`) ;
  le site prévient qu'une copie sur le même volume ne protège pas de sa perte.
- Espace disque vérifié avant ; un échec ne laisse pas de fichier partiel et est signalé.

## Cohérence
Base copiée par l'API de sauvegarde de SQLite. Les données des modules sont copiées au mieux ; les bases
SQLite qu'elles contiennent par la même API.

## Restauration
En ligne de commande, serveur arrêté, jamais depuis le site. L'archive est vérifiée avant de toucher à quoi
que ce soit (chemins, intégrité, version de schéma plus récente refusée) ; les données actuelles sont
conservées de côté jusqu'à la réussite. Documentée dans INSTALL.md, Dokploy compris.

## Sécurité
L'archive contient les empreintes de mots de passe et les secrets des modules : le dire à l'écran. Aucun accès
pour un compte non administrateur, ni par les routes de liseuse ou de module.
