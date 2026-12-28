# Évolutions 1.6.0, second lot

Statut : validé pour développement. S'ajoute à SPEC-METADONNEES (développée, non publiée).

## Serveur et site
1. **Doublons** : page regroupant les livres visibles du compte au même identifiant Elzevir, ISBN, ou titre et
   auteur normalisés. L'utilisateur choisit la fiche à garder ; progression, surlignages, temps de lecture,
   état, étagères, envois et note y sont reportés (le plus avancé ou le plus récent gagne, rien n'est perdu) ;
   l'autre va à la corbeille. Les copies sur les liseuses restent reconnues. « Pas des doublons » mémorisé.
   Jamais automatique. Droits actuels respectés (livres partagés ou bibliothèque commune).
2. **Tomes manquants** : par série, numéros entiers absents entre 1 et le plus grand ; affiché sur la série,
   avec « ignorer ».
3. **Bilan et objectif** : objectif annuel en livres par compte, avancement, bilan d'une année (livres, temps,
   pages, auteurs, mois), à partir des données existantes. Privé.
4. **Liseuses** : renommer sur le site (le nom choisi l'emporte sur celui envoyé par la liseuse) ; oublier
   (confirmation : accès révoqué, envois en attente et inventaire retirés ; sauvegardes et statistiques gardées).
5. **Notes et avis** : note de 1 à 5 et avis libre, **privés** par compte ; tri et filtre par note.
   Liseuse : `PUT /device/reviews` `{books:[{partial_md5, rating: 1..5|null, review: texte|null}]}` ; une
   valeur saisie sur le site n'est pas écrasée par une valeur vide, la plus récente gagne sinon.

## Module
5 bis. Envoi des notes et avis de KOReader (statut du livre) à la synchro, via la route ci-dessus.
6. **Geste des barres** : dans la fenêtre Elzevir, choisir le coin ou le geste qui masque les barres ; ne
   remplace un geste existant qu'après confirmation ; « Aucun » le retire.
7. **Éléments des barres** : la page ne montre que les éléments affichés, avec « Ajouter un élément ».
8. **Envoi des livres** : titre et auteur lus dans les informations du livre (nom de fichier à défaut), et
   « Tout cocher ».
