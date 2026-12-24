# What the server provides to the companion plugin

[elzevir-companion](https://github.com/nox-321/elzevir-companion) is the KOReader plugin for Elzevir. It adds the "Elzevir" menu to KOReader: one-step setup, "Sync now", simplified menus, settings backup and restore, inventory of the books on the e-reader, sending missing books to the server. It has its own repository; this page describes the server side it relies on.

**The two repositories have to agree**: a change to anything below also has to be made in the plugin.

## Routes

| Route | Authentication | Used for |
|---|---|---|
| `POST /api/auth/login` | username and password (JSON) | setup; opens a session (cookie `elzevir_session`) |
| `POST /api/auth/sync-key` | session, and the password again | setup; returns `sync_key`, shown once, and invalidates the previous key |
| `POST /api/auth/logout` | session | end of setup |
| `GET /opds/recent`, and the downloads it links to | HTTP Basic (account password) | downloading the flagged books |
| `GET /users/auth`, `PUT /syncs/progress`, `GET /syncs/progress/:document` | `x-auth-user`, `x-auth-key` (MD5 of the sync key) | reading progress (kosync), through KOReader's own "Progress sync" plugin. For a CBZ, `GET` returns the web reader's position when it is the latest (`device`: `Web`, `device_id`: `elzevir-web`, `progress`: page number) |
| `POST /device/backups`, `GET /device/backups`, `GET /device/backups/:id` | HTTP Basic (account password) | settings backup and restore |
| `PUT /device/inventory` | HTTP Basic (account password) | list of the books actually on the e-reader |
| `POST /device/received` | HTTP Basic (account password) | confirming the downloaded books that reached the e-reader |
| `POST /device/books` | HTTP Basic (account password) | sending a book from the e-reader to the library |

The catalog, kosync, the backups, the inventory, the confirmations and the sent books require HTTPS, unless `OPDS_ALLOW_HTTP=true` (local tests only).

## Flagged books

- The catalog only contains books flagged "Send to e-reader".
- KOReader's sync needs an acquisition feed: `/opds/recent`, not the root `/opds/`, which is a navigation feed.
- **With the header `X-Elzevir-Ack: 1`** on the download, the flag stays until the plugin confirms the book ([below](#confirming-received-books)).
- **Without it** (plugin before 1.1.1, KOReader's own OPDS browser), the flag is cleared once the whole response has been handed to the network, **only if the `User-Agent` starts with `KOReader/`**. A connection lost at the very end of a small file therefore goes unnoticed. A download from a browser leaves the flag. Details: [`SPEC-ENVOI.md`](SPEC-ENVOI.md) (French).

## Confirming received books

Once a file is complete and in place, `POST /device/received` clears its flag:

```json
{ "format": 1, "books": ["fedcba9876543210fedcba9876543210"] }
```

- `books`: KOReader's partial MD5 of each file, as in the [inventory](#inventory). 5,000 entries and 1 MB at most.
- Response: `200` with `{ "received": 1 }`, the number of distinct fingerprints sent. It does not tell which ones match a book.
- Only the flagged books of this account whose **current** file matches are affected: a book corrected in Elzevir since the download stays flagged, and its new version is sent. Sending the same confirmation again changes nothing.
- A confirmation that could not be sent must be kept and sent again **before** the catalog is read, otherwise the book is downloaded twice.

| Status | Meaning |
|---|---|
| `400` | invalid JSON, unknown field, other `format`, malformed fingerprint, more than 5,000 entries |
| `401`, `403` | wrong credentials; no HTTPS, or temporary password |
| `404` | server older than this route: it ignored the header and has already cleared the flag |
| `413`, `415` | body over 1 MB; content type other than `application/json` |
| `429` | too many failed logins, or more than 60 confirmations in 15 minutes (`Retry-After` gives the delay in seconds) |

Full rules: [`SPEC-ACCUSE-RECEPTION.md`](SPEC-ACCUSE-RECEPTION.md) (French).

## Identifying the e-reader

`POST /device/backups` and `PUT /device/inventory` take the same four fields:

| Field | Value |
|---|---|
| `device` | always sent: 1 to 80 characters, the device model |
| `device_id` | 32 hexadecimal digits, drawn at random by the plugin; only meaningful within an account |
| `name` | 1 to 40 characters, chosen by the user on the e-reader; surrounding spaces are removed |
| `model` | 1 to 80 characters |

- `device_id`, `name` and `model` go together: sending only some of them is refused (`400`). Without them, as with older plugins, the e-reader is known by `device` alone. A server older than these fields refuses them (`400`): send the request again without them.
- With `device_id`, all the limits below are counted per identifier, and the last `name` and `model` received apply to everything that e-reader has sent.
- **First request from an identifier**: the data stored without an identifier whose `device` equals `model` is attached to it, unless the account already has another identified e-reader of that model. An e-reader is known as long as it has a backup or an inventory.
- `GET /device/backups` returns `{ id, device, device_id, name, model, koreader_version, created_at, size }` for each backup; `device_id`, `name` and `model` are all `null` for an unidentified e-reader.

Full rules: [`SPEC-LISEUSES.md`](SPEC-LISEUSES.md) (French).

## Backups

A backup is a JSON document with `format: 1`, 1 MB at most, containing settings as data, never code:

```json
{
  "format": 1,
  "device": "InkPad 4",
  "device_id": "0123456789abcdef0123456789abcdef",
  "name": "Living room",
  "model": "InkPad 4",
  "koreader_version": "v2026.07.1",
  "files": { "settings.reader": {}, "settings/gestures": {} }
}
```

Any other `format` is refused. The server keeps the last 10 backups per e-reader, and 50 per account. `GET /device/backups/:id` returns the document as it was sent: for the current name and model, use the list. Full rules: [`SPEC-KO-SIMPLE.md`](SPEC-KO-SIMPLE.md) §2 (French).

**The list of files exists twice**: `Settings.FILES` in the plugin (`elzevirsettings.lua`) decides what is sent, and `FILE_KINDS` in [`web/src/backups.ts`](../web/src/backups.ts) gives each file a readable name in the web app. The server accepts any valid name, so a file missing from `FILE_KINDS` is still saved, but shown as "Other settings" with its raw name.

## Inventory

`PUT /device/inventory` tells the server which books are actually on the e-reader:

```json
{
  "format": 1,
  "device": "InkPad 4",
  "device_id": "0123456789abcdef0123456789abcdef",
  "name": "Living room",
  "model": "InkPad 4",
  "books": ["fedcba9876543210fedcba9876543210"]
}
```

- `books`: KOReader's partial MD5 of each file (`util.partialMD5`), the same fingerprint as for reading progress. All versions of a corrected CBZ usually share it, since a correction only changes the end of the file. No file name or title is sent. 5,000 entries and 1 MB at most; duplicates are ignored; an empty list means an empty e-reader.
- `device`, `device_id`, `name`, `model`: the same values as for backups (see [above](#identifying-the-e-reader)).
- Each request **replaces** the previous inventory of that e-reader for that account. The server keeps 20 e-readers per account; beyond that, the one that has not sent anything for the longest time is forgotten.
- Response: `200` with `{ "received": 12, "matched": 10, "unknown": 2, "unknown_books": ["…"], "removed_books": ["…"] }`, counted in distinct fingerprints.
- `unknown_books`: the unknown fingerprints, in lower case, **except books this account deleted** (trash or purged). It can therefore be shorter than `unknown`. These are the books worth offering to send. A server older than `POST /device/books` leaves it out.
- `removed_books`: the received fingerprints, in lower case, of books this account deleted, no longer sees, and may bring back with `force=1` ([below](#sending-books)). Never offer them unasked. In a common library, only whoever added the book and the administrators get them. A server that does not know `force` leaves the field out.

| Status | Meaning |
|---|---|
| `400` | invalid JSON, unknown field, other `format`, incomplete or malformed identity, malformed fingerprint, more than 5,000 entries |
| `401`, `403` | wrong credentials; no HTTPS, or temporary password |
| `404` | server older than this route |
| `413`, `415` | body over 1 MB; content type other than `application/json` |
| `429` | too many failed logins, or more than 60 inventories in 15 minutes (`Retry-After` gives the delay in seconds) |

Fingerprints are matched each time they are read, against every version of the books the account can see: a book added later is recognized without a new inventory. A version that existed before the book reached the account counts as unknown, unless that account downloaded or uploaded it. The file as it was before Elzevir rewrote it is recognized too, for the accounts that uploaded it, and its reading progress is attached to the book. The inventory changes nothing else: no book is flagged, sent or deleted. Full rules: [`SPEC-INVENTAIRE.md`](SPEC-INVENTAIRE.md) (French).

## Sending books

`POST /device/books` adds one book to the account's library: `multipart/form-data`, one file in the field `file`, with a name ending in `.epub` (100 MB at most) or `.cbz` (300 MB). A server older than CBZ support refuses `.cbz` (`415`). The content decides, not the name. The whole request has to arrive within an hour, without a silence of more than a minute. The import is the same as in the web app; the book is not flagged for the e-reader.

An optional field `force`, equal to `1`, brings back a book this account deleted. Send it only when the user asked for it. It changes nothing for other books.

| Status | Body | Meaning |
|---|---|---|
| `201` | `{ "status": "added" }` | added to the library |
| `200` | `{ "status": "present" }` | already in the library; the file is recognized from now on |
| `200` | `{ "status": "restored" }` | with `force=1`: taken out of the trash as it was, for everyone in a common library. A purged book is imported again: `201` |
| `409` | `{ "status": "removed", "error": "…" }` | deleted by this account (by anyone, in a common library): not imported again. With `force=1`: common library, and this account may not delete the book |
| `400` | `error` | no file, or unreadable form |
| `401`, `403` | `error` | wrong credentials; no HTTPS, temporary password, or request sent by a web page (`Origin` header) |
| `404` | | server older than this route |
| `413`, `415`, `422` | `error` | file over the limit of its format; name ending in neither `.epub` nor `.cbz`, or RAR archive (CBR); unreadable EPUB or CBZ |
| `429` | `error` | too many failed logins, or more than 300 requests in 15 minutes (`Retry-After` gives the delay in seconds) |

Nothing in the answer tells whether another account already had the file. A deleted book comes back with `force=1`, by restoring it from the trash or by adding it in the web app; its copies on the e-reader are then recognized again. Full rules: [`SPEC-IMPORT-LISEUSE.md`](SPEC-IMPORT-LISEUSE.md) (French).

## Temporary passwords

While an account still has the temporary password set by an administrator, the server refuses the sync key, the catalog, the backups, the inventory, the confirmations and the sent books (403). The user has to choose a password in the web app first. Progress sync keeps working on an e-reader that is already set up, since the sync key does not change; its catalog, backups and inventory need the new password.
