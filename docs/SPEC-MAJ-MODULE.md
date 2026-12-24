# Spec — Releases GitHub et mise à jour du module depuis la liseuse

Dépôt concerné : [`elzevir-companion`](https://github.com/nox-321/elzevir-companion).

## 1. Releases

- Version `X.Y.Z` dans `_meta.lua` ; première version `1.0.0`.
- Pousser un tag `vX.Y.Z` lance GitHub Actions : tests Lua, contrôle que le tag égale la version du module, construction de `elzevir-koplugin-X.Y.Z.zip` (le seul dossier `elzevir.koplugin`), publication de la release avec son empreinte SHA-256 et les notes.
- SimpleUI et KOReader ne sont pas concernés.

## 2. Sur la liseuse

Entrée « Mettre à jour Elzevir » (menus complet et simple), avec la version installée. **Jamais automatique.**

1. Lire la dernière release (API GitHub, sans jeton). « À jour », ou proposition avec version et notes.
2. Télécharger le zip et vérifier son SHA-256.
3. Décompresser à part ; refuser tout chemin hors du dossier, un module incomplet, un fichier Lua qui ne se charge pas, ou une version différente de celle annoncée.
4. Remplacer le module en gardant le précédent dans un dossier que KOReader ne charge pas.
5. Proposer le redémarrage.

« Revenir à la version précédente » est proposé tant qu'elle est conservée. Un échec à n'importe quelle étape laisse le module en place. Les réglages ne sont pas touchés.

## 3. Sécurité (bloquant)

Ce code télécharge du code qui sera exécuté et qui a accès aux mots de passe.

- Le certificat HTTPS **doit** être vérifié (chaîne et nom d'hôte), redirections comprises, avec un magasin d'autorités de la liseuse ou fourni par le module. KOReader ne le fait pas par défaut.
- Hôtes admis : `api.github.com`, `github.com`, `objects.githubusercontent.com`, `release-assets.githubusercontent.com`.
- Vérification impossible : **pas de mise à jour**, avec un message. Aucun repli sans vérification.
- L'empreinte SHA-256 détecte un fichier abîmé ; elle ne protège pas d'un compte GitHub compromis (à protéger par la double authentification).

**Premier travail du lot** : prouver qu'un faux certificat est refusé, sur l'émulateur puis sur une liseuse. Sans cette preuve, la fonction n'est pas livrée.

## 4. Critères

- Certificat invalide ou nom d'hôte différent : refus, module intact.
- Coupure, zip corrompu ou piégé : module intact.
- Mise à jour puis retour à la version précédente : les deux fonctionnent.
