# Spec — Identifier et nommer les liseuses

## 1. Problème

Le serveur ne distingue les liseuses que par leur modèle. Deux appareils identiques mélangent leurs sauvegardes et écrasent mutuellement leur inventaire, et rien n'avertit qu'on restaure les réglages d'un autre appareil.

## 2. Identité

| Champ | Origine | Règle |
|---|---|---|
| `device_id` | tiré au hasard par le module à la première utilisation | 32 hexadécimaux ; jamais sauvegardé ni restauré |
| `name` | saisi par l'utilisateur | 1 à 40 caractères ; par défaut le modèle |
| `model` | `Device.model` | informatif |

- **Module** : champ « Nom de la liseuse » dans « Configurer Elzevir » (écran de connexion), prérempli avec le modèle, puis modifiable depuis le menu sans ressaisir le mot de passe. Menus complet et simple, français et anglais.
- Le nom se change **sur la liseuse seulement**. Le serveur l'applique à toutes les données de cet identifiant au prochain envoi.
- Deux liseuses peuvent porter le même nom : l'identifiant fait foi, et le web ajoute le modèle pour les distinguer.

## 3. Contrat

`POST /device/backups` et `PUT /device/inventory` acceptent `device_id`, `name` et `model` en plus de `device`.

- Un ancien module (sans `device_id`) fonctionne comme aujourd'hui, par nom.
- Le module envoie toujours `device`. Si un serveur plus ancien refuse les nouveaux champs (400), il renvoie la requête sans eux.
- Les listes (`GET /device/backups`, `GET /api/…`) renvoient `device_id`, `name` et `model` ; `null` pour les données anciennes.
- La limite de 10 sauvegardes, le remplacement de l'inventaire et la limite de 20 liseuses se comptent par `device_id`.

**Reprise de l'existant** : au premier envoi avec identifiant, les données anciennes dont le nom est ce modèle sont rattachées à cette liseuse, seulement si aucune autre liseuse identifiée de ce modèle n'existe sur le compte. Sinon elles restent « liseuse non identifiée ».

## 4. Restauration

- Liste : « Cette liseuse » d'abord, puis « Autres liseuses », chacune avec nom, date et version de KOReader.
- Sauvegarde d'une autre liseuse (ou non identifiée) : confirmation qui la **nomme**.
- **Modèle différent ou inconnu** : les réglages d'écran et d'éclairage (`screen_dpi`, `custom_screen_dpi`, `frontlight_*`, `is_frontlight_on`) ne sont pas appliqués, et le message le dit.
- Même modèle (remplacement d'un appareil) : tout est appliqué.
- Une restauration ne change ni `device_id` ni le nom.

## 5. Web

Réglages : sauvegardes et inventaire regroupés par liseuse, avec nom, modèle et dernière activité. « Oublier cette liseuse » efface son inventaire ; les sauvegardes sont conservées.

## 6. Critères

- Deux liseuses du même modèle gardent chacune 10 sauvegardes et leur propre inventaire.
- Renommer une liseuse ne crée pas de doublon.
- Restaurer depuis un modèle différent laisse le DPI et l'éclairage en place.
- Un ancien module continue de fonctionner avec le nouveau serveur, et inversement.

## 7. Lots

A : serveur et web (`elzevir-server`). B : module (`elzevir-companion`). Le serveur se déploie en premier.
