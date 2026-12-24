# SPEC — Décocher « Synchroniser » après envoi à la liseuse

> Depuis le module 1.1.1, le livre n'est décoché qu'une fois reçu : [`SPEC-ACCUSE-RECEPTION.md`](SPEC-ACCUSE-RECEPTION.md).
> Ce qui suit reste vrai pour un téléchargement sans l'en-tête `X-Elzevir-Ack`.

## Pourquoi (lu dans `opds.koplugin` de KOReader `v2026.07.1`)

- La synchro normale parcourt `/opds/recent` (tri par date d'**ajout**) et s'arrête au dernier livre connu
  (`last_download`). Un livre ancien coché après coup est situé **après** ce repère : il n'est jamais pris.
- « Force sync » ignore le repère et **retélécharge et écrase** tous les livres du flux.

Retirer du flux les livres déjà envoyés règle les deux cas : « Force sync » ne reprend que les livres en
attente, et le repère, sorti du flux, ne masque plus les livres cochés après coup. Les fichiers déjà
présents restent ignorés par la synchro normale.

## Comportement

- Déclencheur : `GET /opds/download/:id.epub` dont la réponse est **entièrement écrite** (`200`, évènement
  `finish`), avec un `User-Agent` commençant par `KOReader/`. Ni `HEAD`, ni `404`, ni transfert interrompu,
  ni navigateur.
- Effet : `sync_enabled = 0`, `sent_at = datetime('now')`. **`updated_at` n'est pas modifié.**
- Recocher « Synchroniser » remet le livre dans le flux ; `sent_at` est conservé jusqu'au prochain envoi.
- kosync n'est pas concerné.

## Changements

- Migration `004_sent_at.sql` : `ALTER TABLE books ADD COLUMN sent_at TEXT;`
- `BooksRepo.markSent(ownerId, bookId)` : filtrage par propriétaire.
- `routes/opds.ts` : appel sur `finish` ; un échec d'écriture est journalisé, sans effet sur le téléchargement.
- API : `sent_at` dans la représentation publique du livre.
- Front : « Envoyé à la liseuse le … » sur la carte et la fiche ; la case se met à jour au rechargement.

## Tests

Téléchargement complet KOReader ; `HEAD`, autre `User-Agent`, `404` et transfert interrompu sans effet ;
`updated_at` inchangé ; cloisonnement ; recochage.

## Limites assumées

- « Envoyé » ne prouve pas que la liseuse a enregistré le fichier. Remède : recocher.
- Plusieurs appareils sur un même compte : le premier servi retire le livre aux autres.
- Un livre envoyé disparaît de **tous** les flux OPDS, navigation par série et auteur comprise.
- **Interruption non détectée pour les petits fichiers** (mesuré en local : jusqu'à environ 3 Mo, détectée à
  partir de 5 Mo ; non mesuré derrière Traefik) : `finish` signifie « réponse remise au système », pas
  « reçue par la liseuse ». Remède : recocher.

## Critères d'acceptation

`tsc` et `vitest` verts des deux côtés, migration sans perte sur une base existante, essai avec KOReader
émulé : synchro, livre décoché, nouveau « Force sync » sans retéléchargement, puis livre ancien recoché et
pris par la synchro normale.
