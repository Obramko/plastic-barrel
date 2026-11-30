# Manager Health and Debug Logs Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan
> task by task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An admin sees how the manager itself is doing (storage, the event stream from printers,
queues and delays, uptime and version) on a System tab of the farm settings, switches detailed logs on
per category at runtime, and downloads the recent log as one JSON Lines file that an agent can read
next to a bug report. Secrets never reach the log.

**Architecture:** `packages/api/src/log-book.ts` keeps the recent log in memory: every line of the
server's own log at `info` and above (the Fastify logger writes to stdout and to the book), and the
debug entries of the categories that are on. `packages/api/src/redact.ts` cleans every entry before it
is stored. Modules that have something to say get a `DebugLog` (`on(category)`, `write(category, msg,
fields)`); most entries come from hooks that already exist, so the core changes little: the farm
reports each adapter event's queue wait, the scheduler loop reports its runs, and the Moonraker
adapter reports its connection steps. `packages/api/src/health.ts` gathers the health view from the
database, the file store, the farm, the loop, the jobs, the upload sessions and the event stream.

**Tech Stack:** TypeScript on Node 24, Kysely on PostgreSQL, Fastify with TypeBox and pino, React with
React Aria Components and Lingui, vitest.

**Backlog:** F31 (health tab) and F74 (debug logs).

## Spec amendment

This adds to the main design (`2026-10-25-farm-manager-design.md`, section 9, operations).

### Health of the manager (F31)

`GET /api/system/health` (permission `system.view`) answers one snapshot, read when asked:

- **Server:** version, commit (`PB_COMMIT`, empty when the image was built without it), Node.js version,
  start time, memory in use (RSS and heap), and the event loop delay over the last minute (median,
  99th percentile, maximum). The event loop delay says whether the server keeps up at all.
- **Storage:** the database size and its five largest tables; stored files by backend (count and bytes);
  free and total space of the files volume; files nothing uses.
- **Printer events:** per printer, its connection, the events it sent in the last minute and on average
  per minute over the last 15 minutes, when the last one came, how long events waited in the printer's
  queue over the last 5 minutes (95th percentile and maximum), and how many wait now.
- **Queues and delays:** the scheduler's mode, its last decision run (when, how long, why), runs and
  failed runs in the last hour, events waiting for the next run; running dispatch jobs; open
  notifications and those raised in the last hour; event stream clients connected; open upload
  sessions and the bytes they hold on disk.

The web app shows it on Farm settings → System → Health and asks again every 10 seconds while it is
open. Nothing here changes anything, and nothing is stored.

### Debug logs (F74)

Categories, all off by default:

| Category | What it records |
|---|---|
| `printer-link` | Moonraker connection steps: connecting, identified, socket lost and the retry delay, request errors, Klipper state while waiting for ready |
| `printer-state` | A printer's connection, Klipper state, print state and job file when one changes; its technical state, the check latch and its reason, its mode |
| `scheduler` | Decision runs (the events, how long, what each printer got) and dispatch jobs starting and ending |
| `notifications` | Notifications raised and closed, event stream clients connecting and leaving |
| `uploads` | Upload sessions opened, finished, failed and swept |
| `lights` | Light changes and failed light commands |
| `requests` | Every API request: method, route, status, time taken |

The server's log at `info` and above (warnings, errors, start and stop) is always kept, except request
lines, which belong to `requests`.

- `GET /api/system/logs` and `PUT /api/system/logs` (permission `logs.manage`) read and set the
  categories. They take effect at once, without a restart, and survive one: they are kept in
  `system_state` under `debug_log_categories`.
- `GET /api/system/logs/export?people=hidden|shown` (permission `logs.manage`) downloads
  `plastic-barrel-log-<time>.jsonl`. The first line is the header: `type: "header"`, version, commit,
  Node.js version, export time, the server's and the farm's time zone, the first and last entry's time,
  the categories on, how many entries there are and how many were dropped, the printers (id, and name
  when shown) and the farm settings. Every further line is one entry: `time` (ISO with milliseconds),
  `level`, `category` (`server` for the server's own log), `msg`, and its fields, among them
  `printerId` where a printer is concerned.
- **Bounds:** in memory only. At most 20 000 entries and 16 MiB of JSON, whichever comes first; the
  oldest go first and the header counts them. An entry longer than 8 KiB has its long strings cut. A
  restart empties the book (the categories stay on).
- **Secrets never get in.** Before an entry is stored: values under keys that name a password,
  secret, token, API key, authorization, cookie or session become `[redacted]`; chat ids become
  `chat:<hash>` (HMAC with a key made at start, so one chat keeps one hash within a run and the id
  cannot be read back); in strings, `pb_` access tokens, Telegram bot tokens, `Bearer` values, the
  password in a URL and `api_key`, `apikey`, `token`, `access_token`, `password` query values are
  replaced; kiosk pairing and link codes in paths become `[code]`.
- **People and places on export:** by default (`people=hidden`) printer names become `printer <first 8
  characters of its id>`, user names become `user <first 8 characters of their id>`, and IP addresses
  and URL hosts become `[address]`. `people=shown` leaves them, for the owner's own use.

### Permissions

- `system.view`: see the manager's health. Granted to `admin`. Not for kiosks.
- `logs.manage`: switch debug log categories and export the log. Granted to `admin`. Not for kiosks.
  Not restricted: it gives no other permission, and the export hides secrets in any case.

## Decisions taken without the owner

1. One tab, **System**, with a list on the left: Health and Debug logs (two sections of one tab, as the
   settings pages with several sections do).
2. Two permissions, not one: seeing health is reading, switching logs changes what the server keeps.
3. Memory, not disk, for the book: nothing to rotate or clean, and a bug report wants the last hours,
   not days. 16 MiB caps the cost.
4. The Telegram bot is its own process; its log stays its own. The server side of notifications is the
   `notifications` category.
5. Export hides names and addresses unless asked, since the file is meant to be attached to issues.
6. Health is read on request, with no history: a chart over time is a later step if wanted.

## Global constraints

- Node 24. One logical change per commit, `Co-Authored-By: Claude <noreply@anthropic.com>`.
  `.private-terms` copied into the worktree.
- Failing test first. Domain code reads no system time (`Clock`). Only touched tests and typechecks,
  root `pnpm typecheck`, `pnpm size:web` and `pnpm i18n:check` before handing over.
- English and Ukrainian strings together, Ukrainian on «ви». UI follows `docs/design/style-guide.md`.
- Examples: printers Mittens, Socks, Tiger; the cat wand handle and the laser mouse shell.

## Task 1: Redaction

**Files:** `packages/api/src/redact.ts`, `redact.test.ts`

- [ ] Tests first: keys (`password`, `apiKey`, `api_key`, `token`, `authorization`, `cookie`,
  `secret`, nested and in arrays), chat ids hashed stably and differently per key, strings (`pb_…`,
  bot tokens, `Bearer`, URL passwords, query values, pairing codes), long strings cut, cycles, errors.
  Export redaction: printer and user names, IPv4, IPv6, URL hosts; `shown` leaves them.
- [ ] Implement `redactEntry(value, hashChat)` and `hidePeople(text, known)`.

## Task 2: The log book

**Files:** `packages/api/src/log-book.ts`, `log-book.test.ts`

- [ ] Tests: categories off by default, `write` ignored while off; pino lines kept at `info`+, request
  lines only with `requests`; entry and byte limits drop the oldest and count them; the export header
  and lines; `people=hidden` applied.
- [ ] Implement `LogBook` with `on`, `write`, `setCategories`, `stream` (a pino destination that tees
  to stdout), `export(options)`.

## Task 3: Settings storage and routes for logs

**Files:** `packages/db/src/system.ts` (+ test), `packages/api/src/routes/system.ts` (+ test),
`permissions.ts`, `packages/core/src/builtin-roles.ts`, `docs/api/permissions.md`

- [ ] `SystemStateRepository.debugCategories()` and `setDebugCategories()`.
- [ ] `GET/PUT /api/system/logs`, `GET /api/system/logs/export`; 403 without `logs.manage`.
- [ ] `system.view` and `logs.manage` in the registry, the kiosk table and the admin role.

## Task 4: Debug entries from the farm

**Files:** `packages/adapter-moonraker/src/adapter.ts` (`onDebug`), `packages/core/src/farm.ts`
(event observer), `packages/core/src/scheduler/loop.ts` (run listener and `waiting()`),
`packages/api/src/debug-taps.ts` (+ test), `main.ts`, `app.ts`

- [ ] Adapter test: `onDebug` hears connecting, identified, socket lost with the retry delay; never the
  API key.
- [ ] Farm test: the event observer hears each adapter event with when it arrived, started and ended.
- [ ] Loop test: a run listener hears the events, start, end and whether it failed; `waiting()` counts.
- [ ] `debug-taps.ts`: printer-state diffs, notifications, lights, uploads, scheduler, event stream
  clients, from hooks and the observers.

## Task 5: Health

**Files:** `packages/api/src/health.ts` (+ test), `packages/api/src/printer-events.ts` (+ test),
`packages/db/src/database-size.ts`, routes

- [ ] `PrinterEventStats`: per printer counts per 10-second slot over 15 minutes, waits over 5 minutes,
  queued now.
- [ ] `GET /api/system/health` with `system.view`.
- [ ] `pnpm api:generate`.

## Task 6: The System tab

**Files:** `packages/web/src/features/settings/system/*`, `FarmSettingsView.tsx`, `settingsTabs.ts`,
`navItems.tsx`, `features/access/permissions.ts`

- [ ] Tests: the tab shows with either permission; Health renders the sections; Debug logs saves a
  category at once and the export link carries the choice.
- [ ] `pnpm i18n:extract`, Ukrainian strings, render at 1728, 1440, 390 and 375 and run the style
  guide's Review.
