# Contributing

Design documents live in `docs/superpowers/specs/`, decisions in `docs/adr/`, research in
`docs/research/`.

## Setup

1. Install Node.js 24 (`nvm install` reads `.nvmrc`) and enable pnpm with `corepack enable pnpm`.
2. Run `pnpm install`. It also installs the git hooks.
3. For the OrcaSlicer plugin in `packages/orca-plugin`, install Python 3.12, the version OrcaSlicer embeds.
   `pnpm check` runs its tests with `python3`; set `PYTHON` to use another interpreter.
4. Optionally install [gitleaks](https://github.com/gitleaks/gitleaks). The pre-commit hook uses it when it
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
   `pnpm dev:seed` once fills an empty development database with a small catalog of parts, products,
   colours and plates, since plates come only from sliced files otherwise.
4. The API is at `http://127.0.0.1:18080/api`, its OpenAPI document at `/api/openapi.json`.
   `PB_COOKIE_SECURE=true` sets the Secure flag on the session cookie when the server is behind HTTPS.
   Printer models are imported from Orca Slicer's latest release on GitHub; `PB_ORCA_PROFILES_DIR`
   points the server at a local Orca `resources/profiles` folder instead, for a farm without internet
   access.
   A server you run only to check your work uses its own database, so it knows only the simulator
   printers you add to it.
   `PB_FILES_ACCEL_PREFIX` (such as `/_files/`) lets a front nginx send stored files; leave it unset locally.
   `PB_COMMIT` names the commit the server was built from; the image build sets it from the build
   argument of the same name, and the health view and the log export show it. `pnpm build:web` takes it
   as the id of the web build (`build-id.txt`), or the checked-out commit when it is unset; the event
   stream announces that id so open copies of the app notice a new build.
   `PB_TRUSTED_PROXIES` lists the proxies (addresses, CIDR ranges or host names) whose `X-Forwarded-For`
   the server believes; leave it unset locally, where the client is the peer of the connection.
   `PB_ALLOW_PUBLIC_LIGHT_ADDRESSES` set to `true` lets WLED lights be driven at any address, not only in
   private networks. Leave it unset unless the farm needs it: whoever holds `lights.manage` can then make
   the server call any address it can reach.
   Deployment details are in [docs/user/en/running-the-server/file-storage.md](docs/user/en/running-the-server/file-storage.md).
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

   How long notifications are collected before one message goes out is the setting
   `notificationGroupS` (30 seconds by default): a private chat uses its user's value
   (`PUT /api/settings/mine`), a group chat the farm's (`PUT /api/settings/farm`). A line still
   waiting when its notification closes is dropped. With `closedMessages` set to `mark`, the bot
   also edits messages it already sent and marks the closed line, for 48 hours after sending.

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
   At start the bot sets its command menu, the list Telegram shows next to the message field: every
   command in a private chat, and in a group only `/status`, `/link`, `/unlink` and `/help`, in English
   and Ukrainian, as the Telegram app's language picks. A linked chat gets a menu of its own in its link's
   language instead, set when it links and for every linked chat at start, and loses it when it
   unlinks. The confirmation of a link and `/help` in a linked chat also follow the link's language.

The bot only sends to linked chats whose user has `notifications.view`. It answers every other text
message with a short help text and nothing about the farm. Photos, stickers, voice notes, videos and
documents get no answer in any chat. A private chat gets messages in its user's language and time
zone; a group chat gets the farm's. Setting, changing and ending a clearing hold goes out at once,
without the grouping window, and also reaches chats whose user has `printers.operate` without
`notifications.view`.

When the should-go time of the next visit comes, each group chat and each private chat of a person on
shift gets one "Time to go to the farm" reminder naming the waiting printers (spec 4.8.6 and 4.9). A
person is on shift when their schedule, an exception or an announced change puts them at the location
at that time, or their shift ended no more than their `visitToleranceMin` before. A visit that belongs
to the staffed hours alone, and every visit at a location with no staffed hours, schedules or
announced changes, reaches the group chats only. The bot asks the server every 30 seconds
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

The bot also announces the next planned visit at each location (spec 4.3.12, scheduler spec 4.9), for
example "Visit at 14:30 at Farm: Luna, Mittens (5 printers), change the spool on Tiger", or "Visit now"
for one that is due, whose time moves with the clock. It follows the
`visits` message of the event stream, which carries the forecast of `GET /api/visits/forecast`, so the
token needs `printers.view`; the printer and location names come from `GET /api/printers` and
`GET /api/locations`. The message lists up to six printers to clear in walk order and counts the rest,
names the printers that need a spool change apart, and names the location only when the farm has more
than one. It goes to the private chats of the people on shift and to every group chat; a visit of the
staffed hours, which names nobody, goes to the group chats only. Chats need `notifications.view` and
`printers.view` for their user. Forecasts are collected for the farm's grouping window (the farm value of `notificationGroupS`) and
the latest one is announced. A chat gets a visit once: when the visit's time or printers change, the
bot edits that message, and when the visit has passed the next one is a new message. Times are in the
chat's time zone, and message ids are kept in memory, so after a restart the current visits are
announced again. The runout advice lines of the scheduler are not part of the message yet.

Under "print finished" the bot puts the buttons "Cleared", "Cleared, repeat" and "Rejects…" (M2c spec
7), and under the notification of a print paused for a runout "Spool replaced". "Rejects…" opens "All
rejected", "Some rejected" and a stepper: one row per part with its count (from what the printer
skipped, up to what the plate made) and minus and plus, then "Done", which sends the numbers. The stepper
and "All rejected" need `prints.reject` ("Rejects…" itself and "Some rejected" need only `printers.operate`), and
the counts stay in the bot's memory for an
hour; a press after that or after a restart opens it again from the run's numbers. A plate with more than
20 parts gets only the two answers, since its numbers do not fit a keyboard; they are entered in the app. The buttons need `printers.operate` for the chat's user in a private
chat, plus `prints.start` for the repeat and `prints.reject` for "All rejected"; a group chat always shows them. A press acts as the person
who pressed, in a group through their own private chat with the bot, and the server checks their
permissions: `POST /api/channel-links/{channel}/{address}/runs/{runId}/clear` and
`…/printers/{printerId}/spool-replaced`. Someone without a private link gets a refusal. After a press
the buttons go from every copy of the notification and its line says who did what; a button for a plate
that was cleared meanwhile answers "already cleared". The bot reads the run waiting on each plate with
`GET /api/print-runs?waiting=true`. If the repeat cannot start, the person who pressed gets the
reason as a notification. It links to the printer's page when the farm has a public address: the
server's `PB_WEB_URL` (for example `https://farm.catfarm.example`) or, without it, "Public address" in
Farm settings. The bot reads it from the server when it starts. After a restart the bot has forgotten
the messages it sent: a press still works, but takes every button off the message and appends the note.

In a private chat, people tell the scheduler about their own presence (scheduler spec 4.2). The bot
posts to `POST /api/channel-links/{channel}/{address}/presence`, so the chat's user needs
`printers.operate`; a group chat is refused. The commands:

| Command | Says |
|---|---|
| `/leaving now` or `/leaving 18:00` | you leave now, or at that time |
| `/staying 23:00` | you stay until that time |
| `/skip tomorrow`, `/skip tomorrow morning`, `/skip tomorrow afternoon` | you do not come that day, 00:00 to 12:00, or 12:00 to 24:00 |
| `/coming tomorrow 10:00-20:00` | you come at those hours |
| `/dropby 20:00 22:00` or `/dropby 20:00-20:45` | you drop by within those hours |

`today` works wherever `tomorrow` does, and `/coming` and `/dropby` mean today without a day word. A
time that has passed today in `/leaving` and `/staying` means the next time it is that time. With
several locations the location name is the last word (`/leaving 18:00 Home`, any case); the bot
refuses an unknown name or a missing one and lists the locations. Times are read in the location's time
zone, and the answer repeats them in the person's own zone when it writes them differently. The
command words are English, and the bot also takes `сьогодні`, `завтра`, `зранку`, `після обіду` and
`зараз` for `today`, `tomorrow`, `morning`, `afternoon` and `now`.

A command without its time, as Telegram sends it from the command menu, asks for it with buttons:
`/leaving` offers now, in 30 minutes and in an hour; `/staying` one or two more hours and 23:00;
`/skip` today, this afternoon and tomorrow, its morning or afternoon; `/coming` and `/dropby` ask the
day and then offer the person's own hours that day from `GET /api/presence`, or the location's staffed
hours when they have none. With several locations the bot asks the location first. "Other time…"
makes the next message in the chat the answer. A pressed button writes the change and turns the
question into the answer. A question lasts ten minutes, and only the newest one in a chat counts; the
bot keeps them in memory, so a restart forgets them. `/link` without a code asks for it the same way.

### Running the Google Chat bot locally

The Google Chat bot is an extension like the Telegram bot (`packages/ext-google-chat`). Google sends it
events over HTTPS, which a local run cannot receive, so a fake Chat stands in for Google: it serves the
Chat API and Google's signing certificates, and turns what you type into events signed as Google signs
them. No request reaches Google.

1. Set the farm's public address under Farm settings, General, for example `http://127.0.0.1:18080`. The
   bot accepts only events signed for `{public address}/ext/google-chat/events`.
2. Create the extension's API token as for Telegram, with the permissions `channels.link`,
   `channels.credentials`, `notifications.view`, `printers.view` and `presence.view`.
3. Create `.local-data/google-chat.env` (gitignored):

   ```
   PB_API_URL=http://127.0.0.1:18080
   PB_API_TOKEN=<pb_… token from step 2>
   PB_GOOGLE_CHAT_PORT=8090
   GOOGLE_CHAT_API_ROOT=http://127.0.0.1:18091
   GOOGLE_CHAT_CERTS_URL=http://127.0.0.1:18091/oauth2/v1/certs
   GOOGLE_CHAT_FAKE_TOKEN=fake-local
   ```

   `GOOGLE_CHAT_FAKE_TOKEN` is sent to the fake Chat API instead of a token the server mints from the
   service account key, so a local run needs no key. The bot refuses it unless `GOOGLE_CHAT_API_ROOT`
   points at a fake. Without these three variables the bot talks to Google.
4. In one terminal, `pnpm dev:fake-chat` (port `FAKE_CHAT_PORT`, 18091 by default; `PB_PUBLIC_URL` if the
   public address differs from `http://127.0.0.1:18080`). In another, `pnpm dev:google-chat`.
5. Type into the fake: any text is a direct message from one person, such as `hello` or `/status`, and
   `click <data>` presses the newest button whose data is `<data>`, such as `click q:60`. The fake prints
   the bot's answer and every message the bot posts or edits through the API.

The first message gets the **Connect to the farm** card. Open its link in a browser where you are signed
in and press **Connect**, or create a code with `POST /api/channel-links/codes` and
`{"channel":"google-chat"}` and send `/link <code>`. From then on the chat gets notifications, reminders
and questions as a Telegram private chat does, with the buttons on a card. A press answers with
`UPDATE_MESSAGE` when its message changes; "Rejects…" and "Other time" answer with a dialog, which the
fake prints but cannot fill in.

While the person is in a quiet stretch, the bot holds what it would send and, when the stretch ends,
sends one message with the notifications still open for them (Google spec 7.7). The bot reports to the
server when Google last called it, at most once a minute, for the Google page of Farm settings.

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

## Releases

Versions follow [Semantic Versioning](https://semver.org/) from `0.1.0`. `.github/workflows/release.yml`
runs [release-please](https://github.com/googleapis/release-please) on every push to `main` once the
repository is public. It keeps one draft pull request open, `chore(main): release 0.2.0`, that adds what was
merged since the last release to `CHANGELOG.md` and sets the version in `package.json` and
`.release-please-manifest.json`. The changelog lists `feat`, `fix`, `perf` and `revert` commits, with a
pull request's title as its line; other types stay out. Before `1.0.0` a `feat` or a breaking change raises
the minor version and a `fix` the patch.

To make a release:

1. Press "Ready for review" on that pull request. A model (`MODEL` in `tools/release/notes.ts`) then writes
   what the release brings, for a farm owner, in English and Ukrainian (`.github/workflows/release-notes.yml`).
   It takes a few minutes. This is the only thing that asks the model for a release; a push to `main` does not.
2. Read the text. It is in the same pull request, on the pages `docs/user/en/releases.md` and
   `docs/user/uk/releases.md`, and a comment shows how the GitHub release will look and which pull requests the
   text leaves out. To change it, edit the two pages on the release branch.
3. Put the `ready to merge` label on the pull request to run the checks, and run the upgrade check (below).
4. Merge it.

Good to know:

- A `feat` or `fix` merged into `main` in the meantime makes the pull request a draft again, without the text
  and your edits. On a later day any other merge does too, because the date of the release changes. Press
  "Ready for review" when you are about to release.
- To have the text written again, press "Convert to draft" and then "Ready for review". Your edits are
  replaced; they stay in the history of the branch.
- When the "Release notes" run fails, start it again or press the two buttons.
- Until the model has written its text, the pages hold the plain list of changes. A release merged that way
  works, and shows the list. The same happens without the key, or when the model gives no usable text; the run
  and the comment then say why.
- The model reads the titles and descriptions of the pull requests, so describe what a person on the farm
  notices. Something they have to do before the upgrade belongs in the description, and the title then has a
  `!` (`feat!: ...`).
- To try the text without a release: Actions > Release notes > Run workflow. The notes appear in the run's
  summary and nothing changes, but it asks the model too. `tools/release/notes.ts` does the same on your
  machine, also with another model.

Merging that pull request makes the release:

1. release-please tags the merge commit `v0.2.0` and creates the GitHub release.
2. `images.yml` builds `plastic-barrel` and `plastic-barrel-nginx` for `linux/amd64` and `linux/arm64`,
   each on a runner of its own architecture, and pushes them to `ghcr.io/<owner>/` with the tags `0.2.0`,
   `0.2` and `latest`.
3. The release gets two files for people who install without the code: `docker-compose.yml` with the
   images pinned to `0.2.0` and its `build:` lines removed (`tools/release/compose-asset.ts`), and
   `env.example`.
4. The release gets its text (`tools/release/body.ts`): both languages and the full list of changes, folded,
   how to upgrade, and a "Database migrations" section with the migrations added since the previous release,
   each with the first sentence of its comment (`tools/release/migrations.ts`). Write that sentence for a
   farm owner.

Before merging the release pull request, run the upgrade check: Actions > Upgrade check > Run workflow, or
`pnpm upgrade:check` on a machine with Docker. It also runs on a pull request that changes the
migrations, once it gets the `ready to merge` label. It upgrades from its baseline, `BASELINE` in `tools/upgrade-check/farm.ts`, and its farm is
SQL written for the baseline's schema. After a release, move the baseline to it: set `BASELINE` and
`BASELINE_MIGRATION` to the release, then run `pnpm exec vitest run tools/upgrade-check`, which fails on the
first table or column of the farm that changed, and bring the farm up to date. `--from` takes the
baseline as a published image instead of its commit.

The release pull request is opened with the workflow's own token, and GitHub runs no workflow for it until a
person puts the label on it or presses "Ready for review". A tag pushed by hand, such as `v0.3.0-rc.1`, runs
`images.yml` alone: a pre-release gets only its own image tag, and no GitHub release is made.

What the repository needs once, in its settings: Actions may create pull requests (Settings, Actions,
General), the Actions secret `ANTHROPIC_API_KEY` holds a Claude API key (Settings, Secrets and variables,
Actions), and both container packages give this repository's Actions write access (the package's
settings, Manage Actions access).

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

CI (GitHub Actions) runs on pull requests only. Every push gets the quick checks: gitleaks and the PR title,
which follows Conventional Commits. The full checks (lint, typecheck, tests and the rest of `ci.yml`) run once,
right before a merge: a maintainer puts the `ready to merge` label on the pull request. After a later push, take
the label off and put it back to run them again. Until then, run `pnpm check` on your machine.
