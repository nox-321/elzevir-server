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
| `TRUST_PROXY` | number of reverse proxies in front of the server: `1` by default; **`0` if there is none** ([why](#who-can-reach-port-3000)) |
| `DEFAULT_LANGUAGE` | `fr` by default; `en` for an English catalog and English e-reader messages |

Leave `OPDS_ALLOW_HTTP=false`: `true` lets passwords travel unencrypted. `PORT` and `DATA_DIR` are set by `docker-compose.yml`.

### Who can reach port 3000

`docker-compose.yml` opens port 3000 to the whole network, and Docker bypasses most host firewalls, `ufw` included. The server believes what its proxy says about each client (address, HTTPS), so nobody else should be able to say it:

- **Proxy on the same machine**: make the server reachable only through it, in `docker-compose.yml`:

  ```yaml
      ports:
        - "127.0.0.1:3000:3000"
  ```

- **Proxy in a container of the same Docker network**: remove `ports` altogether.
- **Proxy on another machine**: let only that machine reach the port.
- **No proxy**, on a trusted home network: set `TRUST_PROXY=0`. Do not expose the server to the Internet this way: nothing is encrypted.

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
- overwrite that header when a client sends it, and set `X-Forwarded-For`, which failed logins are counted by;
- pass the address typed in the browser, in `Host` or `X-Forwarded-Host`: changes that come from another site are refused;
- accept request bodies of 310 MB: 300 MB for the largest comic (CBZ), plus the form around it;
- leave time for these uploads to arrive. The server allows one hour for a book, as long as data keeps coming, and 5 minutes for any other request.

[Caddy](https://caddyserver.com) does all of this by default and obtains the certificate. The whole `Caddyfile`:

```
elzevir.example.com {
	reverse_proxy 127.0.0.1:3000
}
```

Other proxies need some settings, or large uploads fail:

- **nginx** refuses bodies over 1 MB by default: `client_max_body_size 310m;`. It passes no address by itself: add `proxy_set_header Host $http_host;`, `proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;` and `proxy_set_header X-Forwarded-Proto $scheme;`.
- **Traefik** 3 cuts any request that takes more than 60 seconds to arrive. Raise `entryPoints.<name>.transport.respondingTimeouts.readTimeout` to `3600s` on the HTTPS entry point ([details](DEPLOY.md#envoi-de-gros-fichiers), in French).

A service in front of your proxy may have its own limit: Cloudflare, for one, refuses bodies over 100 MB on its free plan.

Check, from any computer:

```bash
curl https://elzevir.example.com/api/health                                        # {"state":"OK"}
curl -s -o /dev/null -w '%{http_code}\n' https://elzevir.example.com/opds/         # 401
```

`403` instead of `401` means that the server did not see an HTTPS request: check `X-Forwarded-Proto` and `TRUST_PROXY`.

Over HTTPS, the server tells browsers to use only HTTPS for this name for the next six months (HSTS), without touching its subdomains. This covers every port of the name: if the same machine also serves something over plain HTTP, give Elzevir a name of its own.

The e-reader plugin checks the certificate. One from Let's Encrypt works as is, provided the proxy sends the whole chain (`fullchain.pem`). For a self-signed one, or one from a private authority, the plugin has [an option](https://github.com/nox-321/elzevir-companion/blob/main/docs/GUIDE.md#certificates).

## 3. First login

Open `https://elzevir.example.com` and log in with `ADMIN_USER` and `ADMIN_PASSWORD`. Both are only read while the database has no account: change the password later in Settings, not in `.env`. Create the other accounts in Settings → Accounts.

The library is empty: **Getting started** lists the first three steps, and ticks them as you go.

![The Getting started guide, with two steps out of three done](screenshots/getting-started.png)

### Remove the initial password

Once you have logged in, `ADMIN_PASSWORD` and `ADMIN_USER` are no longer used. Do not leave a password lying around:

- **Docker Compose**: delete both lines from `.env`, then `docker compose up -d`.
- **Dokploy**: delete both from the application's **Environment** tab, save, then redeploy.

If you kept that password for your account, also change it in Settings → Password: earlier copies of `.env` or of the environment may still hold it.

The server starts without them as long as `/data` holds an account. If it stops with `Aucun utilisateur en base`, the volume is empty: check that it is still mounted on `/data` before setting them again, which would create a new, empty library.

## 4. Connect the e-reader

Install the [elzevir-companion](https://github.com/nox-321/elzevir-companion#installation) plugin in KOReader, then open Tools → **Elzevir** → **Elzevir settings…** → **Pair with a code** and enter the address of the server. The e-reader shows a code: type it in the web app, in Settings → E-reader → **Pair an e-reader**. This needs plugin 1.5.0 or later; **Address and password** also works.

Then, in the web app, flag a book with **Send to e-reader**; the plugin's **Sync now** downloads it.

Without the plugin, follow the steps shown in the web app, under Settings.

## Backup and restore

Everything is in the `/data` volume: database, books, covers, fonts, modules and session secret. They go together.

### From the web app

Settings → Server backup → **Download a backup**, as an administrator. The server keeps running, and the zip file holds everything except the environment variables (`.env`): keep those too. If the download is interrupted, the file is refused when restoring; `--check`, below, tells whether it is good.

The same screen can make a copy every day or every week, in `/data/backups`. To protect against losing the disk, mount another one and point `BACKUP_DIR` to it. The folder must belong to user 1000:

```yaml
    environment:
      BACKUP_DIR: /backups
    volumes:
      - elzevir-data:/data
      - /mnt/other-disk/elzevir:/backups
```

Keep the backup somewhere safe, on another machine: it contains your books, the password hashes and the modules' secrets.

### Restore

Put the zip file in the current folder, readable by everyone (`chmod a+r`), then, with the version of the server that made it or a later one:

```bash
docker compose stop
docker compose run --rm -v "$PWD:/backup:ro" elzevir \
  node server/dist/cli/restore-backup.js /backup/elzevir-20261224-101500.zip
docker compose up -d
```

The archive is checked entirely before anything changes; add `--check` to stop there. The command refuses to run while the server is running, on a backup from a more recent version, or without enough free space: the unpacked backup has to fit next to the current data.

- The replaced data is kept in `/data/avant-restauration-…`, shown at the end. Delete it once you have checked the server: `docker compose exec elzevir rm -r /data/avant-restauration-…`.
- A backup without the book files leaves those already in `/data/books` in place, and says how many are missing.
- Such a backup, or a copy of the database alone (`elzevir.avant-NNN.db`), does not match files corrected or [marked](GUIDE.md#marking-the-library) since: e-readers no longer recognize those books. Restore a complete backup instead.
- Accounts go back to what they were: passwords, sessions and paired e-readers of that day work again, even those revoked since.

On a new machine, do steps 1 and 2 without starting the server (`docker compose build`), then restore. `ADMIN_PASSWORD` is not needed: the accounts are in the backup.

### By hand

The whole volume can also be copied, with the server stopped:

```bash
docker compose stop
docker compose run --rm --user root -v "$PWD:/backup" elzevir \
  tar czf "/backup/elzevir-$(date +%F).tar.gz" -C /data .
docker compose start
```

To restore that copy, **which erases the current data**:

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

- After the first login, [remove `ADMIN_PASSWORD` and `ADMIN_USER`](#remove-the-initial-password) from the Environment tab.
- **To restore a backup**: stop the application in Dokploy, copy the zip file to the host, then run on the host, with the names given by `docker volume ls` and `docker image ls`:

  ```bash
  docker run --rm -v <volume>:/data -v "$PWD:/backup:ro" <image> \
    node server/dist/cli/restore-backup.js /backup/elzevir-20261224-101500.zip
  ```

  For a folder of the host, write its path instead of `<volume>`. Then start the application again.

Step by step, in French: [`DEPLOY.md`](DEPLOY.md).
