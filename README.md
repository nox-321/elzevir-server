<p align="center"><img src="docs/icon.svg" alt="Elzevir" width="128" height="128"></p>

# Elzevir

A self-hosted library of EPUB books and CBZ comics for e-readers running [KOReader](https://koreader.rocks). Manage your books in the browser, send them to the e-reader over Wi-Fi, and keep your reading progress in sync: no cable, no proprietary cloud.

![The library, in grid view](docs/screenshots/library.png)

## Features

- **Library**: covers, series, shelves, genres and tags, automatic shelves, reading states, search and filters, trash. On desktop and mobile, light or dark.
- **Clean metadata**: edit the details, or look them up on Open Library and Google Books. Changes are written into the EPUB itself, one book or many at a time. For comics, details come from `ComicInfo.xml` or the file name, and corrections are written back to `ComicInfo.xml` without touching the pages.
- **Send to e-reader**: flag a book, and it is downloaded at the next sync (OPDS catalog). With several paired e-readers, choose which ones receive it.
- **The whole library on the e-reader**: browse, search and ask for any book from KOReader (companion plugin 1.6.1 or later).
- **Progress sync**: the e-reader reports where you are (kosync), and the web reader picks up from there, and the other way round.
- **On a phone or tablet**: install the site as an application and keep books to read offline; the position is synced when you are back online. On Android, share EPUB and CBZ files to it from other applications.
- **Highlights and statistics**: passages highlighted on the e-reader or in the web reader, on both sides, with search and Markdown export; time read, reading calendar, time per book and books finished. Private to each account.
- **Duplicates and missing volumes**: books that seem to be the same are listed, and you choose which to keep: reading data from both is combined. Series show the volumes you are missing.
- **Ratings, reviews and a reading goal**: rate and review your books, on the site or on the e-reader (companion plugin 1.6.0 or later), and set a number of books to finish in the year. Private to each account.
- **Fonts on the e-reader**: upload your own fonts, and the companion plugin installs them in KOReader.
- **Corrections made on the e-reader**: a title, an author or a series changed in KOReader is suggested in the web app, where you accept or ignore it (companion plugin 1.6.0 or later).
- **E-reader settings backups**: the companion plugin saves your KOReader settings on the server, without passwords. The web app lists them, where you can name, pin, download or delete them, and the plugin restores them.
- **Pairing with a code**: connect an e-reader by entering in the web app the code it shows, without typing a password on it. Each e-reader gets its own access, which you can revoke (companion plugin 1.5.0 or later).
- **Backup of the whole server**: an administrator downloads everything in one zip file, settings and modules included, or schedules automatic copies.
- **Security**: hashed passwords, a limit on sign-in attempts, and a companion plugin that checks your server's certificate (1.6.3 or later). Serve it over HTTPS.
- **Web reader**: table of contents, text size, paginated or scrolled.
- **Several accounts**: separate libraries, where you share books with everyone or with the accounts you choose, or one common library.
- **Books from other programs**: a script can [send books](docs/PROVIDER-API.md) with a token that does nothing else, and optional [modules](docs/MODULES.md) can fetch them from inside the server, on their own or from a search panel in the settings.
- **English and French**, and [open to other languages](docs/TRANSLATING.md).

EPUB (100 MB at most) and CBZ (300 MB) only. DRM-protected books do not open in the web reader.

| Book details | Web reader |
|---|---|
| ![Details of a book, with its progress and the e-readers it is on](docs/screenshots/book.png) | ![The web reader, in the dark theme](docs/screenshots/reader.png) |

| Highlights | Statistics |
|---|---|
| ![Highlights and notes sent by the e-reader, in the dark theme](docs/screenshots/highlights.png) | ![Time read, reading goal and reading calendar](docs/screenshots/statistics.png) |

| Your e-readers and their settings backups | Pairing with a code |
|---|---|
| ![An e-reader's contents and settings backups](docs/screenshots/settings.png) | ![Entering the code shown by the e-reader, and the paired e-readers](docs/screenshots/pairing.png) |

| Choosing which e-readers receive a book | Library, dark theme |
|---|---|
| ![Details of a book, with the menu of e-readers: received on one, waiting for the other](docs/screenshots/send.png) | ![The library, in the dark theme](docs/screenshots/library-dark.png) |

| Changes made on the e-reader, to accept or ignore | Duplicates |
|---|---|
| ![A title, a series and authors changed on the e-reader, each with Accept and Ignore](docs/screenshots/corrections.png) | ![Two books with the same title and author, and the choice of the one to keep](docs/screenshots/duplicates.png) |

| On a phone | Installing it | Books kept offline |
|---|---|---|
| <img src="docs/screenshots/mobile.png" alt="The library on a phone, in the dark theme" width="240"> | <img src="docs/screenshots/install.png" alt="The three steps to install Elzevir on an iPhone" width="240"> | <img src="docs/screenshots/offline.png" alt="The books kept on the phone, in the dark theme" width="240"> |

## Quick start

With Docker:

```bash
git clone https://github.com/nox-321/elzevir-server.git
cd elzevir-server
cp .env.example .env    # set ADMIN_PASSWORD (12 characters minimum)
docker compose up -d
```

Open `http://localhost:3000` and log in as `admin`: a short **Getting started** guide shows what to do first. The catalog and e-reader messages are in French by default: set `DEFAULT_LANGUAGE=en` in `.env` for English.

To connect an e-reader, put an HTTPS reverse proxy in front of the server: the OPDS catalog refuses plain HTTP. [Installing the server](docs/INSTALL.md) covers it step by step, with backups and updates.

## On the e-reader: use the companion plugin

**[elzevir-companion](https://github.com/nox-321/elzevir-companion) is strongly recommended.** This KOReader plugin sets up the catalog and progress sync with a code typed in the web app, and adds:

- **Sync now**, to download the flagged books, or an automatic sync;
- one settings window, which can also be opened from the SimpleUI home screen;
- the list of books on each e-reader, shown in the web library;
- sending books from the e-reader to the library;
- highlights and reading time, sent at each sync;
- your shelves as KOReader collections, and the read books, ratings and highlights of the site;
- suggesting in the web app the details you corrected on the e-reader;
- installing the fonts uploaded in the web app;
- status bars at the top and bottom of the page, with presets, a live preview and the items you choose;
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
