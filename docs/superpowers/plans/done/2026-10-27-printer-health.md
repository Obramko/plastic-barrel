# Printer Health Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Each printer page shows its heaters and temperature sensors over the last hour, and the farm notices the problems Moonraker reports (a hot or under-powered host, a hot MCU, overheating or shorted stepper drivers, Klipper shutdowns), notifies once per problem and keeps a per-printer error log.

**Architecture:** The adapter normalises what Moonraker exposes read-only into the snapshot: temperature sensors next to the heaters, and a `health` part (host CPU temperature and throttling, stepper driver faults, Moonraker's own warnings). The core keeps a rolling temperature history per printer in memory, fed by snapshots and backfilled from `server.temperature_store` on connect. The core turns health into warnings with thresholds from farm settings, tracks each warning as one occurrence from raised to cleared (with a quiet period, so a value hovering at the limit does not flap), stores occurrences in a new `printer_log` table and raises a `printer_warning` notification when one begins. The API exposes the history and the log; the web app draws the chart in plain SVG.

**Tech Stack:** as M1.5. No chart library: the chart is a few dozen lines of SVG.

**Spec:** `docs/superpowers/specs/2026-10-25-farm-manager-design.md` 12.4a (moves to a numbered section), 4.8, 5.2, 13.5; research `docs/research/moonraker-api.md` 1.6, 5.9, 6.1, 9.

## Global Constraints

- All earlier constraints apply (Node 24, exact versions, Biome, TS 7 `erasableSyntaxOnly`, tests first, cats in examples, AI disclosure trailer, `describeTable`, `pnpm docs:schema`, `pnpm api:generate`, Lingui en + uk with plurals, no `Date.now()`/`new Date()` in package sources, every route declares `config.permission`).
- Printers stay read-only. New methods (`server.temperature_store`, `machine.proc_stats`, `printer.info`) only read and join `READ_ONLY_METHODS`; the runtime guard stays.
- Optional data never blocks a connection: a printer without `proc_stats`, a temperature store or TMC drivers connects as before.
- History lives in memory only (a restart starts from the printer's own 20-minute store). Resolution 5 s, 2 hours kept.
- Thresholds are configurable (spec 13.5): farm settings `hostTemperatureLimitC` (default 80) and `mcuTemperatureLimitC` (default 80). The quiet period before a warning counts as cleared is 5 minutes.

## Review Focus

1. A warning that stays active across a manager restart does not notify again (open occurrences are read back from the log).
2. A value hovering at the limit gives one occurrence, not one per snapshot.
3. Stale data never raises or clears: offline printers are ignored, Klipper-side data only counts while Klipper is ready.
4. No write method can reach a printer; the method guard test still covers every call.
5. The chart reads for a screen reader as a table of current, target, lowest and highest values.

---

### Task 1: Temperature history

**Files:** `packages/core/src/{printer,adapter,temperatures,farm}.ts` (+ tests), `packages/adapter-moonraker/src/{adapter,normalize}.ts` (+ tests), `packages/moonraker-sim/src/sim.ts` (+ test), `packages/api/src/routes/printers.ts`, `packages/api/src/schemas.ts` (+ tests), web fixtures.

- Snapshot gains `sensors: [{ id, kind: mcu|host|other, temperature }]` from `temperature_sensor` and `temperature_fan` objects; the kind comes from the config's `sensor_type`.
- `TemperatureHistory`: 5 s slots, the latest reading per slot, slots between two readings of a connected printer hold the last value, a disconnection leaves a gap. `backfill` fills empty slots from a 1 Hz series that ends now.
- Adapter event `temperature_history` from `server.temperature_store` after each ready.
- `GET /api/printers/{id}/temperatures?minutes=1..120` (`printers.view`): `{ intervalS, from, series: [{ id, kind, temperatures, targets, powers }] }`, arrays on one time grid, `null` where nothing is known. Live by polling (the page refetches every 10 s): no new stream message, and a client that missed a minute simply gets it with the next fetch.
- [ ] Tests: slotting, hold and gaps, retention, backfill does not overwrite live slots, adapter maps the store, route permissions and shape. Commit `feat: keep a temperature history per printer`.

### Task 2: Temperature chart

**Files:** `packages/web/src/features/printer/{TemperatureChart,temperatures}.tsx|ts` (+ tests), `PrinterDetail.tsx`, locales.

- One line per series, target dashed in the same colour, 30/60 min `SegmentedControl`, time and temperature axes, a legend table (name, now, target, lowest, highest) that is also what assistive technology reads; the SVG is decorative. Colours from tokens; plain SVG, no dependency.
- [ ] Tests: lines and dashed targets drawn, toggle refetches with `minutes`, legend values, empty and loading states, uk texts. Commit `feat(web): draw a temperature chart on the printer page`.

### Task 3: Critical warnings and the error log

**Files:** `packages/core/src/{health,farm,hooks,settings}.ts` (+ tests), adapter and normaliser, simulator, `packages/db/src/migrations/0014-printer-log.ts`, `packages/db/src/printer-log.ts` (+ test), `packages/api/src/{store,app}.ts`, `packages/api/src/routes/printers.ts` (+ tests), `packages/ext-telegram/src/messages.ts`, web notification kinds, printer page health panel, farm settings form.

- Snapshot `health`: `host: { cpuTemperature, throttled, throttledSinceBoot } | null` from `machine.proc_stats`, `notify_proc_stat_update` and `notify_cpu_throttled`; `drivers: [{ id, temperature, faults }]` from `tmc*` objects (`otpw` → overheating, `ot` → overheated, `s2g*`/`s2vs*` → short circuit); `softwareWarnings` from `server.info`. Klipper's `state_message` from `printer.info` while Klipper is not ready.
- Conditions: `host_under_voltage` (now or since boot, critical), `host_throttled`, `host_overheating`, `mcu_overheating`, `driver_overheating`, `driver_overheated` (critical), `driver_short_circuit` (critical), `software_warning`, `klipper_shutdown` and `klipper_error` (logged only: the needs-check notification already covers them).
- Table `printer_log(id, printer_id fk cascade, condition, subject, severity, message, value, raised_at, cleared_at)`. `PrinterView.warnings` lists the open occurrences. Notification `printer_warning` with the condition as `reason`.
- `GET /api/printers/{id}/log?limit&before` (`printers.view`), newest first.
- Simulator: `setHost`, `setWarnings`, TMC and MCU objects, `machine.proc_stats` and the throttle notifications; `pnpm dev:sim` gets a fourth printer that runs into trouble.
- [ ] Tests: each condition, hysteresis, restart without a second notification, stale data ignored, log route and permissions, telegram and web texts. Commit `feat: warn about printer hardware problems and keep an error log`.

### Task 4: Documentation

- `docs/api/events.md` (kind `printer_warning`, its reasons), `docs/schema.md`, the SDK, the spec (12.4a becomes section 4.13, implemented).
- [ ] `pnpm check`. Commit `docs: describe printer health`.

### Task 5: Host details and configuration files

Added after the review of tasks 1-4.

**Files:** `packages/core/src/{host,adapter,farm}.ts` (+ tests), `packages/adapter-moonraker/src/{adapter,normalize}.ts` (+ tests), `packages/moonraker-sim/src/sim.ts` (+ test), `packages/api/src/routes/printers.ts`, `packages/api/src/schemas.ts` (+ tests), `packages/web/src/features/printer/{HostPanel,ConfigFiles}.tsx` (+ tests), locales, `docs/api/permissions.md`, spec 4.14.

- Adapter `hostInfo()`: host name, OS distribution, Klipper and Moonraker versions, CPU model and core count, CPU usage overall and per core, memory, disk, network interfaces with addresses and traffic, uptime and CPU temperature. Sources, all reads: `machine.system_info` and `server.files.get_directory` (disk usage of `gcodes`) on connect, the disk again when a job ends, `printer.info` and `server.info` when Klipper becomes ready, `machine.proc_stats` on connect and `notify_proc_stat_update` after it (about once a second, kept in the adapter, not in snapshots). Moonraker reports no load average, so per-core usage stands in for it.
- Adapter `configFiles()` (`server.files.list` with root `config`) and `readConfigFile(path, maxBytes)`: only a path the list holds, at most `maxBytes`, fetched with `GET /server/files/config/{path}`. The adapter sends no other HTTP request; a guard refuses anything else, next to the JSON-RPC guard.
- `GET /api/printers/{id}/host` (`printers.view`), refetched by the page every 10 s. `GET /api/printers/{id}/config-files` (`printers.view`): names, sizes, modification times. `GET /api/printers/{id}/config-files/content?path=` (`printers.manage`, since config files may hold secrets such as API keys): plain text up to 1 MiB; 404 for a path the printer does not list, 413 when larger, 503 when the printer cannot be asked.
- Web: a "Host" panel and a "Configuration files" panel on the printer page; people with `printers.manage` open a file in a dialog as plain text.
- [ ] Tests: sim answers, normalisers, adapter reads and guards, routes and permissions, panels in en and uk. Commits `feat: read host details and config files from Moonraker`, `feat(api): serve host details and printer config files`, `feat(web): show the host and config files on the printer page`.
