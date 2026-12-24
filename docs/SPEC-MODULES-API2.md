# Spec — Modules, deuxième partie : interface et routes (`api: 2`)

Étend le contrat de `docs/MODULES.md` (`api: 1`) sans le casser : un module `api: 1` fonctionne à l'identique. Version visée : **1.4.0**.

**But** : permettre à un module d'exposer (a) des routes HTTP sous son propre préfixe et (b) un panneau HTML affiché dans Réglages → Modules. Cas d'usage : un fournisseur de livres (`book-provider`) où l'on cherche, voit les résultats et clique « Ajouter ».

## 1. Décisions

| # | Décision | Raison | Coût accepté |
|---|---|---|---|
| D1 | Panneau HTML/CSS/JS fourni par le module, dans un `<iframe>` de même origine | aucun rebuild du front, module autonome | un iframe, une CSP dédiée |
| D2 | Routes déclaratives (`routes(router, ctx)`) sous `/api/modules/<id>/runtime/` | préfixe unique, démontage trivial | — |
| D3 | Un gestionnaire reçoit `req` et retourne du JSON ; jamais `res` | surface minuscule | ni streaming, ni SSE, ni réponse binaire |
| D4 | Routes et panneau réservés à l'administrateur | elles agissent sur le compte destinataire | — |
| D5 | `api: 1` et `api: 2` acceptés | compatibilité | schéma versionné |

Hors périmètre : composants React injectés, échange entre modules, websocket, accès du panneau à autre chose que ses routes (voir §4.2 : ce n'est pas une barrière de sécurité).

## 2. Manifeste

```json
{
  "id": "book-provider",
  "name": "Fournisseur de livres",
  "version": "2.0.0",
  "api": 2,
  "type": "book-provider",
  "ui": { "title": "Chercher un livre", "panel": "ui/panel.html" },
  "settings": [ { "key": "source", "label": "Adresse de la source", "type": "text" } ]
}
```

| Champ | Contrainte |
|---|---|
| `api` | 1 ou 2 |
| `ui.title` | 1 à 40 caractères |
| `ui.panel` | chemin relatif terminé par `.html`, dans un **sous-dossier** du module (jamais à la racine, qui exposerait le code), présent dans le zip |

`ui` est facultatif. Avec `api: 1`, `ui` est ignoré et `routes` n'est jamais appelé.

## 3. Code du module

```js
export default {
  async start(ctx) {},
  // Facultatif, appelé une fois après un `start` réussi et avant la première tâche. Une erreur = module non démarré.
  routes(router, ctx) {
    router.get('/search', async (req) => ({ results: await search(req.query.q) }));
    router.post('/add', async (req) => download(ctx, req.body.id)); // termine par ctx.addBook
  },
  async stop() {},
};
```

### 3.1 `router`

`get(path, handler)`, `post(path, handler)`. `path` commence par `/` ; segments fixes ou `:nom`. Doublon ou chemin invalide : erreur au démarrage.

### 3.2 `req`

| Membre | Contenu |
|---|---|
| `method`, `path` | `'GET'` / `'POST'`, chemin relatif |
| `params` | paramètres `:nom` |
| `query` | première valeur de chaque paramètre ; un paramètre absent vaut `undefined` |
| `body` | POST : JSON analysé, 64 Ko au plus ; `null` si vide. GET : `null` |
| `user` | `{ id, username, role }` |

Un POST avec un corps doit être en `application/json` (415 sinon).

### 3.3 Réponses

| Le gestionnaire… | Réponse |
|---|---|
| retourne une valeur sérialisable | 200 + JSON |
| retourne `undefined` | 204 |
| lève une erreur avec `status` 400–599 | ce code + `{ "error": message }` |
| lève autre chose | 500 + message générique, pile au journal du module |
| dépasse le délai | 504 |

Délais : **30 s pour un GET, 5 minutes pour un POST** (télécharger puis importer un gros livre dépasse 30 s). Le traitement n'est pas annulé au 504. Toute réponse porte `Cache-Control: no-store`.

### 3.4 Concurrence

Un seul POST à la fois par module ; le suivant reçoit 429 + `Retry-After: 5`. **Le verrou est tenu jusqu'à la fin réelle du traitement**, même après un 504 : deux ajouts ne se chevauchent jamais. Un traitement qui ne finit pas bloque les POST jusqu'à la désactivation du module, qui libère le verrou. Les GET ne sont pas limités.

## 4. Routes du serveur

Préfixe `/api/modules/:id`, session valide puis rôle admin.

| Méthode | Chemin | Rôle |
|---|---|---|
| GET | `/panel` | **redirige (308) vers `/panel/`**, paramètres conservés |
| GET | `/panel/` | le fichier `ui.panel` |
| GET | `/panel/<chemin>` | un fichier du dossier du panneau |
| GET, POST | `/runtime/<chemin>` | routeur du module |

La barre finale est nécessaire : sans elle, `panel.js` et `../runtime/search` se résolvent au mauvais endroit.

### 4.1 Disponibilité

| Situation | Réponse |
|---|---|
| modules désactivés sur le serveur | 403 |
| module inconnu | 404 |
| module non démarré | 409 |
| `api: 1`, ou pas de panneau pour `/panel` | 404 |
| chemin hors du dossier du panneau, lien symbolique | 404 |
| chemin non déclaré / mauvaise méthode | 404 / 405 + `Allow` |

### 4.2 Fichiers et en-têtes du panneau

Extensions servies : `.html .js .css .svg .png .jpg .webp .woff2 .json`. Résolution par `realpath` et confinement. Pas de listage. `Cache-Control: no-store`.

Les réponses `/panel*` remplacent `X-Frame-Options: DENY` par `SAMEORIGIN`, et la CSP globale par :

```
default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline';
img-src 'self' data:; connect-src 'self'; font-src 'self'; form-action 'none';
base-uri 'none'; frame-ancestors 'self'
```

Ni script en ligne ni image distante. **Une couverture distante est relayée en URL `data:` dans le JSON** d'une route du module (taille à borner par le module).

Ces en-têtes et le `sandbox` de l'iframe ne protègent pas contre le module : de même origine, et déjà exécuté dans le serveur, il a tous les droits.

L'application web ajoute `frame-src 'self'` à sa CSP.

## 5. Front

- `ServerModule.ui: { title } | null` (le serveur ne renvoie jamais le chemin) ; `modulePanelUrl(id, lang, theme)` → `/api/modules/<id>/panel/?lang=…&theme=light|dark`, pour que le panneau suive la langue et le thème.
- `ModulePanelFrame` : iframe `sandbox="allow-scripts allow-same-origin allow-forms"`, `referrerPolicy="no-referrer"`, `loading="lazy"`, largeur 100 %, hauteur minimale 480 px.
- Le panneau peut envoyer `window.parent.postMessage({ type: 'elzevir:reload' }, location.origin)`. Le parent n'accepte que son origine **et la fenêtre de son iframe**, puis recharge la bibliothèque.
- Réglages → Modules : bouton « Ouvrir » si `ui` non nul et module démarré ; panneau dans un bloc dépliable sous la ligne. Module en échec ou désactivé : pas de bouton, renvoi au journal.
- Textes fr/en : Ouvrir / Fermer, module non démarré, pas de réponse à temps, action déjà en cours.

## 6. Exemple `examples/book-provider/`

`api: 2`, **sans réseau** : trois faux résultats, et `/add` dépose un EPUB minimal généré en mémoire.

```
elzevir-module.json   index.js   ui/panel.html   ui/panel.js   ui/panel.css
```

```bash
cd examples/book-provider && zip -r ../book-provider.zip elzevir-module.json index.js ui
```

`examples/import-dossier/` reste inchangé (`api: 1`, preuve de compatibilité).

## 7. Tests exigés (`server/test/module-runtime.test.ts`)

- GET 200 ; POST : corps reçu, vide → `null`, > 64 Ko → 413, non JSON → 415.
- Erreur avec `status` 418 → 418 ; erreur simple → 500 et ligne au journal ; délai dépassé → 504 (délais réduits en test).
- Deux POST → 429 ; après un 504 et tant que le traitement court → 429 ; désactivation → verrou libéré.
- 404 / 405 ; module désactivé 409 ; modules coupés 403 ; `api: 1` 404 ; compte non admin 403 sur `runtime` et `panel`.
- `/panel` → redirection ; `/panel/` : en-têtes et CSP ; `..`, `%2e%2e`, lien symbolique, extension interdite → 404.
- `import-dossier` s'installe, démarre et dépose toujours.
- Désactiver puis réactiver : `routes` rappelé, ancien routeur injoignable.
- Web : `modulePanelUrl` encode l'identifiant ; bouton présent seulement si `ui` et démarré.

Manuel : installer `book-provider.zip`, ouvrir le panneau (téléphone et bureau, clair et sombre), chercher, ajouter, voir le livre dans la bibliothèque du compte destinataire.

## 8. Critères

- Un module `api: 1` déjà installé continue sans réinstallation.
- Aucune route de module sans session admin ; aucun fichier hors du dossier du panneau.
- La CSP de l'application ne change que par `frame-src 'self'`.
- Une erreur d'un module pendant une requête ne fait pas tomber le serveur (hors boucle sans fin ou `process.exit`, voir `docs/MODULES.md`).
- `typecheck`, tests et build au vert ; `docs/MODULES.md` décrit `api: 2`.
