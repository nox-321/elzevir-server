# SPEC — KOReader simplifié et sauvegarde des réglages

Trois lots : **A. serveur**, **B. module `elzevir.koplugin`**, **C. visualisation web**. Seuls A et C sont développés dans ce
dépôt ; B l'est dans [elzevir-companion](https://github.com/nox-321/elzevir-companion). Le § 2 est le contrat entre les deux.

## 1. Objectif

- Des menus courts, **identiques** dans la bibliothèque et en lecture.
- Sauvegarder les réglages de KOReader sur Elzevir et les restaurer (liseuse réinitialisée ou remplacée).

Hors périmètre : le menu du bas en lecture, la barre et l'accueil de SimpleUI, la suppression ou la restauration depuis le web.

## 2. Lot A — serveur

### 2.1 Authentification

Routes sous `/device/backups`, hors `/api` (pas de session). Mêmes règles qu'OPDS : Basic (identifiants du compte),
HTTPS exigé sauf `OPDS_ALLOW_HTTP`, même anti-bruteforce. Cloisonnement strict par utilisateur (404 pour autrui).

### 2.2 Format

```json
{
  "format": 1,
  "device": "InkPad 4",
  "koreader_version": "v2026.07.1",
  "files": { "settings.reader": { }, "settings/gestures": { } }
}
```

**Le serveur n'envoie jamais de code.** Chaque fichier est une **table de données en JSON**, pas du Lua : la
liseuse lit ses réglages, les convertit, et les réécrit elle-même à la restauration. Les patchs et les modules ne
sont pas sauvegardés (ils viennent du projet).

- `files` : 1 à 40 entrées ; nom `^[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)*(/[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)*){0,2}$`,
  120 caractères au plus (donc ni `..`, ni chemin absolu) ; valeur : objet JSON, imbrication 32 au plus.
- `device` : 1 à 80 caractères ; `koreader_version` : 1 à 40. Aucun autre champ à la racine.
- Corps : **1 Mo** au plus (413 au-delà).

### 2.3 Routes

| Route | Effet |
|---|---|
| `POST /device/backups` | enregistre ; 201 `{id, created_at}` |
| `GET /device/backups` | liste, la plus récente d'abord : `{id, device, koreader_version, created_at, size}` |
| `GET /device/backups/:id` | le document complet |

On garde les **10 dernières** par (utilisateur, `device`) et 50 au plus par utilisateur ; les plus anciennes sont
supprimées dans la même transaction. Au plus 30 envois par quart d'heure et par utilisateur (429).

Stockage : migration `006_device_backups.sql`, table `device_backups` (suppression en cascade avec l'utilisateur),
contenu dans la base : il suit la sauvegarde de `/data`.

## 3. Lot B — module

Menus simplifiés, sauvegarde et restauration côté liseuse : voir la
[même spec dans elzevir-companion](https://github.com/nox-321/elzevir-companion/blob/main/docs/SPEC-KO-SIMPLE.md), § 3.

## 3 bis. Lot C — voir les sauvegardes sur le web

But : rassurer, on voit que la sauvegarde a bien eu lieu. **Lecture seule.**

- Écran Réglages, section « Sauvegardes de la liseuse » : pour chaque liseuse, la date de la dernière sauvegarde en
  évidence (« il y a 2 jours »), puis l'historique : date et heure, taille, version de KOReader.
- Détail d'une sauvegarde : les noms en clair des réglages qu'elle contient (« Réglages généraux », « Gestes »…),
  jamais leurs valeurs.
- Sans sauvegarde : une phrase qui dit comment en faire une depuis la liseuse.
- `GET /api/backups` (session, propriétaire seulement) : la liste, avec les noms des fichiers. Le contenu n'est pas
  renvoyé au navigateur.

## 4. Critères d'acceptation

**Lot A** : tests (authentification, cloisonnement, HTTPS, validation, taille, rotation, limite) ; migration sur base
existante.

**Lot C** : cloisonnement et absence du contenu testés ; captures en 320 et 1280 px, deux thèmes.

**Lot B** : dans elzevir-companion.

## 5. Risques

- KOReader **ne vérifie pas les certificats HTTPS** : sur un Wi-Fi hostile, les identifiants peuvent être
  interceptés et un document modifié. Il ne contient que des données, mais sauvegarder et restaurer de préférence sur
  un réseau de confiance.
