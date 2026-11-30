---
title: Running a farm with Docker Compose
description: What the Compose stack runs, and how to set up HTTPS, back up, restore, upgrade and stop it.
---

# Running a farm with Docker Compose

`docker-compose.yml` in the repository root runs the whole farm on one machine. You need Docker with
Compose v2.

## What runs

| Service | What it does |
|---|---|
| `app` | The server and the web app, as the `node` user. |
| `db` | PostgreSQL 18. |
| `nginx` | The only service with a published port, `PB_HTTP_PORT` (8080 by default). It proxies to `app` and sends stored files. |
| `telegram` | The Telegram bot, from the same image. It runs only with the `telegram` profile. |
| `google-chat` | The Google Chat bot, from the same image. It runs only with the `google-chat` profile; nginx sends it Google's requests on `/ext/google-chat/`. |
| `cloudflared` | A Cloudflare tunnel to nginx, for HTTPS without a published port. It runs only with the `cloudflared` profile. |

The compose project is `plastic-barrel-farm`. Two named volumes hold the data:
`plastic-barrel-farm_db` for the database and `plastic-barrel-farm_files` for stored files. `docker volume ls`
shows them.

Compose builds two images on the machine that runs it: `plastic-barrel:local` for the server and the bot, and
`plastic-barrel-nginx:local`, nginx with `deploy/nginx/plastic-barrel.conf` built in, so the stack mounts no
file from the host. The `Dockerfile`
names no architecture, and every base image exists for `linux/amd64` and `linux/arm64` (a Raspberry Pi with
a 64-bit system). Runtime dependencies have no native code. So far the image has been built and checked
on `linux/amd64` only. [Running a farm on a Raspberry Pi](raspberry-pi.md) has the advice for one.

To run images built on another machine, push both to a registry and set `PB_IMAGE` to the repository of the
first and `PB_IMAGE_TAG` to their tag, for example `ghcr.io/cat-farm/plastic-barrel` and `2026-11-09`. The
nginx image is then `ghcr.io/cat-farm/plastic-barrel-nginx:2026-11-09`. Compose pulls them and builds one only
when the registry has no such tag. A private registry needs `docker login` on the machine that pulls.

The optional services wait for their profiles. Turn them on in `.env` with a comma-separated list, such as
`COMPOSE_PROFILES=telegram,google-chat,cloudflared`.

## First start

The first start (the secrets in `.env`, the first admin and the first `docker compose up`) is on
[Install the manager](../getting-started/install.md). Every later change to `.env` is applied with
`docker compose up -d --wait`; `.env.example` explains each variable.

## Printers

The server reaches printers from inside a container. Use IP addresses or names your DNS server knows. Names
that only mDNS resolves, such as `scratching-post.local`, do not resolve inside the container.

## HTTPS

nginx serves plain HTTP. For HTTPS, put a tunnel or a proxy with TLS in front of it, or add a TLS block to
`deploy/nginx/plastic-barrel.conf`, rebuild and publish that port. Either way, set `PB_COOKIE_SECURE=true` in `.env`.

A proxy in front must pass the `Host` header as the browser sent it and must let WebSocket connections
through: the event stream refuses a browser whose `Origin` does not match `Host`. It must also take uploads
as large as the farm's largest gcode. nginx itself sets no limit; the server enforces `gcodeMaxMiB`, 512 MiB
by default, and the limit of each other kind of file.

### Cloudflare tunnel

The `cloudflared` service connects to Cloudflare from inside the stack, so the farm needs no published port
and no certificate of its own.

1. In the Cloudflare dashboard, create a tunnel and give it a public hostname, such as
   `farm.example.cat`, with the service `http://nginx:80`.
2. In `.env`, set `TUNNEL_TOKEN` to the tunnel's token, add `cloudflared` to `COMPOSE_PROFILES`, and set
   `PB_COOKIE_SECURE=true` and `PB_HTTP_PORT=127.0.0.1:8080`. The last one keeps plain HTTP off the network;
   Docker publishes ports past the host's firewall.
3. Apply it:

   ```sh
   docker compose up -d --wait
   ```

Cloudflare's free plan takes request bodies up to 100 MB, so a larger gcode does not upload through the
tunnel. Upload it from the local network, or put it on the printer and import it from there.

## Public address

The public address is the address people open the farm at, such as `https://farm.catfarm.example`.
Sign-in with Google, the Google Chat bot and the links in the Telegram bot's messages use it. Set it once,
in `.env`:

```sh
PB_WEB_URL=https://farm.catfarm.example
```

Write the whole address with `https://` and no slash at the end, then apply it with
`docker compose up -d --wait`. The server reads it at start, and both bots read it from the server when
they start, so restart a bot that is already running. **Public address** in **Farm settings** then shows
this address and cannot be changed there. With `PB_WEB_URL` empty, that field holds the address instead.

## Failed sign-ins and client addresses

The server limits wrong passwords, at the sign-in page and as the current password of a password change:

- 5 failures for one account from one address within 15 minutes lock that account from that address for
  15 minutes. A correct password resets that count.
- 20 failures from one address, whatever the accounts, lock the address for 15 minutes.

Failed sign-ins with Google ([Set up Google](../getting-started/google.md)) count toward the same limits.

A locked attempt gets `429` with `Retry-After`, the same for an account that does not exist. Each lock is
logged as a warning with the account and the address. The counts live in the server's memory, so a restart
clears them.

The limit is only as good as the address the server sees. Behind nginx, the peer of every connection is
nginx, so the server reads the client from `X-Forwarded-For`, which nginx appends to. It believes that list
only from the proxies in `PB_TRUSTED_PROXIES` and walks it from the end: the first address that is not a
trusted proxy is the client. A client that sends its own `X-Forwarded-For` only adds addresses in front of
the real one, which the server never reaches.

`PB_TRUSTED_PROXIES` takes addresses, CIDR ranges and host names, comma-separated. The default,
`nginx,cloudflared`, names the stack's own services; the server looks the names up again every 10 seconds,
so a container that restarts with a new address is trusted again soon after. Add your own proxy if you
put one in front of nginx, by address or range. Leave out ranges a client could connect from, such as
the local network: a trusted address may name any client it likes.

Through the Cloudflare tunnel, the client address comes from the `X-Forwarded-For` that Cloudflare sends.
When the tunnel passes none, the walk through `X-Forwarded-For` ends at a trusted proxy without naming a
client, and the server takes the client from `CF-Connecting-IP` instead. It believes that header only
then: when the walk found a client, the header came from that client, since nginx passes on whatever a
client sends. A lock warning in the server log names the address the server settled on; it should be a
visitor's, not the tunnel container's.

## Telegram

1. Create an API token on an admin's account page, with the permissions `channels.link`,
   `notifications.view` and `printers.view`.
2. In `.env`, set `PB_API_TOKEN` to that token and `TELEGRAM_BOT_TOKEN` to the token from @BotFather, and
   add `telegram` to `COMPOSE_PROFILES`.
3. Start the bot:

   ```sh
   docker compose up -d
   ```

Messages that send people to a page of the farm link there only when the farm has a
[public address](#public-address).

[Set up the Telegram bot](../getting-started/telegram-bot.md) describes what the bot does and how a
chat is linked. `docker compose logs telegram` names
a missing or wrong variable.

## Google Chat

1. Create an API token on an admin's account page, with the permissions `channels.link`,
   `channels.credentials`, `notifications.view` and `printers.view`. Add `presence.view` for the day
   thread of a space to say who will not come today.
2. In `.env`, set `PB_API_TOKEN_GOOGLE_CHAT` to that token and add `google-chat` to `COMPOSE_PROFILES`.
3. Start the bot:

   ```sh
   docker compose up -d
   ```

The rest of the setup, the Chat app in Google Cloud and the service account key, is in
[Set up Google](../getting-started/google.md#10-set-up-the-google-chat-bot). The bot listens on port 8090
inside the stack and publishes no port. nginx starts without it and answers 502 on `/ext/google-chat/`
while the profile is off.

Google sends its requests to `{public address}/ext/google-chat/events` and cannot sign in anywhere. If
Cloudflare Access or another sign-in gate stands in front of the farm, let that path through without the
gate's sign-in; the bot checks Google's signature on every request. `docker compose logs google-chat`
names a missing variable and says why the bot refused a request.

## Orca profiles folder

A farm without internet access imports printer models from a local Orca Slicer `resources/profiles` folder.
Put this in `docker-compose.override.yml` next to `docker-compose.yml`, with your folder on the left of the
mount:

```yaml
services:
  app:
    environment:
      PB_ORCA_PROFILES_DIR: /data/orca-profiles
    volumes:
      - /srv/orca/resources/profiles:/data/orca-profiles:ro
```

Compose reads the override file by itself.

## Backups

The web app downloads the whole farm from Farm settings > System > Backup, with the `farm.backup` permission.
The same archive comes from the backup command, which writes the database and the stored files into one
archive. The server keeps running:

```sh
docker compose run --rm -T app node packages/api/src/backup.ts backup - > plastic-barrel.tar
```

`-` sends the archive to standard output. To write it to a path instead, mount a folder:

```sh
docker compose run --rm -v "$PWD":/backup app node packages/api/src/backup.ts backup /backup/plastic-barrel.tar
```

The image runs as the `node` user (uid 1000), so the mounted folder must be writable by uid 1000; the form with
`-` works in any folder. The command refuses a path that exists. Printer keys and other secrets in the archive
stay encrypted with `PB_SECRET_KEY`, which the archive does not hold, so keep `.env` with it. `backup --with-key`
puts the key into the archive: the archive alone then restores the farm on any server, and whoever has it can
read those secrets, so keep it like a password. The web app asks the same question before a download. What is in
the archive is described in `docs/superpowers/specs/2026-11-08-backup-restore-design.md`.

## Restoring, or moving to another machine

`restore` loads an archive into an empty farm. Empty means either `app` has never started, or the farm has only
been through a first start: no printers, no stored files, no catalog and at most the bootstrap admin. It refuses
a farm that holds data, an archive made by a newer build, and a `PB_SECRET_KEY` other than the one the archive
was made with, unless the archive carries its key: then the secrets move to this server's key. It also refuses
while the server is connected to the database.

On a new server the web app does the same without a terminal. Start the stack, sign in as the bootstrap admin
and open Farm settings > System > Backup (permission `farm.restore`). The page sends the archive in parts, so
a tunnel that limits the size of a request does not stop it, and asks for the old server's `PB_SECRET_KEY`
when the archive does not carry it. The server checks the whole archive, restarts, and restores it at that
start; the `restart: unless-stopped` policy of the compose file starts it again. Then sign in with an account
of the restored farm. The disk needs free space for the archive twice while it restores.

Get the code and put the archive and your `.env` in its folder. A new `.env` works too, as long as
`PB_SECRET_KEY` is copied from the old one. Then:

```sh
docker compose build
docker compose up -d --wait db
docker compose stop app
docker compose run --rm -T app node packages/api/src/backup.ts restore - < plastic-barrel.tar
docker compose up -d --wait
```

`docker compose stop app` matters only when `app` has been started; otherwise it does nothing. Migrations newer
than the archive run when the server starts.

## Backing up a farm that runs from source

From a checkout, with the server's env file:

```sh
node --env-file=.local-data/server.env packages/api/src/backup.ts backup plastic-barrel.tar
```

That needs `pg_dump` and `pg_restore` of PostgreSQL 18 or newer on `PATH` (the `postgresql-client-18` package
from the PostgreSQL apt repository). Without them, run the command through the image. On Linux, the host
network lets `127.0.0.1` in `DATABASE_URL` reach a database on the host. Mount the files folder under the same
path as `PB_FILES_DIR`:

```sh
docker build -t plastic-barrel:local .
docker run --rm --network host --user "$(id -u):$(id -g)" --env-file .local-data/server.env \
  -v /srv/cat-farm/files:/srv/cat-farm/files:ro \
  plastic-barrel:local node packages/api/src/backup.ts backup - > plastic-barrel.tar
```

Put `/srv/cat-farm/files` in place of the `PB_FILES_DIR` of your env file. `docker run --env-file` takes values as
they are written, so values in the file need no quotes. Restoring works the same way: `restore -` with
`< plastic-barrel.tar`, the mount without `:ro`, and the server stopped.

## Upgrading

Take a backup, then:

```sh
git pull
docker compose pull db
docker compose build --pull
docker compose up -d --wait
```

Migrations run when the server starts. `--pull` takes the newest base images, nginx's among them, and a
changed `deploy/nginx/plastic-barrel.conf` comes with the nginx image.

With an image from a registry, set `PB_IMAGE_TAG` to the new tag, then run `docker compose pull` and
`docker compose up -d --wait` in place of the build.

## Portainer

Portainer runs the file as a stack on a standalone Docker host. Swarm is not supported: `docker stack deploy`
knows no profiles and no `depends_on` conditions.

- From the Git repository, Portainer can build both images itself. A private repository needs a token with
  read access. Portainer cannot mount files of its copy of the repository, so the stack mounts none.
- A stack pasted into the web editor has no repository to build from, so it needs both images in a registry
  and `PB_IMAGE` set.
- Put the variables of `.env` in the stack's environment variables, `COMPOSE_PROFILES` among them.
- For an image from a registry, add the registry under Registries.

## Logs and stopping

```sh
docker compose logs app
docker compose stop
```

The server stops cleanly on `SIGTERM`, which `docker compose stop` sends. A clean stop needs the
database until the end: the server records it there, and a start that finds no record asks for a check
of every printer that is not still printing the same file. An update that recreates the
containers, such as `docker compose up -d --force-recreate` or a Portainer redeploy, would stop the old
database first. `restart: true` on the `db` dependency of `app` makes Compose stop `app` before it
recreates `db`; keep it when you change the file.

The stop has to end inside `stop_grace_period`, 30 seconds; Docker kills the server after that, and a
killed stop counts as unclean. The server gives requests still in progress up to 15 seconds, and each
open copy of the web app one second to answer the close of its live connection: a phone that went to
sleep with the app open never answers. Then it closes the printers and records the stop.

Never run `docker compose down -v` on a farm: it deletes the database and the stored files.

## One server per database

Only one server may run against a database. At start, after a pending restore and before the
migrations, the server takes the server lock, a PostgreSQL advisory lock in its database, and holds it
until it stops. A second server started against the same database, such as a test copy pointed at the
farm's database by mistake, stops at once with:

```text
Another server is running against this database: PostgreSQL process 4242 holds the server lock (PostgreSQL advisory lock 1936028278). Stop the other server before you start this one; two servers would drive the same printers.
```

Stop the other server, then start this one again. The number is the other server's PostgreSQL session;
`select client_addr, backend_start from pg_stat_activity where pid = 4242` in the database shows where it
connects from. With a restart policy Docker keeps starting the second server, and it keeps stopping,
until the first one stops.

A server that crashed or was killed holds nothing: PostgreSQL lets go of the lock when the connection
ends, so the next start takes it. When the database restarts, the running server takes the lock again on
a new connection. If another server took it in the meantime, the running one logs the same message and
stops.

## Checking a change to the image or the compose file

```sh
pnpm docker:check
```

It builds the image as `plastic-barrel:check`, starts the stack under its own project name and port, checks
it end to end and removes the containers and volumes it started. It touches neither your `.env` nor your
stack.
