# M1.1 Printer Domain, Moonraker Adapter and Database Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The farm manager can connect to Klipper printers through Moonraker, keep a normalised live state per printer, apply the printer mode and "needs check" rules, and store printers in PostgreSQL.

**Architecture:** `@plastic-barrel/core` gets the printer domain (types, the state and latch reducer, ETA) and the `PrinterAdapter` contract. `@plastic-barrel/adapter-moonraker` implements it with our own thin JSON-RPC client over `ws`. `@plastic-barrel/moonraker-sim` is a fake Moonraker used by tests and development. `@plastic-barrel/db` holds Kysely migrations, the printer repository and secret encryption. A read-only development watcher connects to real printers listed in a local, gitignored file.

**Tech Stack:** ws 8.22, kysely 0.29, pg 8.23, PostgreSQL 18 (docker), vitest, Node 24.

**Spec:** `docs/superpowers/specs/2026-10-25-farm-manager-design.md` sections 3.2, 4.1, 4.2.4, 4.10, 5.1, 5.2; research `docs/research/moonraker-api.md` sections 0, 1.2, 1.6, 1.7, 2.3, 3.2, 3.3, 8.

## Global Constraints

- Everything from the M0 plan's constraints still applies (Node 24, pnpm 12, English, no private terms, Conventional Commits, `Co-Authored-By: Claude <noreply@anthropic.com>` trailer on commits).
- Domain and adapter code take time from an injected `Clock` (the Biome rule enforces it).
- Real printers are read only during development: `server.connection.identify`, `server.info`, `printer.info`, `printer.objects.list`, `printer.objects.query`, `printer.objects.subscribe`, `server.files.metadata`, `server.webcams.list` and GET requests. No other method is ever sent to a real printer. Anything else is exercised against the simulator only.
- The adapter sends its own `User-Agent: plastic-barrel/<version>` (spec 4.10.8).
- Minimum supported Moonraker: v0.9.3, API 1.5.0 (spec 4.10.9).
- Real printer data (hosts, keys, raw recordings) stays in `.local-data/`. Fixtures committed to the repository are scrubbed: hostnames, IPs, file names and user-visible strings become cat-themed placeholders; keys are removed.
- PostgreSQL for development and tests runs in docker as container `plastic-barrel-db` on port `54329`.
- Branch: `feat/m1-1-printer-domain`, created from `main`.

## Review Focus

1. Moonraker restarts during a print: the WebSocket closes and reopens while Klipper keeps printing. The printer must not be marked as failed, cancelled or "needs check". Test in Task 5.
2. Klipper restarts (`notify_klippy_disconnected` then `notify_klippy_ready`): subscriptions are gone and must be renewed, or the state freezes silently. Test in Task 5.
3. A wrong API key: the adapter must report `auth_failed` and stop retrying instead of hammering the printer. Test in Task 5.
4. Status updates carry only changed fields; merging a partial update must not wipe other fields (for example a heater update must keep `print_stats`). Test in Task 4.
5. A printer that is offline when the manager starts, then comes up: the first connection sets "needs check" exactly once, not on every reconnect. Test in Task 1.

---

### Task 1: Printer domain and the state reducer

**Files:**
- Create: `packages/core/src/printer.ts`, `packages/core/src/printer.test.ts`
- Modify: `packages/core/src/index.ts` (re-export)

**Interfaces:**
- Produces:
  - `type KlippyState = 'ready' | 'startup' | 'shutdown' | 'error' | 'disconnected'`
  - `type ConnectionState = 'connecting' | 'online' | 'unreachable' | 'auth_failed'`
  - `type JobState = 'standby' | 'printing' | 'paused' | 'complete' | 'cancelled' | 'error'`
  - `interface HeaterReading { id: string; kind: 'bed' | 'extruder' | 'other'; temperature: number; target: number; power: number | null; maxPower: number | null }`
  - `interface JobSnapshot { state: JobState; filename: string | null; progress: number | null; printDurationS: number | null; estimatedTotalS: number | null }`
  - `interface PrinterSnapshot { connection: ConnectionState; klippy: KlippyState | null; stateMessage: string | null; job: JobSnapshot; heaters: HeaterReading[] }`
  - `type PrinterMode = 'auto' | 'manual' | 'out_of_service'`
  - `type TechnicalState = 'offline' | 'idle' | 'heating' | 'printing' | 'paused' | 'awaiting_clear' | 'error'`
  - `interface PrinterRuntime { mode: PrinterMode; needsCheck: { reason: NeedsCheckReason } | null; everConnected: boolean; plateCleared: boolean; lastJobState: JobState | null }`
  - `type NeedsCheckReason = 'first_connection' | 'klipper_error' | 'emergency_stop' | 'print_failed' | 'print_cancelled' | 'left_out_of_service' | 'unclean_shutdown'`
  - `function technicalState(snapshot: PrinterSnapshot, runtime: PrinterRuntime): TechnicalState`
  - `function applySnapshot(runtime: PrinterRuntime, snapshot: PrinterSnapshot): PrinterRuntime` (pure; sets the latch and `plateCleared`)
  - `function setMode(runtime: PrinterRuntime, mode: PrinterMode): PrinterRuntime` (leaving `out_of_service` sets the latch)
  - `function clearNeedsCheck(runtime: PrinterRuntime): PrinterRuntime`
  - `function canDispatch(snapshot: PrinterSnapshot, runtime: PrinterRuntime): boolean` (spec 4.1.3: auto, idle, cleared, no latch)
  - `const initialRuntime: PrinterRuntime` (mode `auto`, no latch, `everConnected: false`, `plateCleared: true`, `lastJobState: null`)

Rules (spec 4.1.4 and 4.2.5):
- `technicalState`: connection other than `online` → `offline`; klippy `shutdown` or `error` → `error`; job `printing` with any heater target above 0 and temperature more than 2 °C below target while progress is 0 → `heating`; job `printing` → `printing`; `paused` → `paused`; `plateCleared === false` → `awaiting_clear`; heater target above 0 and not printing → `heating`; otherwise `idle`.
- `applySnapshot` latch: first time `connection === 'online'` and `everConnected === false` → `first_connection`; klippy transitions into `shutdown` → `emergency_stop`; into `error` → `klipper_error`; job transitions into `error` → `print_failed`; into `cancelled` → `print_cancelled`. An existing latch is never overwritten by a later one.
- No latch on: connection loss and return, klippy `disconnected`/`startup`/`ready` cycles, job `complete`.
- `plateCleared` becomes false when the job transitions into `complete`, `cancelled` or `error`, and true when a new print starts (job transitions into `printing`) since an external start means the plate was cleared (spec 4.2.12).

- [ ] **Step 1: Write the failing tests in `packages/core/src/printer.test.ts`**

Tests (each its own `it`), all built from a `snapshot(overrides)` helper that returns an online, ready, standby, cold printer:
- `first connection sets needs check once`: apply an `unreachable` snapshot, then `online` → latch `first_connection`; clear it; apply `unreachable` then `online` again → still no latch.
- `klipper shutdown latches emergency_stop`, `klipper error latches klipper_error`.
- `moonraker or network drop does not latch`: from online+printing, apply `unreachable`, then online+printing → no latch, `plateCleared` unchanged.
- `firmware restart while idle does not latch`: klippy `ready` → `disconnected` → `startup` → `ready` → no latch.
- `finished print waits for clearing`: printing → complete → `technicalState` is `awaiting_clear`, `canDispatch` false.
- `cancelled print latches and rejects`: printing → cancelled → latch `print_cancelled`, `awaiting_clear`.
- `failed print latches`: printing → error → latch `print_failed`.
- `external start clears the plate`: complete (awaiting clear) → printing → `plateCleared` true.
- `a later event does not overwrite the first latch`: cancelled then klippy shutdown → reason stays `print_cancelled`.
- `leaving out of service latches`: `setMode(out_of_service)` then `setMode(auto)` → latch `left_out_of_service`; `auto` → `manual` → no latch.
- `canDispatch` true only for auto + idle + cleared + no latch; false for manual, out_of_service, latch, heating, offline.
- `heating before a print`: printing, progress 0, bed target 60 temperature 40 → `heating`.

- [ ] **Step 2: Run them and watch them fail** — `pnpm vitest run packages/core` → FAIL, `./printer.ts` missing.

- [ ] **Step 3: Implement `packages/core/src/printer.ts`** per the interfaces and rules above; re-export from `index.ts`.

- [ ] **Step 4: Run** `pnpm check` → green.

- [ ] **Step 5: Commit** `feat(core): add printer state, modes and needs-check latch`

### Task 2: ETA estimate

**Files:**
- Create: `packages/core/src/eta.ts`, `packages/core/src/eta.test.ts`

**Interfaces:**
- Produces: `function estimateRemainingS(job: JobSnapshot, correction?: number): number | null`

Rules (spec 4.2.4): returns null unless the job is `printing` or `paused`. With `estimatedTotalS` and progress above 0.05: blend `slicerRemaining = estimatedTotalS * correction - printDurationS` and `progressRemaining = printDurationS / progress - printDurationS`, weighting progress by `progress` itself (slicer weight `1 - progress`). With `estimatedTotalS` only: `max(0, estimatedTotalS * correction - (printDurationS ?? 0))`. With progress only (above 0.05): `progressRemaining`. Otherwise null. `correction` defaults to 1 (per-printer history correction arrives later). Never negative; rounded to whole seconds.

- [ ] **Step 1: Write failing tests** for: standby → null; slicer-only (3600 s estimate, 600 s elapsed → 3000); progress-only (50% after 1800 s → 1800); blended at progress 0.5 (slicer says 3000 remaining, progress says 1800 → 2400); correction 1.1 applied to the slicer part; never negative when overdue.
- [ ] **Step 2: Watch them fail.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: `pnpm check` green.**
- [ ] **Step 5: Commit** `feat(core): estimate remaining print time`

### Task 3: Adapter contract and capabilities

**Files:**
- Create: `packages/core/src/adapter.ts`, `packages/core/src/adapter.test.ts`

**Interfaces:**
- Produces:
  - `type Capability = 'status' | 'heater_power' | 'console_respond' | 'exclude_object' | 'webcams' | 'spoolman' | 'filament_sensor' | 'filament_motion_sensor'`
  - `type AdapterEvent = { type: 'snapshot'; snapshot: PrinterSnapshot } | { type: 'console'; line: string } | { type: 'capabilities'; capabilities: ReadonlySet<Capability> }`
  - `interface PrinterAdapter { start(): void; stop(): Promise<void>; subscribe(listener: (event: AdapterEvent) => void): () => void }`
  - `function emptySnapshot(connection?: ConnectionState): PrinterSnapshot`

- [ ] **Step 1: Failing test** that `emptySnapshot()` is `connecting`, klippy null, job standby with nulls, no heaters; and `emptySnapshot('unreachable')`.
- [ ] **Step 2–4:** fail, implement, `pnpm check`.
- [ ] **Step 5: Commit** `feat(core): add printer adapter contract`

### Task 4: Moonraker simulator

**Files:**
- Create: `packages/moonraker-sim/package.json`, `tsconfig.json`, `src/index.ts`, `src/sim.ts`, `src/sim.test.ts`

**Interfaces:**
- Produces `class MoonrakerSim` with:
  - `static start(options?: { apiKey?: string; port?: number }): Promise<MoonrakerSim>` (port 0 = random)
  - `readonly url: string` (`http://127.0.0.1:<port>`)
  - `setKlippy(state: KlippyState, message?: string): void` (sends `notify_klippy_ready` / `_shutdown` / `_disconnected` as appropriate and drops subscriptions on disconnect)
  - `setStatus(patch: Record<string, Record<string, unknown>>): void` (merges into object state and sends `notify_status_update` with only the changed fields to subscribed connections)
  - `emitConsole(line: string): void` (`notify_gcode_response`)
  - `setObjects(names: string[]): void`, `setFileMetadata(filename: string, metadata: Record<string, unknown>): void`
  - `dropConnections(): void` (simulates a Moonraker restart), `stop(): Promise<void>`
  - `readonly received: Array<{ method: string; params: unknown }>` (every JSON-RPC request, for asserting that nothing unexpected was sent)
- Supports JSON-RPC methods: `server.connection.identify` (checks `api_key` when an API key is set; wrong key → JSON-RPC error code 401), `server.info`, `printer.info`, `printer.objects.list`, `printer.objects.query`, `printer.objects.subscribe`, `server.files.metadata`, `server.webcams.list`. Unknown method → error code -32601. Requests before a successful identify, when an API key is set, → error 401.
- Records the `User-Agent` header of each WebSocket upgrade in `readonly userAgents: string[]`.

- [ ] **Step 1: Failing tests:** identify with the right key succeeds and with a wrong key fails with code 401; subscribe returns the full requested state; `setStatus({ heater_bed: { target: 60 } })` sends only `target` and later `query` still has `temperature`; `setKlippy('disconnected')` drops the subscription (a following `setStatus` sends nothing to that connection); unknown methods fail with -32601.
- [ ] **Step 2–4:** fail, implement with `node:http` and `ws`, `pnpm check`.
- [ ] **Step 5: Commit** `feat(moonraker-sim): add a fake Moonraker for tests`

### Task 5: Moonraker client and adapter

**Files:**
- Create: `packages/adapter-moonraker/package.json`, `tsconfig.json`, `src/index.ts`, `src/rpc.ts`, `src/normalize.ts`, `src/adapter.ts`, `src/normalize.test.ts`, `src/adapter.test.ts`

**Interfaces:**
- Consumes: `PrinterAdapter`, `AdapterEvent`, `Capability`, `PrinterSnapshot`, `emptySnapshot`, `Clock` from core; `MoonrakerSim` in tests.
- Produces:
  - `interface MoonrakerConfig { baseUrl: string; apiKey: string | null }`
  - `function createMoonrakerAdapter(config: MoonrakerConfig, deps: { clock: Clock; timers?: Timers; version: string }): PrinterAdapter`
  - `interface Timers { setTimeout(fn: () => void, ms: number): unknown; clearTimeout(handle: unknown): void }` (real timers by default; tests may pass fakes)
  - `function mergeStatus(state: Record<string, Record<string, unknown>>, update: Record<string, Record<string, unknown>>): Record<string, Record<string, unknown>>`
  - `function toSnapshot(status: Record<string, Record<string, unknown>>, meta: { connection: ConnectionState; klippy: KlippyState | null; stateMessage: string | null; heaterMaxPower: Record<string, number>; estimatedTotalS: number | null }): PrinterSnapshot`
  - `function capabilitiesFrom(objects: string[], components: string[]): Set<Capability>`

Behaviour (research 1.7): connect `ws(s)://…/websocket` with `User-Agent`; identify (`client_name: 'plastic-barrel'`, `type: 'other'`, `api_key`); identify error 401 → snapshot `auth_failed`, no reconnect until `stop()`/`start()`; `server.info` → if not ready, poll every 2 s; on ready: `printer.objects.list`, one-off query of `configfile: ['settings']` for bed heater `max_power` (all `heater_bed` and `heater_generic heater_bed*` objects count as bed heaters, spec 4.10.2), `server.webcams.list` only to probe the capability, then `printer.objects.subscribe` to `webhooks`, `print_stats`, `virtual_sdcard`, `display_status`, every bed heater, `extruder`, filament sensors. On `notify_klippy_ready` re-subscribe; on `notify_klippy_disconnected`/`_shutdown` go back to polling `server.info`. Socket close → `unreachable`, reconnect with backoff 1 s doubling to 30 s; reconnect does not reset job state (Review Focus 1). On `print_stats.filename` change fetch `server.files.metadata` and use `estimated_time`. `notify_gcode_response` → `console` event.

- [ ] **Step 1: Failing `normalize.test.ts`:** `mergeStatus` keeps untouched fields (Review Focus 4); `toSnapshot` maps `print_stats.state` values, progress from `virtual_sdcard.progress`, bed zones `heater_bed` and `heater_generic heater_bed_outer` both as `kind: 'bed'`, power normalised by max power; `capabilitiesFrom` maps `exclude_object`, `respond`, `filament_switch_sensor x`, `filament_motion_sensor y`, components `spoolman`, `webcam`.
- [ ] **Step 2: Failing `adapter.test.ts` against `MoonrakerSim`:** reaches `online` + `ready` and emits capabilities; wrong key → `auth_failed` and no second identify within 5 s of fake time; klippy disconnect then ready → a new subscribe is sent and later status updates arrive (Review Focus 2); `dropConnections()` while printing → `unreachable`, then back to `online` with the job still `printing` (Review Focus 1); console lines arrive as `console` events; `sim.userAgents[0]` starts with `plastic-barrel/`; `sim.received` contains only the read-only methods listed in Global Constraints.
- [ ] **Step 3–4:** watch fail, implement, `pnpm check`.
- [ ] **Step 5: Commit** `feat(adapter-moonraker): connect to Moonraker and normalise printer state`

### Task 6: Database, migrations, printer repository and secrets

**Files:**
- Create: `docker-compose.dev.yml`, `packages/db/package.json`, `tsconfig.json`, `src/index.ts`, `src/database.ts`, `src/migrations.ts`, `src/migrations/0001-printers.ts`, `src/printers.ts`, `src/secrets.ts`, `src/secrets.test.ts`, `src/printers.test.ts`, `src/test-db.ts`
- Modify: root `package.json` (scripts `db:up`, `db:down`), `AGENTS.md` (database commands)

**Interfaces:**
- Produces:
  - `function createDatabase(connectionString: string): Kysely<Database>`
  - `function migrateToLatest(db: Kysely<Database>): Promise<void>` (Kysely `Migrator` with an in-code provider listing the migration modules)
  - `function encryptSecret(plain: string, key: Buffer): string` / `decryptSecret(token: string, key: Buffer): string` (AES-256-GCM, output `v1.<iv>.<tag>.<ciphertext>` base64url parts; wrong key throws)
  - `function secretKeyFromEnv(env: NodeJS.ProcessEnv): Buffer` (`PB_SECRET_KEY`, base64, 32 bytes, clear error otherwise)
  - `class PrinterRepository` with `create(input: NewPrinter): Promise<PrinterRecord>`, `list(): Promise<PrinterRecord[]>`, `get(id: string): Promise<PrinterRecord | null>`, `updateRuntime(id: string, runtime: Pick<PrinterRuntime, 'mode' | 'needsCheck' | 'everConnected' | 'plateCleared'>): Promise<void>`, `getSecret(id: string): Promise<string | null>` (decrypts)
  - `interface NewPrinter { name: string; adapter: 'moonraker'; baseUrl: string; apiKey: string | null; tags?: string[]; grid?: { x: number; y: number } }`
  - `interface PrinterRecord` (id, name, adapter, baseUrl, tags, grid, mode, needsCheck, everConnected, plateCleared, createdAt) without the secret
- Table `printers`: `id uuid primary key default gen_random_uuid()`, `name text not null`, `adapter text not null`, `base_url text not null`, `api_key_encrypted text null`, `tags text[] not null default '{}'`, `grid_x int null`, `grid_y int null`, `mode text not null default 'auto'` with a check constraint, `needs_check_reason text null`, `ever_connected boolean not null default false`, `plate_cleared boolean not null default true`, `created_at timestamptz not null default now()`.
- `docker-compose.dev.yml`: service `db`, image `postgres:18`, container name `plastic-barrel-db`, port `54329:5432`, password `postgres` (development only), named volume.
- Tests use `TEST_DATABASE_URL` (default `postgres://postgres:postgres@127.0.0.1:54329/postgres`); `src/test-db.ts` creates a throwaway database per test file and drops it after. When the server is unreachable the tests fail with "Start the development database with `pnpm db:up`".

- [ ] **Step 1: Failing `secrets.test.ts`:** round trip; different ciphertext for the same input; wrong key throws; tampered token throws; `secretKeyFromEnv` rejects a short key.
- [ ] **Step 2: Failing `printers.test.ts`:** create + list returns the printer without the key; `getSecret` returns the decrypted key; `updateRuntime` persists mode and latch reason; invalid mode is rejected by the database.
- [ ] **Step 3–4:** `pnpm db:up`, watch fail, implement, `pnpm check`.
- [ ] **Step 5: Commit** `feat(db): add printer storage with encrypted secrets`

### Task 7: Read-only development watcher and recorded fixtures

**Files:**
- Create: `tools/printer-watch/watch.ts`, `tools/printer-watch/README.md`, `tools/printer-watch/scrub.ts`, `tools/printer-watch/scrub.test.ts`, `packages/adapter-moonraker/test/fixtures/*.json`, `packages/adapter-moonraker/src/fixtures.test.ts`
- Modify: root `package.json` (script `dev:watch`), `packages/adapter-moonraker/package.json` (dev dependency on core only)

**Interfaces:**
- `node tools/printer-watch/watch.ts [--record <dir>]` reads printers from `.local-data/printers.json` (`[{ name, baseUrl, apiKey }]`, gitignored), starts one Moonraker adapter per printer, prints one line per state change: name, technical state, job state, progress, bed temperature/target, remaining time. With `--record`, it also writes every raw incoming WebSocket message per printer to `<dir>/<name>.jsonl` (only inside `.local-data/`).
- `scrubRecording(lines: string[], replacements: Map<string, string>): string[]` replaces hostnames, IPs, printer names and file names with cat placeholders and drops `api_key`/`access_token` fields.
- Fixtures: three scrubbed recordings (a mainline Klipper printer, one with a two-zone bed, one vendor fork), a few hundred lines each, used by `fixtures.test.ts` to replay through `mergeStatus` and `toSnapshot` and assert sane snapshots (no NaN, heaters found, both bed zones present on the two-zone fixture).

- [ ] **Step 1: Failing `scrub.test.ts`:** hostnames, IPs and file names replaced; key fields dropped; unrelated text untouched.
- [ ] **Step 2: Implement scrub and the watcher.**
- [ ] **Step 3: Generate `.local-data/printers.json` from the OrcaSlicer presets** (local only, as in the earlier survey; never printed) and run `pnpm dev:watch --record .local-data/recordings` for about two minutes. Expected: every reachable printer reaches `online`; nothing but the read-only methods is sent (the adapter only issues those).
- [ ] **Step 4: Scrub three recordings into fixtures**, run the private terms check over them, write `fixtures.test.ts`, `pnpm check`.
- [ ] **Step 5: Commit** `test(adapter-moonraker): replay scrubbed real printer traffic`

### Task 8: Pull request

- [ ] Final review by a fresh reviewer (most capable model) on the whole branch, with this plan's Review Focus.
- [ ] Fix Critical and Important findings with tests.
- [ ] `pnpm check`, private terms check over `git diff main...HEAD`.
- [ ] Push `feat/m1-1-printer-domain` and open the PR against `main` with the AI disclosure section and the trap line last. State that CI does not run (billing).
