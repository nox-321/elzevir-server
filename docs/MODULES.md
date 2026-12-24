# Server modules

A module is a small program, installed as a zip file, that runs **inside the server**. The only type so far is the **book provider**: it finds books somewhere and adds them to the library of an account.

If your program can run elsewhere, the [provider API](PROVIDER-API.md) is safer: it only needs a token, which can do nothing but add books.

- [For administrators](#for-administrators): enabling, installing, what happens when a module fails.
- [Writing a module](#writing-a-module): the zip, the manifest, the interface.
- [Example](../examples/import-dossier/): import from a folder.

## For administrators

### The risk

**A module can do anything the server can**: read and change the database, the books, the password hashes and the environment variables, and use the network. There is no isolation. An endless loop or excessive memory use stops the whole server. **Only install modules whose code you know.**

Safeguards:

- **Off by default.** `MODULES_ENABLED=true` has to be set on the server, followed by a restart. A stolen administrator session is therefore not enough to run code on a server that does not use modules.
- Only an administrator can manage modules, and installing or updating one asks for the password again.
- The zip is checked before anything is written: size, paths leading out of its folder, links, encrypted entries. A refused zip has no effect, even on an earlier version of the module.
- A module that brings the server down is disabled at the next start.

Without `MODULES_ENABLED=true`, no module is installed or loaded, including those installed earlier. Removing the variable is also how to start without any module.

### Settings → Modules

1. **Install**: choose the zip and enter your password. The module arrives disabled; the account that receives the books is yours until you change it.
2. Fill in its settings, choose the recipient, then **Save and enable**.
3. The row shows the state and the last run. The log keeps the last 200 lines, which also go to the server's output as `[module:<id>]`.

**Updating**: install the new zip. The same `id` makes it an update: settings, recipient, data and state are kept, and the new version starts if the module was enabled. There is no automatic return to the old version if the new one fails; install the old zip again.

**Uninstalling** erases the module's code, settings, data and log. The books it added stay.

**Secrets** (passwords, tokens) are never sent back to the browser and are masked in the module's log. They are stored **unencrypted** in the database, and therefore in your backups, because the module needs them.

If the recipient's account is deleted, the module keeps running but can no longer add books until you choose another.

### When a module fails

| What happens | Consequence |
|---|---|
| A task throws an error | logged; the next run takes place as planned |
| The module does not load, or `start` fails or takes more than 15 seconds | shown as failed; the library is not affected; tried again at the next server start, or when you save its settings |
| The server stops abruptly while the module is starting or running a task, or within a minute of its start | module **disabled** at the next start |
| An error nobody handles comes from the module's code | the server stops, and the module is **disabled** at the next start |

The server has to be restarted by something, such as `restart: unless-stopped` with Docker. A server frozen by an endless loop does not stop by itself: restart it by hand.

A power cut or a `docker kill` at the wrong moment looks the same as a crash, so an innocent module can be disabled. Its row says so; just enable it again. A normal stop blames no one.

## Writing a module

### The zip

```
elzevir-module.json
index.js
…
```

Both files are **at the root** of the archive, not in a folder. `index.js` is an ES module, run by Node.js 22. Nothing is downloaded at installation: include your dependencies, either bundled into `index.js` or in `node_modules`.

Limits: 20 MB zipped, 100 MB unpacked, 5,000 files. Paths leading out of the folder, links and encrypted entries are refused. Everything is written as an ordinary file, without execute permission.

### The manifest

```json
{
  "id": "import-dossier",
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

| Field | Value |
|---|---|
| `id` | 1 to 40 lowercase letters, digits and hyphens, not starting with a hyphen. **Never change it**: it is what makes a new zip an update |
| `name` | 1 to 80 characters, shown in Settings |
| `version` | 1 to 40 characters, shown as is; versions are not compared |
| `api` | `1` |
| `type` | `"book-provider"` |
| `settings` | optional, 20 at most |

Each setting has a `key` (1 to 40 unaccented letters, digits or `_`, starting with a letter), a `label` (100 characters at most), a `type` (`text` or `secret`) and, optionally, `"required": true`. The server refuses to enable a module while a required setting is empty. Labels are shown as written: they are not translated. Unknown fields are ignored.

### The code

```js
export default {
  async start(ctx) {
    ctx.every(60, async () => {
      // Find a book, write it to ctx.tmpDir, then:
      const result = await ctx.addBook({ path, name: 'Title.epub' });
      // { status: 'added' | 'present', id } or { status: 'removed' }
    });
  },
  async stop() {},
};
```

- **`start(ctx)`** is called when the module is enabled, when its settings change, after an update and when the server starts. It has 15 seconds: do the actual work in a task. An error means that the module could not start.
- **`stop()`**, optional, is called if `start` succeeded, before the module is disabled, updated, restarted or uninstalled, and when the server stops. It has 5 seconds, as does the task being run. Close here what you opened (connections, your own timers). After that, `ctx.addBook` refuses everything.

Disabling a module and enabling it again may call `start` without reloading the file: reset any variable kept outside `start`.

### `ctx`

| Member | Role |
|---|---|
| `addBook({ path, name })` | adds an EPUB or a CBZ to the recipient's library, see below |
| `every(minutes, fn)` | runs `fn` once `start` has finished, then every `minutes` minutes. 5 minutes at least: a smaller number counts as 5. Never two runs of the same task at once: a run that is due while the previous one is still going is skipped |
| `settings` | the values entered, by key; an empty string if there is none. Read-only |
| `tmpDir` | folder for files being prepared, **emptied at each start** |
| `dataDir` | folder kept across restarts and updates, erased when the module is uninstalled |
| `log(message)` | adds a line to the module's log, 1,000 characters at most |

### `addBook`

The import is the same as from the website, and the results are those of the [provider API](PROVIDER-API.md#responses):

- `{ status: 'added', id }`: added;
- `{ status: 'present', id }`: the account already has it, possibly in its trash;
- `{ status: 'removed' }`: the account deleted it for good; it is not put back.

Adding the same file again is therefore safe.

- **The file is deleted**, whether it is accepted or refused. Always give a **copy**, placed in `ctx.tmpDir`. Any other location, a link (symbolic or hard) or a folder is refused with an error, and the file is left alone.
- `name` ends in `.epub` or `.cbz` and is used as the title if the book has none.
- EPUB: 100 MB at most. CBZ: 300 MB.

A refused file throws an error whose `status` tells why: `413` too large, `415` other extension, `422` invalid contents. Trying again is pointless until the file changes. `409` means that no recipient is chosen. Other errors have no `status` and may be temporary.

### Good habits

- **Never delete an original before `addBook` has answered.**
- Remember in `dataDir` what you have already handled, so as not to download it all at each run.
- `await` every promise. An error in a promise nobody waits for stops the server and gets the module disabled.
- Give network requests a timeout (`AbortSignal.timeout(30_000)`): a task that never ends is never run again.
- Do not block: long synchronous work freezes the whole server.
- Use only `ctx`, Node.js and your own dependencies. The server's internal files and database may change with any version.

### Trying it

[`examples/import-dossier`](../examples/import-dossier/) is a complete module, with the command that builds the zip. To try yours on a development server:

```bash
MODULES_ENABLED=true npm run dev:server
```

`npm run dev:server` also reads `.env`, at the root of the repository.

### Stability

`"api": 1` describes the interface above. Members may be added to it; an incompatible change will use another number, and the server refuses a module whose number it does not know.
