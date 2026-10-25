# Competitor research: FDM Monster

*Researched 2026-10-25. Source snapshot: `fdm-monster/fdm-monster` `main` @ `0de0761` (2026-10-21, server v2.1.1), `fdm-monster/fdm-monster-client-next` `main` (client v2.4.2), `fdm-monster/fdm-monster-docs` `main`.*

## How to read this document

Every claim is tagged with where it comes from:

- **[SRC]**: verified by reading the source code (shallow clones of the three repos above). File paths are relative to the repo root: `server/` means `fdm-monster/fdm-monster` and `client/` means `fdm-monster/fdm-monster-client-next`.
- **[DOCS]**: stated in the official docs, README, release notes or blog posts. Not independently verified.
- **[ISSUE]**: taken from GitHub issues, PRs or discussions (what users and the maintainer say).
- **[API]**: numbers pulled from the GitHub API on the research date.

Reddit could not be searched: the site blocks automated fetching, and web search found no relevant Reddit threads. Discord (the project's main support channel) is not publicly indexed, so community sentiment comes from GitHub only.

---

## TL;DR

1. FDM Monster is a single-maintainer fork of OctoFarm (2021). It is TypeScript end to end (Node/Express/TypeORM/SQLite backend, Vue 3 + Vuetify 3 frontend) and AGPL-3.0. It is OctoPrint-first. Moonraker, PrusaLink and Bambu were added later and are still behind "experimental" toggles that default to off.
2. **Moonraker authentication is not supported at all [SRC].** The Moonraker HTTP client never sends `X-Api-Key`. The websocket never sends `api_key` or a oneshot token (that code is commented out). The UI hides the API-key field for Moonraker and blanks it on save. A community PR that fixes this (server #5393 plus client #1794, July 2026) is still unreviewed after more than 3 months.
3. **There is no auto-start of the next queued job.** The 2.0 release blog says the queue will "automatically start the next job when one completes" [DOCS]. In the source, nothing listens for job-completion or "process next" events, so every queued job has to be started by hand [SRC]. There is no "plate cleared" concept, no power-aware or staggered start, no notifications (Telegram, email, webhooks: none), no i18n, and no Spoolman UI.
4. Activity has stalled. The last human commit to server `main` was on 2026-05-31; since then only Renovate has committed [API]. Of 194 open issues and PRs, about 122 are bot-filed CVE reports [API].
5. Ideas worth borrowing: the job/file-analysis model, the OctoPrint-compatible slicer upload endpoint, user API keys, floors with a drag-and-drop grid, the maintenance log, and the frontend capability map. Things to avoid: OctoPrint DTOs used as the internal lingua franca, protocol `switch`es spread across about 17 server files, credentials stored in plaintext, a full-state socket.io broadcast every 500 ms, and docs that claim features the code does not have.

---

## 1. What it is: history, people, activity, license

| Item | Value |
|---|---|
| Tagline | "3D printer farm management platform for local or in-cloud usage using OctoPrint, Moonraker, PrusaLink and Bambu Lab." ([org](https://github.com/fdm-monster)) |
| Lineage | "This project has been forked from OctoFarm at September 2021 when I ended as a contributor to this project." ([README, Historical Note](https://github.com/fdm-monster/fdm-monster#historical-note)) [DOCS]. The OctoFarm heritage is visible in the code: OctoFarm import, YAML import/export, and an issue that plans to "salvage OF's service" ([#2005](https://github.com/fdm-monster/fdm-monster/issues/2005)). |
| Maintainer | David Zwart ([@davidzwa](https://github.com/davidzwa)), embedded/full-stack engineer from Delft, NL. Effectively a solo project: contributors by commit count are renovate[bot] 4944, davidzwa 3637, renovate-bot 233, then nobody above 26 commits ([contributors API](https://api.github.com/repos/fdm-monster/fdm-monster/contributors)) [API]. |
| Repo created | 2021-09-11 [API] |
| Stars / forks | 195 / 26 (server repo). Client 1 star, docs 10, MonsterPi 7 [API] |
| Open issues + PRs | 194, of which about 122 are bot-filed `CVE-…` issues (Mend). About 60 are human-filed issues, plus 7 non-bot open PRs [API] |
| Latest release | **2.1.1, 2026-05-14** ([releases](https://github.com/fdm-monster/fdm-monster/releases)). The 2.0.0 major release was 2026-01-03. 1.x releases ran from 2022 to 2025. |
| Commit cadence | Heavy activity from Jan to May 2026 (the 2.0.x line). **Since 2026-05-15 the only human commit on server `main` is a README edit on 2026-05-31**, and client-next has had none. June to October 2026 is Renovate dependency bumps only [API]. |
| License | Server and client are **AGPL-3.0-or-later** ([LICENSE](https://github.com/fdm-monster/fdm-monster/blob/main/LICENSE)). Docs are MIT. MonsterPi is GPL-3.0. |
| Distribution | Docker image `fdmmonster/fdm-monster:2` (amd64 and arm64), a Linux one-line install script, a MonsterPi Raspberry Pi image, an Unraid app, and npm `@fdm-monster/server` ([docs intro](https://docs.fdm-monster.net/)) [DOCS]. The server downloads the client bundle from npm or GitHub at boot (`server/src/tasks/client-bundle.task.ts`) [SRC]. |
| Support | Discord, GitHub issues, GitHub Discussions (only 10 discussions in total) [API] |
| Funding | GitHub Sponsors and Ko-fi. A few small individual sponsors listed in the README [DOCS] |

Related repos ([org](https://github.com/fdm-monster)): `fdm-monster` (server), `fdm-monster-client-next` (Vue 3 UI), `fdm-monster-docs` (Docusaurus), `MonsterPi`, `fdm-monster-scripts`, `fdm-monster-unraid`, `fdm-monster-openprinttag`. Archived: `fdm-monster-client` (old Vue 2 UI), `fdm-connector` (OctoPrint plugin), `fdm-monster-cli`, `monster-packer` (MeatPack).

**Assessment:** the bus factor is 1, and the project has been in maintenance-only mode for about five months. Community PRs (Moonraker auth, PrusaLink upload fix, routing, file search) are piling up unreviewed.

---

## 2. Tech stack and architecture

### Stack [SRC]

| Layer | Choice | Where |
|---|---|---|
| Runtime | Node ≥ 22, ESM, TypeScript 6, Yarn 4 workspaces, built with `vite-plus` (`vp pack`) | `server/package.json` |
| HTTP | Express 4, `awilix-express` decorator controllers (`@route`, `@GET`, `@before`) | `server/src/controllers/*.ts` |
| DI | Awilix container; per-printer adapters registered as `transient` | `server/src/container.ts` |
| DB | **SQLite only** (better-sqlite3) via TypeORM 0.3, with 18 migrations. MongoDB was dropped in 2.0 | `server/src/entities`, `server/src/migrations` |
| Validation | zod (plus some class-validator) | `server/src/services/validators` |
| Auth | passport-jwt, JWT plus refresh tokens, bcryptjs; user API keys `fdmm_api_*` (SHA-256 hashed) since 2.1.0 | `server/src/services/authentication`, `server/src/controllers/api-key.controller.ts` |
| Realtime to UI | socket.io 4. **The `SocketIoTask` broadcasts the full state (all printers, floors, socket states, every printer's last event, uploads) to every client every 500 ms** | `server/src/tasks.ts:24`, `server/src/tasks/socketio.task.ts` |
| Printer I/O | axios (REST), `ws` (OctoPrint SockJS and Moonraker JSON-RPC), `mqtt` + `basic-ftp` (Bambu), HTTP polling (PrusaLink) | `server/src/services/*` |
| Internal events | eventemitter2 with wildcards | `server/src/handlers/event-emitter.ts` |
| Scheduling | toad-scheduler periodic tasks (socket reconnect every 2 s, restore every 15 s, file analysis every 30 s, …) | `server/src/tasks.ts` |
| Observability | winston (+ Loki transport), Sentry (opt-in), Prometheus `/metrics` (prom-client) | `server/src/controllers/metrics.controller.ts` |
| API docs | Swagger/OpenAPI generated at `/swagger`; the client SDK is generated from it with `@hey-api/openapi-ts` | `client/openapi-ts.config.ts` |
| Frontend | Vue 3.5, Vuetify 3, Pinia, vue-router, TanStack Vue Query, socket.io-client; Vitest and Playwright (screenshot suites) | `client/package.json` |
| i18n | **None.** No vue-i18n or equivalent, and all UI strings are hard-coded English | `client/package.json`, `client/src/**` |
| Tests | 55 server test files (Vitest + supertest + nock); 3 client spec files | `server/test`, `client/src` |

### Printer abstraction layer [SRC]

Printer types are a **numeric enum**: `Octoprint = 0, Moonraker = 1, PrusaLink = 2, Bambu = 3` (`server/src/services/printer-api.interface.ts`). Each type has three parts:

1. **`IPrinterApi`**, a request/command facade with a fixed set of 26 members: `getVersion`, `connect`/`disconnect` (serial), `restartServer`/`restartHost`/`restartPrinterFirmware`, `startPrint`/`pausePrint`/`resumePrint`/`cancelPrint`/`quickStop`, `sendGcode`, `movePrintHead`, `homeAxes`, `getFile(s)`, `downloadFile`, `getFileChunk`, `uploadFile`, `deleteFile`/`deleteFolder`, `getSettings`, `getReprintState`. Unsupported operations simply `throw new NotImplementedException()` or `throw new Error("Method not supported")`. Examples: Moonraker `connect`/`disconnect` in `server/src/services/moonraker.api.ts`, and many Bambu methods in `server/src/services/bambu.api.ts`.
2. **`IWebsocketAdapter`**, the long-lived connection (`open`, `close`, `setupSocketSession`, `needsReauth`, `reauthSession`, `registerCredentials`, socket/API state). Implementations: `OctoprintWebsocketAdapter`, `MoonrakerWebsocketAdapter`, `PrusaLinkHttpPollingAdapter`, `BambuMqttAdapter`.
3. A low-level **client** (`OctoprintClient`, `MoonrakerClient` with 121 methods, `PrusaLinkApi`, `BambuClient`).

Selection happens in two hand-written `if/else` factories: `PrinterApiFactory.getScopedPrinter()` and `SocketFactory.createInstance()`. The second also checks the per-type `experimental*Support` setting.

**Leaky abstraction.** The normalised state that every adapter emits is an **OctoPrint-shaped "current" message** (`FdmCurrentMessageDto` with OctoPrint `Flags`). `IPrinterApi.getSettings()` returns `ServerConfigDto | SettingsDto`, which are the Moonraker and OctoPrint DTOs themselves. `LoginDto` is a flat `{apiKey, username, password, printerURL, printerType}` whose fields get reinterpreted per type: for Bambu, `username` is the serial number and `password` is the access code.

**Capability model:** this exists **only in the frontend**, as a hard-coded map with 5 booleans per type: `hasSerialConnection`, `canSyncName`, `hasWebInterface`, `hasEmergencyStop`, `hasPrinterControl` (`client/src/shared/printer-capabilities.constants.ts`). The backend has no capability declaration. Callers find out by catching exceptions.

**Job tracking is not inside the adapters.** `server/src/state/printer-events.cache.ts` holds one big handler per protocol (`onOctoPrintSocketMessage`, `onMoonrakerSocketMessage`, `onPrusaLinkPollMessage`, `onBambuSocketMessage`). Each handler re-implements the same "started / progress / finished / failed" detection from raw payloads, then calls `PrintJobService`. Jobs are matched by **filename + "latest PRINTING job for this printer"**, with an `UNKNOWN` fallback when they get out of sync.

### How hard is it to add a protocol? [SRC]

As a proxy, the Bambu type (the newest one) is referenced in **17 server files outside its own folder** and **5 client files**. Adding a protocol means touching all of the following:

- the enum, `PrinterApiFactory`, `SocketFactory`, and DI registrations (`container.ts`, `container.tokens.ts`)
- the settings entity/DTO/store/validation/controller plus a runtime migration for a new `experimentalXSupport` flag
- the printer validation `superRefine` (API-key rules per type)
- `middleware/printer.ts`, `printer-files.controller.ts`, `yaml.service.ts`, `server-public.controller.ts`
- a new `onXMessage` handler in `printer-events.cache.ts` (the job-lifecycle logic)
- the client: the type constants, the capability map, and the `AddOrUpdatePrinterDialog.vue` conditionals that decide which credential fields appear

There is no plugin/adapter package boundary, no registry and no runtime discovery. The maintainer has said as much: when closing a power-sensor feature request he wrote that FDMM "at this point the architecture does not lend itself to it" ([#3876](https://github.com/fdm-monster/fdm-monster/issues/3876)) [ISSUE].

---

## 3. Feature inventory

| Area | What exists | Quality / caveats | Source |
|---|---|---|---|
| **Farm overview grid** | Floors, each with an X×Y grid (default 4×2, configurable). Printers are placed by drag and drop. Tiles show the name, file, a progress bar, state text, a thumbnail, and hover controls (move/home, USB connect, refresh, pause/resume, quick-stop/cancel, settings). There is a "large tiles" mode. | Works, and is the core of the product. **The tile shows no time remaining or ETA.** "Remaining" appears only in the print-jobs side menu, from `printTimeLeft`, which **the Moonraker adapter never fills in** (only the OctoPrint pass-through, PrusaLink and Bambu set it). So Klipper printers show "Remaining: 0:00". | [SRC] `client/src/components/PrinterGrid/PrinterGridTile.vue`, `client/src/components/Generic/PrintJobsMenu.vue:96-97`, `server/src/services/moonraker/moonraker-websocket.adapter.ts` (`emitCurrentEvent`) |
| **Dashboard** | Aggregate job metrics (counts, average print time). | Basic. | [SRC] `client/src/components/Dashboard/DashboardView.vue` |
| **Printer list / details** | Table view, details panel, enable/disable, "disabled reason" (shows as MAINTENANCE), tags with colours. | OK. Moonraker shows a permanent "Error" state text, an open bug since 2024 ([#3726](https://github.com/fdm-monster/fdm-monster/issues/3726)). The likely cause is that the state text is taken from `display_status.message` (the M117 message) [SRC]. | [SRC]/[ISSUE] |
| **Maintenance log** | Per-printer maintenance records with open/complete status (added in 2.0). | Useful farm feature. | [SRC] `server/src/controllers/printer-maintenance-log.controller.ts` |
| **Central file storage + analysis** | Uploaded files are stored on the FDMM server (`media/`). A gcode/bgcode/3MF (multi-plate Bambu) parser extracts print time, filament, temperatures, layer count and thumbnails. When a print starts on a printer from a file FDMM doesn't have, it downloads and analyses that file. | One of the more solid parts. Cura/Orca analysis is still open ([#4914](https://github.com/fdm-monster/fdm-monster/issues/4914)). The file search bug is open ([#5299](https://github.com/fdm-monster/fdm-monster/issues/5299)). | [SRC] `server/src/services/file-analysis.service.ts`, `server/src/utils/parsers/` |
| **Printer file management** | Browse, delete, upload, and start a file on the printer. | A Moonraker file-listing regression was reported in March 2026 ([#5143](https://github.com/fdm-monster/fdm-monster/issues/5143), unresolved). | [SRC]/[ISSUE] |
| **Print queue** | Per-printer ordered queue of `PrintJob`s (`QUEUED` with `queuePosition`). API: add, reorder, remove, clear, next, `process`, `submit`. Global queue view grouped by file ("plates"). | **Manual dispatch only.** A job is assigned to one printer when queued (`ensurePrinterAssignment` throws if it is re-queued to another printer). There is no farm-wide pool or auto-assignment to a free printer. `POST /:printerId/process` emits `printQueue.processNext`, and **nothing subscribes to that event**, so the call just returns the next job. Jobs actually start only when someone calls `submit` (the UI "Submit to printer" button). | [SRC] `server/src/services/print-queue.service.ts`, `server/src/controllers/print-queue.controller.ts` |
| **Batch / print again** | "Batch reprint" re-runs each selected printer's last file. Batch upload-and-print of one file to many printers. Batch USB/socket connect. Batch enable/disable. | Works for OctoPrint. Moonraker's `getReprintState` sorts history with a broken comparator (`(a,b) => a.start_time > b.start_time ? 1 : 0`), so "last print" may be wrong [SRC]. | [SRC] `server/src/controllers/batch-call.controller.ts`, `server/src/services/moonraker.api.ts` |
| **Print history / jobs** | `PrintJob` entity with states PENDING, QUEUED, STARTING, PRINTING, PAUSED, COMPLETED, FAILED, CANCELLED, UNKNOWN, plus metadata, statistics and thumbnails. Searchable and paged. | Job state comes from heuristic filename matching, and there is a `fix/history-not-consistently-tracking` branch. **Each status update triggers 1–2 DB reads plus a write**, with no throttling (Moonraker pushes several updates per second while printing). | [SRC] `server/src/services/orm/print-job.service.ts`, `server/src/state/printer-events.cache.ts` |
| **Camera** | Camera-stream entity (URL, aspect ratio, rotation, flip) linked 1:1 to a printer, plus a camera grid page. | URL embedding only: no proxying, no snapshots, no RTSP ([#5046](https://github.com/fdm-monster/fdm-monster/issues/5046) open). | [SRC] `server/src/entities/camera-stream.entity.ts` |
| **Filament / Spoolman** | Moonraker Spoolman DTOs and client methods exist. | **No feature or UI.** The README roadmap lists "Spoolman integration" as unchecked. OpenPrintTag is a side project ([#4681](https://github.com/fdm-monster/fdm-monster/issues/4681)). | [SRC]/[DOCS] |
| **Users / roles / auth (FDMM itself)** | Roles ADMIN, OPERATOR, GUEST. Login required by default. Registration toggle. JWT plus refresh tokens. First-time setup wizard. User API keys (2.1.0) that inherit the user's role. | Role scoping is inconsistent. An OPERATOR key can start a print but cannot read its job status, because `GET /print-jobs/{id}` is ADMIN-only ([#5316](https://github.com/fdm-monster/fdm-monster/issues/5316)). There is no SSO/LDAP/proxy-auth ([#3346](https://github.com/fdm-monster/fdm-monster/issues/3346), open since 2024) and no password recovery ([#3777](https://github.com/fdm-monster/fdm-monster/issues/3777)). | [SRC] `server/src/constants/authorization.constants.ts`, `server/src/constants/server-settings.constants.ts` / [ISSUE] |
| **Printer credentials** | Stored as **plaintext columns** (`apiKey`, `username`, `password`) in SQLite. `GET /api/v2/printer/:id/login-details` returns them to OPERATOR and ADMIN users. | Security anti-pattern. | [SRC] `server/src/entities/printer.entity.ts`, `server/src/controllers/printer.controller.ts` |
| **Slicer integration** | An OctoPrint-impersonating endpoint (`GET /api/version` reports "OctoPrint 1.9.3", `POST /api/files/local`) protected by a separate slicer API key, so PrusaSlicer/Orca "OctoPrint" upload targets FDMM's central storage. | Clever and cheap. A community PR adds "routing tokens" in gcode to pick the target printer automatically ([#5303](https://github.com/fdm-monster/fdm-monster/pull/5303), open). | [SRC] `server/src/controllers/slicer-compat.controller.ts` |
| **Notifications** | **None.** No Telegram, Discord, email, webhooks or push. | The maintainer recommends Home Assistant for integrations ([#3876](https://github.com/fdm-monster/fdm-monster/issues/3876)). | [SRC]: grep across both repos finds only protocol DTOs |
| **Power control / energy** | **None.** PSU Control has been requested since 2023 ([#2005](https://github.com/fdm-monster/fdm-monster/issues/2005), open). The Sonoff power-meter request was closed as not planned ([#3876](https://github.com/fdm-monster/fdm-monster/issues/3876)). | – | [ISSUE] |
| **Plugins / extensibility** | No plugin system. The old `fdm-connector` OctoPrint plugin is archived. | – | [SRC]/[API] |
| **API** | REST `/api/v2` with Swagger at `/swagger`, socket.io push, Prometheus `/metrics`. | Good for scripting since 2.1.0 API keys. | [SRC]/[DOCS] |
| **Import / export** | YAML backup/restore of printers, floors and settings; OctoFarm import. | Has had regressions ([#3913](https://github.com/fdm-monster/fdm-monster/issues/3913), [#3830](https://github.com/fdm-monster/fdm-monster/issues/3830)). | [DOCS]/[ISSUE] |
| **Printer controls** | Jog/home, feed and flow rate, emergency M112, restart host/server/firmware, USB connect (OctoPrint only), link out to the printer's web UI. | Bambu lacks jog/home. PrusaLink has no remote control (per the capability map). | [SRC] |
| **Self-update** | The server checks GitHub releases and can download newer client bundles. | – | [SRC] `server/src/services/core/server-release.service.ts`, `server/src/services/core/client-bundle.service.ts` |

---

## 4. Moonraker support in detail

### Status

- Moonraker support is still an **opt-in experimental flag**: `experimentalMoonrakerSupport: false` by default (`server/src/constants/server-settings.constants.ts`) [SRC]. The settings UI tooltip says "Moonraker support is currently in beta, use at your own risk" (`client/src/components/Settings/ExperimentalSettings.vue`) [SRC]. A December 2024 announcement promised it would be on by default in 2.1 ([#3916](https://github.com/fdm-monster/fdm-monster/issues/3916)). 2.1.1 shipped with it still off. Meanwhile the FAQ calls it "Full support" ([FAQ](https://docs.fdm-monster.net/faq)) [DOCS].

### What works [SRC]

- Websocket JSON-RPC to `<printerURL>/websocket`, with `server.connection.identify` sent as client "FDM Monster".
- Subscription to `print_stats`, `display_status`, `heaters`, `heater_bed`, `extruder`, `fan`, `webhooks`, `virtual_sdcard`, `idle_timeout`, `pause_resume`, `gcode_move`, `motion_report`, `stepper_enable` and `system_stats`, plus a full REST re-query every 15 s.
- Re-initialisation on `notify_klippy_ready`, `notify_klippy_disconnected`, `notify_klippy_shutdown` and `notify_service_state_changed`.
- Start, pause, resume, cancel, quick-stop, G-code, jog (via `G91/G1/G90`), home, and restarts of firmware, host and Moonraker.
- File list, metadata, download, chunked read, upload (optionally with `print=true`), delete.
- Job tracking derived from `print_stats.state`.
- Link out to Mainsail/Fluidd.

### What does not work or is missing [SRC unless noted]

- **Authentication. See the next section.**
- Time remaining and ETA are not computed. Only `print_duration` and `display_status.progress` are mapped.
- State text comes from `display_status.message`, which is often empty. This is the open "Error" bug ([#3726](https://github.com/fdm-monster/fdm-monster/issues/3726)) [ISSUE].
- The Klipper `complete` state is not mapped to a "finished" flag. While the printer sits in `complete`, every status update calls `markFinished`, which then logs "No active print job found".
- Moonraker's own job queue (`/server/job_queue/*`), power devices (`/machine/device_power/*`), Spoolman and history are implemented in `MoonrakerClient` but **never called**. `getJobQueueStatus` and `postJobQueueJob` have zero call sites.
- `connect`/`disconnect` throw `NotImplementedException`.
- The add-printer dialog prepends `https://` when the URL has no scheme (`AddOrUpdatePrinterDialog.vue`, `submit()`). That is a trap for plain-HTTP LAN Moonraker on `:7125`.
- Open user reports: Moonraker file list broken after a client update ([#5143](https://github.com/fdm-monster/fdm-monster/issues/5143)); a request to auto-`FIRMWARE_RESTART` because Klipper loses its connection ([#4934](https://github.com/fdm-monster/fdm-monster/issues/4934)); bed-mesh and temperature-history requests ([#3213](https://github.com/fdm-monster/fdm-monster/issues/3213), [#3197](https://github.com/fdm-monster/fdm-monster/issues/3197)) [ISSUE].

### Authentication: verified in source

**Verdict: FDM Monster cannot talk to a Moonraker instance that has authorization enabled.** It only works when FDMM's IP is in `trusted_clients` or authorization is off.

Evidence on server `main` @ `0de0761`:

1. **REST:** `MoonrakerClient.createClient(login)` (`server/src/services/moonraker/moonraker.client.ts:911-919`) uses only `login.printerURL` as the base URL and adds no headers. Compare `OctoprintClient`, which calls `o.withXApiKeyHeader(login.apiKey)` (`server/src/services/octoprint/octoprint.client.ts:336`). `DefaultHttpClientBuilder` only sets `Content-Type` by default.
2. **Websocket:** `WebsocketAdapter.open()` does `new WebSocket(url, { handshakeTimeout })` with no headers and no `?token=` (`server/src/shared/websocket.adapter.ts:39-49`). `afterOpened()` sends `server.connection.identify` with `client_name/version/type/url` but **no `api_key`**, even though `ConnectionIdentifyDto` declares an optional `api_key` field (`server/src/services/moonraker/dto/websocket/connection-identify.dto.ts:9`).
3. **Oneshot token:** the call to `getAccessOneshotToken` in `setupSocketSession()` is **commented out** (`moonraker-websocket.adapter.ts:167-170`, "Can 404 or 503"). `needsReauth()` returns `false` and `reauthSession()` is empty.
4. **JWT login:** `postAccessLoginUser`, `getAccessApiKey`, `postAccessApiKeyCreate`, user creation and refresh methods all exist in `MoonrakerClient`, and **none have a call site**.
5. **UI:** the API-key field renders only when `printerType === OctoPrintType`. `submit()` forces `createdPrinter.apiKey = ""` for Moonraker, PrusaLink and Bambu (`client/src/components/Generic/Dialogs/AddOrUpdatePrinterDialog.vue:106-118, 486-488`). So even if the backend sent the key, the UI would never store one.

**History and maintainer stance [ISSUE]:**

- The original epic "Support Moonraker and Klippy API (basics)" ([#2797](https://github.com/fdm-monster/fdm-monster/issues/2797), closed 2024-01-24) lists **"Add Moonraker API authentication with API Key" as unchecked**. It marks "Add Moonraker Websocket authentication through oneshot key" as **checked**, but that code is the commented-out block above. "Add Moonraker management to enable authentication…" is also unchecked. The epic was closed with these items still undone.
- [#3706](https://github.com/fdm-monster/fdm-monster/issues/3706) (maintainer, 2024-11) frames the API key as *unnecessary* for Moonraker: "Moonraker does not require API Key, but is it required to create or update printer". The fix made it optional. [#4200](https://github.com/fdm-monster/fdm-monster/issues/4200) addressed the same validation problem.
- No issue requests Moonraker auth explicitly, and no maintainer statement rejects it. It just never got done.
- **Open fix, unreviewed:** server PR [#5393](https://github.com/fdm-monster/fdm-monster/pull/5393) "Fix Moonraker/Klipper API key never being sent to the printer" (opened 2026-07-16 by an outside contributor). It adds an `X-Api-Key` header to REST calls, passes `api_key` in `server.connection.identify`, validates the key and adds a unit test. Its companion is client PR [fdm-monster-client-next#1794](https://github.com/fdm-monster/fdm-monster-client-next/pull/1794), which un-hides the field and stops blanking it. Both are open and have **no maintainer review after 3+ months**, only bot comments (CodeRabbit, SonarCloud). Even if merged, this covers only the static API key, not user/password JWT login or oneshot tokens.

---

## 5. Auto-start, "plate cleared" and power-aware start

| Feature | Present? | Evidence |
|---|---|---|
| Auto-start next job after completion | **No** (contrary to the release blog) | The [2.0.0 release post](https://docs.fdm-monster.net/blog/fdm-monster-release-2-0-0) says the queue can "Automatically start the next job when one completes" [DOCS]. In source, `printJob.completed` is emitted and **nothing listens to it**. `printQueue.processNext` is emitted and **nothing listens to it**. The only `printJob.*` listener is `printJob.needsFileDownload` (`server/src/services/print-file-downloader.service.ts:33`) [SRC]. |
| "Plate cleared" / bed-clear confirmation | **No** | There is no state between "finished" and "ready". No UI action or API endpoint exists for it. The only operator-state concept is enable/disable with a free-text `disabledReason` (shown as MAINTENANCE) [SRC]. |
| Farm-wide auto-assignment (any free printer) | **No** | Queue entries are bound to one printer, and moving one to another printer throws [SRC]. A community PR is working on file-to-printer *routing* by watched folder or gcode token ([#5303](https://github.com/fdm-monster/fdm-monster/pull/5303), [#5290](https://github.com/fdm-monster/fdm-monster/issues/5290)), but that covers routing, not scheduling [ISSUE]. |
| Continuous printing / auto bed eject | **No** | The Continuous Print plugin integration has been open since 2023 ([#1916](https://github.com/fdm-monster/fdm-monster/issues/1916)). One user with a plate-changer could not use FDMM because it always starts gcode immediately [ISSUE]. |
| Staggered / power-limited start | **No** | [#3485 "Print start delay"](https://github.com/fdm-monster/fdm-monster/issues/3485) (2024-08, open, no maintainer reply) asks for limits on how many printers heat at once "so you don't trip a breaker". It proposes a fixed delay or a global start queue [ISSUE]. Nothing in source reads `heater_bed.power` for this purpose, even though it is subscribed [SRC]. |
| Power devices / PSU / smart plugs | **No** | [#2005](https://github.com/fdm-monster/fdm-monster/issues/2005) open; [#3876](https://github.com/fdm-monster/fdm-monster/issues/3876) closed as not planned [ISSUE]. |

**These are exactly the gaps our project targets.** Users have asked for both the auto-start-next and the staggered-start ideas, and neither request has been addressed.

---

## 6. Known pain points and complaints

From issues, PRs and discussions [ISSUE] unless marked [SRC]:

1. **Moonraker auth is missing**, as above. The fix PR is stalled.
2. **The maintainer is a bottleneck.** No human commits since May 2026. Seven community PRs are open, some for months: Moonraker auth [#5393](https://github.com/fdm-monster/fdm-monster/pull/5393), the PrusaLink upload fix [#5405](https://github.com/fdm-monster/fdm-monster/pull/5405), the file search fix [#5241](https://github.com/fdm-monster/fdm-monster/pull/5241), the routing PR [#5303](https://github.com/fdm-monster/fdm-monster/pull/5303), and the Docker build fix [#5392](https://github.com/fdm-monster/fdm-monster/pull/5392). About 122 CVE bot issues are open, many marked High or Critical for axios, follow-redirects and undici.
3. **Docs and claims run ahead of the code.** Moonraker is called "Full support" while the setting says "beta". The queue is advertised as auto-starting. The 2.1 default-on promise was missed.
4. **Moonraker UX bugs:** a permanent "Error" state text ([#3726](https://github.com/fdm-monster/fdm-monster/issues/3726)), file listing ([#5143](https://github.com/fdm-monster/fdm-monster/issues/5143)), no ETA [SRC], connections lost after printer restarts ([#4934](https://github.com/fdm-monster/fdm-monster/issues/4934)).
5. **Job history accuracy:** filename-heuristic tracking, `UNKNOWN` jobs, and a dedicated `fix/history-not-consistently-tracking` branch [SRC]. Thumbnails can go wrong when uploads hit a busy OctoPrint ([#4138](https://github.com/fdm-monster/fdm-monster/issues/4138)).
6. **Auth model gaps:** inverted operator permissions ([#5316](https://github.com/fdm-monster/fdm-monster/issues/5316)), no SSO or proxy auth ([#3346](https://github.com/fdm-monster/fdm-monster/issues/3346)), no password recovery ([#3777](https://github.com/fdm-monster/fdm-monster/issues/3777)), plaintext printer credentials exposed through the API [SRC].
7. **Breaking upgrades:** 2.0 dropped MongoDB, and users had to export to YAML and re-import ([2.0 blog](https://docs.fdm-monster.net/blog/fdm-monster-release-2-0-0)) [DOCS]. 2.0.2 was retracted [API].
8. **Narrow hardware coverage:** Creality K1/K2 questions ([discussion #5371](https://github.com/fdm-monster/fdm-monster/discussions/5371)), Elegoo Link ([#4984](https://github.com/fdm-monster/fdm-monster/issues/4984)), Bambu missing target temperatures ([#4964](https://github.com/fdm-monster/fdm-monster/issues/4964)) and P1S connection errors ([#5242](https://github.com/fdm-monster/fdm-monster/issues/5242)).
9. **No notifications and no energy features.** The maintainer's answer is "use Home Assistant" ([#3876](https://github.com/fdm-monster/fdm-monster/issues/3876)).

---

## 7. Lessons for our project

### Worth borrowing

- **Central file store plus a file-analysis pipeline.** Parse gcode, bgcode and 3MF (including multi-plate) for print time, filament grams, temperatures and thumbnails, and keep files server-side so the system can push them to any printer later. This is a prerequisite for "plate cleared → start next job" on *any* printer, not just one that already has the file.
- **An OctoPrint-impersonating slicer upload endpoint** (`/api/version` plus `/api/files/local` with a dedicated key). Every slicer can then "print to" the farm without a custom plugin. Gcode routing tokens (PR #5303) are a nice extension: they let the slice target a printer group or a material.
- **A rich `PrintJob` state machine** (PENDING, QUEUED, STARTING, PRINTING, PAUSED, COMPLETED, FAILED, CANCELLED, UNKNOWN) that keeps metadata separate from statistics. We would add an explicit `AWAITING_CLEAR`/`READY` state between COMPLETED and the next start.
- **Floors with an X×Y drag-and-drop grid** and tags. Operators think in physical shelf positions.
- **A maintenance log per printer**, and disabling a printer with a reason.
- **User-scoped API keys** (`prefix_<random>`, stored as a SHA-256 hash, shown once, with a `lastUsedAt` timestamp), plus OpenAPI with a generated typed client SDK for the frontend.
- **Prometheus `/metrics`**, opt-in Sentry, a one-line installer, Docker, a Raspberry Pi image, and YAML export/import.
- **The idea of a frontend capability map.** We would make it a backend-declared contract instead.

### Anti-patterns to avoid

- **One vendor's DTOs as the internal model.** Normalise into our own domain model (state enum, temperatures, progress, ETA, file reference) at the adapter boundary. Never return vendor types from the adapter interface.
- **A closed numeric enum plus `if/else` factories plus per-protocol handlers spread through core code** (about 17 files per protocol). We want adapters as self-contained modules that register themselves, ship their own config schema (credential fields included, so the UI can render the form generically), and **declare capabilities** (`supports('jog')`, `supports('powerReadout')`, `supports('auth:apiKey')` and so on). Core code then branches on capabilities, never on protocol type.
- **Lifecycle detection outside the adapter.** Each adapter should emit normalised events (`job.started`, `job.progress`, `job.completed(reason)`, `printer.ready`). Matching by "latest PRINTING job with this filename" is fragile. Correlate by the job ID we issued when we started the print, and fall back to heuristics only for prints started outside the system.
- **Auth bolted on later.** Design the adapter's connection layer with pluggable credential strategies from day one: Moonraker `X-Api-Key`, oneshot token for the websocket, JWT login with refresh, trusted-clients/none, and OctoPrint keys. Encrypt printer secrets at rest and never return them from the API.
- **A full-state broadcast every 500 ms to every browser.** Push diffs or per-entity events, and throttle DB writes for progress updates (for example, persist on state change and every N seconds, not on every websocket message).
- **Fire-and-forget events with no subscriber** (`printQueue.processNext`, `printJob.completed`). Typed events plus a test that every emitted event has a handler would have caught this. More generally, **don't let docs or release notes claim behaviour the code doesn't have.**
- **"Experimental" feature flags that never graduate.** Gate on adapter maturity per capability instead of hiding a whole protocol.
- **Rewriting the scheme of a user-entered URL** (forcing `https://`), and hard-coded English strings. Use i18n keys (we need Ukrainian from day one) and keep URLs exactly as entered.
- **A single-maintainer review bottleneck.** Make the adapter API stable and documented, so new protocols can live in separate packages and don't need core changes or core review.

### Where our project would differentiate

| Our planned feature | FDM Monster today |
|---|---|
| Klipper/Moonraker first, with full auth (API key, oneshot, JWT) | Moonraker experimental, no auth |
| Pluggable adapters with declared capabilities | Hard-coded types, frontend-only capability flags |
| "Plate cleared" button → auto-start next job | Manual "submit" per job; auto-start advertised but not implemented |
| Farm-wide queue/scheduling across compatible printers | Per-printer queues, jobs bound to one printer |
| Power-aware staggered start (N at once, next one when bed-heater power drops) | Requested in #3485, not implemented |
| Telegram (and maybe Google Chat) notifications and control | No notifications at all |
| Time left / ETA for every printer on the overview | ETA missing for Moonraker |
| Ukrainian translation from day one | No i18n framework |
