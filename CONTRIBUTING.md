# Contributing

Design documents live in `docs/superpowers/specs/`, decisions in `docs/adr/`, research in
`docs/research/`.

## Setup

1. Install Node.js 24 (`nvm install` reads `.nvmrc`) and enable pnpm with `corepack enable pnpm`.
2. Run `pnpm install`. It also installs the git hooks.
3. Optionally install [gitleaks](https://github.com/gitleaks/gitleaks). The pre-commit hook uses it when it
   is on your `PATH`; CI runs it on every pull request either way.

Run `pnpm check` (lint, typecheck, tests) before you push. `AGENTS.md` lists the other commands.

### Running the server locally

1. `pnpm db:up`, then create a database for the server:
   `docker exec plastic-barrel-db psql -U postgres -c "create database plastic_barrel"`.
2. Create `.local-data/server.env` (gitignored):

   ```
   DATABASE_URL=postgres://postgres:postgres@127.0.0.1:54329/plastic_barrel
   PB_SECRET_KEY=<output of: openssl rand -base64 32>
   PORT=18080
   HOST=127.0.0.1
   PB_BOOTSTRAP_ADMIN=admin
   PB_BOOTSTRAP_PASSWORD=<at least 8 characters>
   PB_FILES_DIR=<the absolute path of a folder for stored files, outside the checkout>
   ```

3. `pnpm dev:sim` in one terminal for simulated printers, `pnpm dev:server` in another.
4. The API is at `http://127.0.0.1:18080/api`, its OpenAPI document at `/api/openapi.json`.
   `PB_COOKIE_SECURE=true` sets the Secure flag on the session cookie when the server is behind HTTPS.
   Printer models are imported from Orca Slicer's latest release on GitHub; `PB_ORCA_PROFILES_DIR`
   points the server at a local Orca `resources/profiles` folder instead, for a farm without internet
   access.
   `PB_FILES_ACCEL_PREFIX` (such as `/_files/`) lets a front nginx send stored files; leave it unset locally.
   Deployment details are in [docs/deployment/file-storage.md](docs/deployment/file-storage.md).
   Everything that is not infrastructure, such as the next-visit tolerance, is a setting in the
   database (`GET /api/settings`), with a default that works on a fresh database.
5. For the web app, run `pnpm dev:web` and open `http://localhost:5173`, or run `pnpm build:web` once
   and the server serves the build at `/`. `PB_WEB_DIST` points the server at a build elsewhere.
   To open it from a phone on the same network, start the server with `HOST=0.0.0.0` and open
   `http://<this computer's address>:18080`.
   Browsers install the app on a home screen, and run its service worker, only over HTTPS or on
   `localhost`; over plain HTTP on the network the app works the same, just not installed.

### Running the Telegram bot locally

The bot is an extension: a separate process that talks to the server through the public API with an API
token, like any other client.

1. Create a bot with [@BotFather](https://t.me/BotFather) and keep its token.
2. Create the extension's API token with the permissions `channels.link`, `notifications.view` and
   `printers.view`. In the web app it is "Create token" on the Tokens tab of an admin's account page.
   Without the web app, sign in to the running server as an admin and create it with curl:

   ```
   curl -c /tmp/pb.jar -H 'content-type: application/json' \
     -d '{"username":"admin","password":"<password>"}' http://127.0.0.1:18080/api/auth/login
   curl -b /tmp/pb.jar -H 'content-type: application/json' \
     -d '{"name":"telegram","permissions":["channels.link","notifications.view","printers.view"]}' \
     http://127.0.0.1:18080/api/tokens
   ```

   Either way the `pb_…` token is shown once.
3. Create `.local-data/telegram.env` (gitignored). The bot needs all three variables; without one it
   stops at start and names what is missing:

   ```
   TELEGRAM_BOT_TOKEN=<token from BotFather>
   PB_API_URL=http://127.0.0.1:18080
   PB_API_TOKEN=<pb_… token from step 2>
   ```

   How long notifications are collected before one message goes out is the farm setting
   `telegramGroupS` (`PUT /api/settings/farm`, 30 seconds by default).

4. `pnpm dev:telegram`. At start the bot reports its username to the server
   (`PUT /api/channel-links/telegram/bot`, which needs `channels.link`); the log says so if the server
   refused. The server keeps the first username it hears. If you switch to another bot, an admin
   accepts the new username on the account page.
5. To link a chat, open your account page in the web app and press "Get a link code". Scan the QR code
   with a phone or press "Open in Telegram", then press Start in Telegram: the link
   `https://t.me/<bot>?start=<code>` sends `/start <code>`, which the bot redeems. Sending
   `/link <code>` works too, and it is the only way shown until the bot has reported its username.
   Without the web app, create the code with `POST /api/channel-links/codes` and `{"channel":"telegram"}`
   as the user who should get the messages. The code is valid for 10 minutes and works once.
   `/status` shows printer states, `/unlink` stops the messages.

The bot only sends to linked chats whose user has `notifications.view`. It answers every other text
message with a short help text and nothing about the farm. Photos, stickers, voice notes, videos and
documents get no answer in any chat. A private chat gets messages in its user's language and time
zone; a group chat gets the farm's. Setting, changing and ending a clearing hold goes out at once,
without the grouping window, and also reaches chats whose user has `printers.operate` without
`notifications.view`.

When the should-go time of the next visit comes, each linked chat gets one "Time to go to the farm"
reminder naming the waiting printers (spec 4.8.6). The bot asks the server every 30 seconds
(`GET /api/channel-links/visit-reminders`), which plans a private chat with its user's settings and a
group chat with the farm settings, and only lists chats whose user has `printers.view`. Reminders that
are already due when the bot starts are not sent again.

The reminder has an "I'm going" button (spec 4.8.6a). Pressing it in a private chat says the chat's
user is on the way; in a group it counts for whoever pressed it, if they have linked their own private
chat with the bot. The bot then edits the reminders it has sent: the person on the way gets a "Not
going" button, everyone else reads who is coming and when they set off, and nobody else gets a new
reminder for that visit. If nobody confirms a check or clears a plate within `onMyWayTimeoutMin` (farm
setting, 30 minutes by default), or the person takes it back, every chat is reminded again (at most
once in five minutes; taking it back within two minutes of pressing reminds nobody). The bot
keeps the ids of the reminders it sent in memory, so after a restart it does not edit older ones.

## Commit messages

We use [Conventional Commits](https://www.conventionalcommits.org/). release-please builds the changelog
and the next version from them.

```
type(scope): subject

Optional body: why the change was made. The diff already shows what changed.

Optional footers
```

- **Types:** `feat`, `fix`, `docs`, `refactor`, `perf`, `test`, `build`, `ci`, `chore`, `revert`.
- **Scope** is optional. Use a package name (`core`, `api`, `adapter-moonraker`, `catalog-orca`,
  `moonraker-sim`, `web`, `ext-telegram`, `sdk`) or an area (`deps`, `spec`, `release`).
- **Subject:** English, imperative mood ("add", not "added"), lower case, no trailing period, at most 72
  characters.
- **Breaking changes:** add `!` after the type or scope and a `BREAKING CHANGE: ...` footer.
- **Issue references** go in footers: `Refs #12`, `Fixes #12`.
- **AI disclosure** is required, see below.

## Branches and merging

- Branch names follow `type/short-description`, for example `feat/plate-clear-macro`.
- Nobody pushes to `main` directly. Every change goes through a pull request.
- Pull requests are squash-merged, so the PR title becomes the commit on `main`. **The PR title must
  follow Conventional Commits**; commits inside a branch may be informal.
- History stays linear: rebase the branch on `main` before merging, no merge commits.
- Signed commits are welcome but not required.

## AI disclosure

AI-assisted work is welcome. Hiding it is not. Every contribution made with an AI tool says so explicitly:

- **Commits** carry a `Co-Authored-By` trailer for the AI tool, for example
  `Co-Authored-By: Claude <noreply@anthropic.com>`.
- **Issues and comments** written by an AI agent start with a line saying so, for example
  "Written by an AI agent (Claude Code, claude-opus-5-5)."
- **Pull requests** opened or written by an AI agent end their description with this line:

  > This pull request was generated by an AI agent and I have not reviewed it.

  Only a human who has actually reviewed the change may remove or reword that line. A pull request that
  still carries it is treated as unreviewed.

The pull request template asks every contributor whether AI was used and whether a human reviewed the
result.

## Checks

Git hooks (lefthook):

- pre-commit: Biome on staged files, the private terms check on added lines, gitleaks if installed.
- commit-msg: commitlint and the private terms check on the message. A private name in a commit message
  leaks just as much as one in code.

The private terms check reads `.private-terms`, a local and gitignored denylist (one term per line). Without
that file it skips. `AGENTS.md` explains how to keep it up to date.

CI (GitHub Actions) runs lint, typecheck, tests and gitleaks on pull requests only, and checks
that the PR title follows Conventional Commits.
