# Elzevir guide

The details behind the [README](../README.md): every feature, the configuration, accounts, sharing, e-readers and development.

A self-hosted library of EPUB books and CBZ comics with an **OPDS** catalog and reading-progress sync (**kosync**) for e-readers running **KOReader**.

## Why

Vivlio e-readers cannot read an OPDS catalog, and the My Vivlio cloud has no public API. With KOReader, the e-reader downloads its books over Wi-Fi and sends its progress back: no cable, no proprietary cloud.

The web interface is available in French and English; more languages can be added with translation files ([how to translate](TRANSLATING.md)).

## Features

### Web library

- **Getting started**: on a new, empty library, the administrator sees three steps: add a book, pair an e-reader, install Elzevir on a phone. Each ticks itself once done. The guide can be folded; **Hide** removes it for good from that account, and Settings → Library brings it back. Other accounts, and libraries that already had books, do not see it.
- Separate accounts: each user only sees their own books, plus the ones others choose to **share**, with all accounts or with chosen ones, for one book or a whole selection. Or one **common library** for everyone (`LIBRARY_MODE=shared`).
- **Duplicates are stored once**: a file another account already has joins your library without a second copy. States, shelves, progress, trash and e-reader flags stay personal; the book's details are common, so a correction applies to every account that sees the book.
- **Account management** for administrators, in Settings → Accounts: create accounts, reset passwords, change roles, delete accounts (the books nobody else has are taken over or erased).
- EPUB upload with cover extraction. Metadata (title, authors, series, volume, language, ISBN…) is **written into the file**.
- **Elzevir identifier**: each book has its own, written into its file the next time it is corrected, next to the ISBN and the other identifiers, which do not change. When an added file carries the identifier of a book you already have, Elzevir reports a **probable duplicate**; nothing is [merged](#duplicates) by itself. An administrator can [write it in all the files](#marking-the-library) at once.
- **[Duplicates](#duplicates)**: books that seem to be the same, to merge or to keep apart.
- **Missing volumes**: when the library is filtered by series, the whole numbers missing between 1 and your last volume, also counted in the list of series. **Ignore** hides them; a gap that appears later, further in the series, is announced again.
- **CBZ comics**, 300 MB at most: the cover is the first page, and the details come from `ComicInfo.xml` (title, series, volume, authors, summary, language, reading direction…) or, failing that, from the file name (`Series - 03 - Title.cbz`). Corrections are **written into the file**: a new `ComicInfo.xml` is added at the end, the pages are neither moved nor recompressed, and fields Elzevir does not know are kept. Going back to the original details gives back the original file, byte for byte. As with an EPUB, the e-reader gets the corrected file only once you flag the book again. KOReader itself does not show `ComicInfo.xml` details (checked with 2026.07.1); other comic readers do.
- **Metadata lookup** on Open Library and Google Books, with a confidence score and field-by-field approval. EPUB only.
- **Genres and tags**: read from the files (`dc:subject` of an EPUB, `Genre` and `Tags` of `ComicInfo.xml`), shown on the book, editable, searchable, and usable as a filter. Changes are written into the file like any other correction: only the subjects you add, remove or rewrite are touched. After the update to 1.6.1, the server reads the tags of existing books in the background, without modifying any file.
- **Automatic shelves**: a shelf can fill itself with a rule: any of some tags, an author, a series, a language, a state, a format, a minimum rating. A book must match every criterion given. It is kept up to date by itself, and cannot be arranged by hand.
- **Change several books at once**: select books, then **Edit**: author, series, language, tags to add or remove. The server does it in the background, one book after the other, each written as safely as a single correction; you can leave the page, stop and resume, also after a server restart. Books it could not change are left untouched and listed.
- "To read", "reading", "read" and "archived" states, shelves, multi-selection, trash.
- List or grid view, light and dark themes, mobile and desktop.
- **Web reader**: table of contents, text size, paginated or scrolled, resume where you left off. Scripts embedded in books are blocked.
- **Highlighting in the web reader** (EPUB, except fixed-layout books): select a passage and pick a color, or the pencil to add a note. Tap a highlight to change its note or color, or to delete it; the quote button lists those of the book, the e-reader's included, and goes to them. The book file itself is never changed.
  ![Choosing the color of a highlight in the web reader](screenshots/web-highlight.png)
- **Installation on a phone or tablet**: over HTTPS, the library offers to install Elzevir as an application, with an icon and in full screen. On Android, **Install** opens the browser's own window, or shows where to find it in the browser's menu; on an iPhone or iPad, the three steps are explained. "×" hides the offer for 30 days; Settings → Library → Application always has it, along with the number and size of the books kept offline. On an iPhone or iPad, log in again in the application: it does not share Safari's session.
- **Share to Elzevir** (Android, installed application, Chrome and similar browsers): share EPUB or CBZ files from another application, choose Elzevir, check the list, then **Add**. Nothing is sent to the server before that, and the limits are those of any upload. If the session has expired, or without a connection, the files wait on the phone, for an hour at most; logging out erases them. If the application was installed before this feature existed, Android offers Elzevir in its share menu only once the browser has updated the application, which can take a few days; reinstalling it does it at once. An application that does not give the type of the file (EPUB or CBZ) does not list Elzevir: use **Add books**.
- **Offline reading**: **Keep offline**, in a book's details or its "⋯" menu, copies the book to this device; EPUB and CBZ. Without a connection, the application opens on the list of these books. Your position is kept on the device and sent when the server answers again, dated from when you were reading: it never replaces a more recent position of an e-reader or another browser. A correction, a deletion or the end of a share is applied to the copies the next time you open the site.
  - The list, with sizes, is in Settings → Library → Offline reading.
  - Logging out erases everything from the device. If the session expires or is closed elsewhere, the books are erased too the next time the site is opened online; positions not yet sent wait for the same account to log in again.
  - It needs HTTPS (or `localhost`) and a window that is not private. On an iPhone or iPad, install the application first and keep the books from it: it does not share its storage with Safari. The browser may erase the copies if the device runs out of space.
  - Highlights can be read offline, but adding or changing one needs the server.
- **Comics in the web reader**: one page at a time, fetched from the server as you read, so the whole file is never downloaded. Fit to width or height, left to right or right to left (from `ComicInfo.xml`, or chosen for each book in that browser), next page loaded ahead. Turn pages with a tap on either side, a swipe, the keyboard or the page slider.
- Your **e-reader backups**: name, pin, download or delete them. A pinned backup is never deleted automatically (10 at most per account).
- **On the e-reader**: markers, filters and book details tell the books waiting to be sent (**To send**) from those already **On the e-reader**, as of its last inventory. A book downloaded since then counts as being there; without the companion plugin there is no inventory, so every downloaded book does.
- **Highlights**: the passages you highlight and the notes you take on the e-reader or in the web reader, by book, with search and Markdown export; the first ones also appear in the book's details.
- **Statistics**: time read, calendar of reading days, time per book and books finished, year by year, as measured by the e-reader. The review of the year adds the months and the authors read.
- **Reading goal**: a number of books to finish in the year, with your progress. A finished book counts wherever it was read.
- **Rating and review**: from 1 to 5 stars, and a free text, in the book's details. Only you can see them, even for a shared book. The library can be filtered and sorted by rating. With version 1.6.0 of the companion plugin, those written in KOReader arrive at each sync; since 1.6.1, a rating given on the site goes back to the e-reader, a review never does. The first time an e-reader sends them, what you already wrote on the site is kept, and your rating replaces the one on the e-reader; afterwards, the latest change wins. Removing one on the e-reader never erases one typed on the site.

### E-reader

- **The whole library on the e-reader** (companion plugin 1.6.1 or later): browse and search all your books, series and shelves from KOReader, and ask for a book: it is sent to that e-reader.
- **OPDS 1.2** catalog: recent additions, series, authors, states.
- **Send to e-reader**: flagged books are downloaded at the next sync, then unflagged. Until then, **Cancel sending** unflags the book; once it is on the e-reader, **Send again to e-reader** downloads it anew. If no e-reader has ever connected to the account, the web app says so and links to the pairing, without preventing anything. An interrupted comic (CBZ) resumes where it stopped, unless it was corrected in the meantime (companion plugin 1.2.1 or later).
- **One e-reader among several**: with two e-readers or more [paired with a code](#e-reader), **Send to e-reader** opens the list of your e-readers, from a book's details, its "⋯" menu or a selection of several books. Check the ones you want, then send to all of them at once; your last choice is checked next time. Checking them all means "all e-readers". The button on each line acts on that e-reader alone: send, send again, or cancel while it is waiting. For a single book, each line also says when it was received, since when it is waiting, or that it was never sent (sendings before 1.5.2 are not known per e-reader). A long press on "⋯" sends to the last choice at once. An e-reader set up with the password only receives what is sent to all, for up to 30 days, and does not appear in the list. Revoking an e-reader, or changing the password, cancels what was waiting for it.
- **Next volume, automatically** (off by default, per account: Settings → E-reader): when you finish a book in a series, on the e-reader, in the web reader or by hand, the next volume is flagged for the e-reader you finished it on if it is paired, or for all of them. Nothing happens if it is missing (after volume 2, volume 4 is not sent instead of 3), already started, finished or archived, or already on that e-reader (on any of them, if the book was not finished on a paired one). This is done once per finished book: if you unflag the next volume, it stays unflagged.
- **Progress sync** (kosync): the e-reader reports its position and Elzevir derives the book's state. The web reader picks it up at the same passage, and KOReader offers to go to the place you reached in the browser, according to its own sync settings. For an EPUB, the position is converted and checked against the text at the top of the page, which is looked for in the book if needed; when the place is not certain, nothing is sent to KOReader, and the web reader falls back on the percentage. The companion plugin (1.6.1 or later) exchanges that text and finds more of these places.
- **Pairing with a code**: Settings → E-reader → Pair an e-reader. The e-reader receives its own access to the catalog, the companion plugin's data and progress sync, never to the web app. Paired e-readers are listed there and can be revoked (20 at most per account).
- **Rename or forget an e-reader**: Settings → My e-readers. The name chosen there replaces the one the e-reader sends. **Forget** revokes its access and erases its pending sends and its inventory; its backups, highlights and reading time are kept, and nothing is deleted from it. An e-reader set up with the password reappears at its next sync.
- **Settings backups**: stores the KOReader settings sent by the [companion plugin](#companion-plugin), without passwords.
- **Inventory**: the companion plugin reports which books are on the e-reader, as fingerprints only (no title or file name). Nothing is sent or deleted as a result.
- **Highlights and reading time**: sent by the companion plugin (1.2.1 or later) at each sync. Removing a highlight there removes it here; removing the book does not. Several e-readers do not erase each other. Only you can see them, even for a shared book.
- **Shelves, read books and ratings on the e-reader** (companion plugin 1.6.1 or later): your shelves, automatic ones included, become KOReader collections holding the books that are on that e-reader. Only the collections made by Elzevir are ever changed. A book marked as read here, or finished in the web reader, is marked as finished there, and a rating given here is carried over, unless the e-reader has a more recent value. Each can be turned off in Settings → My e-readers.
- **Highlights from the web reader to the e-reader** (companion plugin 1.6.1 or later): those you add, change or delete in the browser are applied when you open the book on the e-reader. If a highlight was changed on the e-reader in the meantime, its version is kept. Deleting on the e-reader a highlight made in the browser keeps it here, and it is not sent to that e-reader again. A passage whose place in KOReader is not certain stays on the site. Turn it off in Settings → My e-readers.
- **Corrections made on the e-reader**: title, authors, series, volume, language and summary changed in KOReader's "Book information" are sent by the companion plugin (1.6.0 or later) and listed under **Changes made on e-readers**, from a banner in the library or Settings → My e-readers. Each shows the current value and the new one: **Accept** corrects the book as if you had done it on the site, **Ignore** drops it, and the same value is not suggested again. Nothing is replaced without your consent, and going back to the original value on the e-reader withdraws the suggestion. You need the right to edit the book. Covers are not concerned.
- **Books sent from the e-reader**: EPUB (100 MB at most) and CBZ (300 MB) files missing from the library can be added from the e-reader, one by one, on request. CBZ files need version 1.2.0 of the companion plugin. A book you deleted from the library does not come back this way.
- **Fonts**: TrueType and OpenType files uploaded in Settings → E-reader → Fonts are installed in KOReader at the next sync by the companion plugin (1.4.2 or later), and removed from it once deleted here. 10 MB per file, 40 fonts and 100 MB per account, visible to that account only. Check that the license of the font allows it. The web reader does not use them.

### Books from other programs

- **[Provider API](PROVIDER-API.md)**: a script or another application adds books with an upload token, created in Settings → Sending books. A token can do nothing else and can be revoked at any time.
- **[Modules](MODULES.md)** (off by default, `MODULES_ENABLED=true`): programs installed by an administrator as zip files, which run inside the server and add books by themselves, or show administrators a panel in Settings → Modules where they search for a book and add it. A panel can have its own entry in the menu, off by default. They have no isolation: only install those whose code you know.
- A book you deleted for good does not come back either way.

### Limitations

- EPUB (100 MB at most) and CBZ (300 MB) only, no format conversion. A CBR (RAR) has to be converted to CBZ first.
- The web reader shows comics one page at a time, without double-page view. If KOReader counts a different number of pages (hidden macOS files, image formats Elzevir does not show), the shared position is approximate.
- Some CBZ files cannot be changed safely (ZIP64, archive comment, data before or after the archive, or a corrected file that would exceed 300 MB). Corrections then stay in Elzevir, and the book's page says so.
- A CBZ is refused if it holds more than 5,000 files, more than 1 GB once unpacked, an encrypted file, or mostly files other than JPEG, PNG, WebP and GIF images.
- Books imported before duplicate detection and corrected since may not be recognized, and are then stored twice.
- A volume number corrected on the e-reader is only suggested if the book has a series, there or in Elzevir.
- The inventory dates from the e-reader's last report. A file changed outside Elzevir is not recognized; nor is an original file uploaded before this was tracked, until it is sent again.
- Reading time comes from KOReader's own statistics: nothing if they are disabled, and reading in the browser is not counted. Books finished before this feature existed are dated from their last reading day.
- On a phone, the trash is reached from the settings.
- DRM-protected books (including LCP) do not open in the web reader.
- Nothing is sent to the My Vivlio cloud.

## Running the server

```bash
cp .env.example .env    # set ADMIN_PASSWORD (12 characters minimum)
docker compose up -d
```

In production, put an HTTPS reverse proxy in front: OPDS, backups, inventory, highlights, statistics and books sent from the e-reader require it. Step by step: [`INSTALL.md`](INSTALL.md); in more depth, in French: [`DEPLOY.md`](DEPLOY.md).

| Variable | Purpose |
|---|---|
| `ADMIN_USER`, `ADMIN_PASSWORD` | account created on first start |
| `DATA_DIR` | database, books, covers and fonts (`/data` in Docker, **back it up**) |
| `BACKUP_DIR` | folder of the automatic copies of the server (`DATA_DIR/backups` by default) |
| `TRUST_PROXY` | number of proxies in front of the app (1 behind Traefik, **0 without a proxy**: see [Who can reach port 3000](INSTALL.md#who-can-reach-port-3000)) |
| `DEFAULT_LANGUAGE` | `fr` (default) or `en`: OPDS catalog and e-reader messages, for accounts whose language is set to automatic |
| `LIBRARY_MODE` | `private` (default): separate libraries, sharing book by book. `shared`: one library for all accounts. See [Sharing](#sharing) |
| `MODULES_ENABLED` | `false` (default) or `true`: allows [modules](MODULES.md), code that runs inside the server |
| `GOOGLE_BOOKS_API_KEY` | optional; without it, only Open Library is queried |

`ADMIN_USER` and `ADMIN_PASSWORD` are only read while the database has no account: changing or deleting that account later is never undone by a restart. Once the account exists, remove both from the environment ([how](INSTALL.md#remove-the-initial-password)).

### Accounts

An administrator creates the other accounts in Settings → Accounts. Elzevir generates a **temporary password**, shown once; the user has to replace it at first login, and the OPDS catalog, backups and inventory refuse it until then. Resetting a password works the same way and closes the user's sessions. The e-reader keeps syncing progress (its sync key is unchanged), but its OPDS catalog needs the new password. E-readers [paired with a code](COMPANION.md#pairing-with-a-code) lose their access whenever the password is changed or reset, and have to be paired again.

Nobody can reset, demote or delete their own account from that screen, so at least one administrator always remains.

### Server backup

Administrators find it in Settings → Server backup:

- **Download a backup**: the whole server in one zip file, made while it runs, after confirming the password. "Without the book files" is much smaller, but books cannot be restored from it.
- **Automatic copy**: off by default, daily or weekly, with the number of copies to keep (3 by default). They go to `BACKUP_DIR`; on the same disk as the data, they do not protect against losing that disk.

- Before [marking the library](#marking-the-library), download a complete one.

The file contains the password hashes and the modules' secrets: keep it safe. Restoring is done from the command line, see [`INSTALL.md`](INSTALL.md#backup-and-restore).

### Duplicates

Settings → Library → **Duplicates**, or the banner in the library, which counts the books concerned, lists the books you see that have the same Elzevir identifier, the same ISBN, or the same title and an author in common (case, accents and punctuation aside). Two different volumes of a series are never brought together by title or ISBN. **Nothing is merged without your approval.**

- **Merge**: choose the book to keep. The other goes to the trash, after confirmation. With three books or more, untick those that are something else. A book with the same ISBN but a clearly different title is pointed out and left unticked: some publishers reuse an ISBN. Tick it if it really is the same book.
- What you have on both is combined on the book you keep: the most advanced state and position, highlights, reading time, shelves, pending sends, the latest rating. Two different reviews are put one after the other. For the other accounts that had the discarded book in a common library, the same applies.
- **E-readers download nothing again.** A copy of the discarded book that stays on an e-reader is still recognized as the book you keep. If the two files differ, positions are not exchanged between them, since they would not point to the same place: the site shows the most advanced one.
- A book received from another account, or that another account also shares, can be kept but not discarded. If the discarded book was shared, the one you keep becomes shared.
- Restoring the discarded book from the trash gives it back its own files, but does not undo what was combined.
- **Not duplicates**: these books are no longer suggested together, for your account.

### Marking the library

Settings → Library → **Mark the library** (administrators) writes each book's Elzevir identifier into its file, so that it can still be recognized after another program has changed it. This is optional: books get it anyway the next time they are corrected.

- **It rewrites the files of the library.** Download a complete backup first: the panel offers it.
- Each file is checked, rewritten next to the original, checked again, and only then put in its place. In an EPUB, only the package file (OPF) changes. In a CBZ, a new `ComicInfo.xml` is added at the end and the pages are not touched. Stopping, a power cut or a full disk leaves every book whole, and marking resumes where it stopped.
- Damaged files, and those that cannot be changed safely, are left as they are and listed with the reason.
- **E-readers download nothing again.** Their copies stay recognized, with their progress, highlights and reading time.
- The server can be used meanwhile. Marking pauses while a server backup runs.

### Sharing

| | `private`, own book | `private`, book shared by someone else | `shared` |
|---|---|---|---|
| Read, send to the e-reader, shelves, state | yes | yes | yes |
| Edit the details | yes | no | yes |
| Share with all accounts, chosen ones, or nobody | yes | no | — |
| Delete | removes it from your library | no | whoever added it, or an administrator: removed for everyone |

In `private` mode, **Share…** on a book, or on a selection, offers nobody, all accounts on the server, or the accounts you choose: to choose, every account sees the names of the others. A book shared with chosen accounts exists for them only, everywhere: site, catalog, e-reader, covers and files. A book shared with everyone also appears for accounts created later. The accounts chosen are kept while the book is in the trash, and forgotten once it is erased.

![Sharing a book with chosen accounts](screenshots/share.png)

States, shelves and progress always stay personal. When a book is no longer shared, it disappears for the others; their progress and shelves come back if it is shared again. In `private` mode, administrators do not see other people's private books.

The mode can be changed both ways at any time (restart required) without losing anything: it only changes what is visible. Switching to `shared` immediately shows every private book to all accounts.

The full list of variables is in [`.env.example`](../.env.example).

## Setting up the e-reader

Any e-reader running KOReader works with its built-in OPDS and "Progress sync" plugins: the addresses, the sync key and the steps are in the web app, under Settings.

### Companion plugin

[**elzevir-companion**](https://github.com/nox-321/elzevir-companion) is an optional KOReader plugin that adds an "Elzevir" menu: catalog and progress sync set up in one step, "Sync now", simplified menus, an optional top bar while reading, backup and restore of the KOReader settings, the inventory of the books on the e-reader, your highlights and reading time, and your fonts. Installation is described in its repository.

It uses the server's login and sync key, or [pairing with a code](COMPANION.md#pairing-with-a-code) (`/device/pair`), the `/opds/recent` feed, kosync, `/device/info`, `/device/backups`, `/device/inventory`, `/device/annotations`, `/device/statistics`, `/device/reviews`, `/device/received`, `/device/books` and `/device/fonts`, `/device/library` and `/device/positions`: see [`COMPANION.md`](COMPANION.md).

## Development

Node.js 22. React + Vite frontend, Express 5 backend, SQLite database, all in TypeScript.

```bash
npm ci
npm run dev:server
npm run dev:web
npm test
npm run typecheck
```

The version shown at the bottom of Settings comes from `server/package.json`. It is the version of the companion plugin released along with it: change it in all three `package.json` files at each release, then run `npm install --package-lock-only`.

## Documentation

- [`INSTALL.md`](INSTALL.md): installing, backing up and updating the server.
- [`DEPLOY.md`](DEPLOY.md) (French): deployment with Dokploy, in detail.
- [`COMPANION.md`](COMPANION.md): what the server provides to the KOReader plugin.
- [`PROVIDER-API.md`](PROVIDER-API.md): sending a book from another program.
- [`MODULES.md`](MODULES.md): installing and writing modules.
- [`TRANSLATING.md`](TRANSLATING.md): adding a language.
- [`docs/`](./): the `SPEC-*.md` files (French), one per feature, written before development. They describe the intent at that time; the code is authoritative. The migrations 001 to 014 they mention are now merged into `001_init.sql`: **number a new migration after the last one in `server/src/migrations/`** (015 at least), and never change one that has been released.

## License

Elzevir is licensed under the GNU Affero General Public License, version 3 only ([`LICENSE`](../LICENSE)). The bundled `foliate-js` reading engine is MIT licensed, and the zip.js it includes is BSD-3-Clause ([provenance](../web/vendor/foliate-js/PROVENANCE.md)). What the web reader knows of KOReader's positions (`web/src/reader/xpointer.ts`) was partly taken from [Readest](https://github.com/readest/readest), also under the AGPL-3.0.
