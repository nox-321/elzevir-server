# Installing the server

From an empty machine to a connected e-reader, with Docker Compose. Every setting is described in [`.env.example`](../.env.example); going further, in French: [`DEPLOY.md`](DEPLOY.md).

## Requirements

- A machine with Docker and Docker Compose. The image is built from this repository.
- A domain name pointing to it, here `elzevir.example.com`, and a reverse proxy that serves HTTPS. Without HTTPS, the web app opens but the e-reader cannot connect.

Run a single instance: the database is an SQLite file.

## 1. Configure and start

```bash
git clone https://github.com/nox-321/elzevir-server.git
cd elzevir-server
cp .env.example .env
```

Edit `.env`:

| Variable | Value |
|---|---|
| `ADMIN_PASSWORD` | **required**, 12 characters minimum, not a common password. For example the output of `openssl rand -base64 24` |
| `ADMIN_USER` | `admin` by default |
| `TRUST_PROXY` | number of reverse proxies in front of the server: `1` by default, `0` if there is none |
| `DEFAULT_LANGUAGE` | `fr` by default; `en` for an English catalog and English e-reader messages |

Leave `OPDS_ALLOW_HTTP=false`: `true` lets passwords travel unencrypted. `PORT` and `DATA_DIR` are set by `docker-compose.yml`.

If the proxy runs on the same machine, make the server reachable only through it, in `docker-compose.yml`:

```yaml
    ports:
      - "127.0.0.1:3000:3000"
```

Then:

```bash
docker compose up -d --build
docker compose logs elzevir
curl http://localhost:3000/api/health    # {"state":"OK"}
```

The logs are in French. `Compte administrateur « admin » créé.` confirms that the account exists. If the password is missing or too weak, the server says so and does not start.

[Modules](MODULES.md) are off unless you set `MODULES_ENABLED=true`. They run inside the server without isolation: leave them off if you do not use any.

## 2. HTTPS

The proxy has to:

- send `X-Forwarded-Proto: https` to the server, which `TRUST_PROXY=1` tells it to believe;
- overwrite that header when a client sends it;
- accept request bodies of 310 MB: 300 MB for the largest comic (CBZ), plus the form around it;
- leave time for these uploads to arrive. The server allows one hour for a book, as long as data keeps coming, and 5 minutes for any other request.

[Caddy](https://caddyserver.com) does all of this by default and obtains the certificate. The whole `Caddyfile`:

```
elzevir.example.com {
	reverse_proxy 127.0.0.1:3000
}
```

Other proxies need two settings, or large uploads fail:

- **nginx** refuses bodies over 1 MB by default: `client_max_body_size 310m;`.
- **Traefik** 3 cuts any request that takes more than 60 seconds to arrive. Raise `entryPoints.<name>.transport.respondingTimeouts.readTimeout` to `3600s` on the HTTPS entry point ([details](DEPLOY.md#envoi-de-gros-fichiers), in French).

A service in front of your proxy may have its own limit: Cloudflare, for one, refuses bodies over 100 MB on its free plan.

Check, from any computer:

```bash
curl https://elzevir.example.com/api/health                                        # {"state":"OK"}
curl -s -o /dev/null -w '%{http_code}\n' https://elzevir.example.com/opds/         # 401
```

`403` instead of `401` means that the server did not see an HTTPS request: check `X-Forwarded-Proto` and `TRUST_PROXY`.

## 3. First login

Open `https://elzevir.example.com` and log in with `ADMIN_USER` and `ADMIN_PASSWORD`. Both are only read while the database has no account: change the password later in Settings, not in `.env`. Create the other accounts in Settings → Accounts.

## 4. Connect the e-reader

Install the [elzevir-companion](https://github.com/nox-321/elzevir-companion#installation) plugin in KOReader, then open Tools → **Elzevir** → **Set up Elzevir** and enter the address, username and password. In the web app, flag a book with **Send to e-reader**; the plugin's **Sync now** downloads it.

Without the plugin, follow the steps shown in the web app, under Settings.

## Backup and restore

Everything is in the `/data` volume: database, books, covers, fonts and session secret. They go together, so back up all of it, with the server stopped:

```bash
docker compose stop
docker compose run --rm --user root -v "$PWD:/backup" elzevir \
  tar czf "/backup/elzevir-$(date +%F).tar.gz" -C /data .
docker compose start
```

Keep the archive on another machine: it contains your books and the password hashes.

To restore, **which erases the current data**:

```bash
docker compose stop
docker compose run --rm --user root -v "$PWD:/backup" elzevir \
  sh -c 'gzip -t /backup/elzevir-2026-12-24.tar.gz && find /data -mindepth 1 -delete && tar xzf /backup/elzevir-2026-12-24.tar.gz -C /data'
docker compose up -d
```

`docker compose down -v` deletes the volume, and your library with it.

## Update

Make a backup, then:

```bash
git pull
docker compose up -d --build
```

The server updates its database when it starts, after copying it to `/data/elzevir.avant-NNN.db`. An older version may not work with an updated database: to go back, restore the backup too.

## Dokploy

- Application built from this repository, branch `main`, build type **Dockerfile**.
- Environment: the variables above. The image already sets `PORT=3000` and `DATA_DIR=/data`.
- **Named volume mounted on `/data`**, before the first start. Without it, redeploying loses the library. The server runs as user 1000: a folder of the host mounted there must belong to it (`chown -R 1000:1000`).
- Domain: container port `3000`, HTTPS enabled. Traefik, included in Dokploy, is the one proxy that `TRUST_PROXY=1` stands for.

Step by step, in French: [`DEPLOY.md`](DEPLOY.md).
