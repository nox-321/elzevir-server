# foliate-js — copie partielle

- Source : https://github.com/johnfactotum/foliate-js
- Commit : `78914aef4466eb960965702401634c2cb348e9b1`
- Licence : MIT (`LICENSE`)

Le paquet npm `foliate-js` est publié par un tiers : il n'est pas utilisé.

| Fichier | Rôle |
|---|---|
| `epub.js` | lecture de l'EPUB |
| `epubcfi.js` | positions CFI |
| `paginator.js` | affichage paginé ou en défilement |
| `fixed-layout.js` | EPUB à mise en page fixe |
| `progress.js` | avancement dans le livre et la table des matières |
| `vendor/zip.js` | [zip.js](https://github.com/gildas-lormeau/zip.js) 2.8.22 (version du `package-lock.json` de foliate-js), assemblé par son auteur ; licence BSD-3-Clause (`vendor/zip.js.LICENSE`, tirée du paquet npm `@zip.js/zip.js` 2.8.22) |

Les fichiers `.js` sont **identiques** à ceux du dépôt d'origine : ne pas les modifier. Ce qu'Elzevir y ajoute
(nettoyage des contenus, bac à sable, commandes) est dans `web/src/reader/`.

`view.js` n'est pas repris : il charge aussi les formats MOBI, FB2, CBZ et PDF.

Mise à jour : recopier ces fichiers depuis un commit relu, changer le commit ci-dessus, puis rejouer l'essai de
sécurité avec un EPUB piégé. Le bac à sable et la politique de sécurité dépendent du comportement de `paginator.js`
et de `fixed-layout.js`.
