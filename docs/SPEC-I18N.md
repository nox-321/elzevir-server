# SPEC — Multilangue (web, serveur, module)

Le module (lot C) vit désormais dans [elzevir-companion](https://github.com/nox-321/elzevir-companion), avec ses traductions et son propre guide ; ce qui le
concerne ci-dessous est conservé pour mémoire.

Livré en **français et anglais**, conçu pour **ajouter d'autres langues sans toucher au code**.

À développer après le lot B de `SPEC-KO-SIMPLE.md` (mêmes fichiers).

## 1. Choix de la langue

| Où | Règle |
|---|---|
| Web, avant connexion | langue du navigateur |
| Web, connecté | réglage « Langue » du compte : Automatique, puis les langues disponibles, chacune sous son propre nom |
| Catalogue OPDS | réglage du compte ; en « Automatique », `DEFAULT_LANGUAGE` (défaut `fr`) |
| Module et patchs | langue de KOReader |

La langue retenue est la première disponible qui correspond (`pt-BR`, puis `pt`), **anglais sinon**.

## 2. Périmètre

Traduit : écrans web et lecteur, messages d'erreur du serveur, titres du catalogue OPDS, dates, nombres et pluriels, module `elzevir.koplugin`, patchs (dont l'onglet Synchroniser), libellés d'installation écrits par le module dans la liseuse.

Non traduit : les données des livres (titres, descriptions), les étagères nommées par l'utilisateur, les journaux, les scripts d'installation, la documentation du dépôt.

## 3. Technique

- **Aucune dépendance.** Un fichier de traductions par langue et par partie (serveur, web, module) ; le français est la référence.
- **Ajouter une langue = ajouter ces fichiers** et une ligne au registre des langues. Aucune liste `fr`/`en` écrite en dur ailleurs : sélecteur, détection et validation lisent le registre.
- Une clé manquante, en trop, ou aux paramètres différents fait échouer les tests. À l'écran, une clé manquante retombe sur l'anglais.
- Phrases entières avec paramètres nommés, jamais de morceaux concaténés ; pluriels selon les catégories d'`Intl.PluralRules` (certaines langues en ont plus de deux).
- Langues de droite à gauche (arabe, hébreu) : **hors périmètre**, elles demanderaient une reprise de la mise en page.
- Web : dates et pluriels par `Intl` ; `<html lang>` suit la langue.
- Serveur : les erreurs sont traduites à la sortie selon le compte, sinon `Accept-Language`. Le front envoie la langue choisie.
- Compte : migration ajoutant `users.language` (`auto` ou un code du registre, validé par le serveur et non par la base), `PATCH` par son propriétaire seulement.
- Lua : table de traduction propre au module, partagée avec les patchs. Les entrées de KOReader sont déjà traduites par lui.

## 4. Découpage

| Lot | Contenu |
|---|---|
| A | serveur : réglage de langue, erreurs, OPDS |
| B | web |
| C | module et patchs |

## 5. Critères d'acceptation

- Aucun texte français visible en anglais sur tous les écrans web et menus du module (captures).
- Mêmes clés et mêmes paramètres dans toutes les langues (test).
- Ajouter une langue d'essai ne demande que ses fichiers et la ligne du registre.
- `docs/TRANSLATING.md`, **rédigé en anglais**, explique comment ajouter une langue. Le `README.md` est aussi en anglais (dépôt destiné à être ouvert).
- Le français actuel est inchangé mot pour mot.
- 320 px sans débordement dans les deux langues, et avec des textes 30 % plus longs.

## 6. Formats de date et d'heure (Réglages)

| Réglage du compte | Choix |
|---|---|
| Format de date | Automatique (selon la langue) · 23/12/2026 · 12/23/2026 · 2026-12-23 |
| Format d'heure | Automatique (selon la langue) · 24 h · 12 h |

- Indépendant de la langue ; chaque choix est présenté avec la date ou l'heure du jour en exemple.
- Suit le compte, comme la langue (migration, `PATCH /api/auth/me`).
- S'applique à toutes les heures et aux dates en chiffres du web. Les dates écrites en toutes lettres suivent toujours la langue. Le fuseau reste celui de l'appareil. Les textes relatifs (« hier », « il y a 2 jours ») ne changent pas.
- Liseuse : hors périmètre, KOReader a son propre réglage d'heure.

Critères : en « Automatique », affichage identique à aujourd'hui ; tests des formats dans les deux langues.
