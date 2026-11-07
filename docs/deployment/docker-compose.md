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

The compose project is `plastic-barrel-farm`. Two named volumes hold the data:
`plastic-barrel-farm_db` for the database and `plastic-barrel-farm_files` for stored files. `docker volume ls`
shows them.

Compose builds the image on the machine that runs it and tags it `plastic-barrel:local`. The `Dockerfile`
names no architecture, and every base image exists for `linux/amd64` and `linux/arm64` (a Raspberry Pi with
a 64-bit system). Runtime dependencies have no native code. So far the image has been built and checked
on `linux/amd64` only. [Running a farm on a Raspberry Pi](raspberry-pi.md) has the advice for one.

## First start

Get the code, then create `.env` with its two secrets:

```sh
cp .env.example .env
sed -i "s|^POSTGRES_PASSWORD=.*|POSTGRES_PASSWORD=$(openssl rand -hex 24)|" .env
sed -i "s|^PB_SECRET_KEY=.*|PB_SECRET_KEY=$(openssl rand -base64 32)|" .env
```

Keep `PB_SECRET_KEY`. Printer API keys and other secrets in the database are encrypted with it, so a
database backup is useless without it.

Set `PB_BOOTSTRAP_ADMIN` and `PB_BOOTSTRAP_PASSWORD` in `.env` (the password needs at least 8 characters),
then start:

```sh
docker compose up -d --build --wait
```

Open `http://farm.example:8080`, with your machine's name or address in place of `farm.example`, and log in
with the bootstrap account. The server reads those two variables only while the database has no users, so
clear them in `.env` afterwards and apply the change:

```sh
docker compose up -d --wait
```

Every later change to `.env` is applied the same way. `.env.example` explains each variable.

## Printers

The server reaches printers from inside a container. Use IP addresses or names your DNS server knows. Names
that only mDNS resolves, such as `scratching-post.local`, do not resolve inside the container.

## HTTPS

nginx serves plain HTTP. For HTTPS, put a tunnel or a proxy with TLS in front of it, or add a TLS block to
`deploy/nginx/plastic-barrel.conf` and publish that port. Either way, set `PB_COOKIE_SECURE=true` in `.env`.

A proxy in front must pass the `Host` header as the browser sent it and must let WebSocket connections
through: the event stream refuses a browser whose `Origin` does not match `Host`. It must also take uploads
as large as the farm's largest gcode. nginx itself sets no limit; the server enforces `gcodeMaxMiB`, 512 MiB
by default, and the limit of each other kind of file.

## Telegram

1. Create an API token on an admin's account page, with the permissions `channels.link`,
   `notifications.view` and `printers.view`.
2. In `.env`, set `PB_API_TOKEN` to that token, `TELEGRAM_BOT_TOKEN` to the token from @BotFather, and
   `COMPOSE_PROFILES=telegram`.
3. Start the bot:

   ```sh
   docker compose up -d
   ```

`CONTRIBUTING.md` describes what the bot does and how a chat is linked. `docker compose logs telegram` names
a missing or wrong variable.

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

Dump the database first, then copy the files volume, and keep `.env` with them:

```sh
docker compose exec -T db pg_dump -U plastic_barrel --format=custom plastic_barrel > plastic-barrel.dump
docker run --rm -v plastic-barrel-farm_files:/data/files:ro -v "$PWD":/backup alpine \
  tar -C /data/files -czf /backup/files.tar.gz --exclude=./tmp .
```

The order matters: see [Backups](file-storage.md#backups) in the file storage guide.

## Restoring, or moving to another machine

Restore into a stack that has never started `app`. A first start creates its own database and its own
volume marker, and the server then refuses the restored files.

Get the code and put your `.env`, `plastic-barrel.dump` and `files.tar.gz` in its folder, then:

```sh
docker compose up -d --wait db
docker compose exec -T db pg_restore -U plastic_barrel -d plastic_barrel < plastic-barrel.dump
docker run --rm -v plastic-barrel-farm_files:/data/files -v "$PWD":/backup alpine \
  tar -C /data/files -xzf /backup/files.tar.gz
docker compose up -d --build --wait
```

## Upgrading

Take a backup, then:

```sh
git pull
docker compose pull db nginx
docker compose up -d --build --wait
docker compose up -d --force-recreate --wait nginx
```

Migrations run when the server starts. The last command is what makes nginx read a changed
`deploy/nginx/plastic-barrel.conf`: a running container keeps the file it started with.

## Logs and stopping

```sh
docker compose logs app
docker compose stop
```

The server stops cleanly on `SIGTERM`, which `docker compose stop` sends.

Never run `docker compose down -v` on a farm: it deletes the database and the stored files.

## Checking a change to the image or the compose file

```sh
pnpm docker:check
```

It builds the image as `plastic-barrel:check`, starts the stack under its own project name and port, checks
it end to end and removes the containers and volumes it started. It touches neither your `.env` nor your
stack.
