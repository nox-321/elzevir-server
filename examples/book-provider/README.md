# Example module: search panel

Shows a panel in Settings → Modules where an administrator searches for a book and adds it to the library of the account chosen for the module. It is a starting point for your own (`"api": 2`): how it works is in [`docs/MODULES.md`](../../docs/MODULES.md#routes-and-panel-api-2).

**It uses no network and no real source.** The catalog is three made-up books, whose EPUB files are generated in memory.

| File | Role |
|---|---|
| `index.js` | the routes: `GET /search?q=` and `POST /add` |
| `ui/` | the panel, in French and English, light and dark |

## Build the zip

`elzevir-module.json` and `index.js` must be **at the root** of the archive:

```bash
cd examples/book-provider && zip -r ../book-provider.zip elzevir-module.json index.js ui
```

Without the `zip` command: `python3 -m zipfile -c ../book-provider.zip elzevir-module.json index.js ui`.

## Try it

1. Set `MODULES_ENABLED=true` on the server and restart it.
2. In Settings → Modules, install the zip, choose the recipient, then enable the module.
3. Under its row, select **Open**, search (an empty search lists all three books) and add one.

Adding the same book twice does no harm: the panel says it is already there.
