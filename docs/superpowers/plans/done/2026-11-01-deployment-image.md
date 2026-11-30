# Deployment image and docker-compose.yml: design and plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A farm runs plastic-barrel with one `docker compose up`: the server, PostgreSQL and nginx in
front, with stored files on a named volume and sent by nginx. A local script builds the image, starts the
stack and checks it end to end.

**Architecture:** One multi-stage `Dockerfile` that builds the web app and keeps only production
dependencies. The same image runs the server or the Telegram extension, depending on its command. A
`docker-compose.yml` in the repository root with the services `app`, `db`, `nginx` and an optional
`telegram`. An nginx configuration in `deploy/nginx/`. A check script in `tools/docker-check/`. Design and
plan share this file because the task is one phase (contributor agent workflow design, "What can become
an issue").

**Tech Stack:** Docker with BuildKit, Docker Compose v2, `node:24-bookworm-slim`, `postgres:18`,
`nginx:stable-alpine`, pnpm from the `packageManager` field through corepack, Node.js built-ins for the
check script.

**Spec:** this file. Background: `docs/superpowers/specs/2026-10-25-farm-manager-design.md`, sections 9.1
to 9.6 and backlog item 12.4an; `docs/superpowers/specs/2026-10-30-file-storage-design.md`, section 9;
`docs/deployment/file-storage.md`.

**Checked against main at:** `48759fc`

## Global Constraints

- No change under `packages/`. The server already reads everything it needs from the environment. If
  the container needs a server change, ask in the issue first.
- No new package dependency. The check script uses Node.js built-ins only (`node:child_process`,
  `node:crypto`, `node:http`, `node:fs`, `fetch`).
- Nothing may depend on GitHub Actions. CI is not available in this repository. Every check in this plan
  runs on a developer machine with Docker.
- The build context never contains `.local-data/`, `.private-terms`, `.git`, `.env` or other local env
  files. `.dockerignore` excludes them, and Task 2 checks the image for them.
- No real products, people, places, handles, domains, hostnames or IP addresses. Example hosts are
  `farm.example` or `example.com`; example names are cats and cat toys. The image name contains no
  account name: it is `plastic-barrel:local`.
- No Russian. Commits follow Conventional Commits and end with the `Co-Authored-By` trailer
  (`AGENTS.md`).
- Write the failing check first: Task 1 writes the check script and runs it before the image exists.

## Design

### What the server needs

Read at `48759fc`:

- The server is started with `node packages/api/src/main.ts`. There is no build step for the server:
  Node.js 24 strips the TypeScript types when it loads the file. Workspace packages export
  `./src/index.ts`.
- `packages/api/src/config.ts` reads `DATABASE_URL`, `PB_SECRET_KEY` (32 bytes, base64), `PORT` (default
  8080), `HOST` (default `0.0.0.0`), `PB_COOKIE_SECURE`, `PB_BOOTSTRAP_ADMIN` and `PB_BOOTSTRAP_PASSWORD`
  (both or neither, password at least 8 characters), `PB_WEB_DIST`, `PB_ORCA_PROFILES_DIR`, `PB_FILES_DIR`
  (required, absolute), `PB_FILES_ACCEL_PREFIX` and `PB_ALLOW_PUBLIC_LIGHT_ADDRESSES`. All configuration
  problems are reported together and the process exits.
- `packages/ext-telegram/src/config.ts` reads `TELEGRAM_BOT_TOKEN`, `TELEGRAM_API_ROOT`, `PB_API_URL`
  and `PB_API_TOKEN`. The API token is created in the web app after the first start.
- Migrations run at every start, before the server listens (`migrateToLatest` in `main.ts`).
- Without `PB_WEB_DIST`, the server serves `packages/web/dist` next to its own source. `pnpm build:web`
  writes it there.
- `GET /api/health` answers `{"ok":true}` without a login.
- Both processes stop cleanly on `SIGTERM`.

### Rulings made by this design

1. No `pnpm deploy`. `pnpm deploy` copies workspace packages into `node_modules`, and Node.js refuses to
   strip types there: the start fails with `ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING` (checked with
   Node.js 24). The image keeps the workspace layout instead: `/app/packages/<name>/src` and pnpm's
   symlinks, which resolve outside `node_modules`. A separate stage runs a filtered production install
   (`pnpm install --prod --filter "@plastic-barrel/api..." --filter "@plastic-barrel/ext-telegram..."`).
2. `pnpm install` runs with `--ignore-scripts`. The root `prepare` script installs git hooks, which a
   container has no use for, and the lockfile has no package that needs a build script.
3. No `HEALTHCHECK` in the `Dockerfile`. The same image runs the Telegram bot, which has no HTTP port.
   Compose sets the healthcheck on the `app` service only. The image has no curl, so the check is
   `node -e "fetch(...)"`.
4. nginx passes `Host $http_host`, not `$host`. The event stream (`/api/events`) compares the browser's
   `Origin` with the `Host` header, and `$host` drops the port. With nginx on port 8080 the browser sends
   `Origin: http://farm.example:8080` while `$host` is `farm.example`, so the server would refuse the
   connection.
5. `/api/events` gets `proxy_read_timeout 1h`. The server sends no pings, and nginx closes a quiet proxied
   connection after 60 seconds by default.
6. The internal `/_files/` location sets the security headers again (`X-Content-Type-Options`,
   `Content-Security-Policy`, `Referrer-Policy`, `X-Frame-Options`, with the API values from
   `packages/api/src/security-headers.ts`). On `X-Accel-Redirect`, nginx keeps only a few of the upstream
   headers, such as `Content-Type`, `Content-Disposition` and `Cache-Control`. The check script asserts
   that a file sent through nginx carries `Content-Type: image/png` and `X-Content-Type-Options: nosniff`.
7. The image creates `/data/files` owned by the `node` user. A new named volume copies the ownership of
   the folder it is mounted on, so the server, running as `node`, can write to it on the first start.
8. The compose file uses `${VAR:?message}` only for variables every service needs (`POSTGRES_PASSWORD`,
   `PB_SECRET_KEY`). Compose interpolates every service, including those in an inactive profile, so the
   Telegram variables use `${VAR:-}` and the bot reports a missing one itself.

### Defaults the owner may change

Each is open in the issue until the owner confirms it. Build with the default meanwhile.

1. Registry: none in this task **[default]**. Compose builds the image locally (`build: .`,
   `image: plastic-barrel:local`). Publishing to GHCR with multi-arch tags comes with releases (9.1, 9.5).
2. Base image: `node:24-bookworm-slim` **[default]**, for glibc and the same libc as most development
   machines. `node:24-alpine` would be smaller.
3. TLS: nginx serves plain HTTP on `PB_HTTP_PORT`, 8080 by default **[default]**. HTTPS comes from a
   tunnel or proxy in front.
4. Telegram: an optional service in the compose profile `telegram` **[default]**.
5. Backups: documented commands only, no backup service in the compose file **[default]**.
6. Layout: the nginx configuration in `deploy/nginx/`, the compose file and `.env.example` in the
   repository root **[default]**.
7. Image tags: `postgres:18` and `node:24-bookworm-slim` follow the development compose and `.nvmrc`;
   nginx uses `nginx:stable-alpine` **[default]**. No digests are pinned; Renovate's default Docker
   managers see the tags.

### Files

| Path | What it is |
|---|---|
| `Dockerfile` | stages `base`, `build` (full install, `pnpm build:web`), `prod-deps` (filtered production install), `runtime` |
| `.dockerignore` | keeps the build context to sources, the lockfile and package manifests |
| `docker-compose.yml` | services `app`, `db`, `nginx`, `telegram` (profile `telegram`); volumes `db`, `files` |
| `deploy/nginx/plastic-barrel.conf` | the nginx server block, mounted at `/etc/nginx/conf.d/default.conf` |
| `.env.example` | every variable, with comments, no values for secrets |
| `tools/docker-check/check.ts` | the end-to-end check; `pnpm docker:check` |
| `docs/deployment/docker-compose.md` | how to run, configure, back up and upgrade a farm with compose |

### Dockerfile

```dockerfile
# syntax=docker/dockerfile:1
FROM node:24-bookworm-slim AS base
ENV CI=true COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable pnpm
WORKDIR /app

FROM base AS build
COPY . .
RUN pnpm install --frozen-lockfile --ignore-scripts
RUN pnpm build:web

FROM base AS prod-deps
COPY . .
RUN pnpm install --frozen-lockfile --ignore-scripts --prod \
      --filter "@plastic-barrel/api..." --filter "@plastic-barrel/ext-telegram..."

FROM base AS runtime
ENV NODE_ENV=production
COPY --from=prod-deps /app /app
COPY --from=build /app/packages/web/dist /app/packages/web/dist
RUN mkdir -p /data/files && chown node:node /data/files
USER node
EXPOSE 8080
CMD ["node", "packages/api/src/main.ts"]
```

This is the shape, not the final text. The implementer may add a pnpm store cache mount, drop packages
the runtime does not import (`packages/web/src`, `packages/moonraker-sim`, `tools`) from the runtime
stage, and add OCI labels (`org.opencontainers.image.title`, `org.opencontainers.image.licenses` =
`AGPL-3.0-only`). No label may carry a repository URL or an account name.

`.dockerignore` excludes at least: `.git`, `**/node_modules`, `.local-data`, `.private-terms`, `.env`,
`.env.*`, `packages/web/dist`, `coverage`, `docs`, `.claude`, `.superpowers`, `opencode.json`,
`**/*.tsbuildinfo`, `**/*.test.ts`, `**/*.test.tsx`.

### docker-compose.yml

```yaml
services:
  app:
    build: .
    image: plastic-barrel:local
    init: true
    restart: unless-stopped
    stop_grace_period: 30s
    environment:
      DATABASE_URL: postgres://plastic_barrel:${POSTGRES_PASSWORD:?set POSTGRES_PASSWORD in .env}@db:5432/plastic_barrel
      PB_SECRET_KEY: ${PB_SECRET_KEY:?set PB_SECRET_KEY in .env}
      PB_FILES_DIR: /data/files
      PB_FILES_ACCEL_PREFIX: /_files/
      PB_COOKIE_SECURE: ${PB_COOKIE_SECURE:-false}
      PB_BOOTSTRAP_ADMIN: ${PB_BOOTSTRAP_ADMIN:-}
      PB_BOOTSTRAP_PASSWORD: ${PB_BOOTSTRAP_PASSWORD:-}
      PB_ALLOW_PUBLIC_LIGHT_ADDRESSES: ${PB_ALLOW_PUBLIC_LIGHT_ADDRESSES:-false}
    volumes:
      - files:/data/files
    depends_on:
      db: { condition: service_healthy }
    healthcheck:
      test: ["CMD", "node", "-e", "fetch('http://127.0.0.1:8080/api/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
      interval: 10s
      timeout: 5s
      retries: 6
      start_period: 60s

  db:
    image: postgres:18
    restart: unless-stopped
    environment:
      POSTGRES_USER: plastic_barrel
      POSTGRES_DB: plastic_barrel
      POSTGRES_PASSWORD: ${POSTGRES_PASSWORD:?set POSTGRES_PASSWORD in .env}
    volumes:
      - db:/var/lib/postgresql
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U plastic_barrel -d plastic_barrel"]
      interval: 5s
      timeout: 3s
      retries: 20

  nginx:
    image: nginx:stable-alpine
    restart: unless-stopped
    ports:
      - "${PB_HTTP_PORT:-8080}:80"
    volumes:
      - ./deploy/nginx/plastic-barrel.conf:/etc/nginx/conf.d/default.conf:ro
      - files:/data/files:ro
    depends_on:
      app: { condition: service_healthy }
    healthcheck:
      test: ["CMD", "wget", "-q", "-O", "/dev/null", "http://127.0.0.1/api/health"]
      interval: 10s
      timeout: 5s
      retries: 6

  telegram:
    image: plastic-barrel:local
    profiles: [telegram]
    init: true
    restart: unless-stopped
    command: ["node", "packages/ext-telegram/src/main.ts"]
    environment:
      PB_API_URL: http://app:8080
      PB_API_TOKEN: ${PB_API_TOKEN:-}
      TELEGRAM_BOT_TOKEN: ${TELEGRAM_BOT_TOKEN:-}
      TELEGRAM_API_ROOT: ${TELEGRAM_API_ROOT:-}
    depends_on:
      app: { condition: service_healthy }

volumes:
  db:
  files:
```

Notes:

- Only nginx publishes a port. The server and PostgreSQL are reachable only inside the compose network.
- `postgres:18` keeps its data under `/var/lib/postgresql`, the same mount as `docker-compose.dev.yml`.
- `DATABASE_URL` puts the password into a URL, so the password must not contain URL characters.
  `.env.example` says to generate it with `openssl rand -hex 24`.
- `PB_ORCA_PROFILES_DIR` is not wired in by default, because it needs a bind mount. The guide shows a
  `docker-compose.override.yml` that mounts a folder and sets the variable.
- The Telegram bot talks to the server directly (`http://app:8080`), not through nginx.
- `COMPOSE_PROFILES=telegram` in `.env` turns the bot on. Compose reads that variable from `.env`.

### nginx

`deploy/nginx/plastic-barrel.conf` starts from the configuration in `docs/deployment/file-storage.md`
and applies rulings 4, 5 and 6:

```nginx
map $http_upgrade $connection_upgrade {
  default upgrade;
  ''      close;
}

server {
  listen 80;

  # The server enforces the size limit of each kind of file, so nginx does not.
  client_max_body_size 0;

  # Files are sent by nginx after the server has checked the permission.
  location /_files/ {
    internal;
    alias /data/files/blobs/;
    sendfile on;
    # nginx keeps only some of the server's headers on X-Accel-Redirect, so these are set again.
    add_header X-Content-Type-Options nosniff always;
    add_header Content-Security-Policy "default-src 'none'; frame-ancestors 'none'" always;
    add_header Referrer-Policy same-origin always;
    add_header X-Frame-Options DENY always;
  }

  # The event stream stays open without traffic; the server sends no pings.
  location = /api/events {
    proxy_pass http://app:8080;
    proxy_http_version 1.1;
    proxy_set_header Host $http_host;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection $connection_upgrade;
    proxy_read_timeout 1h;
  }

  location / {
    proxy_pass http://app:8080;
    proxy_http_version 1.1;
    # $http_host keeps the port, which the event stream's same-origin check compares.
    proxy_set_header Host $http_host;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection $connection_upgrade;
    # Do not collect a 500 MB upload on the disk before passing it on.
    proxy_request_buffering off;
  }
}
```

nginx does not terminate TLS. A farm that needs HTTPS puts a tunnel or another proxy in front, or adds a
`listen 443 ssl` block itself, and sets `PB_COOKIE_SECURE=true`.

### .env.example

Every variable either service reads, grouped and commented. Variables with a fixed value in
`docker-compose.yml` are listed as comments that say they are set there and why they must not change
(`DATABASE_URL`, `PORT`, `HOST`, `PB_FILES_DIR`, `PB_FILES_ACCEL_PREFIX`, `PB_WEB_DIST`, `PB_API_URL`).
Secrets have empty values and a comment with the command that generates one:

```sh
# Required. Generate with: openssl rand -hex 24 (letters and digits only: it goes into a URL)
POSTGRES_PASSWORD=
# Required. 32 bytes, base64. Generate with: openssl rand -base64 32
# Keep it: printer API keys and other secrets in the database are encrypted with it.
PB_SECRET_KEY=
```

Then `PB_BOOTSTRAP_ADMIN`, `PB_BOOTSTRAP_PASSWORD`, `PB_HTTP_PORT` (8080), `PB_COOKIE_SECURE` (false),
`PB_ALLOW_PUBLIC_LIGHT_ADDRESSES` (false), `PB_ORCA_PROFILES_DIR` (commented, see the guide),
`COMPOSE_PROFILES` (commented, `telegram`), `TELEGRAM_BOT_TOKEN`, `TELEGRAM_API_ROOT` and `PB_API_TOKEN`.
The replaced variables `PB_VISIT_TOLERANCE_MIN` and `PB_TELEGRAM_GROUP_S` are not listed.
`.gitignore` already allows `.env.example`.

### The check script

`tools/docker-check/check.ts`, run with `pnpm docker:check`. It never reads the person's `.env` and
never touches their stack: it writes its own env file into a temporary folder, passes it with
`--env-file`, and uses its own project name (`-p plastic-barrel-check`) and port (18480, or
`PB_CHECK_PORT`). Each step prints one line starting with `ok`; the first failure prints the step, what
it expected, what it got, and `docker compose logs --tail 100` of the project, then exits 1.

1. Check that `docker compose version` works; otherwise exit 1 with "Docker with Compose v2 is needed".
2. Write the env file: random `POSTGRES_PASSWORD` (hex) and `PB_SECRET_KEY` (32 random bytes, base64),
   `PB_BOOTSTRAP_ADMIN=whiskers`, a random `PB_BOOTSTRAP_PASSWORD`, `PB_HTTP_PORT`.
3. `docker compose ... up -d --build --wait --wait-timeout 300`.
4. `GET /api/health` through nginx: 200 and `{"ok":true}`.
5. `GET /`: 200, `Content-Type` starts with `text/html` (the web app is in the image).
6. `POST /api/auth/login` as `whiskers`: 200 and a `pb_session` cookie.
7. `POST /api/printer-models` with `{"vendor":"Whisker Works","name":"Laser Mouse One","bed":{"polygon":[[0,0],[220,0],[220,220],[0,220]],"maxHeight":250}}`: 201.
8. `PUT /api/printer-models/<id>/image` with a 1x1 PNG embedded in the script as base64 and
   `Content-Type: image/png`: 200.
9. `GET /api/images/<sha256 of the PNG>` through nginx: 200, the same bytes, `Content-Type: image/png`,
   `X-Content-Type-Options: nosniff`.
10. The same request from inside the `app` container, past nginx
    (`docker compose ... exec -T -e PB_CHECK_COOKIE=... app node -e "..."`): `X-Accel-Redirect` is
    `/_files/<ab>/<cd>/<sha256>` and the body is empty. This shows that nginx sent the bytes.
11. `GET /_files/<ab>/<cd>/<sha256>` through nginx: 404 (`internal` works).
12. A WebSocket upgrade of `/api/events` through nginx with the cookie and
    `Origin: http://127.0.0.1:<port>`, using `node:http` and the `upgrade` event: status 101.
13. `docker compose ... down` without `-v`, then `up -d --wait` without `--build`. Log in again (the
    account survived) and fetch the picture again: the same bytes. This shows that both volumes keep
    their data and that the volume marker matches the database.
14. `docker compose ... --profile telegram run --rm --no-deps telegram`: exit code 1 and the output names
    `TELEGRAM_BOT_TOKEN is not set`. This shows that the same image starts the extension.
15. Always, also after a failure: `docker compose ... down -v --remove-orphans` and delete the temporary
    folder, unless `--keep` is given. With `--keep`, print the port, the user name and the password
    instead, so a person can look around.

The last line on success is `docker check passed`.

The script is not part of `pnpm check`: it builds an image and takes minutes. `AGENTS.md` lists it in the
command table.

### What stays manual

- The arm64 build (`docker buildx build --platform linux/arm64 .`). It needs QEMU or an arm64 machine.
  The pull request says whether it ran.
- CPU of `app` while nginx sends a large file (`docker stats`, as in `docs/deployment/file-storage.md`).
  Step 10 of the check proves the mechanism, not the load.
- A real Telegram bot through the `telegram` profile. It needs a bot token, so it stays with the owner.
- Reaching printers from inside the container. The check never connects to printers, real or simulated.

### Out of scope

- Publishing the image to a registry, multi-arch builds in a pipeline, release tags (9.1, 9.5).
- The migration advisory lock of spec 9.3. The compose file runs one `app`, as ADR 0007 requires.
- TLS in nginx, a backup container, PostgreSQL major upgrades.
- The server's hardcoded version string.

## Tasks

### Task 1: The check script, failing

**Files:**
- Create: `tools/docker-check/check.ts`
- Modify: `package.json` (script `"docker:check": "node tools/docker-check/check.ts"`)
- Modify: `AGENTS.md` (one row in the command table: `pnpm docker:check`, builds the image, starts the
  compose stack under its own name and checks it end to end; needs Docker; not part of `pnpm check`)

- [ ] **Step 1:** Write the script as described in "The check script". Keep the steps as a list of named
  functions, so a failure names its step. Use `spawnSync` with an argument array, never a shell string.
- [ ] **Step 2:** Run `pnpm docker:check`. Expected: it fails at step 3 because `docker-compose.yml` does
  not exist yet, and it still runs the cleanup (step 15) without an error of its own.
- [ ] **Step 3:** Run `pnpm lint` and `pnpm --filter @plastic-barrel/tools typecheck`. Expected: both pass.
- [ ] **Step 4:** Commit: `build(tools): add an end-to-end check of the compose stack`.

**Delegate:** sonnet — a script of fifteen plain steps over Node built-ins, with the HTTP details given.

### Task 2: The image

**Files:**
- Create: `Dockerfile`
- Create: `.dockerignore`

- [ ] **Step 1:** Write both files as described in "Dockerfile". Rulings 1, 2, 3 and 7 apply.
- [ ] **Step 2:** `docker build -t plastic-barrel:local .` Expected: the build succeeds.
- [ ] **Step 3:** Check that every module loads:
  `docker run --rm plastic-barrel:local`
  Expected: exit code 1 and `Invalid configuration:` with `DATABASE_URL is not set` and
  `PB_FILES_DIR is not set`. The configuration is read after all imports, so this error means type
  stripping and module resolution work. `ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING` or
  `ERR_MODULE_NOT_FOUND` means they do not.
- [ ] **Step 4:** `docker run --rm plastic-barrel:local node packages/ext-telegram/src/main.ts`
  Expected: exit code 1 and `[telegram] Invalid configuration:` naming `TELEGRAM_BOT_TOKEN`.
- [ ] **Step 5:** Check the contents:
  `docker run --rm plastic-barrel:local sh -c 'id -u; test -f packages/web/dist/index.html && echo web; ls node_modules/.pnpm | grep -cE "^(vite|vitest|typescript|@biomejs|lefthook)@" ; ls -a'`
  Expected: `1000`, `web`, `0`, and a listing without `.git`, `.local-data`, `.private-terms` or `.env`.
- [ ] **Step 6:** `docker image ls plastic-barrel:local` and write the size into the pull request.
  Expected: well under 1 GB. A size close to it means dev dependencies or a second copy of
  `node_modules` came along.
- [ ] **Step 7:** Commit: `build: add the deployment image`.

**Delegate:** strong — pnpm workspaces, Node type stripping and Docker layers interact in ways a quick
fix can hide.

### Task 3: Compose, nginx and the env file

**Files:**
- Create: `docker-compose.yml`
- Create: `deploy/nginx/plastic-barrel.conf`
- Create: `.env.example`

- [ ] **Step 1:** Write the three files as described in "docker-compose.yml", "nginx" and
  ".env.example". Rulings 4, 5, 6 and 8 apply.
- [ ] **Step 2:** `docker compose --env-file .env.example config`
  Expected: it fails and names `POSTGRES_PASSWORD` as missing.
- [ ] **Step 3:** `docker run --rm -v "$PWD/deploy/nginx/plastic-barrel.conf:/etc/nginx/conf.d/default.conf:ro" --add-host app:127.0.0.1 nginx:stable-alpine nginx -t`
  Expected: `syntax is ok` and `test is successful`.
- [ ] **Step 4:** `pnpm docker:check`. Expected: every step prints `ok`, the last line is
  `docker check passed`, and `docker volume ls` shows no `plastic-barrel-check_` volumes afterwards.
  If step 9 shows `application/octet-stream` or no `nosniff`, nginx dropped a header: fix the
  configuration, not the check.
- [ ] **Step 5:** Run `pnpm docker:check` a second time. Expected: it passes again (the cleanup left
  nothing behind that breaks a new run).
- [ ] **Step 6:** Commit: `build: add docker-compose.yml with nginx in front`.

**Delegate:** sonnet — the files are given; the work is making the check pass without weakening it.

### Task 4: Documentation

**Files:**
- Create: `docs/deployment/docker-compose.md`
- Modify: `docs/deployment/file-storage.md`
- Modify: `README.md` (one line under "Documents")

- [ ] **Step 1:** Write `docs/deployment/docker-compose.md`:
  - What runs: the four services, the two volumes, which port is published.
  - First start, as commands to copy: clone, `cp .env.example .env`, generate the two secrets,
    `docker compose up -d --build --wait`, open `http://farm.example:8080`, log in with the bootstrap
    account. Then clear `PB_BOOTSTRAP_ADMIN` and `PB_BOOTSTRAP_PASSWORD` in `.env`: they are only read
    while the database has no users.
  - Printers: the server reaches printers from inside a container. Use IP addresses or names your DNS
    server knows. Names that only mDNS resolves (`scratching-post.local`) do not resolve inside the
    container.
  - HTTPS: nginx serves plain HTTP. Put a tunnel or a proxy with TLS in front, or add a TLS block to
    `deploy/nginx/plastic-barrel.conf`, and set `PB_COOKIE_SECURE=true`. Link the networking options of
    spec 9.7 only if a page for them exists.
  - Telegram: create an API token on an admin account page with `channels.link`, `notifications.view`
    and `printers.view`, fill the three variables, set `COMPOSE_PROFILES=telegram`,
    `docker compose up -d`.
  - Orca profiles folder: a `docker-compose.override.yml` example that bind-mounts a folder read-only
    and sets `PB_ORCA_PROFILES_DIR`.
  - Backups, as commands: `docker compose exec -T db pg_dump -U plastic_barrel --format=custom plastic_barrel > plastic-barrel.dump`
    first, then a copy of the `files` volume, for example
    `docker run --rm -v plastic-barrel_files:/data/files:ro -v "$PWD":/backup alpine tar -C /data/files -czf /backup/files.tar.gz --exclude=./tmp .`.
    Name the real volume as `docker volume ls` shows it. Link the order rule in `file-storage.md`.
  - Upgrading: `git pull`, `docker compose up -d --build --wait`. Migrations run at start. Take a backup
    first.
  - Logs and stopping: `docker compose logs app`, `docker compose stop` (the server stops cleanly on
    `SIGTERM`). Never `docker compose down -v` on a farm: it deletes the database and the files.
  - Checking a change to the image or compose file: `pnpm docker:check`.
- [ ] **Step 2:** In `docs/deployment/file-storage.md`, remove the sentence that the repository ships no
  compose file or image, and replace the "Compose example" section with a short pointer to
  `docker-compose.yml` and `docs/deployment/docker-compose.md`. Replace the nginx block with the shipped
  file's content or a pointer to it, and add the two new points: `Host $http_host` and the headers set
  again in `/_files/`. Keep the explanation of `internal`, the read-only mount and the buffering.
- [ ] **Step 3:** Add `- Running a farm with Docker Compose: [docs/deployment/docker-compose.md](docs/deployment/docker-compose.md)`
  to `README.md`.
- [ ] **Step 4:** Read every command in the new guide once more against the shipped files: variable
  names, service names, ports, paths. Expected: no name in the guide that the files do not have.
- [ ] **Step 5:** Commit: `docs: describe running a farm with docker compose`.

**Delegate:** sonnet — plain prose and commands taken from files that already exist.

### Task 5: Manual checks and the full check

- [ ] **Step 1:** If the machine can build for arm64 (`docker buildx ls` lists `linux/arm64`), run
  `docker buildx build --platform linux/arm64 -t plastic-barrel:arm64-check .`. Expected: it succeeds.
  If it cannot run, say so in the pull request.
- [ ] **Step 2:** `pnpm docker:check --keep`, open the printed address in a browser, log in, open a
  printer model page with the picture. Expected: the picture shows, the browser console has no
  WebSocket or CSP error. Then `docker compose -p plastic-barrel-check down -v`.
- [ ] **Step 3:** Run `pnpm check`. Expected: it passes. The check script is linted and typechecked
  there; it is not run.
- [ ] **Step 4:** In the pull request, list what ran: the `pnpm docker:check` result, the image size,
  the arm64 build or why not, the browser check. List the manual checks from "What stays manual" that
  did not run.

**Delegate:** haiku — running given commands and reporting the results.

## Review Focus

- The runtime image has no dev dependencies, no `.git`, `.local-data`, `.private-terms` or `.env`.
- Nothing in the image or compose file runs as root except nginx's and PostgreSQL's own entrypoints.
- `internal` is on `/_files/`, and the 404 step of the check is still there.
- A check step weakened to pass (a header assertion dropped, the restart step skipped) instead of a fix.
- `Host $http_host` in both proxied locations.
- No account name, registry path or real hostname in labels, examples or docs.
- Nothing calls `docker compose down -v` outside the check's own project name.

## Rulings

The owner confirmed every **[default]** in this file on 2026-11-01.

The pull request adds its own rulings here, each with a link to the owner's comment when it records a
decision.

Rulings made while building, on main at `d7541a1`:

1. `packages/ext-telegram/package.json` lists `@plastic-barrel/core` under `dependencies`, against the
   "no change under `packages/`" constraint. The bot imports it at run time, and a production install left
   it out, so the bot stopped with `ERR_MODULE_NOT_FOUND`. No code changed and no package was added.
2. `docker-compose.yml` sets `name: plastic-barrel-farm`. `docker-compose.dev.yml` runs in the same folder
   with a `db` service, so a shared project name would make `docker compose up` replace the development
   database's container. The volumes are `plastic-barrel-farm_db` and `plastic-barrel-farm_files`.
3. nginx finds `app` through Docker's DNS (`resolver 127.0.0.11`, `proxy_pass $app`) instead of a fixed
   `proxy_pass http://app:8080`, which answered 502 once `app` came back at another address.
4. `location /` has `proxy_read_timeout 15m`. `POST /api/uploads` answers only after the server has read
   the whole gcode file, which takes a small machine more than nginx's 60 seconds.
5. `PB_PRINT_WRITE_HOSTS`, added to main after this plan, is passed through compose and `.env.example`. The
   check stack sets it to `127.0.0.1`.
6. `.dockerignore` lists what enters the build context instead of what stays out.
7. The check has two more steps: a 16 MiB gcode upload through nginx, and nginx following `app` to a new
   address. It names `-f docker-compose.yml` and drops `COMPOSE_`, `POSTGRES_`, `PB_` and `TELEGRAM_`
   variables from its environment, so a person's override file and shell stay out of it.
8. The image tag is `plastic-barrel:${PB_IMAGE_TAG:-local}`, and the check builds `plastic-barrel:check`. A
   shared tag would make the next `up -d` of a farm on the same machine run what the check built.
9. Every service limits its logs to three files of 10 MB, and the `db` healthcheck asks over TCP: the
   socket also answers from the temporary server of the first start.
10. The guide has a restore section and pulls `db` and `nginx` on an upgrade. Both were rehearsed.
