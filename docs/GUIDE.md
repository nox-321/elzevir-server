# Elzevir guide

The details behind the [README](../README.md): every feature, the configuration, accounts, sharing, e-readers and development.

A self-hosted EPUB library with an **OPDS** catalog and reading-progress sync (**kosync**) for e-readers running **KOReader**.

## Why

Vivlio e-readers cannot read an OPDS catalog, and the My Vivlio cloud has no public API. With KOReader, the e-reader downloads its books over Wi-Fi and sends its progress back: no cable, no proprietary cloud.

The web interface is available in French and English; more languages can be added with translation files ([how to translate](TRANSLATING.md)).

## Features

### Web library

- Separate accounts: each user only sees their own books, plus the ones others choose to **share**, book by book, with all accounts. Or one **common library** for everyone (`LIBRARY_MODE=shared`).
- **Duplicates are stored once**: a file another account already has joins your library without a second copy. States, shelves, progress, trash and e-reader flags stay personal; the book's details are common, so a correction applies to every account that sees the book.
- **Account management** for administrators, in Settings → Accounts: create accounts, reset passwords, change roles, delete accounts (the books nobody else has are taken over or erased).
- EPUB upload with cover extraction. Metadata (title, authors, series, volume, language, ISBN…) is **written into the file**.
- **Metadata lookup** on Open Library and Google Books, with a confidence score and field-by-field approval.
- "To read", "reading", "read" and "archived" states, shelves, multi-selection, trash.
- List or grid view, light and dark themes, mobile and desktop.
- **Web reader**: table of contents, text size, paginated or scrolled, resume where you left off. Scripts embedded in books are blocked.
- View of your **e-reader backups**.
- **On the e-reader**: marker, filter and book details show which books are actually on each e-reader, as of its last inventory.

### E-reader

- **OPDS 1.2** catalog: recent additions, series, authors, states.
- **Send to e-reader**: flagged books are downloaded at the next sync, then unflagged.
- **Progress sync** (kosync): the e-reader reports its position and Elzevir derives the book's state. The web reader picks it up; web positions are not sent to the e-reader.
- **Settings backups**: stores the KOReader settings sent by the [companion plugin](#companion-plugin), without passwords.
- **Inventory**: the companion plugin reports which books are on the e-reader, as fingerprints only (no title or file name). Nothing is sent or deleted as a result.
- **Books sent from the e-reader**: EPUB files missing from the library can be added from the e-reader, one by one, on request. A book you deleted from the library does not come back this way.

### Limitations

- EPUB only, no format conversion.
- Books imported before duplicate detection and corrected since may not be recognized, and are then stored twice.
- The inventory dates from the e-reader's last report. A file changed outside Elzevir is not recognized; nor is an original file uploaded before this was tracked, until it is sent again.
- DRM-protected books (including LCP) do not open in the web reader.
- Nothing is sent to the My Vivlio cloud.

## Running the server

```bash
cp .env.example .env    # set ADMIN_PASSWORD (12 characters minimum)
docker compose up -d
```

In production, put an HTTPS reverse proxy in front: OPDS, backups, inventory and books sent from the e-reader require it. Step by step: [`INSTALL.md`](INSTALL.md); in more depth, in French: [`DEPLOY.md`](DEPLOY.md).

| Variable | Purpose |
|---|---|
| `ADMIN_USER`, `ADMIN_PASSWORD` | account created on first start |
| `DATA_DIR` | database, books and covers (`/data` in Docker, **back it up**) |
| `TRUST_PROXY` | number of proxies in front of the app (1 behind Traefik) |
| `DEFAULT_LANGUAGE` | `fr` (default) or `en`: OPDS catalog and e-reader messages, for accounts whose language is set to automatic |
| `LIBRARY_MODE` | `private` (default): separate libraries, sharing book by book. `shared`: one library for all accounts. See [Sharing](#sharing) |
| `GOOGLE_BOOKS_API_KEY` | optional; without it, only Open Library is queried |

`ADMIN_USER` and `ADMIN_PASSWORD` are only read while the database has no account: changing or deleting that account later is never undone by a restart.

### Accounts

An administrator creates the other accounts in Settings → Accounts. Elzevir generates a **temporary password**, shown once; the user has to replace it at first login, and the OPDS catalog, backups and inventory refuse it until then. Resetting a password works the same way and closes the user's sessions. The e-reader keeps syncing progress (its sync key is unchanged), but its OPDS catalog needs the new password.

Nobody can reset, demote or delete their own account from that screen, so at least one administrator always remains.

### Sharing

| | `private`, own book | `private`, book shared by someone else | `shared` |
|---|---|---|---|
| Read, send to the e-reader, shelves, state | yes | yes | yes |
| Edit the details | yes | no | yes |
| Share / stop sharing | yes | no | — |
| Delete | removes it from your library | no | whoever added it, or an administrator: removed for everyone |

States, shelves and progress always stay personal. When a book is no longer shared, it disappears for the others; their progress and shelves come back if it is shared again. In `private` mode, administrators do not see other people's private books.

The mode can be changed both ways at any time (restart required) without losing anything: it only changes what is visible. Switching to `shared` immediately shows every private book to all accounts.

The full list of variables is in [`.env.example`](../.env.example).

## Setting up the e-reader

Any e-reader running KOReader works with its built-in OPDS and "Progress sync" plugins: the addresses, the sync key and the steps are in the web app, under Settings.

### Companion plugin

[**elzevir-companion**](https://github.com/nox-321/elzevir-companion) is an optional KOReader plugin that adds an "Elzevir" menu: catalog and progress sync set up in one step, "Sync now", simplified menus, an optional top bar while reading, backup and restore of the KOReader settings, and the inventory of the books on the e-reader. Installation is described in its repository.

It uses the server's login and sync key, the `/opds/recent` feed, kosync, `/device/backups`, `/device/inventory`, `/device/received` and `/device/books`: see [`COMPANION.md`](COMPANION.md).

## Development

Node.js 22. React + Vite frontend, Express 5 backend, SQLite database, all in TypeScript.

```bash
npm ci
npm run dev:server
npm run dev:web
npm test
npm run typecheck
```

## Documentation

- [`INSTALL.md`](INSTALL.md): installing, backing up and updating the server.
- [`DEPLOY.md`](DEPLOY.md) (French): deployment with Dokploy, in detail.
- [`COMPANION.md`](COMPANION.md): what the server provides to the KOReader plugin.
- [`TRANSLATING.md`](TRANSLATING.md): adding a language.
- [`docs/`](./): the `SPEC-*.md` files (French), one per feature, written before development. They describe the intent at that time; the code is authoritative. The migrations 001 to 014 they mention are now merged into `001_init.sql`: **the next migration is `015_….sql`**.

## License

Elzevir is licensed under the GNU Affero General Public License, version 3 only ([`LICENSE`](../LICENSE)). The bundled `foliate-js` reading engine is MIT licensed, and the zip.js it includes is BSD-3-Clause ([provenance](../web/vendor/foliate-js/PROVENANCE.md)).
