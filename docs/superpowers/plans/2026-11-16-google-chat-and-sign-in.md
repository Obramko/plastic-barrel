# Google Chat and Sign-in with Google Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended)
> or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`)
> syntax for tracking.

**Goal:** People sign in to the farm with their Google account, and the farm talks to them in Google Chat
as it does in Telegram: notifications with buttons in direct messages, and a day thread in the team's space
that shows when to go, today's visits and who will be there. One Google Cloud project and one settings page
serve both.

**Architecture:** Sign-in is OpenID Connect in the core (`openid-client`), with identities in a new table
and the client secret in farm secrets. Google Chat is a new extension, `packages/ext-google-chat`, a separate
process like the Telegram bot. nginx sends Google's events to it; it verifies them with
`google-auth-library` and talks to the core only through the public API. The core keeps the service account
key and gives the extension one-hour access tokens. The core's channel API grows four generic pieces: a
switch per linked chat, link offers, the presser's id on private links, and settings per group chat.

**Tech Stack:** TypeScript on Node 24, Fastify with TypeBox, Kysely on PostgreSQL, React with React Aria
Components and Lingui, vitest; `openid-client` 6 and `google-auth-library` (versions checked with context7 at
build time).

**Spec:** `docs/superpowers/specs/2026-11-16-google-chat-and-sign-in-design.md` ("the spec"; bare section
numbers below are its own). It builds on the notifications design (`2026-11-13-notifications-design.md`).

**Where `main` stands (16 November 2026, `6cc53af1`):**

- Auth: `packages/api/src/auth/plugin.ts` (principal from the `pb_session` cookie or a `pb_` token,
  `SESSION_COOKIE`), `packages/api/src/routes/auth.ts` (login creates a session with
  `accounts.createSession(userId, hash, expiresAt)` and sets the cookie, 14 days), the sign-in throttle in
  `auth/sign-in-throttle.ts`. Users have `id, username, password_hash, created_at`; users are created by
  `POST /api/users` (`routes/users.ts`, `users.manage`). No OIDC code anywhere.
- Web sign-in: `packages/web/src/app/SignIn.tsx` (password form, then "or" and **Kiosk mode**). Account
  tabs: `features/account/accountTabs.ts`, `AccountView.tsx`, `TelegramPanel.tsx` (codes, QR, linked chats).
  Access: `features/access/UsersPanel.tsx`.
- Farm secrets: `packages/db/src/farm-secrets.ts`, `FarmSecretKey = 'github_token' | 'spoolman_password'`,
  write-only routes in `routes/github-token.ts` and `routes/external-services.ts`; encrypted columns are
  listed in `ENCRYPTED_COLUMNS` (`packages/db/src/secrets.ts`).
- Settings: definitions in `packages/core/src/settings.ts` (kinds include `text`); the web's farm tabs and
  `EXTERNAL_SERVICE_SECTIONS = ['spoolman', 'github', 'telegram']` in
  `packages/web/src/features/settings/settingsTabs.ts`; `ExternalServices.tsx`, `TelegramBot.tsx`.
- The server does not know its public address; only `packages/ext-telegram/src/config.ts` reads
  `PB_WEB_URL`.
- Channels: `packages/api/src/routes/channels.ts` (codes, redeem, link list with permissions, language,
  quiet stretches; bot report and pending bot), `channel-clear.ts` (`linkedChatUser()` accepts only a linked
  private chat), `channel-control.ts`, `channel-record.ts`, `visit.ts`, `visit-notices.ts`,
  `shift-end-questions.ts`, `presence.ts`, `quiet-hours.ts`, `scheduler.ts`. Every route takes `channel` as
  a value. Tables `channel_link_codes`, `channel_links (channel, address, user_id, locale, chat_kind,
  created_at)`, `channel_bots`, `channel_messages`, `channel_presses`.
- The Telegram extension: `packages/ext-telegram/src` (`main.ts`, `links.ts` LinkCache, `notifier.ts`,
  `clear-buttons.ts`, `start-confirmation.ts`, `reminders.ts`, `visits.ts`, `shift-end-question.ts`,
  `presence-commands.ts`, `quiet.ts`, `record.ts`, `events-client.ts`, `messages.ts`). Group presses resolve
  to the presser's private chat because a Telegram private chat id is the user id (`bot.ts`,
  `start-confirmation.ts`).
- Deployment: `docker-compose.yml` (`telegram` service, profile `telegram`), `deploy/nginx/plastic-barrel.conf`
  (resolver `127.0.0.11` and `set $app` so names resolve per request), `Dockerfile` production filter.
- The newest migration is `0116-scheduler-mode-changes.ts`.

## Global Constraints

- Node 24. One logical change per commit in the format of `CONTRIBUTING.md`, last line
  `Co-Authored-By: Claude <noreply@anthropic.com>`. Copy `.private-terms` into the worktree first.
- Write the failing test first. Domain code reads no system time. Run only the touched tests and typecheck,
  and `pnpm typecheck` at the root once before handing over; the coordinator runs the full `pnpm check`.
- Each phase is its own pull request. A migration takes the next free number on `origin/main` at the time of
  the pull request; `describeTable` for every new table and column; `pnpm docs:schema`.
- `pnpm api:generate` after route changes. New permission: `channels.credentials` only (phase 2), not for
  kiosks.
- Secrets (client secret, service account key, access tokens, ID tokens, codes) never reach a log, an error
  message, an API answer or a fixture that looks real. Tests use generated keys.
- No test calls Google. Google's endpoints are faked: a local JWKS and token endpoint for OIDC, a fake Chat
  API server for the extension (pattern: `packages/ext-telegram/src/fake-telegram.ts`).
- A server you run sets `PB_PRINT_WRITE_HOSTS=127.0.0.1` and talks only to `pnpm dev:sim`.
- UI follows `docs/design/style-guide.md` and its Review at 1728, 1440, 390 and 375. Ukrainian strings use
  «ви»; `pnpm i18n:extract`; every message has `uk`. Size budgets may grow.
- User docs in English and Ukrainian in the same pull request, `pnpm docs:user --stamp` after the Ukrainian
  page, shots with `pnpm docs:screenshots --only <shot>`.
- Examples use cats and cat toys, the domain `catfarm.example` and addresses at `example.com`.

## Phase 1: sign in with Google

### Task 1.1: the public address

**Files:** `packages/core/src/settings.ts`, `packages/api/src/routes/settings.ts` (if settings are listed
there), web Farm tab under `packages/web/src/features/settings`, tests beside them.

- [ ] Test: `publicUrl` is a farm-scoped text setting, empty by default; a value must be an `http(s)://`
  origin with an optional path and no trailing slash, and is stored without one.
- [ ] Add the setting and its field on Farm settings → Farm with a hint: "The address people open the farm
  at, such as https://farm.catfarm.example. Sign-in with Google and Google Chat need it."
- [ ] Commit `feat: the farm's public address setting (F178)`.

### Task 1.2: identities and users waiting for a role

**Files:** new migration `packages/db/src/migrations/01NN-google-identities.ts`, `packages/db/src/database.ts`,
new `packages/db/src/identities.ts`, `packages/db/src/accounts.ts` (or where users live), tests.

- [ ] Test the repository: link `(provider, subject)` to a user, find by it, refuse a second link of the same
  subject, list a user's identities, unlink; `awaiting_role_since` set on creation by sign-in and cleared
  when the user gets any role (the role assignment path).
- [ ] Migration: `user_identities (provider text, subject text, user_id uuid references users on delete
  cascade, email text, domain text null, created_at)`, primary key `(provider, subject)`, index on
  `user_id`; `users.awaiting_role_since timestamptz null`. `describeTable` both. `pnpm docs:schema`.
- [ ] Commit `feat(db): Google identities and users waiting for a role (F178)`.

### Task 1.3: Google settings and secrets

**Files:** `packages/db/src/farm-secrets.ts` (key `google_client_secret`), `packages/core/src/settings.ts`
(`googleClientId` text, `googleNewUsers` on/off default off, `googleDomains` names), new
`packages/api/src/routes/google-settings.ts`, tests.

- [ ] Test: `GET /api/settings/google` needs `settings.manage` and returns the client ID, whether the secret
  is set and when, new users, domains, and the two derived addresses (null while `publicUrl` is empty);
  `PUT` sets or clears the secret and never echoes it.
- [ ] Implement; register the route in `app.ts`.
- [ ] Commit `feat(api): Google settings with a write-only client secret (F178)`.

### Task 1.4: the OIDC flow

**Files:** add `openid-client` to `packages/api/package.json`; new `packages/api/src/auth/google.ts`
(discovery cached, start, finish), new `packages/api/src/routes/auth-google.ts`, tests with a fake issuer
(own JWKS, token endpoint, discovery document) passed in through the app's dependencies.

- [ ] Tests, against the fake issuer:
  - `start` redirects to the issuer with `code_challenge` S256, `state`, `nonce`, scope `openid email
    profile`, `redirect_uri` from `publicUrl`; sets a signed, HTTP-only, `SameSite=Lax` cookie that lives
    10 minutes.
  - `callback` for a linked subject creates a session like a password sign-in and redirects to `/`.
  - unknown subject, new users off: redirects to `/?signIn=not_linked&email=…`; no user is created.
  - unknown subject, new users on, `email_verified` and `hd` in the domains: creates a user with no roles,
    a unique username from the local part, `awaiting_role_since` set, the identity linked, a session.
  - `hd` missing or not listed, or `email_verified` false: `not_linked`.
  - wrong state, missing cookie, reused code, bad nonce: `/?signIn=failed`.
  - `purpose=link` with a session links the subject to that user; a subject linked elsewhere gives
    `/account?google=taken`.
  - attempts count against the sign-in throttle by address.
  - `GET /api/auth/providers` lists `google` only when client ID, secret and `publicUrl` are set.
- [ ] Implement. The issuer URL is `https://accounts.google.com`, overridable only by the test dependency.
- [ ] `DELETE /api/me/identities/google` unlinks (test first).
- [ ] `pnpm api:generate`. Commit `feat(api): sign in with Google (F178)`.

### Task 1.5: web

**Files:** `packages/web/src/app/SignIn.tsx`, `app/session.ts`, `features/account/AccountView.tsx` (General
tab row), `features/access/UsersPanel.tsx`, new `features/settings/GoogleSettings.tsx`,
`settingsTabs.ts` (`google` section), tests beside each.

- [ ] Sign-in page: below the password form, "or", then **Sign in with Google** (Google's dark button and
  "G" mark), then **Kiosk mode**; shown only when `/api/auth/providers` lists Google. Messages for
  `not_linked` (naming the email) and `failed` (spec {5.2}, {5.8}).
- [ ] A user without roles who has `awaiting_role_since` sees the welcome page of spec {5.6}.
- [ ] Account page: the Google row with **Link Google** / **Unlink**, and the `taken` message.
- [ ] Access tab: "Waiting for a role" beside such users, a count on the tab, and the linked Google address.
- [ ] Settings → External services → Google: the addresses with **Copy**, the sign-in part of spec {4.3}.
  The Chat part comes in phase 3.
- [ ] `pnpm i18n:extract`, uk strings; Review at the four widths. Commit `feat(web): sign in with Google
  (F178)`.

### Task 1.6: user docs, part 1

- [ ] `docs/user/en/getting-started/google.md` and `uk`: the project, the consent screen, the OAuth client,
  the farm's Google page, linking an account, new users and roles. Sign-in and account pages updated.
  Screenshots of the Google page and the sign-in page.
- [ ] Commit `docs(user): set up sign-in with Google (F178)`.

## Phase 2: what every channel gains

### Task 2.1: data

- [ ] Migration: `channel_links.notify boolean not null default true`, `actor text null`, `title text null`,
  `settings jsonb not null default '{}'`; `channel_link_offers (token_hash text primary key, channel,
  address, chat_kind, title, actor, expires_at)`; `channel_bots.last_event_at timestamptz null`.
  `describeTable`, `pnpm docs:schema`. Repository tests first.
- [ ] Commit `feat(db): link switches, offers, actors and group settings (F177)`.

### Task 2.2: the switch per chat

- [ ] Tests: the link list carries `notify`; `PATCH /api/channel-links/{channel}/{address}` with `{ notify }`
  works for the link's own user, for a group's linker and for `settings.manage`, and 403 otherwise;
  `/api/channel-links/mine` shows it.
- [ ] Telegram extension: `LinkCache` keeps `notify`; the notifier, visit announcer, reminders and
  shift-end questions skip chats with `notify` false; commands and presses still work (tests in each).
- [ ] Web: the switch beside each chat on the account page (Telegram panel and later Google Chat).
- [ ] Commit `feat: a switch per linked chat for notifications (F177)`.

### Task 2.3: link offers

- [ ] Tests: `POST /api/channel-links/offers` (`channels.link`) returns a token and expiry, stores only a
  hash; `GET …/offers/{token}` (session) names channel, kind and title; `accept` links the chat to the
  signed-in user with `actor` and `title`, once; expired or used tokens give 400 `invalid_link_offer`.
- [ ] Web route `/connect/$token`: a signed-in page (sign-in first if needed, then back) with **Connect** and
  **Cancel** and the result.
- [ ] Commit `feat: link a chat from a button the bot sends (F177)`.

### Task 2.4: the presser's id

- [ ] Tests: redeem and accept store `actor` for private chats; routes that act for a person accept an
  `actor` and resolve it to the user of the private link with that actor in the same channel; a group press
  with an unknown actor gives 404 `link_not_found`.
- [ ] Telegram: send the presser's user id as `actor` from groups instead of relying on chat id = user id;
  backfill `actor` for existing Telegram private links from their address in the migration of task 2.1.
- [ ] Commit `feat: channel actions find the presser by their channel id (F177)`.

### Task 2.5: short-lived credentials and bot state

- [ ] Add `channels.credentials` to `packages/api/src/permissions.ts` (not for kiosks) and the docs of
  permissions.
- [ ] Tests: `POST /api/channel-credentials/google-chat` with the permission returns `{ accessToken,
  expiresAt }` from an injected token minter; 409 `not_configured` without a key; the key never appears in
  the answer or logs. The real minter signs a JWT (`google-auth-library` `JWT` client, scope
  `https://www.googleapis.com/auth/chat.bot`) and caches the token until five minutes before expiry.
- [ ] The bot report accepts `lastEventAt`.
- [ ] `farm_secrets` key `google_service_account_key`; the Google settings route takes the key file
  (validates `type: service_account`, `client_email`, `private_key`) and reports the email only.
- [ ] `pnpm api:generate`. Commit `feat(api): short-lived channel credentials (F177)`.

### Task 2.6: group chat settings

- [ ] Tests: `GET`/`PUT /api/channel-links/{channel}/{address}/settings` for a group link: the linker or
  `settings.manage`; the body is validated against the day-thread schema of spec {8.7} (other channels get
  the same schema for now); defaults filled on read.
- [ ] Commit `feat(api): settings per group chat (F177)`.

## Phase 3: the Google Chat bot in direct messages

### Task 3.1: the package and the endpoint

**Files:** new `packages/ext-google-chat` (`package.json`, `tsconfig.json`, `src/main.ts`, `config.ts`,
`verify.ts`, `server.ts`, `chat-api.ts`, `fake-chat.ts`), workspace and vitest config.

- [ ] Config tests: `PB_API_URL`, `PB_API_TOKEN` (`pb_…`), `PB_GOOGLE_CHAT_PORT` (default 8090); problems
  reported together; the event address comes from the farm's `publicUrl`.
- [ ] Verification tests with a local signer: a token with the right audience, issuer and email passes;
  wrong audience, wrong email, `email_verified` false, expired or unsigned gets 401; the token is never
  logged.
- [ ] A small HTTP server (Fastify or `node:http`) on `/ext/google-chat/events` that verifies, parses the
  event and answers within 30 seconds; slow work continues after an empty answer.
- [ ] `chat-api.ts`: create, patch and delete messages with a token from `/api/channel-credentials`, a queue
  per space at one message a second, retries with backoff on 429 and 5xx, `client-` message ids.
- [ ] Commit `feat(ext-google-chat): receive and verify Google Chat events (F177)`.

### Task 3.2: linking

- [ ] Tests with the fake Chat API: a message in an unlinked direct message answers with the **Connect to the
  farm** card from a link offer; `/link CODE` redeems; `/unlink` removes; after acceptance the bot says
  "Done" (it learns through the link list on its next refresh or the accept call's event).
- [ ] Commit `feat(ext-google-chat): link direct messages to farm users (F177)`.

### Task 3.3: notifications and buttons

Share, do not copy: move what is channel-neutral out of `ext-telegram` first (grouping, texts in
`messages.ts`, what a notification shows, which buttons it gets, the record) into a new
`packages/channel-kit`, with Telegram's tests still green, then build the Google side on it.

- [ ] Commit `refactor: move channel-neutral bot logic into channel-kit (F177)`.
- [ ] Tests with the fake Chat API: grouped notifications as cards; **Cleared**, **Cleared + repeat**,
  **Rejects…** (dialog), **Spool replaced**, **Yes**, **No**, **Switch off**, **Back to auto** call the same
  core routes as Telegram and update the message; closed lines marked ✓; start confirmation; "Until when do
  you stay?"; "Time to go" as a new message; everything to the record.
- [ ] Commands as in spec {7.6}, from slash commands and from plain text.
- [ ] Commit `feat(ext-google-chat): notifications and buttons in direct messages (F177)`.

### Task 3.4: quiet hours

- [ ] Tests: during a quiet stretch nothing ordinary is sent; danger goes when `dangerRings`; at the end one
  message lists the notifications still open for the person (read from the core, so a restart in between
  changes nothing); nothing is sent when everything closed.
- [ ] Commit `feat(ext-google-chat): hold messages through quiet hours (F177)`.

### Task 3.5: deployment and docs

- [ ] `docker-compose.yml` service `google-chat` (spec {11.1}), Dockerfile filter, nginx location with
  `set $gchat http://google-chat:8090;`. `pnpm docker:check` if time allows; say so in the PR otherwise.
- [ ] Settings page: the Chat part of spec {4.3} (key file, state, linked spaces placeholder).
- [ ] Docs: the Chat half of `getting-started/google.md` (Chat API, Chat app configuration with the command
  table, service account and key, Cloudflare Access bypass), `daily-work/chat-bot.md`, `docker-compose.md`,
  `CONTRIBUTING.md` "Running the Google Chat bot locally" (with the fake Chat API).
- [ ] Commit `feat: run the Google Chat bot with compose (F177)` and `docs(user): Google Chat (F177)`.

## Phase 4: the day thread

### Task 4.1: linking spaces and presses in spaces

- [ ] Tests: `ADDED_TO_SPACE` posts the **Connect this space** card; accepting links the space as a group with
  its title; a press in the space acts for the presser through their actor; a presser without a private link
  gets a `privateMessageViewer` message with **Connect**.
- [ ] Commit `feat(ext-google-chat): link spaces (F177)`.

### Task 4.2: the head message

- [ ] Pure function tests (clock injected): from the visit forecast, presence and farm state build the card
  of spec {8.2}: when to go (or no need), visits today with past ones in `<s>`, the next in bold, who will be
  there with mentions, farm now; the parts the settings turn off are left out; texts in en and uk.
- [ ] The thread opens at the configured time with a `threadKey` per space and date; the head message is
  patched when the forecast, presence or farm state changes, at most once per grouping window; a message
  that can no longer be patched is sent again.
- [ ] Commit `feat(ext-google-chat): the day thread's head message (F177)`.

### Task 4.3: presence buttons and dialogs

- [ ] Tests: each button of spec {8.3} opens a dialog with times (or acts at once) and calls the same core
  routes as `/staying`, `/coming`, `/break`, `/leaving`, `/skip`, `/dropby`, `/free`, `/busy`; the head
  message follows.
- [ ] Commit `feat(ext-google-chat): presence buttons in the day thread (F177)`.

### Task 4.4: replies and settings

- [ ] Tests: replies by setting (time to go with mentions, danger with the chosen mentions, presence trace
  without mentions, printer notifications when turned on); defaults as spec {8.7}.
- [ ] Web: **Configure** on the Google page opens the space's settings (style guide; settings list on the
  left is not needed for one dialog).
- [ ] Docs: the day thread in `daily-work/chat-bot.md`, both languages, with a shot of the settings dialog.
- [ ] Commit `feat: day thread replies and space settings (F177)`.
