# Spec — Modules du serveur, premier type : fournisseur de livres

**Statut : proposition. Rien n'est développé.** La partie 1 (route) est précise et peut être développée seule. Partie 2 : les modules s'exécutent **dans le serveur** et les fournisseurs déposent **d'eux-mêmes**.

---

## 1. Route d'envoi d'un livre

### 1.1 Résumé

```
POST /provider/v1/books
Authorization: Bearer <jeton>
Content-Type: multipart/form-data; boundary=…
```

Ajoute **un** EPUB ou CBZ à la bibliothèque du compte auquel appartient le jeton. Même import que l'envoi par le site : métadonnées lues et normalisées, couverture extraite, doublons reconnus à l'empreinte.

### 1.2 Jeton

- Créé et révoqué par chaque compte dans Réglages. Affiché **une seule fois** ; seule son empreinte (SHA-256) est conservée.
- Forme : `elz_` suivi de 43 caractères (32 octets aléatoires en base64url).
- Droit unique : cette route. Il ne permet ni de lire, ni de modifier, ni de supprimer.
- Un nom par jeton, la date de création et de dernière utilisation sont affichés. 10 jetons au plus par compte.
- Supprimé avec le compte. Refusé tant que le compte a un mot de passe temporaire.

Le mot de passe du compte n'est jamais utilisé par un fournisseur.

### 1.3 Conditions

- **HTTPS obligatoire** (ou `X-Forwarded-Proto: https` derrière un mandataire de confiance), sauf `OPDS_ALLOW_HTTP=true`.
- **Pas d'appel depuis un navigateur** : une requête portant un en-tête `Origin` est refusée. Aucun en-tête CORS.
- L'authentification est vérifiée **avant** la lecture du corps.

### 1.4 Corps

`multipart/form-data` avec **une seule** partie fichier.

| Champ | Obligatoire | Contenu |
|---|---|---|
| `file` | oui | le livre. Son nom (UTF-8) se termine par `.epub` ou `.cbz` et sert de titre si le livre n'en contient pas. |

Les autres champs texte sont ignorés. Le type est vérifié sur le **contenu** ; le `Content-Type` de la partie est ignoré.

### 1.5 Limites

| Limite | Valeur |
|---|---|
| Taille EPUB | 100 Mo |
| Taille CBZ | 300 Mo |
| Durée d'un envoi | 1 heure ; abandonné après 1 à 2 minutes de silence |
| Envois par compte | 300 par 15 minutes, refus compris |
| Échecs d'authentification | 10 par adresse et par 15 minutes |

Derrière Traefik, `respondingTimeouts.readTimeout` doit être relevé (`docs/DEPLOY.md` §4).

### 1.6 Réponses

Toutes en JSON, avec `Cache-Control: no-store`. **Un client se fie au code HTTP et au champ `status`**, jamais au texte de `error`, qui est traduit dans la langue du compte.

| Code | Corps | Sens | Réessayer ? |
|---|---|---|---|
| 201 | `{"status":"added","id":42}` | ajouté à la bibliothèque | — |
| 200 | `{"status":"present","id":42}` | le compte l'a déjà, corbeille comprise ; rien n'a changé | non |
| 409 | `{"status":"removed","error":"…"}` | le compte l'a supprimé définitivement ; il n'est pas remis | non |
| 400 | `{"error":"…"}` | pas de fichier, plusieurs fichiers, formulaire tronqué ou illisible | après correction |
| 401 | `{"error":"…"}` avec `WWW-Authenticate: Bearer` | jeton absent, inconnu ou révoqué | non |
| 403 | `{"error":"…"}` | HTTP non chiffré, en-tête `Origin`, ou mot de passe temporaire | non |
| 408 | corps vide | envoi trop lent ou interrompu | oui |
| 413 | `{"error":"…"}` | fichier trop gros | non |
| 415 | `{"error":"…"}` | extension autre que `.epub` ou `.cbz` | non |
| 422 | `{"error":"…"}` | contenu invalide (EPUB ou CBZ illisible) | non |
| 429 | `{"error":"…"}` avec `Retry-After` (secondes) | trop d'envois ou d'échecs | après le délai |
| 500 | `{"error":"…"}` | erreur du serveur | oui, plus tard |

Renvoyer le même fichier est **sans danger** : la seconde fois répond `present`. Un client peut donc réessayer après une coupure sans rien vérifier. Il n'y a pas de reprise partielle : un envoi interrompu recommence au début.

Si le fichier existe déjà chez un autre compte, la réponse est `added`, sans rien révéler de ce compte.

### 1.7 Exemple

```bash
curl --fail-with-body -X POST https://elzevir.example.com/provider/v1/books \
  -H "Authorization: Bearer $ELZEVIR_TOKEN" \
  -F "file=@Le Phare éteint.epub"
```

### 1.8 Stabilité

`/v1` : des champs peuvent être ajoutés aux réponses et des champs facultatifs à la requête. Tout changement incompatible passe par `/v2`.

### 1.9 Critères

- Chaque ligne du tableau des réponses a un test.
- Un jeton ne donne accès à aucune autre route ; un jeton révoqué est refusé immédiatement.
- Le jeton n'apparaît dans aucun journal.

---

## 2. Modules installés par zip

### 2.1 Principe et risque

Un module est chargé **dans le processus du serveur**. Il peut tout lire et tout modifier (base, livres, mots de passe hachés), et un défaut grave (boucle sans fin, mémoire) peut arrêter le serveur. **N'installer que des modules dont on connaît le code.**

Garde-fous :
- désactivé par défaut : `MODULES_ENABLED=true` à poser sur le serveur. Une session administrateur volée ne suffit donc pas à exécuter du code ;
- réservé à l'administrateur, mot de passe redemandé à l'installation ;
- un module qui a empêché le démarrage est désactivé au démarrage suivant.

### 2.2 Le zip

```
elzevir-module.json
index.js          (ESM ; dépendances incluses, rien n'est téléchargé à l'installation)
…
```

```json
{
  "id": "exemple-dossier",
  "name": "Import depuis un dossier",
  "version": "1.0.0",
  "api": 1,
  "type": "book-provider",
  "settings": [
    { "key": "path", "label": "Dossier", "type": "text", "required": true },
    { "key": "token", "label": "Jeton", "type": "secret" }
  ]
}
```

`id` : minuscules, chiffres et tirets, 40 au plus. Zip de 20 Mo et 100 Mo décompressés au plus ; chemins sortant du dossier et liens refusés. Installé dans `/data/modules/<id>/`.

### 2.3 Interface du module

```js
export default {
  async start(ctx) {
    ctx.every(60, async () => {
      // le module trouve un fichier, l'écrit dans ctx.tmpDir, puis :
      const result = await ctx.addBook({ path, name: 'Titre.epub' });
      // { status: 'added' | 'present' | 'removed', id? }
    });
  },
  async stop() {},
};
```

| `ctx` | Rôle |
|---|---|
| `addBook({ path, name })` | même import et mêmes réponses que la route (partie 1), sans jeton ; un contenu invalide lève une erreur. Le fichier source est supprimé. |
| `every(minutes, fn)` | tâche périodique, 5 minutes au minimum, jamais deux exécutions à la fois |
| `settings` | valeurs saisies par l'administrateur |
| `tmpDir`, `dataDir` | dossiers propres au module |
| `log(message)` | journal du module, visible dans Réglages |

Une erreur levée par une tâche est journalisée et n'arrête rien.

### 2.4 Écran Réglages → Modules (administrateur)

Installer un zip, mettre à jour (même `id`), activer, désactiver, désinstaller, saisir les réglages, choisir le **compte destinataire**, voir la dernière exécution et le journal. Un secret saisi n'est jamais renvoyé au navigateur.

### 2.5 Livraison proposée

1. Modules : installation, chargement, `addBook`, écran d'administration, un module d'exemple (import depuis un dossier).
2. La route avec jeton (partie 1), pour les programmes externes. Les modules n'en ont pas besoin.

### 2.6 Critères

- Sans `MODULES_ENABLED`, aucun module n'est installé ni chargé.
- Zip hostile refusé sans rien écrire hors du dossier du module.
- Un module qui échoue n'empêche ni le démarrage suivant ni l'usage de la bibliothèque.
- Désinstaller ne supprime pas les livres déjà déposés.
