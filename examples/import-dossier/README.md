# Example module: import from a folder

Every 5 minutes, adds the EPUB and CBZ files found in a folder of the server, subfolders included, to the library of the account you choose. How modules work: [`docs/MODULES.md`](../../docs/MODULES.md).

## Build the zip

From this folder. `elzevir-module.json` and `index.js` must be **at the root** of the archive:

```bash
zip -r ../import-dossier.zip elzevir-module.json index.js
```

Without the `zip` command: `python3 -m zipfile -c ../import-dossier.zip elzevir-module.json index.js`.

## Install

1. Set `MODULES_ENABLED=true` on the server and restart it.
2. With Docker, mount the folder. Read-only is enough:

   ```yaml
       volumes:
         - elzevir-data:/data
         - /srv/inbox:/inbox:ro
   ```

   The server runs as user 1000, which must be able to read the files.
3. In Settings → Modules, install the zip, enter the folder **as the server sees it** (`/inbox`), choose the recipient, then enable the module.

## What happens to your files

**Nothing.** They are never changed, moved or deleted, whether the import succeeds or not. `ctx.addBook` deletes the file it is given, so the module gives it a copy.

- The module remembers the files it has handled (name, size, date) and does not copy them again. A file that changes is offered again.
- You may delete a file from the folder once it is in the library: the book stays.
- A file changed less than a minute ago waits for the next run, since it may still be being copied.
- A refused file (damaged, too large) is reported once in the module's log, and tried again only if it changes. After any other failure, it is tried again at the next run.
- A book you deleted from the library does not come back.
- Hidden files and symbolic links are ignored.
