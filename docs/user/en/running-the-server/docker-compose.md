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

Every service except `cloudflared` has a healthcheck, and `docker compose ps` shows its state. A bot turns
`unhealthy` when it has gone about two minutes without polling Telegram or without an answer from the
farm: it hangs, Telegram no longer takes its token, it cannot reach `app`, or `app` refuses its API
token. The Google Chat bot checks only the farm. Docker reports an unhealthy container but does not
restart it: run `docker compose restart telegram`, and `docker compose logs telegram` says what went
wrong.

## Images and versions

The stack runs two images that every release publishes:

- `ghcr.io/obramko/plastic-barrel`: the server, the web app and both bots.
- `ghcr.io/obramko/plastic-barrel-nginx`: nginx with `deploy/nginx/plastic-barrel.conf` built in, so the
  stack mounts no file from the host.

Both are built for `linux/amd64` and `linux/arm64` (a Raspberry Pi with a 64-bit system);
[Running a farm on a Raspberry Pi](raspberry-pi.md) has the advice for one. Each release has three tags:
its version, such as `0.1.0`; the minor line, such as `0.1`, which moves to every fix of `0.1`; and
`latest`, the newest release. A pre-release, such as `0.2.0-rc.1`, gets only its own tag.

`PB_IMAGE_TAG` in `.env` picks the tag. Empty, it takes the version of the `docker-compose.yml` attached to
the release you downloaded, or `latest` with the file from the repository. Set a version there to upgrade
only when you change it. The [releases page](https://github.com/Obramko/plastic-barrel/releases) lists
every version with its notes, which are also in `CHANGELOG.md`.

### Building the images yourself

From a clone of the repository, set `PB_IMAGE=plastic-barrel` and `PB_IMAGE_TAG=local` in `.env` and start
with `docker compose up -d --build --wait`. Compose builds `plastic-barrel:local` and
`plastic-barrel-nginx:local` on the machine that runs it. The `Dockerfile` names no architecture, and
runtime dependencies have no native code, so the same file builds on `linux/amd64` and `linux/arm64`.
Two stacks that build on one machine need two tags.

To run images built on another machine, push both to a registry and set `PB_IMAGE` to the repository of the
first and `PB_IMAGE_TAG` to their tag, for example `ghcr.io/cat-farm/plastic-barrel` and `2026-11-09`. The
nginx image is then `ghcr.io/cat-farm/plastic-barrel-nginx:2026-11-09`. Compose pulls them and builds one only
when the registry has no such tag. A private registry needs `docker login` on the machine that pulls.

## Profiles

The optional services wait for their profiles. Turn them on in `.env` with a comma-separated list, such as
`COMPOSE_PROFILES=telegram,google-chat,cloudflared`. `.env.example` has that line commented out: remove
the `#` and keep the services you run.

## First start

The first start (the secrets in `.env`, the first admin and the first `docker compose up`) is on
[Install the manager](../getting-started/install.md). Every later change to `.env` is applied with
`docker compose up -d --wait`; `.env.example` explains each variable.

## Printers

The server reaches printers from inside a container. Use IP addresses or names your DNS server knows. Names
that only mDNS resolves, such as `scratching-post.local`, do not resolve inside the container.

## HTTPS

nginx serves plain HTTP. For HTTPS, put a tunnel or a proxy with TLS in front of it, or add a TLS block to
`deploy/nginx/plastic-barrel.conf`, [build the images yourself](#building-the-images-yourself) and publish
that port. Either way, set `PB_COOKIE_SECURE=true` in `.env`.
Browsers allow [push notifications](../daily-work/notification-settings.md#push-notifications) and an
installed app only over HTTPS. For push the server itself must reach the internet too.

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
Sign-in with Google, [passkeys](../getting-started/first-sign-in.md#sign-in-with-a-passkey), the Google Chat
bot, [AI clients](../getting-started/ai-clients.md) and the links in the Telegram bot's messages use it. Set it once, in `.env`:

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

Failed sign-ins with Google ([Set up Google](../getting-started/google.md)) and wrong password links count
toward the same limits.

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

## When nobody can sign in

If the only admin forgot their password, make a link on the server:

```sh
docker compose exec app node packages/api/src/reset-password.ts whiskers
```

It prints a link that sets a new password for `whiskers`. The link works once, for an hour. Run the command
without a name to see who the admins are. When the farm has no [public address](#public-address), it prints
only the end of the link: put the address you open the farm at in front of it. If `app` does not run, use
`docker compose run --rm app` instead of `docker compose exec app`.

## Telegram

1. Create an API token on an admin's account page, with the permissions `channels.link`,
   `notifications.view` and `printers.view`. Add `passwords.reset` only if the bot should
   [reset passwords](../getting-started/telegram-bot.md#let-the-bot-reset-passwords).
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

## AI clients behind a sign-in gate

[Claude and other AI clients](../getting-started/ai-clients.md) call the farm from the internet and cannot
pass another sign-in. If Cloudflare Access or another gate stands in front of the farm, let these paths
through without the gate's sign-in:

- `/mcp`
- `/oauth/` and everything under it
- `/.well-known/oauth-protected-resource`, `/.well-known/oauth-protected-resource/mcp` and
  `/.well-known/oauth-authorization-server`

The farm checks the token on every request to `/mcp`. The other two say only where to sign in and trade a
sign-in for tokens. Leave `/authorize` behind the gate: the person opens it in their own browser. The stack's
nginx passes all of them already.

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
while the server is connected to the database. A farm that holds data takes an archive only when you
[ask for it to be replaced](#replacing-a-farm-that-holds-data).

On a new server the web app does the same without a terminal. Start the stack, sign in as the bootstrap admin
and open Farm settings > System > Backup (permission `farm.restore`). The page sends the archive in parts, so
a tunnel that limits the size of a request does not stop it, and asks for the old server's `PB_SECRET_KEY`
when the archive does not carry it ([when the key is lost](#when-the-key-is-lost)). The server checks the whole archive, restarts, and restores it at that
start; the `restart: unless-stopped` policy of the compose file starts it again. Then sign in with an account
of the restored farm. The disk needs free space for the archive twice while it restores.

Put the archive and your `.env` in the folder with `docker-compose.yml`. A new `.env` works too, as long as
`PB_SECRET_KEY` is copied from the old one. Run the old server's version or a newer one: `restore` refuses an
archive made by a newer build. Then:

```sh
docker compose pull
docker compose up -d --wait db
docker compose stop app
docker compose run --rm -T app node packages/api/src/backup.ts restore - < plastic-barrel.tar
docker compose up -d --wait
```

`docker compose stop app` matters only when `app` has been started; otherwise it does nothing. Migrations newer
than the archive run when the server starts.

A restored farm remembers the moment the archive was made, and the printers have moved on since. So after every
restore each printer needs a [check](../daily-work/checks.md): nothing starts on it until a person has looked at
it.

A restore that fails leaves the farm as it was. If the command was killed or the machine lost power, start the
server or run the command again: either one first undoes what was half done, or finishes it when only the files
were left to move.

## Replacing a farm that holds data

An archive can also take the place of the farm that runs on this server, for example to go back to Sunday
after the catalog was broken on Wednesday. This deletes the farm that is there, so only the command does it, and
the server has to be stopped. First see what would be lost:

```sh
docker compose stop app
docker compose run --rm -T app node packages/api/src/backup.ts restore - < plastic-barrel.tar
```

The command changes nothing. It lists the orders, prints, plates, people and other things on this farm and how
many of them are newer than the archive:

```text
This farm holds data, and nothing has changed. Restoring the archive of 2026-12-20 03:00 UTC deletes:
  orders           214, of them 14 newer than the archive
  prints          3120, of them 63 newer than the archive
  plate versions   402, of them 9 newer than the archive
  people             6, of them 1 newer than the archive (mittens)
Changes made since to older orders, plates and settings are lost too.
To replace this farm, add: --replace --copy-to <path of a new archive>
```

Then replace it:

```sh
docker compose run --rm -T -v "$PWD":/backup app node packages/api/src/backup.ts \
  restore --replace --copy-to /backup/replaced-farm.tar - < plastic-barrel.tar
docker compose up -d --wait
```

`--copy-to` names a new file for an archive of the farm as it is now. The command writes it and reads it back
before it changes anything. If this was the wrong archive, restore that copy the same way. The copy does not hold
the encryption key, so keep `.env`. The mounted folder must be writable by uid 1000, as for a
[backup](#backups). The disk with the stored files needs room for the unpacked archive next to the files that are
there.

The command refuses while a printer prints, and names the printers. Wait for them, or add `--while-printing`:
the prints go on, and the restored farm records them as prints it did not start, so their parts count for no
order. It also refuses when a print was only starting. Start the server then, let the start finish or cancel it,
and stop the server again. With `--while-printing` in that case a bed may stay hot, because the restored farm
does not know that it was heated; look at the printers yourself.

Once the server runs, every printer needs a check, and auto starts are off: the queues are those of the
archive, and they still hold plates that were printed since. Go through the queues and the orders, then turn
**Auto starts** on again on the farm page. Sign in with an account of the restored farm; people and API tokens
added since the archive are gone.

## When the key is lost

An archive without its key keeps the printer API keys and other secrets encrypted with the `PB_SECRET_KEY` of the
server it came from. If that `.env` is gone too, the farm can still come back without those secrets. Orders,
the catalog, queues, print history, files, people and their passwords do not depend on the key, and neither do
the tokens of AI clients.

On the page, choose the archive and press **Restore from the archive**. When it asks for the key, tick
**I no longer have this key** and press the button again. The command does the same with `--without-secrets`,
also together with `--replace`:

```sh
docker compose run --rm -T app node packages/api/src/backup.ts restore --without-secrets - < plastic-barrel.tar
```

The restore clears what nobody can read any more and lists it. Farm settings > System > Backup keeps the list
under **Secrets to enter again**, with a link to the page for each one:

| Secret | Where to enter it |
|---|---|
| The API key of a printer | the printer's settings, **Connection**. A printer whose Moonraker needs no key connects by itself and leaves the list |
| The key of an AI connection | Farm settings > External services > AI |
| The GitHub token, the Spoolman password | Farm settings > External services |
| The Google client secret, the key of the Google service account | Farm settings > External services > Google. Until the client secret is there nobody signs in with Google, so use a password |

An entry goes once its secret is entered. **Hide this list** drops the rest, such as a token the farm no longer
needs.

Phones and browsers that get push notifications subscribe again when their owner next opens the app. The tokens
of the chat bots are in `.env` and not in the archive, so put them into the new `.env`.

If the key turns up during the restore, because this server has it or the archive carries it, no secret is
cleared.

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

Read the notes of the new release on the [releases page](https://github.com/Obramko/plastic-barrel/releases).
Their "Database migrations" section lists what the release changes in the database. Migrations run when the
server starts, and an older release does not start on a database that a newer one has migrated, so the way
back is the backup you take now.

Back up the farm and keep the compose file you run today next to the archive:

```sh
docker compose run --rm -T app node packages/api/src/backup.ts backup - > before-upgrade.tar
cp docker-compose.yml docker-compose.before-upgrade.yml
```

Then put the new release's `docker-compose.yml` in place of the old one, so services added since come with
it, and start the new images:

```sh
curl -fLO https://github.com/Obramko/plastic-barrel/releases/latest/download/docker-compose.yml
docker compose pull
docker compose up -d --wait
```

If `.env` sets `PB_IMAGE_TAG`, change it to the new version first.

When you [build the images yourself](#building-the-images-yourself):

```sh
git pull
docker compose pull db
docker compose build --pull
docker compose up -d --wait
```

`--pull` takes the newest base images, nginx's among them, and a changed `deploy/nginx/plastic-barrel.conf`
comes with the nginx image.

Copies of the app that stay open take the new version by themselves. A kiosk reloads once nobody uses
it (see [Use the kiosk](../daily-work/kiosk.md)). A browser tab or the installed app shows **A new
version of the app is available.** with **Reload** at the top of the page, and loads the new version
anyway when you go to another page, so nothing typed into a form is lost.

`PB_COMMIT` in `.env` names the commit you build from. The **Health** section of the farm settings
shows it, and it names the build that open copies of the app compare with their own. Left empty, each build is named by the time it was
made, which works just as well for them.

### Rolling back

Work done on the farm after the upgrade is lost: the farm goes back to the backup. Check that
`before-upgrade.tar` is there and not empty (`ls -l before-upgrade.tar`), then:

```sh
docker compose down -v
mv docker-compose.before-upgrade.yml docker-compose.yml
docker compose up -d --wait db
docker compose run --rm -T app node packages/api/src/backup.ts restore - < before-upgrade.tar
docker compose up -d --wait
```

`docker compose down -v` deletes the upgraded database and the stored files, and `restore` loads the
archive into the empty farm that is left. If `.env` sets
`PB_IMAGE_TAG`, set it back to the old version before `up`. Keep the same `PB_SECRET_KEY`. When you build
the images yourself, check out the commit you ran before and run `docker compose build` in place of the
`mv`.

Started on the upgraded database, the older release stops at once with an error that names the first
migration it does not know:

```text
Error: corrupted migrations: previously executed migration 0149-printer-downtime is missing
```

It leaves the database as it was. Restore the backup as above, or start the newer release again.

## Portainer

Portainer runs the file as a stack on a standalone Docker host. Swarm is not supported: `docker stack deploy`
knows no profiles and no `depends_on` conditions.

- Paste the `docker-compose.yml` of a release into the web editor: it runs that release's images.
- A stack from the Git repository runs the published images as well. With `PB_IMAGE` and `PB_IMAGE_TAG` of
  your own it builds both images from its copy of the repository instead. Portainer cannot mount files of
  that copy, so the stack mounts none. Such a stack can set `PB_COMMIT` to the commit it builds.
- Put the variables of `.env` in the stack's environment variables, `COMPOSE_PROFILES` among them.
- For images in a private registry, add the registry under Registries.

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
sleep with the app open never answers. Then it asks each printer what it can tell of itself and waits
up to 8 seconds for the answers; the next start compares them, so a printer nothing happened on needs
no check. Last, it closes the printers and records the stop.

Never run `docker compose down -v` on a farm, except to [roll back](#rolling-back) an upgrade: it deletes
the database and the stored files.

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

A change to the migrations gets one more check, of the upgrade from the previous release:

```sh
pnpm upgrade:check
```

It builds that release's image and this tree's, fills a farm of about 30 printers, thousands of print runs,
orders and notifications, backs it up, upgrades it with the commands above, checks that every row came
through and the server answers, replaces the farm with the backup, then rolls back to it on the older release.
It runs under its own project name and ports, 18490 and 18491, and removes what it started.
