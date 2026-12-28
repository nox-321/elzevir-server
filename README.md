# Elzevir

A self-hosted library of EPUB books and CBZ comics for e-readers running [KOReader](https://koreader.rocks). Manage your books in the browser, send them to the e-reader over Wi-Fi, and keep your reading progress in sync: no cable, no proprietary cloud.

![The library, in grid view](docs/screenshots/library.png)

## Features

- **Library**: covers, series, shelves, reading states, search and filters, trash. On desktop and mobile, light or dark.
- **Clean metadata**: edit the details, or look them up on Open Library and Google Books. Changes are written into the EPUB itself. For comics, details come from `ComicInfo.xml` or the file name, and corrections are written back to `ComicInfo.xml` without touching the pages.
- **Send to e-reader**: flag a book, and it is downloaded at the next sync (OPDS catalog).
- **Progress sync**: the e-reader reports where you are (kosync), and the web reader picks up from there. For comics, it works both ways.
- **Highlights and statistics**: passages highlighted on the e-reader, with search and Markdown export; time read, reading calendar and books finished. Private to each account.
- **Fonts on the e-reader**: upload your own fonts, and the companion plugin installs them in KOReader.
- **E-reader settings backups**: the companion plugin saves your KOReader settings on the server, without passwords. The web app lists them, where you can name, pin, download or delete them, and the plugin restores them.
- **Pairing with a code**: connect an e-reader by entering in the web app the code it shows, without typing a password on it. Each e-reader gets its own access, which you can revoke (companion plugin 1.5.0 or later).
- **Backup of the whole server**: an administrator downloads everything in one zip file, settings and modules included, or schedules automatic copies.
- **Web reader**: table of contents, text size, paginated or scrolled.
- **Several accounts**: separate libraries with book-by-book sharing, or one common library.
- **Books from other programs**: a script can [send books](docs/PROVIDER-API.md) with a token that does nothing else, and optional [modules](docs/MODULES.md) can fetch them from inside the server, on their own or from a search panel in the settings.
- **English and French**, and [open to other languages](docs/TRANSLATING.md).

EPUB (100 MB at most) and CBZ (300 MB) only. DRM-protected books do not open in the web reader.

| Book details | Web reader |
|---|---|
| ![Details of a book, with its progress and the e-readers it is on](docs/screenshots/book.png) | ![The web reader, in the dark theme](docs/screenshots/reader.png) |

| Your e-readers, in the settings | On a phone |
|---|---|
| ![An e-reader's contents and settings backups](docs/screenshots/settings.png) | <img src="docs/screenshots/mobile.png" alt="The library on a phone, in the dark theme" width="240"> |

## Quick start

With Docker:

```bash
git clone https://github.com/nox-321/elzevir-server.git
cd elzevir-server
cp .env.example .env    # set ADMIN_PASSWORD (12 characters minimum)
docker compose up -d
```

Open `http://localhost:3000` and log in as `admin`. The catalog and e-reader messages are in French by default: set `DEFAULT_LANGUAGE=en` in `.env` for English.

To connect an e-reader, put an HTTPS reverse proxy in front of the server: the OPDS catalog refuses plain HTTP. [Installing the server](docs/INSTALL.md) covers it step by step, with backups and updates.

## On the e-reader: use the companion plugin

**[elzevir-companion](https://github.com/nox-321/elzevir-companion) is strongly recommended.** This KOReader plugin sets up the catalog and progress sync in one step, and adds:

- **Sync now**, to download the flagged books;
- the list of books on each e-reader, shown in the web library;
- sending books from the e-reader to the library;
- installing the fonts uploaded in the web app;
- status bars at the top and bottom of the page, with the items you choose;
- backup and restore of the KOReader settings.

Without it, KOReader's built-in OPDS and "Progress sync" plugins still work: the web app explains how to set them up, under Settings.

## Documentation

- [Installation](docs/INSTALL.md): Docker Compose, HTTPS, first login, backups, updates.
- [Guide](docs/GUIDE.md): all features and limitations, configuration, accounts, sharing, development.
- [Deployment](docs/DEPLOY.md) (French): Dokploy, accounts, library modes, known pitfalls.
- [Provider API](docs/PROVIDER-API.md): sending a book from another program.
- [Modules](docs/MODULES.md): installing one, writing one, and the risks.
- [Companion API](docs/COMPANION.md): what the server provides to the plugin.

## License

[AGPL-3.0-only](LICENSE). The bundled `foliate-js` reading engine keeps its own MIT license ([provenance](web/vendor/foliate-js/PROVENANCE.md)).
