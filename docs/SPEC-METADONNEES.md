# Métadonnées : remontée depuis la liseuse et identifiant Elzevir (1.6.0)

Statut : validé pour développement.

## 1. Remontée des modifications faites sur la liseuse
- KOReader ne modifie pas le livre : il écrit `custom_metadata.lua` à côté. Le module le lit à la synchro.
- Champs : titre, auteurs, série, tome, langue, résumé. La couverture personnalisée est hors périmètre.
- Envoi seulement de ce qui a changé depuis le dernier envoi accepté par le serveur. Réglage « Remonter mes
  corrections » activé par défaut. Données traitées comme non fiables (types, longueurs).
- **Rien n'est écrasé.** Le serveur crée une proposition « modifié sur <liseuse> » : avant / après, Accepter ou
  Ignorer, champ par champ. Accepter suit le chemin d'une correction faite sur le site. Fiche commune à
  plusieurs comptes : le droit de modifier actuel s'applique.
- Une valeur ignorée n'est pas reproposée. Revenir à la valeur du serveur sur la liseuse retire la proposition.
- Seuls les livres reconnus du compte sont concernés.

## 2. Identifiant Elzevir
- Un UUID par livre, écrit comme `dc:identifier` supplémentaire `urn:elzevir:<uuid>`. Jamais à la place de
  l'ISBN ni de l'`unique-identifier` du paquet (la désobfuscation des polices en dépend).
- CBZ : seulement si `ComicInfo.xml` est modifiable sans toucher aux pages ; sinon rien.
- À l'import, un identifiant déjà connu d'un livre visible du compte signale un doublon probable. Jamais de
  fusion automatique (un fichier importé peut porter n'importe quel identifiant).

## 3. Migration de l'existant
1. **Base** : la migration attribue un UUID à chaque livre. Aucun fichier touché ; tout continue de marcher
   par les empreintes.
2. **Fichiers** : l'identifiant est écrit à la prochaine réécriture (correction, proposition acceptée).
   En option, l'administrateur lance « Marquer la bibliothèque » : sauvegarde proposée avant, par lots,
   reprenable, avec un bilan (marqués, non modifiables, en échec). L'ancienne empreinte reste un alias.
3. **Liseuses** : aucun fichier renvoyé ni remplacé. Les copies en place restent reconnues par leurs
   anciennes empreintes, progression et surlignages compris.
4. **Corrections déjà faites sur la liseuse** : à la première synchro après mise à jour, elles deviennent des
   propositions.

## À prouver avant livraison
Sur une copie d'une bibliothèque réaliste et de vrais KOReader : après marquage, aucun livre retéléchargé,
progression, surlignages, temps de lecture et « sur la liseuse » inchangés ; marquage interrompu puis repris ;
EPUB à polices obfusquées toujours lisible ; fichier abîmé laissé intact ; restauration de la sauvegarde.

## Hors périmètre
La page « Doublons » et la fusion (spec à part, qui s'appuiera sur cet identifiant).
