# Spec — Inventaire de la liseuse

## 1. But

Savoir quels livres sont **réellement** sur la liseuse, et non seulement « envoyés un jour ». Lecture seule : le serveur ne supprime ni ne renvoie rien de lui-même, et l'envoi à la liseuse (`sync_enabled`, `sent_at`) ne change pas.

## 2. Contrat

`PUT /device/inventory` — même authentification, mêmes contrôles (HTTPS, anti-bruteforce, mot de passe temporaire refusé) que `/device/backups`.

```json
{ "format": 1, "device": "Vivlio InkPad 4", "books": ["<md5 partiel KOReader, 32 hexadécimaux>"] }
```

- Empreinte : celle de la synchronisation de progression (`util.partialMD5`).
- `device` : même nom que pour les sauvegardes (1 à 80 caractères).
- 5 000 empreintes et 1 Mo au plus. Liste vide admise (liseuse vidée). Doublons ignorés.
- Chaque envoi **remplace** l'inventaire précédent de cette liseuse, pour ce compte. 20 liseuses au plus par compte.
- Réponse `200` : `{ "received": 12, "matched": 10, "unknown": 2 }`.

Aucun nom de fichier ni titre n'est envoyé.

## 3. Serveur et web (`elzevir-server`)

- Les empreintes sont conservées ; la correspondance est faite à la lecture, sur toutes les versions connues d'un livre, parmi les seuls livres **visibles** du compte. Un livre ajouté après l'envoi est donc reconnu.
- Fiche : « Sur Vivlio InkPad 4 · vu le 23/12/2026 » (une ligne par liseuse).
- Bibliothèque : repère sur la couverture et dans la liste, filtre « Sur la liseuse / Pas sur la liseuse ». Ni repère ni filtre tant qu'aucun inventaire n'a été reçu.
- Réglages : liseuses connues, date du dernier inventaire, nombres de livres reconnus et inconnus, « Oublier cette liseuse ».
- Textes en français et anglais ; dates au format du compte.

## 4. Module (`elzevir-companion`)

- Contenu : les EPUB du dossier de téléchargement OPDS, sous-dossiers compris (dossiers cachés et `.sdr` ignorés).
- Envoi automatique à la fin de « Synchroniser », une fois les téléchargements terminés, et entrée de menu « Envoyer l'inventaire ».
- Silencieux après « Synchroniser » : un échec ou un serveur sans cette route (404) ne gêne pas la synchronisation. Depuis le menu, le résultat est affiché.
- Dossier absent ou illisible : **rien n'est envoyé** (ne pas déclarer la liseuse vide par erreur).
- Le calcul des empreintes ne doit pas figer l'écran sur une grande bibliothèque ; il est mis en cache par chemin, taille et date.

## 5. Limites

- Photo à la date du dernier envoi.
- Un fichier copié autrement, ou modifié sur la liseuse, n'est pas reconnu.
- La synchronisation OPDS native de KOReader (hors « Synchroniser ») n'envoie pas d'inventaire.
