# Server modules

A module is a small program, installed as a zip file, that runs **inside the server**. The only type so far is the **book provider**: it finds books somewhere and adds them to the library of an account.

If your program can run elsewhere, the [provider API](PROVIDER-API.md) is safer: it only needs a token, which can do nothing but add books.

- [For administrators](#for-administrators): enabling, installing, what happens when a module fails.
- [Writing a module](#writing-a-module): the zip, the manifest, the interface.
- [Routes and panel](#routes-and-panel-api-2): letting the administrator search and add books by hand (`"api": 2`).
- Examples: [import from a folder](../examples/import-dossier/), [search panel](../examples/book-provider/).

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

4. If the module has a **panel**, it appears under its row, with an **Open** button while the module is running. The books it adds go to the recipient chosen in step 2, whoever is using the panel. Only administrators can open it.
5. To open that panel from the menu, tick **Show in the menu**, with a label of 12 characters at most if the module's name is too long, then save. The entry appears after the application's own, for administrators only and only while the module is running. It opens the panel on a full page, at `/modules/<id>`. On a phone, the bar has room for one module; from two on, they are listed under **More**.

**Updating**: install the new zip. The same `id` makes it an update: settings, recipient, data and state are kept, and the new version starts if the module was enabled. There is no automatic return to the old version if the new one fails; install the old zip again.

**Uninstalling** erases the module's code, settings, data and log. The books it added stay.

**Secrets** (passwords, tokens) are never sent back to the browser and are masked in the module's log. They are stored **unencrypted** in the database, and therefore in your backups, because the module needs them.

If the recipient's account is deleted, the module keeps running but can no longer add books until you choose another.

### When a module fails

| What happens | Consequence |
|---|---|
| A task throws an error | logged; the next run takes place as planned |
| A request from its panel fails | the panel shows the error; the details are in the log |
| The module does not load, or `start` fails or takes more than 15 seconds | shown as failed; the library is not affected; tried again at the next server start, or when you save its settings |
| The server stops abruptly while the module is starting, running a task or answering a request, or within a minute of its start | module **disabled** at the next start |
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
| `api` | `1`, or `2` for [routes and a panel](#routes-and-panel-api-2) |
| `type` | `"book-provider"` |
| `settings` | optional, 20 at most |
| `ui` | optional, with `"api": 2`: see [Panel](#panel). Ignored with `"api": 1` |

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

## Routes and panel (`api: 2`)

With `"api": 2`, a module can also answer HTTP requests and show a page in Settings → Modules. Both are optional, both are reserved for administrators, and everything above still applies.

```json
{
  "id": "book-provider",
  "name": "Book provider",
  "version": "2.0.0",
  "api": 2,
  "type": "book-provider",
  "ui": { "title": "Find a book", "panel": "ui/panel.html" }
}
```

```js
export default {
  async start(ctx) {},
  routes(router, ctx) {
    router.get('/search', async (req) => ({ results: await search(req.query.q) }));
    router.post('/add', async (req) => download(ctx, req.body.id)); // ends with ctx.addBook
  },
};
```

### Routes

**`routes(router, ctx)`** is called once after each successful `start`, before the first task, and shares its 15 seconds. If it throws, the module has not started, and `stop` is called.

`router.get(path, handler)` and `router.post(path, handler)` answer at `/api/modules/<id>/runtime<path>`. A path starts with `/`; each segment is either fixed (unaccented letters, digits, `.`, `_`, `~`, `-`) or a parameter, `:name`. Matching is exact: case matters, and so does a slash at the end. The first declared route that matches wins, so declare `/books/new` before `/books/:id`. An invalid path or the same route twice is an error.

The handler receives `req`:

| Member | Contents |
|---|---|
| `method`, `path` | `'GET'` or `'POST'`; path within the module, as requested (still encoded) |
| `params` | the `:name` parameters, decoded |
| `query` | first value of each query parameter; `undefined` if absent |
| `body` | POST: the parsed JSON, 64 KB at most, sent as `application/json`; `null` if empty. GET: `null` |
| `user` | `{ id, username, role }`: the administrator making the request, **not the recipient** of the books |

Everything in it comes from the browser: check it, `body` being `null` included.

| The handler… | Response |
|---|---|
| returns a value | 200 and the value as JSON |
| returns `undefined` | 204 |
| throws an error whose `status` is 400 to 599 | that status and `{ "error": message }`; secrets are masked |
| throws anything else, or returns something JSON cannot hold | 500 and a general message; the stack goes to the module's log |
| takes more than 30 seconds (GET) or 5 minutes (POST) | 504 |

`ctx.addBook` errors have a `status`: let them through, and the panel gets a readable message in the account's language. Errors from an HTTP library may have one too (`401`, `404`…): catch them, or the panel will take them for Elzevir's own.

The server itself answers 401 or 403 (session, role, modules disabled), 404 (unknown module or route), 405, 409 (module not running), 413, 415 and 429, all as `{ "error": … }`.

- **A GET must not change anything**: a mere link can trigger it. Use POST for any action.
- **One POST at a time** per module; the next gets 429 with `Retry-After: 5`. This lasts until the handler really ends, even after a 504: a handler that never ends blocks every POST until the module is disabled or restarted. Tasks started with `ctx.every` are not covered and may call `addBook` at the same time.
- **A 504 cancels nothing**: the work goes on. If it fails later, the log says so.
- When the module stops, requests get 5 seconds to finish, then their client receives 409.
- A reverse proxy may give up before 5 minutes (60 seconds by default with nginx).

There is no access to the raw response: no streaming, no binary content.

### Panel

| Field | Value |
|---|---|
| `ui.title` | 1 to 40 characters, shown next to the **Open** button; also the title of the full page |
| `ui.panel` | an `.html` file of the zip, **in a subfolder**: everything in that folder can be downloaded by an administrator, so keep your code out of it |

The page is shown in an iframe, at `/api/modules/<id>/panel/`: under the module's row in Settings, or on a full page, edge to edge, when opened from the menu (server 1.4.1 or later). Leave your own margins, make it work from 320 px wide, and use `min-height: 100vh` on `body` to fill the height in both cases. Use relative addresses: `panel.js` for a file next to it, `../runtime/search` for a route.

- Files served: `.html`, `.js`, `.css`, `.svg`, `.png`, `.jpg`, `.webp`, `.woff2` and `.json`. Names starting with a dot and symbolic links are not.
- **No inline script and nothing from another site**, images included: the content security policy blocks them. To show a remote cover, have a route fetch it and return it as a `data:` address in its JSON; limit its size yourself.
- Forms: handle `submit` in your script with `preventDefault()`; an actual form submission is blocked.
- `?lang=` (`fr`, `en`…) and `?theme=` (`light` or `dark`) give the current display. The page is loaded again when either changes.
- After adding a book, tell the application:

  ```js
  window.parent.postMessage({ type: 'elzevir:reload' }, location.origin);
  ```

  Elzevir then refreshes the state of the modules. The library itself is read again each time it is opened. Show your own confirmation in the panel.

The iframe and its policy avoid mistakes; **they do not contain a malicious module**. The panel has the same origin as Elzevir and acts with the administrator's session.

## Good habits

- **Never delete an original before `addBook` has answered.**
- Remember in `dataDir` what you have already handled, so as not to download it all at each run.
- `await` every promise. An error in a promise nobody waits for stops the server and gets the module disabled.
- Give network requests a timeout (`AbortSignal.timeout(30_000)`): a task that never ends is never run again.
- Do not block: long synchronous work freezes the whole server.
- In a panel, write what comes from elsewhere with `textContent`, never `innerHTML`.
- Use only `ctx`, Node.js and your own dependencies. The server's internal files and database may change with any version.

## Trying it

[`examples/import-dossier`](../examples/import-dossier/) is a complete module, with the command that builds the zip; [`examples/book-provider`](../examples/book-provider/) is one with a panel, which needs no network. To try yours on a development server:

```bash
MODULES_ENABLED=true npm run dev:server
```

`npm run dev:server` also reads `.env`, at the root of the repository.

## Stability

`"api": 1` describes the interface without routes or panel, `"api": 2` all of it (server 1.4.0 or later). A module written for `1` works unchanged. Members may be added to either; an incompatible change will use another number, and the server refuses a module whose number it does not know.
