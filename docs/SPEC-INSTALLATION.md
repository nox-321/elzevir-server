# Installation sur mobile (serveur seul, sans montée de version)

Statut : validé pour développement. Maquettes Android, iPhone, réglages.

- Bandeau dans la bibliothèque après connexion, « × » le masque 30 jours ; jamais dans l'application installée ;
  seulement sur téléphone et tablette, en HTTPS.
- Android : bouton « Installer » (`beforeinstallprompt`), sinon mode d'emploi du menu du navigateur.
- iPhone et iPad : mode d'emploi en trois gestes ; au premier lancement installé, explication de la reconnexion
  et de « Garder hors ligne ». Navigateur intégré d'une messagerie : « Ouvrez dans Safari », seulement si la
  détection est sûre.
- Réglages → Application : installer (ou « installé »), nombre et taille des livres hors ligne.
- « Partager » vers Elzevir (Android, application installée) : EPUB et CBZ, limites et droits actuels, écran de
  confirmation avant tout envoi ; résiste à une session expirée ; une page tierce ne doit pas pouvoir déclencher
  un ajout.
- Barre de navigation d'Android : Chrome (153 et suivants) la peint avec le `theme_color` du manifeste, et ignore la balise meta
  et `color-scheme`. D'où trois manifestes, qui ne diffèrent que par leurs couleurs : clair, sombre, et « Système » sans
  `theme_color`, où la barre suit le téléphone. Même `id` : une application installée est mise à jour par Chrome, qui relit le
  manifeste au lancement, une fois par jour au plus. iPhone et ordinateurs gardent le manifeste clair.
- Français et anglais. CSP inchangée pour le lecteur. Version affichée inchangée.
