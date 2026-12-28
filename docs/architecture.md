# Architecture overview

Read this first. It says which package owns what, how a printer's state reaches the screen and the bots,
what the words in the code mean, and where to look for a given feature. The full design is in
`docs/superpowers/specs/2026-10-25-farm-manager-design.md`; the decisions behind it are in `docs/adr/`.
What was tried and dropped is in `docs/history/`.

## The shape in one paragraph

One server process runs the farm. It holds a connection to every printer through an adapter, keeps the
farm's state in PostgreSQL, decides what a free printer prints next, and serves a REST API, an event
stream over WebSocket and the built web app. The web app and the chat bots are clients of that API and
nothing else: the bots run as separate processes and use the same typed client as the browser. The
server is a single instance (ADR 0007); there is no cluster.

```
 printer (Klipper + Moonraker)          OrcaSlicer (+ our plugin)
        │ WebSocket JSON-RPC, HTTP files        │ Moonraker-style upload API
        ▼                                      ▼
 adapter-moonraker ──► core (FarmRuntime, hooks, player) ◄── db (Kysely, PostgreSQL)
                               │
                               ▼
                     api (Fastify: REST, /api/events, static web)
                        │                    │
                        ▼                    ▼
                 web (React SPA)    ext-telegram, ext-google-chat (via sdk + channel-kit)
```

## Packages

All product packages are in `packages/` and named `@plastic-barrel/<name>`.

| Package | Owns |
|---|---|
| `core` | The domain. Printer state and modes, the "needs check" latch, print runs and their outcomes, settings and their levels, planned visits and presence, print blocks, the clearing hold, the power budget, spools and runout advice, the bed level check, notifications and their routes, the queue player. Pure code with an injected `Clock`; no HTTP, no SQL. |
| `db` | PostgreSQL through Kysely: migrations in `src/migrations/` (numbered, run strictly in order), one repository per table group (`printers.ts`, `print-runs.ts`, `queues.ts`, …), the farm backup, secrets encryption and the test database helper. |
| `api` | The server. `main.ts` wires everything; `app.ts` builds the Fastify app. Routes are in `src/routes/`, one file per area. The long-running services sit next to them: the dispatcher that starts prints, the run tracker, the reconciler, the player runtime, uploads, file storage, camera proxy, lights, backups, the event stream. |
| `adapter-moonraker` | Talks to Klipper printers through Moonraker: one WebSocket per printer for state and commands, HTTP for files. Turns Moonraker's data into core types at its edge (`normalize.ts`). `write-guard.ts` holds the only G-code the farm ever sends, as typed steps. |
| `adapter-wled` | A light driver for WLED controllers, used by the camera light. |
| `catalog-orca` | Imports printer models and profiles from OrcaSlicer's profile files, from GitHub or a local folder. |
| `fill` | Filling a bed with copies of a part, shared by the web app and the server: the searches of a page with what they found, a printer's bed as the farm knows it, and the projects they end in. The layouts and the slicer projects (3MF) come from the npm package [`platenest`](https://github.com/kainpl/platenest) by Valeriy V. Pushkar (AGPL-3.0-or-later), which runs Sparrow as a WebAssembly module for the densest beds; the licences of what is inside that module are in the package's `LICENSES.txt`. The web app runs it in workers, the server in a child process. |
| `sdk` | The typed API client, generated from `openapi.json` (`pnpm api:generate`). The web app and every extension use it. |
| `notification-texts` | The line a notification reads as in a message, in English and Ukrainian, and the mark it gets when it closes. The server uses it for push, the bots through `channel-kit`. It depends on `core` only. |
| `channel-kit` | What the chat bots share: their other texts, `/status`, visit messages, the day thread, presence replies, shift-end questions, the event stream client. |
| `ext-telegram` | The Telegram bot, a separate process. |
| `ext-google-chat` | The Google Chat bot, a separate process, and a fake Google Chat for local work. |
| `web` | The React single-page app (React Aria, Tailwind v4, Lingui). `src/pages/` holds one component per route, `src/features/<area>/` the screens and dialogs of each area, `src/ui/` shared components, `src/app/` the shell, routing, session and the event stream. |
| `moonraker-sim` | Simulated Moonraker printers for development, tests and screenshots (`pnpm dev:sim`). |
| `orca-plugin` | A Python plugin for OrcaSlicer that sends gcode compressed and in parts, links slicer plates to farm plates and attaches the project. |

`tools/` holds repository tooling: the Biome plugin, the private terms and raw colour checks, the
OpenAPI export, the schema docs generator, the user docs checker and screenshot script, the test queue,
the development seed and simulator launcher, the text of a release (`release`), and two player simulations
(`player-day`, `player-bench`).

## From a printer to the screen and the bots

1. The Moonraker adapter subscribes to a printer's objects and keeps a `PrinterSnapshot`: connection,
   technical state, temperatures, the current job, filament sensors. It re-subscribes after every
   Klipper restart. Capabilities come from probing the printer, never from its model name.
2. `FarmRuntime` (`core/src/farm.ts`) holds one entry per printer: the snapshot, the stored printer, its
   resolved settings and its mode. Each new snapshot runs through the domain rules: state changes, the
   "needs check" latch, run progress, spool and runout logic, notifications. Domain code reaches the
   outside world only through hooks (`core/src/hooks.ts`, built on tapable) and the `FarmStore`
   interface, which `api/src/store.ts` implements over the `db` repositories.
3. The API reads the runtime for its responses and pushes changes to clients over `/api/events`
   (`api/src/events.ts`): printer views, notifications, holds, blocks, visits, presence. Each client gets
   only what its permissions allow.
4. The web app (`web/src/app/events.ts`) and the bots (`channel-kit/src/events-client.ts`) listen to that
   stream and call REST for the rest. Notifications land on shelves (`now`, `visit`, `dispatcher`, `log`),
   and each channel decides how to deliver a shelf.
5. Push on people's own devices needs no process of its own: the server sends it (`api/src/push/`) from the
   same hooks, through the push service of the browser's maker, and the service worker (`web/public/sw.js`)
   shows it. `push-notifier.ts` decides who gets what; see
   `docs/superpowers/specs/2026-12-22-web-push-design.md`.

## From a queue to a running print

1. A person lays out work in queues on a location or a printer (Production > Queues, or a printer's
   Queues tab). Each queue has conditions; each row holds plate variants, a target in parts and a colour
   rule. Rows can come from an order.
2. Every minute, and on events, the player runtime (`api/src/player-runtime.ts`) builds a snapshot of
   the farm (`player-input.ts`) and asks the scheduler for decisions. The player itself is pure code in
   `core/src/player/`: it walks the printer's queues in order (`walk.ts`), picks candidates
   (`candidates.ts`, `choose.ts`) and explains each decision in one sentence (`explain.ts`). A queue can
   also be served by an outside scheduler over the API (stage 7 of the scheduler rethink).
3. The farm switch decides whether decisions act. A start goes to the dispatcher (`api/src/dispatcher.ts`
   and `print-start.ts`): it uploads the plate version's file if needed, waits for a power slot, heats
   the bed from the farm side, then starts the print. A start may wait for a person's confirmation.
4. The run tracker follows the run to its end; the person clears the plate (from the web, a bot, a
   kiosk or a macro on the printer), records rejects, and the counts go to the row and its order.

Starts by hand take the same path from step 3, from the print dialog of a plate, a part or a printer.

## Settings

Settings live in `core/src/settings.ts` as one registry with defaults and descriptions. A value can be
set on several levels: farm, location, place, model, profile, printer, order, queue, user and kiosk; the
most specific one wins (ADR 0013, ADR 0027). Environment variables are only for infrastructure and first-start values
(ADR 0011); everything else is a setting in the UI.

## Access

People sign in with a local account or with Google. Roles are sets of permissions; the built-in roles
are created on a fresh install and stay editable (`core/src/builtin-roles.ts`, spec section 6). Every
route checks a permission from `api/src/permissions.ts`, and the event stream filters by the same
permissions. Extensions such as the bots call the API with an API token, and a bot acts for the person
whose chat is linked, with that person's permissions. A kiosk is a screen paired once, with its permissions
capped. A person's own AI client, such as Claude, reads the farm at `/mcp` with tokens of its own that open
nothing else; the farm signs it in itself (`api/src/ai-clients/`, ADR 0026).

## Files

Plate versions, photos, service files and configuration backups go through one file storage layer
(ADR 0014): each file is stored once by hash, on disk under `PB_FILES_DIR` or in the database, with a
table of who uses it. Gcode is stored compressed and unpacked on the way to the printer. A plate
version's marked copy keeps no bytes: it is built from the original with the version marker when it
is read. In the
deployment image nginx serves stored files to clients. The slicer endpoint speaks enough of
Moonraker's upload API that OrcaSlicer can send to the farm as if it were a printer; uploads come in
parts and wait for a person to link them to a plate.

## Running it

The `Dockerfile` builds one image that holds the server, the built web app and the bots;
`docker-compose.yml` runs it with PostgreSQL and nginx (`deploy/nginx/`). For development, `pnpm
dev:sim`, `pnpm dev:server` and `pnpm dev:web` run four simulated printers, the server and the web
app with hot reload (`AGENTS.md` lists every command). Migrations run when the server starts; a
second copy waits for the migration lock instead of migrating at the same time.

## Tests

vitest runs every package's tests (`vitest.config.ts` lists the projects). Database tests need the
development PostgreSQL (`pnpm db:up`); each test file gets its own database cloned from a template
built once per set of migrations. API tests build the real Fastify app against such a database
(`api/src/test-app.ts`) and talk to `moonraker-sim` printers, so an end-to-end test (`*.e2e.test.ts`)
covers a whole start, from the route to the simulated printer and back. Core tests are pure and use a
fake clock.

## Glossary

Words as the code and the UI use them today. The Ukrainian column follows the web app's message catalog
(`packages/web/src/i18n/locales/uk/messages.po`); it is empty where the UI has no word for the thing.

| Word | uk | Meaning |
|---|---|---|
| location | локація | a physical site with its own time zone, presence, power sources and queues |
| place | місце | a rack, table or floor spot inside a location, with a grid of cells |
| printer | принтер | one machine behind one adapter; active or archived |
| model, profile | модель, профіль | a kind of printer as sold; one way it is set up on the farm (nozzle, flavour) |
| technical state | стан | what the printer reports: offline, idle, heating, printing, paused, awaiting clear, error |
| mode | режим | what people set: auto (the scheduler may start prints), manual, out of service |
| needs check | потребує перевірки | a latch that stops starts until a person confirms the printer is fine |
| part, product | деталь, виріб | a printable piece; a kit of parts with a bill of materials and margins |
| plate, plate version | плита, версія плити | a gcode file for a profile that yields a set of parts; each upload is a new version |
| one-off file, service plate | разовий файл, сервісна плита | gcode printed without becoming a plate; a plate that yields no parts |
| order | замовлення | a quantity of products or parts, with a priority, an optional deadline and colour rules |
| colour rule | правило кольору | which filaments a part may be printed in: colours, materials and effects |
| effect | ефект | what a filament has besides its colour, such as matte or glow; one per filament, and a filament nobody marked counts as ordinary |
| queue, row, variant, group | черга, рядок, варіант, група | an ordered list on a location or printer; one thing to print; one plate of a row; rows of equal priority |
| condition | умова | a rule on a queue that says which of its plates may start now |
| Manual queue | Ручна черга | the first queue of every location and printer; cannot be deleted |
| scheduler, player | планувальник, програвач | the part that decides what a free printer in auto starts; the first such part, which plays the queues |
| farm switch | Автозапуск | auto starts on or off for the whole farm |
| print run | друк | one plate printed on one printer, with its outcome and rejects |
| pass | прохід | one round of a file that prints its plate several times (`M808`); each pass is a print run of its own |
| clear, clearing | зняття | taking the parts off the bed and telling the farm the bed is free |
| clearing hold | заборона зняття | a farm-wide "do not clear now" |
| print block | блокування | a window, one-off or weekly, in which no new print starts |
| planned visit | обхід | a trip to the printers the farm expects, from presence and print ends (ADR 0017) |
| presence | присутність | when each person is at a location: weekly schedule, exceptions, announced changes |
| team | команда | a named set of people that a queue's condition on who is on shift names in place of each person; no permissions, no hours |
| shift-end question | питання про кінець зміни | the bot asks a person how long they stay |
| "on my way" | в дорозі | a person tells the farm they are coming; the farm prepares the printers |
| power source, start cost | джерело живлення, вартість запуску | a capacity in abstract units; what a heat-up the farm started holds |
| spool, runout advice | котушка, порада про котушку | a Spoolman spool bound to a printer; whether to change it now or let it run out |
| bed level check | перевірка рівня столу | warnings from probed meshes, and controlled measurements between prints |
| quirk | примха | an opt-in fix for one model's firmware, written into `plastic-barrel.cfg` |
| `plastic-barrel.cfg` | | the Klipper config file the farm writes and keeps on each printer |
| kiosk | кіоск | a shared screen signed in by pairing, with capped permissions |
| walk-through | обхід принтерів | looking over the printers one after another, camera first |
| AI client | ШІ-клієнт | a program outside the farm, such as Claude, that reads the farm over MCP as the person who let it in |
| proposal | пропозиція | a change the farm worked out from a person's words and does only after their press (ADR 0028) |
| extension | розширення | a separate process on the public API, such as a bot |
| shelf | | where a notification belongs: now, visit, dispatcher or log |

## Where things live

| Feature | Core | API | Web |
|---|---|---|---|
| printer state, modes, needs check | `printer.ts`, `farm.ts` | `routes/printers.ts` | `features/printer`, `features/farm` |
| queues and the player | `queues.ts`, `queue-walk.ts`, `player/` | `player-*.ts`, `routes/queues.ts` | `features/queues`, `pages/QueuesPage.tsx` |
| orders, parts, products, plates | `production/` | `routes/orders.ts`, `catalog.ts` | `features/production` |
| merging parts | `production/` (margins, colour pairs) | `db`: `part-merge.ts`, which lists every column that names a part; `routes/parts.ts` | `features/production/MergePartsDialog.tsx` |
| printing by hand, uploads, files | `printing/` | `print-start.ts`, `uploads.ts`, `files.ts` | `features/printing`, `features/files` |
| filling a bed | the package `fill`, `printing/fill-beds.ts` | `routes/plate-projects.ts` (the source project), `routes/plate-fill.ts` (plates for beds), `fill/fill-jobs.ts` and `routes/fills.ts` (searches on the server, in a child process) | `features/fill` |
| files that repeat their plate | `printing/gcode-read.ts`, `printing/repeat.ts` | `run-loops.ts`, `loop-ends.ts` | `features/printing/PassBars.tsx`, `features/queues/bars/loops.ts` |
| teams | `teams.ts` | `routes/teams.ts` | `features/calendar` |
| visits and presence | `visits/`, `presence/` | `routes/visits-*.ts`, `presence.ts` | `features/calendar`, `features/schedule` |
| print blocks, clearing hold | `blocks/`, `hold.ts` | `print-blocks.ts`, `routes/hold.ts` | `features/blocks` |
| power budget | `power.ts`, `power-budget.ts` | `power.ts` | `features/power` |
| spools and runouts | `spools.ts`, `spool-history.ts` | `spool-runout.ts`, `spoolman-*.ts` | `features/spools` |
| grams left on a spool, corrected for its printers | `production/spool-weight.ts` | `spool-weights.ts`, `spool-settling.ts` | `features/spools/SpoolGrams.tsx` |
| guided filament change | `filament-change.ts` | `filament-change.ts`, `filament-suggestion.ts` | `features/filament-change` |
| bed level and screws | `bed*.ts`, `screws.ts` | `bed-measure.ts`, `routes/bed-measurements.ts` | `features/condition` |
| printer control | `control.ts` | `printer-control.ts` | `features/control` |
| stops in plain words | `stops/` | `stop-explanations.ts` | `features/stops` |
| camera light | `light/` | `lights.ts` | `features/printer` |
| `plastic-barrel.cfg` and quirks | `printer-config/` | `routes/settings.ts` | `features/printer`, `features/settings` |
| notifications and routes | `notification-*.ts`, `recipients.ts`, `quiet-hours.ts` | `routes/notifications.ts` | `features/notifications` |
| settings | `settings.ts` | `settings.ts`, `routes/settings.ts` | `features/settings` |
| accounts, roles, sign-in | `builtin-roles.ts` | `auth/`, `permissions.ts` | `features/access`, `features/account` |
| kiosks | | `routes/kiosks.ts`, `kiosk-*.ts` | `features/kiosk` |
| questions in plain words | `questions/` (prompts, facts as text, the search in `docs/user`, the check of an answer) | `questions/desk.ts`, `questions/facts.ts`, `routes/questions.ts` | `features/help` |
| commands in plain words | `commands/` (the catalog of actions, prompts of both modes, reading what a model gave, names, texts) | `commands/reader.ts` (words to proposals), `commands/desk.ts` (questions, cards, presses), `commands/{prints,rows,work,made,spools,filament}.ts`, `routes/proposals.ts` | `features/settings` (the connection and the mode); the messages are in `channel-kit` and `ext-telegram` |
| quick search | `search/` (how a text matches a name) | `search.ts`, `routes/search.ts` | `features/search` |
| AI clients over MCP | `questions/` (the same facts, and which parts to leave out) | `ai-clients/`, `routes/mcp.ts`, `routes/oauth.ts`, `routes/ai-clients.ts` | `features/aiClients` |
| backups | `config-backups.ts` | `backup/`, `routes/backup.ts` | `features/settings` |

The database schema with every table and column is in `docs/schema.md`, generated from the migrations.
The API reference is `packages/sdk/openapi.json`. User-facing behaviour is described in `docs/user/`.

## Rules that shape the code

- Domain code never reads the system time; it gets a `Clock`. A Biome plugin enforces it.
- Vendor types stay inside adapters; core branches on capabilities, not on adapter type.
- The web app and extensions use only the public API; there are no private shortcuts.
- A behaviour that exists because of one model's firmware is a quirk the person ticks, never something
  the farm turns on by spotting a macro name.
- A scheduler is a pure function: a snapshot in, decisions with one-sentence reasons out.
