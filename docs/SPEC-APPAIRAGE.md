# Association d'une liseuse par code (1.5.0, lot 3)

Statut : validé. Ordre : serveur d'abord, puis module (après la fenêtre).

## Parcours
1. La liseuse (adresse du serveur saisie) demande un code et l'affiche.
2. L'utilisateur, connecté au site, le saisit dans Réglages → Liseuse, voit nom et modèle, confirme.
3. La liseuse reçoit un accès qui lui est propre, utilisé à la place du mot de passe.

## API
- `POST /device/pair` sans authentification : `{device_id, name, model}` (device_id : 32 hex) →
  201 `{code, poll_token, expires_in: 600, interval: 5}`. Code de 6 caractères sans ambigus.
- `POST /device/pair/poll` `{poll_token}` → 202 en attente ; 200 `{username, token}` une seule fois ;
  410 expiré ou consommé.
- Côté web (session) : consulter un code, le confirmer, lister les accès, en révoquer un.
- `GET /device/info` (authentifié) → `{version}`.

## Sécurité
- Code et demande valables 10 min, à usage unique ; limites par adresse IP et par compte ; nombre de
  demandes en attente borné. Rien de secret en clair en base (empreintes), rien de secret dans les journaux.
- Le jeton (aléatoire, 32 octets) vaut mot de passe pour OPDS et `/device/`, et clé kosync (MD5 du jeton).
  Il n'ouvre ni le site, ni les confirmations sensibles, ni les routes d'administration.
- Changement ou réinitialisation du mot de passe : tous les accès du compte sont révoqués.
- La confirmation rappelle de ne saisir qu'un code lu sur sa propre liseuse.
