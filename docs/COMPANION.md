# What the server provides to the companion plugin

[elzevir-companion](https://github.com/nox-321/elzevir-companion) is the KOReader plugin for Elzevir. It adds the "Elzevir" menu to KOReader: one-step setup, "Sync now", simplified menus, settings backup and restore, inventory of the books on the e-reader, sending missing books to the server. It has its own repository; this page describes the server side it relies on.

**The two repositories have to agree**: a change to anything below also has to be made in the plugin.

## Routes

| Route | Authentication | Used for |
|---|---|---|
| `POST /api/auth/login` | username and password (JSON) | setup; opens a session (cookie `elzevir_session`) |
| `POST /api/auth/sync-key` | session, and the password again | setup; returns `sync_key`, shown once, and invalidates the previous key |
| `POST /api/auth/logout` | session | end of setup |
| `POST /device/pair`, `POST /device/pair/poll` | none | setup without a password, since 1.5.0: [pairing with a code](#pairing-with-a-code) |
| `GET /device/info` | HTTP Basic (account password) | version of the server, since 1.5.0 ([below](#server-version-and-connection-test)) |
| `GET /opds/recent`, and the downloads it links to | HTTP Basic (account password) | downloading the flagged books |
| `GET /users/auth`, `PUT /syncs/progress`, `GET /syncs/progress/:document` | `x-auth-user`, `x-auth-key` (MD5 of the sync key) | reading progress (kosync), through KOReader's own "Progress sync" plugin. For a CBZ, `GET` returns the web reader's position when it is the latest (`device`: `Web`, `device_id`: `elzevir-web`, `progress`: page number); since 1.6.1, for an EPUB too when the position could be converted with certainty |
| `POST /device/backups`, `GET /device/backups`, `GET /device/backups/:id` | HTTP Basic (account password) | settings backup and restore |
| `PUT /device/inventory` | HTTP Basic (account password) | list of the books actually on the e-reader |
| `PUT /device/annotations` | HTTP Basic (account password) | highlights and notes taken on the e-reader |
| `PUT /device/statistics` | HTTP Basic (account password) | reading time per book and per day |
| `PUT /device/metadata` | HTTP Basic (account password) | book details corrected on the e-reader, since 1.6.0 |
| `PUT /device/reviews` | HTTP Basic (account password) | ratings and reviews written on the e-reader, since 1.6.0 |
| `GET /device/library`, `/device/library/series`, `/device/library/shelves`, `/device/library/:id/cover`, `PUT` and `DELETE /device/library/:id/request` | HTTP Basic (account password) | browsing the whole library and asking for a book, since 1.6.1 ([below](#library)) |
| `PUT /device/positions`, `GET /device/positions/:book` | HTTP Basic (account password) | text at the top of the page, to resume an EPUB, since 1.6.1 ([below](#resuming-an-epub)) |
| `GET /device/highlights`, `POST /device/highlights/applied` | HTTP Basic (account password) | highlights made or changed on the site, since 1.6.1 ([below](#highlights-from-the-site)) |
| `GET /device/shelves`, `GET /device/marks` | HTTP Basic (account password) | shelves; "read" and ratings set on the site, since 1.6.1 ([below](#shelves-read-books-and-ratings)) |
| `POST /device/received` | HTTP Basic (account password) | confirming the downloaded books that reached the e-reader |
| `POST /device/books` | HTTP Basic (account password) | sending a book from the e-reader to the library |
| `GET /device/fonts`, `GET /device/fonts/:id` | HTTP Basic (account password) | installing the account's fonts on the e-reader |

The catalog, kosync, the backups, the inventory, the highlights, the statistics, the corrections, the reviews, the confirmations, the sent books and the fonts require HTTPS, unless `OPDS_ALLOW_HTTP=true` (local tests only).

**Wherever this page says "account password", the access given by [pairing](#pairing-with-a-code) works too**, and its MD5 works as the sync key.

## Pairing with a code

Since 1.5.0, an e-reader can be set up without typing a password on it. It shows a code, the user enters it in the web app (Settings → E-reader → Pair an e-reader), checks the name and model, and confirms. The e-reader then receives an access of its own.

1. `POST /device/pair`, `application/json`, no authentication:

   ```json
   { "device_id": "0123456789abcdef0123456789abcdef", "name": "Living room", "model": "InkPad 4" }
   ```

   The three fields are required and follow the rules of [Identifying the e-reader](#identifying-the-e-reader). Response, `201`:

   ```json
   { "code": "K7M4PX", "poll_token": "elz_poll_…", "expires_in": 600, "interval": 5 }
   ```

   `code`: 6 characters among `ACDEFGHJKMNPQRTUVWXY34679`. Show it as `K7M 4PX` if you like: the web app ignores case, spaces and hyphens. Never show, save or log `poll_token`.

2. `POST /device/pair/poll`, `{ "poll_token": "elz_poll_…" }`, every `interval` seconds, for `expires_in` seconds at most:

   | Status | Body | Meaning |
   |---|---|---|
   | `202` | `{ "status": "pending" }` | not confirmed yet: keep asking |
   | `200` | `{ "username": "camille", "token": "elz_dev_…" }` | confirmed. **Sent only once**: save it before anything else |
   | `410` | `error` | expired, already collected, cancelled by a password change, or unknown: stop, and offer a new code |

3. Use the access: `username` and `token` as HTTP Basic credentials for `/opds/` and `/device/`; for kosync, `x-auth-user: username` and `x-auth-key: MD5(token)` in lower-case hexadecimal. There is no need to call `/api/auth/sync-key`, so **other e-readers keep working**. `token` is opaque: 200 characters at most, letters, digits, `-` and `_`.

Both routes also answer:

| Status | Meaning |
|---|---|
| `400`, `413`, `415` | invalid JSON or field, unknown field; body over 4 KB; content type other than `application/json` |
| `403` | no HTTPS, or request sent by a web page (`Origin` header) |
| `404` | server older than 1.5.0 (possibly with an HTML body) |
| `429` | too many requests from this network: 10 codes or 900 polls in 15 minutes (`Retry-After` gives the delay in seconds). While polling, wait and go on: the code is still valid |
| `503` | too many codes waiting on this server: try again after `Retry-After` |

If the connection drops while the `200` is being sent, the access is lost: the next poll gets `410`. Ask for a new code; the access collected then replaces the lost one.

About the access:

- It opens the catalog, `/device/` and kosync, nothing else: not the web app, nor anything that asks for the password again.
- One per e-reader (`device_id`) and per account: pairing again replaces the previous one. 20 per account at most.
- It has no expiry date. It stops working at once (`401`) when the user revokes it in Settings, **changes the password, or has it reset by an administrator**. On `401`, stop retrying and offer to pair again: repeated kosync failures block the whole network for 15 minutes.
- The server only stores fingerprints of the code, the poll token and the access.

For the web app (session required; request bodies in JSON):

| Route | Response |
|---|---|
| `POST /api/device-pairings/lookup` `{ code }` | `200` `{ name, model, expires_in, replaces }`; `replaces`: this account already has an access for this e-reader. `404`: wrong, expired or used code. `429`: 10 wrong codes in 15 minutes, per account and per network |
| `POST /api/device-pairings/confirm` `{ code }` | `200` `{ name, model }`; `404`, `429` as above; `409`: 20 accesses already |
| `GET /api/device-tokens` | `[{ id, name, model, created_at, last_used_at }]`, dates in seconds |
| `DELETE /api/device-tokens/:id` | `204`; `404` |

Full rules: [`SPEC-APPAIRAGE.md`](SPEC-APPAIRAGE.md) (French).

## Server version and connection test

`GET /device/info` returns `{ "version": "1.6.1", "features": ["library", "positions", "highlights", "shelves", "marks"] }`. `features`, since 1.6.1, names the groups of routes this server has; ignore the ones you do not know, and treat a missing list as empty. An older server answers `404`, or `200` with the web app's HTML page: the version is then unknown, unless the answer is JSON with a `version` string. The version is not given without valid credentials.

Each step of a connection test has its own route; none of them changes anything:

| Step | Request | Success |
|---|---|---|
| Server | `GET /api/health`, no authentication | `200` `{ "state": "OK" }` |
| Credentials, version | `GET /device/info` | `200`; `401`: refused; `403`: no HTTPS, or temporary password; `429`: too many failed logins |
| Catalog | `GET /opds/recent` | `200` |
| Reading progress | `GET /users/auth` | `200` `{ "authorized": "OK" }`; `401`: refused key |

On a server older than 1.5.0, `GET /device/backups` checks the credentials in the same way.

## Flagged books

- The catalog only contains books flagged "Send to e-reader", **for the e-reader that asks** (server 1.5.2, [below](#one-e-reader-among-several)).
- With "Next volume, automatically" (account setting), finishing a book also flags the next one of its series, for the paired e-reader that reported the end, or for all of them otherwise. The plugin has nothing to do: the book is in the catalog at the next sync.
- KOReader's sync needs an acquisition feed: `/opds/recent`, not the root `/opds/`, which is a navigation feed.
- **With the header `X-Elzevir-Ack: 1`** on the download, the flag stays until the plugin confirms the book ([below](#confirming-received-books)).
- **Without it** (plugin before 1.1.1, KOReader's own OPDS browser), the book counts as received once the whole response has been handed to the network, **only if the `User-Agent` starts with `KOReader/`**. A connection lost at the very end of a small file therefore goes unnoticed. A download from a browser leaves the flag. Details: [`SPEC-ENVOI.md`](SPEC-ENVOI.md) (French).

### One e-reader among several

Since 1.5.2, a book is sent to chosen e-readers, or to all of them. The server tells them apart by their [paired access](#pairing-with-a-code): **nothing changes in the plugin**, 1.5.0 or later.

- A paired e-reader only sees, downloads and confirms the books waiting for it. Any other download answers `404`. The book stays flagged until every paired e-reader it was sent to has received it.
- An e-reader set up with the account password is not recognized. It only sees books sent to all e-readers, for up to 30 days after the paired ones have received them. The first one to download the book takes it; that never removes it from a paired e-reader. Two e-readers sharing the password cannot be told apart.
- Without any paired e-reader, and for books flagged before the update to 1.5.2, the first e-reader served clears the flag, as before.
- Revoking an access, pairing the e-reader again or changing the password removes what was waiting for it.
- The feeds are sorted by date of sending, the latest first.
- **For `User-Agent: KOReader/…` only**, each entry starts with an extra acquisition link, `/opds/send/<id>-<date>`, of type `application/x-elzevir-send`. It leads nowhere (`404`). KOReader's own sync remembers the first acquisition address of the latest book and stops when it meets it again: with an address that never changes, a book sent again would be skipped, and the ones after it too. KOReader ignores this type when it downloads. **The real download address stays the same**: the plugin reads the book's identifier in it.

For the web app: `PATCH /api/books/:id/sync` takes `{ "enabled": true, "devices": [3], "undo": false }`. `devices` lists identifiers from `GET /api/device-tokens`, all e-readers if missing; `404` if one does not belong to the account. With `enabled: false`, only those are cancelled. `undo: true` leaves the account's last choice as it was. Books carry `send_targets` (`[{ id, pending, queued_at, received_at }]`, dates in epoch seconds), and the list and the details of a book add `send_devices` (`[{ id, name, model }]`) and `send_choice` (identifiers, `null` for all).

Full rules: [`SPEC-ENVOI-CIBLE.md`](SPEC-ENVOI-CIBLE.md) (French).

## Corrected books

A correction changes the title in the catalog, hence the name KOReader gives the file, but not the identifier in the download address. Elzevir does not rename its own files. The plugin (1.2.1) uses that identifier, and `book_ids` in the [inventory](#inventory) response, to replace the file already on the e-reader instead of adding a second one.

**An identifier alone does not prove anything**: a reinstalled server gives the same ones to other books. The plugin therefore only replaces a file whose contents are the same. This relies on what a correction changes: in an EPUB, the OPF file; in a CBZ, `ComicInfo.xml`. The [Elzevir identifier](#elzevir-identifier) is written in the same entries. **If a correction ever changes another entry of the archive, the plugin has to change too**, otherwise duplicates come back.

Full rules: [`SPEC-DOUBLON.md`](SPEC-DOUBLON.md) (French).

## Resuming comics

A CBZ, at `/opds/download/:id.cbz` (and `/api/books/:id/file`), can be downloaded in part:

- The response to a full download carries `Accept-Ranges: bytes` and `ETag`, the MD5 of the whole file in quotes: it identifies the version.
- To resume, send `Range: bytes=<start>-` **and** `If-Range: <that ETag>`. `206` with `Content-Range`: the rest of the same version. `200`: the whole file, from the beginning, because the book was corrected in the meantime. A correction made during a transfer does not affect it.
- `416`: the requested start is past the end of the file. A request for several ranges gets the whole file.
- A partial download that reaches the end counts as a full one, for the flag and for recognizing the file later, only if it started at 0 or carried `If-Range`.
- An older server ignores `Range` and answers `200` without `Accept-Ranges`. EPUBs in the catalog are always sent whole.

The plugin (1.2.1) checks the MD5 of a resumed file before adding it to the library, so **the `ETag` has to remain the MD5 of the file**. Full rules: [`SPEC-1.2.1-NOUVEAUTES.md`](SPEC-1.2.1-NOUVEAUTES.md) (French), §1.

## Confirming received books

Once a file is complete and in place, `POST /device/received` clears its flag, for this e-reader:

```json
{ "format": 1, "books": ["fedcba9876543210fedcba9876543210"] }
```

- `books`: KOReader's partial MD5 of each file, as in the [inventory](#inventory). 5,000 entries and 1 MB at most.
- Response: `200` with `{ "received": 1 }`, the number of distinct fingerprints sent. It does not tell which ones match a book.
- Only the books waiting for this e-reader and whose **current** file matches are affected: a book corrected in Elzevir since the download stays flagged, and its new version is sent. Sending the same confirmation again changes nothing.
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
- `GET /device/backups` returns `{ id, device, device_id, name, model, koreader_version, created_at, size, label, pinned }` for each backup; `device_id`, `name` and `model` are all `null` for an unidentified e-reader. Since 1.5.0, `label` is the name the user gave that backup in the web app (1 to 40 characters, or `null`), and `pinned` is `true` for a backup the server never deletes on its own. On an older server, both are absent: treat them as `null` and `false`.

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

Any other `format` is refused. The server keeps the last 10 backups per e-reader, and 50 per account, not counting the pinned ones (10 at most per account). Naming, pinning, downloading and deleting are done in the web app only: a backup from an earlier list may be gone (`404`). `GET /device/backups/:id` returns the document as it was sent: for the current name and model, use the list. Full rules: [`SPEC-KO-SIMPLE.md`](SPEC-KO-SIMPLE.md) §2 (French).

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
- Response: `200` with `{ "received": 12, "matched": 10, "unknown": 2, "unknown_books": ["…"], "removed_books": ["…"], "book_ids": { "…": 12 } }`, counted in distinct fingerprints.
- `unknown_books`: the unknown fingerprints, in lower case, **except books this account deleted** (trash or purged). It can therefore be shorter than `unknown`. These are the books worth offering to send. A server older than `POST /device/books` leaves it out.
- `removed_books`: the received fingerprints, in lower case, of books this account deleted, no longer sees, and may bring back with `force=1` ([below](#sending-books)). Never offer them unasked. In a common library, only whoever added the book and the administrators get them. A server that does not know `force` leaves the field out.
- `book_ids`: for the recognized fingerprints, in lower case, the identifier of the book **for this account**: the number in its download address, `/opds/download/12.epub`. Every known version of a book gives the same identifier. A fingerprint shared by several books is left out, though it is not in `unknown_books` either. An older server leaves the field out.
- `annotations`, `statistics`: only when the request has a `device_id`. For each fingerprint this e-reader has already sent highlights or reading time for, the `state` it gave with them ([below](#highlights-and-reading-time)). An older server leaves both fields out: send nothing.
- `metadata`: same thing for the [corrections made on the e-reader](#corrections-made-on-the-e-reader). A server older than 1.6.0 leaves it out: send nothing.

| Status | Meaning |
|---|---|
| `400` | invalid JSON, unknown field, other `format`, incomplete or malformed identity, malformed fingerprint, more than 5,000 entries |
| `401`, `403` | wrong credentials; no HTTPS, or temporary password |
| `404` | server older than this route |
| `413`, `415` | body over 1 MB; content type other than `application/json` |
| `429` | too many failed logins, or more than 60 inventories in 15 minutes (`Retry-After` gives the delay in seconds) |

Fingerprints are matched each time they are read, against every version of the books the account can see: a book added later is recognized without a new inventory. A version that existed before the book reached the account counts as unknown, unless that account downloaded or uploaded it. The file as it was before Elzevir rewrote it is recognized too, for the accounts that uploaded it, and its reading progress is attached to the book. The inventory changes nothing else: no book is flagged, sent or deleted. Full rules: [`SPEC-INVENTAIRE.md`](SPEC-INVENTAIRE.md) (French).

## Highlights and reading time

Sent after the inventory, whose response tells what the server already has. Each book comes with a `state`, an MD5 chosen by the plugin that changes whenever the content does: **only send the books whose `state` differs**. The server never interprets it. Full rules: [`SPEC-1.2.1-NOUVEAUTES.md`](SPEC-1.2.1-NOUVEAUTES.md) §3 and §4 (French).

`PUT /device/annotations`:

```json
{
  "format": 1,
  "device_id": "0123456789abcdef0123456789abcdef",
  "books": [
    {
      "book": "fedcba9876543210fedcba9876543210",
      "state": "00112233445566778899aabbccddeeff",
      "annotations": [
        { "text": "Highlighted passage", "note": "My note", "chapter": "Two", "page": "31", "created_at": "2026-03-01 21:00:00" }
      ]
    }
  ]
}
```

- `book`: the file's partial MD5. Send one entry per book, all its copies on the e-reader together.
- `annotations`: all those of the book, in reading order. They **replace** what this e-reader sent before for this book, under any of its versions; an empty list deletes them. Highlights from other e-readers are kept; the same passage with the same note is shown once.
- Every field of an annotation may be missing or `null`; one with neither `text` nor `note` is dropped. `created_at` is the e-reader's local time and is shown as is.
- Response: `200` with `{ "received": 1, "ignored": [] }`. `ignored` lists the fingerprints the account does not know, or that belong to several books.
- A book that leaves the e-reader's inventory keeps its highlights. If it comes back, they follow the e-reader again, except those it no longer has.

`PUT /device/statistics`:

```json
{
  "format": 1,
  "device_id": "0123456789abcdef0123456789abcdef",
  "books": [
    { "book": "fedcba9876543210fedcba9876543210", "state": "00112233445566778899aabbccddeeff", "days": [["2026-03-01", 1840, 32]] }
  ]
}
```

- `days`: day in the e-reader's local time, seconds read, pages read. A day already received is **replaced**, never added up. A stored day missing from the list is deleted if it falls between the first and last day sent, and kept otherwise: resetting the statistics on the e-reader does not erase the past.
- Unknown fingerprints are kept too, and counted together as books not in the library.
- Days before 2007 or in the future (wrong clock) are ignored without an error.
- When two e-readers report the same book on the same day, the longer reading counts, since KOReader can sync its statistics between devices.
- Response: `200` with `{ "received": 1 }`.

| Limit | Value |
|---|---|
| Request | 4 MB, 1,000 books; 120 requests of each kind in 15 minutes |
| Book | 5,000 annotations; 10,000 days |
| Text | `text` and `note` 20,000 characters, `chapter` 500, `page` 20 |
| Account | 50,000 annotations; 200,000 days, 20,000 books |

Errors are those of the inventory, plus `403` when the account is over its limit. Both are private: never shown to another account, even for a shared book.

## Corrections made on the e-reader

KOReader does not change the book: it writes the details edited in "Book information" to `custom_metadata.lua`, next to it. The plugin (1.6.0) reads that file, leaves out what it wrote there itself for a CBZ, and sends the rest after the inventory. Full rules: [`SPEC-METADONNEES.md`](SPEC-METADONNEES.md) (French).

`PUT /device/metadata`:

```json
{
  "format": 1,
  "device_id": "0123456789abcdef0123456789abcdef",
  "books": [
    {
      "book": "fedcba9876543210fedcba9876543210",
      "state": "00112233445566778899aabbccddeeff",
      "fields": { "title": "Corrected title", "authors": ["Jane Example"], "series": "Cycle", "series_index": 2, "language": "en", "description": "Summary" }
    }
  ]
}
```

- `state`: as for highlights, **only send the books whose `state` differs** from the one in `metadata`, in the inventory's response.
- `fields`: **all** the corrections of the book on this e-reader; they replace those it sent before. A missing or `null` field is not corrected. `{}` withdraws them all.
- **No book is changed.** Each value that differs from the current one becomes a suggestion, accepted or ignored in the web app. A value the account ignored for that field is not suggested again.
- Response: `200` with `{ "received": 1, "ignored": [] }`. `ignored` lists the fingerprints the account does not know, or that belong to several books.
- Limits: 4 MB, 1,000 books, 120 requests in 15 minutes; `title` 500 characters, `authors` 30 names of 200, `series` 200, `language` 35, `description` 20,000, `series_index` from 0 to 100,000. Beyond that, the whole request is refused with `400`: leave the value out rather than cut it.

For the web app, `GET /api/metadata-proposals` lists the suggestions, `GET …/count` counts them, and `POST …/accept` and `POST …/ignore` take `{ "ids": [1, 2] }`, for one book at a time. `accept` answers `403` without the right to edit the book, and `409` if a suggestion no longer exists or if a volume number has no series.

## Ratings and reviews

KOReader keeps the rating and the review of a book in its settings (`summary.rating`, `summary.note`). The plugin (1.6.0) sends them after the inventory. They are private: no other account sees them, even for a shared book. Full rules: [`SPEC-LOT-1.6.0.md`](SPEC-LOT-1.6.0.md) (French), point 5.

`PUT /device/reviews`:

```json
{
  "device_id": "0123456789abcdef0123456789abcdef",
  "books": [
    { "partial_md5": "fedcba9876543210fedcba9876543210", "rating": 4, "review": "Read it twice." }
  ]
}
```

- `partial_md5`: the file's partial MD5, as in the [inventory](#inventory). A book may be sent once per copy.
- `rating`: whole number from 1 to 5, or `null`. `review`: text, 20,000 characters at most, or `null`. A missing field, and an empty text, count as `null`.
- `device_id`: optional but **recommended**, the same as everywhere else. Without it, the server uses the identifier of the [paired access](#pairing-with-a-code); with the account password, all the e-readers without it count as one.
- `format`: optional, `1` if present.
- **Sending the same values again changes nothing.** The server remembers the last rating and review received from each e-reader for each file, and only takes into account a value that differs from it. The plugin can therefore send all its reviews at every sync, or only the ones that changed. When it differs, the latest wins: the value replaces the one on the site.
- **The first time** an e-reader sends its reviews, a value typed on the site is kept if it differs: the values sent have no date, so nothing says which is newer. The site's rating then goes back to the e-reader through [`GET /device/marks`](#shelves-read-books-and-ratings) (since 1.6.1); the review does not. The next change made on the e-reader wins.
- `null` never erases a value typed on the site. It only withdraws a value this same e-reader had sent, if it is still the current one.
- Rating and review are independent of each other.
- Response: `200` with `{ "received": 1, "ignored": [] }`. `ignored` lists the fingerprints the account does not know, or that belong to several books; nothing is kept of them: send them again later.
- Since 1.6.1, a rating typed on the site can be brought back to the e-reader ([below](#shelves-read-books-and-ratings)); a review never is.
- Limits: 4 MB, 5,000 books, 120 requests in 15 minutes. Beyond them, or with an invalid value, the whole request is refused with `400` or `413`. Other errors are those of the inventory. `404`: server older than 1.6.0.

For the web app: `PUT /api/books/:id/review` takes `{ "rating": 4, "review": "…" }`, both optional, `null` to erase; `GET /api/books` takes `rating=1`…`5` or `none`, and `sort=rating`.

## Common rules of the 1.6.1 routes

They apply to `/device/library`, `/device/positions`, `/device/highlights`, `/device/shelves` and `/device/marks`.

- **Check `features` in `GET /device/info` first.** An older server answers `404`, or `200` with the web app's HTML page.
- Every JSON answer has `format: 1`. Ignore the fields you do not know. Dates named `…_at` are in epoch seconds unless stated otherwise.
- `device_id`: the identifier used everywhere else. A [paired](#pairing-with-a-code) e-reader may leave it out; with the account password it is required (`400`) where a route mentions it.
- `files`: the partial MD5s, in lower case, of the copies of one book **in the last inventory of this e-reader**. Send the inventory first. A fingerprint shared by several books, or belonging to a merged duplicate whose text differs, is never listed.
- Errors: `400` invalid field; `401`, `403` as for the inventory; `404` unknown book; `413`, `415`; `429` more than 600 requests to the library or 120 to each of the others in 15 minutes (`Retry-After` in seconds). Covers are not counted.

## Library

The whole library of the account: everything the web app shows, not only the flagged books. `/opds/recent` does not change.

`GET /device/library?page=1&per_page=30&q=&series=&shelf=&format=&sort=`

| Parameter | Value |
|---|---|
| `page`, `per_page` | from 1; 1 to 100, 30 by default |
| `q` | words looked for in the title, the authors, the series and the tags; case and accents are ignored; all of them must match |
| `series` | exact name, as given by `/device/library/series` |
| `shelf` | identifier, as given by `/device/library/shelves`; `404` if it no longer exists |
| `format` | `epub` or `cbz` |
| `sort` | `added` (latest first, default), `title`, or `series` (series, then number, then title; books without a series last). With `series=`, always by number; with `shelf=` and no `sort`, the order of the shelf |

An empty parameter counts as missing. Response:

```json
{
  "format": 1, "total": 214, "page": 1, "per_page": 30,
  "books": [
    { "id": 12, "title": "The Book", "authors": ["Jane Example"], "series": "Cycle", "series_index": 2, "format": "epub",
      "language": "en", "size": 482133, "added_at": 1790000000, "status": "to_read", "rating": 4,
      "cover": "3f2a…", "requested": false, "on_device": true }
  ]
}
```

- `id`: the number in the download address, and in `book_ids` of the [inventory](#inventory).
- `cover`: opaque text that changes when the cover does, or `null` without a cover. Use it, with `id`, as the key of your cache.
- `requested`: the book is waiting for **this** e-reader. `on_device`: this e-reader has it, as far as the server knows; `book_ids` is more exact.
- `series`, `series_index`, `language`, `rating` may be `null`. `status`: `to_read`, `reading`, `read`, `archived`.
- A page past the end is empty, with the right `total`.

`GET /device/library/series` → `{ "format": 1, "series": [{ "name": "Cycle", "count": 5 }] }`, by name. `GET /device/library/shelves` → `{ "format": 1, "shelves": [{ "id": 3, "name": "Holidays", "count": 12 }] }`, in the order of the site.

`GET /device/library/:id/cover`: the original image (JPEG, PNG, GIF or WebP, 20 MB at most), with an `ETag`; `304` with `If-None-Match`. `404` without a cover. The server does not resize it: scale it down and keep the result.

`PUT /device/library/:id/request`, no body: flags the book for this e-reader only → `200` `{ "format": 1, "requested": true }`. Then run the usual sync: the book is in `/opds/recent`. `DELETE` on the same address withdraws it from this e-reader → `requested: false`. Both can be repeated. An e-reader set up with the account password cannot be told apart: the request is for the unrecognized e-readers, never for the paired ones.

## Resuming an EPUB

The web reader and KOReader do not number positions in the same way. Each side therefore keeps, with the position, **the text at the top of the page**, and the other side checks the converted position against it, or looks for it.

**The text.** The text of the document (not of the screen: no footnote shown at the bottom of the page, no hyphen added by the layout) from the first character of the page, across paragraphs: 200 characters after normalization, fewer at the end of the book. It is what `getTextFromXPointers` returns: hidden elements and ruby readings (`rt`) are not part of it. Send it as it is in the document; each side normalizes before comparing:

1. remove U+00AD, U+200B, U+200C, U+200D, U+2060, U+FEFF and **every white space**, no-break ones (U+00A0, U+202F, U+2000–U+200A) included;
2. `‘ ’ ‛ ′ ʼ` → `'`; `“ ” „ ‟ « » ″` → `"`; `‐ ‑ ‒ – — ―` → `-`; `…` → `...`.

Case and accents count. Two texts agree if the shorter one, at least 24 normalized characters long, is the beginning of the other.

`PUT /device/positions`, after KOReader has sent its progress or before, in any order:

```json
{
  "format": 1,
  "device_id": "0123456789abcdef0123456789abcdef",
  "books": [
    { "book": "fedcba9876543210fedcba9876543210", "progress": "/body/DocFragment[12]/body/p[3]/text().0", "percentage": 0.4213, "text": "It was a bright cold day in April" }
  ]
}
```

- `progress`: **exactly** the value KOReader sends to kosync for this page (`ui.rolling:getLastProgress()`). The text only serves the kosync position with the same `progress`; this route never moves a position by itself.
- `text`: 1,000 characters at most. The latest per e-reader and per file is kept. 1,000 books and 1 MB per request.
- Response: `{ "format": 1, "received": 1, "ignored": [] }`, as for the highlights.

`GET /device/positions/:book` (`:book`: the file's partial MD5) gives the position of the web reader, **only if it is more recent** than every kosync position of the book:

```json
{ "format": 1, "position": { "percentage": 0.4213, "text": "It was a bright cold day in April", "fragment": 12, "fragment_progress": 0.31, "progress": "/body/DocFragment[12]/body/p[3]/text().0", "updated_at": 1790000000 } }
```

- `position` is `null` when there is nothing newer, for an unknown file, and for a CBZ, whose page number goes through kosync.
- `progress`: XPointer, or `null` when the conversion was not certain. `text` may be `null` (position saved by a version before 1.6.1). `fragment`: number of the `DocFragment`, or `null`; `fragment_progress`: position in it, from 0 to 1.
- To resume: if `progress` exists in the document and the text there agrees, go there. Otherwise look for `text` in the document: several matches → those of the same `fragment`, then the closest to `percentage`. No match → **do not move**; at most, offer to go to `percentage`.
- Without the plugin, KOReader's "Progress sync" also receives this position, from `GET /syncs/progress/:document` (`device`: `Web`, `device_id`: `elzevir-web`), only when `progress` is certain.

## Highlights from the site

In the web reader, highlights can be added, changed and deleted, those of the e-reader included. The server lists what this e-reader still has to do. **Only apply it to the open book, with KOReader's own functions**; keep the rest until its book is opened.

`PUT /device/annotations` accepts five more fields per annotation, all optional, **only if the server has the `highlights` feature** (an older one refuses them). They have to be part of what `state` covers, so that every book is sent once again after the update:

| Field | Value |
|---|---|
| `pos0`, `pos1` | the XPointers of an EPUB highlight; `pos0` alone (`page`) for a note placed on a page; missing for a CBZ or a PDF |
| `color` | KOReader's name: `red`, `orange`, `yellow`, `green`, `olive`, `cyan`, `blue`, `purple`, `gray`; any other name of 20 characters at most is kept as is |
| `drawer` | `lighten`, `underscore`, `strikeout`, `invert` |
| `id` | the `highlight` identifier below, when the annotation came from the site. Keep it in the annotation, for example as `elzevir_id` |

`GET /device/highlights?device_id=…`:

```json
{
  "format": 1, "enabled": true,
  "books": [
    { "files": ["fedcba9876543210fedcba9876543210"],
      "changes": [
        { "change": "a1…", "action": "add", "highlight": "0b9c…", "pos0": "/body/DocFragment[3]/body/p[2]/text().10", "pos1": "/body/DocFragment[3]/body/p[2]/text().42",
          "text": "Highlighted passage", "note": null, "color": "yellow", "drawer": "lighten", "chapter": "Two", "made_at": 1790000000 },
        { "change": "b2…", "action": "update", "highlight": "0b9c…", "pos0": "…", "pos1": "…", "created_at": null, "was": { "note": null, "color": "yellow" }, "set": { "note": "My note", "color": "blue" } },
        { "change": "c3…", "action": "delete", "highlight": null, "pos0": "…", "pos1": "…", "created_at": "2026-03-01 21:00:00", "was": { "note": null, "color": "yellow" } }
      ] }
  ]
}
```

- Each answer **replaces** the list kept from the previous one. `enabled: false`: the user turned it off in the web app; `books` is then empty: drop the list.
- `change`: opaque, 64 characters at most, names this exact change. Never apply the same one twice.
- `add`: only if both XPointers exist in the document **and** the text between them is `text`, compared as [above](#resuming-an-epub) but in full. Do not add it if a highlight with the same `pos0` and `pos1`, or the same `id`, is already there.
- `update`, `delete`: `highlight` is the `id` of a highlight that came from the site, `null` for one made on the e-reader. Find the annotation by `id`, otherwise by `pos0`, `pos1` and `created_at` (`datetime`, when it is not `null`). **Only change it if its note and color are still those of `was`** (or already those of `set`): otherwise the e-reader's version is newer and wins. Compare notes without their leading and trailing blanks, which the server removes; no note, `null` and an empty note are the same.

`POST /device/highlights/applied`, at the next sync, **before** `GET /device/highlights`:

```json
{ "format": 1, "device_id": "0123456789abcdef0123456789abcdef", "changes": [{ "change": "a1…", "result": "applied" }] }
```

| `result` | Meaning | What the server does |
|---|---|---|
| `applied` | done, or already so | stops listing it |
| `exists` | `add`: an annotation is already there | links both |
| `conflict` | `update`, `delete`: changed on the e-reader since | drops the change; the e-reader's version wins |
| `missing` | `update`, `delete`: no such annotation | drops the change |
| `invalid` | `add`: position or text not found in this file | never offers this highlight to this e-reader again |

Response: `{ "format": 1, "received": 1 }`. Unknown or repeated changes are ignored. 5,000 changes and 1 MB at most. Then send `/device/annotations` as usual: the server recognizes the highlights of the site by `id`, otherwise by `pos0` and `pos1`, and does not show them twice. A highlight of the site deleted on the e-reader stays on the site, and is not sent to that e-reader again.

**Order of a sync**: inventory → `applied` → `GET /device/highlights` → apply to the open book, if any → `PUT /device/annotations`. What was applied after a sync is reported at the next one.

## Shelves, read books and ratings

`GET /device/shelves?device_id=…`: the shelves of the account, in the order of the site, with the books **this e-reader has**:

```json
{ "format": 1, "enabled": true, "state": "00112233445566778899aabbccddeeff",
  "shelves": [{ "id": 3, "name": "Holidays", "books": [{ "files": ["fedcba9876543210fedcba9876543210"] }] }] }
```

- `state` changes whenever the rest of the answer does. `books` is in the order of the shelf, and may be empty: do not create an empty collection.
- Remember which collection you made for each `id`, and only touch those. A new name renames it; a shelf missing from the list was deleted. If the user already has a collection of that name, leave it alone and use another name.
- `enabled: false`: turned off in the web app; `shelves` is empty. **Change nothing** then: it does not mean that the shelves were deleted.

`GET /device/marks?device_id=…`, **after** `PUT /device/reviews`:

```json
{ "format": 1, "enabled": true,
  "books": [{ "files": ["fedcba9876543210fedcba9876543210"], "read_at": 1790000000, "rating": { "set": 4, "was": null } }] }
```

- Only the books with something to report are listed; either field may be missing. Copies of one book with different `was` come as separate items.
- `read_at`: when the user marked the book as read **on the site**, or finished it in the web reader. Set KOReader's status to `complete` only if you have not already applied this `read_at` or a later one to this file, and the status is neither `complete` nor changed on the e-reader since (`summary.modified` holds a day: on the same day, only replace `reading` or no status).
- `rating.set`: the rating typed on the site, `null` if erased there. `was`: the last one this e-reader sent for this book. **Only write it if the current rating is still `was`**; otherwise the e-reader's value is newer, and `PUT /device/reviews` will send it. The latest value wins; a different rating in the e-reader's very first sending has no date and gives way to the one typed on the site: `{ "set": 5, "was": 3 }`. The list does not need confirming: the next `PUT /device/reviews` does it.
- The review text never comes back to the e-reader.

## Elzevir identifier

Each book has a UUID, written as `urn:elzevir:<uuid>`:

- **EPUB**: an additional `dc:identifier`, last in the metadata. The package's `unique-identifier` and the ISBN are never changed: embedded fonts may be obfuscated with the former.
- **CBZ**: a comment at the end of `ComicInfo.xml`, which has no field for it.

**It proves nothing**: any file can carry any identifier. Elzevir only uses it to report a probable duplicate (`probable_duplicate` when a book is added, and the Duplicates page of the web app), never to merge or replace by itself.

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

## Fonts

Each account can upload fonts in Settings → E-reader → Fonts: TrueType (`.ttf`) and OpenType (`.otf`), 10 MB each, 40 fonts and 100 MB in total. `GET /device/fonts` returns the ones of the account, and only those:

```json
{
  "format": 1,
  "fonts": [
    { "id": 12, "name": "My-Font.ttf", "family": "My Font", "style": "Regular", "size": 67524, "sha256": "97b981d3…" }
  ]
}
```

- `name` only holds letters, digits, `-` and `_`, 60 characters at most, then `.ttf` or `.otf` according to the content. Two fonts can have the same name; `sha256` tells them apart.
- `family`, `style` (since 1.5.0): the names written in the font, as the web app shows them, for a font the e-reader cannot open. Display only: any character may appear.
- `GET /device/fonts/:id` returns the file (`application/octet-stream`), `404` if the account does not have it.
- A font missing from the list was deleted: the plugin removes it if it installed it.
- The server checks the signature, the table directory and the name table, nothing more. **A font it accepts may still be damaged**: open it in a separate process before installing it, since KOReader opens every font it finds.
- An older server answers `404`, or `200` with the web app's HTML page: change nothing unless the answer is JSON with `format: 1`.

Full rules: [`SPEC-POLICES.md`](SPEC-POLICES.md) (French).

## Temporary passwords

While an account still has the temporary password set by an administrator, the server refuses the sync key, the catalog, the backups, the inventory, the confirmations, the sent books and the fonts (403). The user has to choose a password in the web app first. Progress sync keeps working on an e-reader that is already set up, since the sync key does not change; its catalog, backups and inventory need the new password. A [paired](#pairing-with-a-code) e-reader loses its access altogether, reading progress included, and has to be paired again.
