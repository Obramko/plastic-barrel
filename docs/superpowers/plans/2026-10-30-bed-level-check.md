# Bed Level Check Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The farm reads the mesh every print probes, warns when a bed varies more than the owner accepts, keeps a history of measurements as a chart, measures a bed on request under fixed conditions, and (part B) does so by itself in time the scheduler would leave idle.

**Architecture:** Part A needs no scheduler and ships in two steps. Step 1 (A1-A15) is read-only: the adapter learns of each quick mesh from `bed_mesh.probed_matrix`, the core filters out loaded and copied profiles, stores the deviation, runs the `bed_out_of_level` warning and draws the history. Step 2 (A16-A22) adds the first commands the manager sends to a printer: a typed, guarded write path in the adapter, a measurement runner in the core, and a "measure bed" button behind the new permission `printers.measure`. Part B (B1-B9) connects the runner to the scheduler through four small interfaces that part A already stubs, so the M3 plan can be checked against them.

**Tech Stack:** as the rest of the repository (TypeScript on Node 24, Fastify, Kysely, React Aria, Lingui, vitest). No new dependency.

**Changed since:** step 2 and part B follow the section "Changes after the scheduler rethink (27 November)" at the end of this plan where it differs from the tasks.

**Spec:** `docs/superpowers/specs/2026-10-27-bed-level-check-design.md` (numbers like {5.4} below point into it); main spec item {12.4i}; scheduler design `docs/superpowers/specs/2026-10-28-scheduler-design.md` (sections 2.1, 3.1, 3.4, 5, 7, 11); settings cascade `docs/adr/0013-settings-cascade.md`; printer health plan `docs/superpowers/plans/done/2026-10-27-printer-health.md`.

## Global Constraints

- Everything in `AGENTS.md` applies: tests first (run a new test and see it fail before the code), cats and cat toys in every example, no real products, people, places or hosts, the `Co-Authored-By: Claude <noreply@anthropic.com>` trailer on commits, no Russian, `.private-terms` kept up to date, never `--no-verify`.
- Node 24, pnpm; run `pnpm check` before every commit. Biome, TS 7 `erasableSyntaxOnly`, no `Date.now()` / `new Date()` in package sources (take a `Clock`).
- Every new table and column goes through `describeTable` in its migration; run `pnpm docs:schema`. Run `pnpm api:generate` after any route or schema change. Every route declares `config.permission`.
- UI strings: Lingui, English and Ukrainian, with plurals; run `pnpm i18n:extract` and `pnpm i18n:check`. The Ukrainian UI addresses people as «ви». Print block is «блокування», clearing hold is «заборона зняття».
- UI work (settings form, chart, button, dialogs, badge) goes through the `better-design` skill and its MCP (ADR 0010): principles before, review rules after, rendered check before hand-over. Never commit its kits or token files.
- Migration numbers in this plan (0023, 0024, 0025) are the next free ones today. Take the next free number at merge time; names inside a migration never change after release.
- Values from the spec stay exactly: limit L 0.5 mm; quick limit 2L; interval 7 days; forced measurement off; measurement temperature "as the next plate"; temperature without a plate 60 °C; soak height 10 mm; soak time 20 min; nozzle not heated; command `BED_MESH_CALIBRATE PROFILE=plastic_barrel`; farm profile name `plastic_barrel`; feature and automatic measurement both off by default.
- The bed level check is read-only until step 2. `READ_ONLY_METHODS` in the adapter does not grow in A1-A15.
- Commit per task, Conventional Commits, scope as in `CONTRIBUTING.md`. Pull requests: one for A1-A15, one for A16-A22, one for part B; each body ends with the AI line from `CONTRIBUTING.md`.

## Review Focus

Failure modes the spec implies; each has a test in the task named in brackets.

1. A loaded profile, a copied saved profile and the empty matrix from `BED_MESH_CLEAR` never become a quick mesh, so a farm of cloned printers does not log one "measurement" per restart [A2, A11].
2. A mesh whose range is exactly the limit is not a violation, whatever the floating point arithmetic says (0.1 and 0.6 differ by 0.5, not 0.5000000000000001) [A1].
3. Every way out of a measurement (done, command failed, interrupted, cancelled, connection lost) removes the `plastic_barrel` profile and restores the profile that was active, and no way out sends `SAVE_CONFIG` [A17].
4. Once the printer is no longer idle (a print started from its screen), the runner sends nothing more, not even "heaters off" [A17, A18].
5. A manual measurement is refused by the server, not only by the button, on a printer that awaits clearing, is offline, has Klipper not ready, is already measuring, or is out of service without the confirmation flag [A18, A19].

---

# Part A: without the scheduler

Ships by itself: quick meshes, history chart, `bed_out_of_level` warning with one notification, Printers menu badge, settings on farm, model and printer, and "measure bed" on request. Parallel waves are listed at the end of this part.

## Step 1: read-only (A1-A15)

### Task A1: Bed measurement types, deviation and limits

**Delegate:** haiku: pure functions; the tests below are the whole specification.

**Files:**
- Create: `packages/core/src/bed-level.ts`, `packages/core/src/bed-level.test.ts`
- Modify: `packages/core/src/index.ts` (export)

**Interfaces:**
- Produces (used by almost every later task):
  - `type BedMeasurementKind = 'quick' | 'controlled'`; `type BedMeasurementOutcome = 'done' | 'failed' | 'interrupted'`; `type BedMeasurementTrigger = 'manual' | 'automatic' | 'forced'`.
  - `interface BedMeshReading { matrix: number[][]; min: [number, number] | null; max: [number, number] | null; profileName: string | null; savedProfiles: Record<string, number[][]> }` (rows of `probed_matrix`; `min`/`max` are the area in bed millimetres).
  - `interface BedMeasurement { id: string; printerId: string; kind: BedMeasurementKind; outcome: BedMeasurementOutcome; trigger: BedMeasurementTrigger | null; startedAt: Date; durationS: number | null; bedTemperatureC: number | null; nozzleTemperatureC: number | null; matrix: number[][] | null; min: [number, number] | null; max: [number, number] | null; deviationMm: number | null; limitMm: number | null; error: string | null }` ({8.1}; `trigger` and `error` are this plan's additions, see Open questions).
  - `const BED_PROFILE = 'plastic_barrel'`.
  - `deviationMm(matrix: number[][]): number | null`: highest minus lowest, rounded to a micrometre; null for no points.
  - `interface BedLimits { controlledMm: number; quickMm: number }`; `resolveBedLimits(values: { bedLimitMm: number; bedQuickLimitMm: number }): BedLimits`: `bedQuickLimitMm` 0 means unset and resolves to twice `bedLimitMm` ({13.7}).
  - `limitFor(kind: BedMeasurementKind, limits: BedLimits): number`; `exceedsLimit(deviationMm: number, limitMm: number): boolean`: strictly greater.
  - `matricesEqual(a: number[][], b: number[][]): boolean`: same shape and every value identical.

- [ ] **Step 1: Write the failing tests** in `bed-level.test.ts`:
  - `deviationMm([[0.10, 0.30], [0.05, -0.12]]) === 0.42`; adding 0.37 to every point still gives 0.42 (a shifted mesh has the same range, {3.2}).
  - `deviationMm([])` and `deviationMm([[]])` are `null`.
  - `deviationMm([[0.1, 0.6]]) === 0.5`; `exceedsLimit(0.5, 0.5) === false`; `exceedsLimit(0.51, 0.5) === true`.
  - `resolveBedLimits({ bedLimitMm: 0.5, bedQuickLimitMm: 0 })` is `{ controlledMm: 0.5, quickMm: 1 }`; with `bedQuickLimitMm: 0.8` the quick limit is 0.8; `bedLimitMm: 0.1` gives quick 0.2. `limitFor('quick', …)` and `limitFor('controlled', …)` pick the right one.
  - `matricesEqual` is true for a copy, false when one value differs in the last digit, false for different shapes.
- [ ] **Step 2: Implement** the signatures above in `bed-level.ts`; round with `Math.round(x * 1000) / 1000`.
- [ ] **Step 3: Verify and commit.** `pnpm --filter @plastic-barrel/core test bed-level` passes, then `pnpm check`. Commit `feat(core): add bed measurement types, deviation and limits`.

### Task A2: Quick mesh classifier

**Delegate:** sonnet: ordinary logic, but the rules of {4.2}, {4.3} and {13.4} need reading.

**Files:**
- Create: `packages/core/src/bed-mesh-filter.ts`, `packages/core/src/bed-mesh-filter.test.ts`
- Modify: `packages/core/src/index.ts`

**Interfaces:**
- Consumes: `BedMeshReading`, `matricesEqual` (A1).
- Produces: `type MeshVerdict = { record: true } | { record: false; reason: 'empty' | 'own_run' | 'same_as_previous' | 'saved_profile' }`; `classifyMeshUpdate(reading: BedMeshReading, context: { previousQuick: number[][] | null; ownRunActive: boolean }): MeshVerdict`. Checked in this order: empty, own run, same as the previous quick mesh, equal to any of `reading.savedProfiles`.

- [ ] **Step 1: Write the failing tests:** an empty matrix (`[]` and `[[]]`) gives `reason: 'empty'`; `ownRunActive: true` gives `'own_run'` even for a fresh matrix; a matrix equal to `previousQuick` gives `'same_as_previous'`; a matrix equal to `savedProfiles.default` while `previousQuick` is null gives `'saved_profile'` (three printers sharing one copied `default` mesh, {4.3}); a matrix that differs from the previous one in the last digit is recorded; the first mesh ever (`previousQuick: null`, no profile match) is recorded; an adaptive mesh with 3x3 points is recorded like any other ({3.3}).
- [ ] **Step 2: Implement** `classifyMeshUpdate`.
- [ ] **Step 3: Verify and commit.** `pnpm check`. Commit `feat(core): tell quick meshes from loaded profiles`.

### Task A3: Measurement command validator

**Delegate:** strong: this text is the only part of a command line that reaches a real printer from a setting.

**Files:**
- Create: `packages/core/src/bed-command.ts`, `packages/core/src/bed-command.test.ts`
- Modify: `packages/core/src/index.ts`

**Interfaces:**
- Produces: `type MeasurementCommandProblem = 'empty' | 'too_many_lines' | 'line_too_long' | 'not_a_named_command' | 'forbidden_command' | 'profile_missing'`; `parseMeasurementCommand(text: string): { ok: true; lines: string[] } | { ok: false; problem: MeasurementCommandProblem; line: number }`; `const DEFAULT_MEASUREMENT_COMMAND = 'BED_MESH_CALIBRATE PROFILE=plastic_barrel'`.
- Rules (all **[default]**): lines split on `\n`, blanks dropped, at most 5 lines of at most 200 characters; every line is `NAME` or `NAME KEY=VALUE …` with `NAME` matching `[A-Z][A-Z0-9_]*` and values `[A-Za-z0-9_.+-]+` (so no raw `G1`/`M104`, no `;`, no quotes, no `{`); `NAME` not in `SAVE_CONFIG, RESTART, FIRMWARE_RESTART, EMERGENCY_STOP, SDCARD_PRINT_FILE, SDCARD_RESET_FILE, BED_MESH_PROFILE, BED_MESH_CLEAR, SET_GCODE_OFFSET, SET_HEATER_TEMPERATURE, TURN_OFF_HEATERS`; a `BED_MESH_CALIBRATE` line must carry `PROFILE=plastic_barrel`.

- [ ] **Step 1: Write the failing tests:** the default command parses to one line; `'Z_TILT_ADJUST\nBED_MESH_CALIBRATE PROFILE=plastic_barrel'` parses to two; a macro wrapper `MEASURE_CAT_BED` parses. Each of these fails with the named problem: `''` (`empty`), six lines (`too_many_lines`), a 201-character line, `'G28'` and `'M104 S200'` (`not_a_named_command`), `'BED_MESH_CALIBRATE; M112'`, `'SAVE_CONFIG'`, `'FIRMWARE_RESTART'`, `'BED_MESH_PROFILE REMOVE=default'` (`forbidden_command`), `'BED_MESH_CALIBRATE'` and `'BED_MESH_CALIBRATE PROFILE=default'` (`profile_missing`). The `line` field is the 1-based number of the offending line.
- [ ] **Step 2: Implement** `parseMeasurementCommand`.
- [ ] **Step 3: Verify and commit.** `pnpm check`. Commit `feat(core): validate the bed measurement command`.

### Task A4: Settings kinds and the bed level settings

**Delegate:** sonnet: extends the registry with two value kinds and twelve entries; the pattern exists.

**Files:**
- Modify: `packages/core/src/settings.ts`, `packages/core/src/settings.test.ts`
- Create: `packages/core/src/bed-level-settings.ts`, `packages/core/src/bed-level-settings.test.ts`

**Interfaces:**
- Consumes: `parseMeasurementCommand`, `DEFAULT_MEASUREMENT_COMMAND` (A3), `resolveBedLimits` (A1).
- Produces:
  - `SettingType` gains `{ kind: 'decimal'; minimum: number; maximum: number; step: number }` and `{ kind: 'text'; maxLength: number; check?: (value: string) => boolean }`; `isValidSetting` handles both (a decimal is valid when it is a finite number in range and a whole multiple of `step` within 1e-9).
  - Twelve settings, all `scopes: CATALOG` (farm, model, printer; see Open questions for the profile level): `bedCheck` (`on`/`off`, default `off`), `bedAutoMeasure` (`on`/`off`, `off`), `bedLimitMm` (decimal 0.05-5, step 0.01, `0.5`), `bedQuickLimitMm` (decimal 0-10, step 0.01, `0` = unset = 2 × L), `bedIntervalDays` (integer 1-90, `7`), `bedForceDays` (integer 0-365, `0` = off), `bedTempC` (integer 0-120, `0` = as the next plate), `bedNoPlateTempC` (integer 30-120, `60`), `bedSoakHeightMm` (integer 1-100, `10`), `bedSoakMin` (integer 0-120, `20`), `bedNozzleTempC` (integer 0-300, `0` = off), `bedCommand` (text, max 1000, `check` uses `parseMeasurementCommand`, default `DEFAULT_MEASUREMENT_COMMAND`). Each has the description ADR 0013 requires, with a cat example where the choice is not obvious.
  - `interface BedLevelSettings { checkOn: boolean; autoOn: boolean; limits: BedLimits; intervalDays: number; forceDays: number | null; tempC: number | null; noPlateTempC: number; soakHeightMm: number; soakMin: number; nozzleTempC: number | null; command: string[] }` and `bedLevelSettingsOf(values: Pick<Settings, BedSettingKey>): BedLevelSettings`, where `autoOn = checkOn && bedAutoMeasure === 'on'` ({5.1}: automatic measurement exists only while the check is on) and `forceDays`, `tempC`, `nozzleTempC` are null for 0.

- [ ] **Step 1: Write the failing tests:** defaults equal the spec table; `isValidSetting('bedLimitMm', 0.5)` true, `0.52` true, `0.001` false, `5.01` false, `'0.5'` false; `bedCommand` accepts the default and refuses `'SAVE_CONFIG'`; `readSettings` keeps `bedLimitMm` at `model` and `printer` scope and drops an invalid stored value; `PRINTER_SETTING_KEYS` contains all twelve; `bedLevelSettingsOf` with `bedCheck: 'off', bedAutoMeasure: 'on'` gives `autoOn: false`; a zero quick limit resolves to `2 × bedLimitMm`.
- [ ] **Step 2: Implement** kinds, entries and `bedLevelSettingsOf`; extend `PrinterSettingKey` to include the twelve keys.
- [ ] **Step 3: Verify and commit.** `pnpm check` must be green. Other packages list the two old keys by hand and may fail to type-check; make the smallest edits there that keep the build green and leave the real generalisation to A5. Commit `feat(core): add the bed level check settings`.

### Task A5: Model and printer overrides for any catalog setting

**Delegate:** sonnet: generalises code that today lists `coolingMin` and `offlineNotifyMin` by hand.

**Files:**
- Modify: `packages/core/src/farm.ts` (`sameOverrides`), `packages/core/src/hooks.ts` if it lists keys, `packages/api/src/routes/setting-overrides.ts`, `packages/api/src/schemas.ts`, `packages/api/src/routes/settings.ts` (farm values for the new keys), `packages/db/src/settings.ts` if it names keys, `docs/api/errors.md` if a code changes
- Test: `packages/api/src/routes/setting-overrides.test.ts`, `packages/api/src/routes/settings.test.ts`, `packages/core/src/farm.test.ts`
- Regenerate: `packages/sdk/openapi.json`, `packages/sdk/src/schema.d.ts` (`pnpm api:generate`)

**Interfaces:**
- Consumes: the registry and `PRINTER_SETTING_KEYS` (A4).
- Produces: `GET`/`PUT /api/printer-models/{id}/settings` and `/api/printers/{id}/settings` carry every key of `PRINTER_SETTING_KEYS`, each as `{ value, from, farm, model?, printer? }` with the JSON type taken from the setting's kind (integer, number, string); `PUT` accepts a value or `null` per key. `PUT /api/settings/farm` accepts the new keys. `sameOverrides` compares every key in `PRINTER_SETTING_KEYS`.

- [ ] **Step 1: Write the failing tests:** `GET /api/printers/{id}/settings` lists `bedLimitMm` with `farm: 0.5, from: 'farm'`; `PUT` `{ bedLimitMm: 0.2 }` on a printer gives `from: 'printer'`, `{ bedLimitMm: null }` clears it; `{ bedLimitMm: 0.001 }` is 400 `invalid_setting`; `{ bedCommand: 'SAVE_CONFIG' }` is 400 `invalid_setting`; a model value shows for a printer of that model with `from: 'model'`; `farm.test.ts`: changing only `bedLimitMm` on a printer's overrides makes `refresh` re-read the printer; existing `coolingMin` and `offlineNotifyMin` tests stay green.
- [ ] **Step 2: Implement:** build each key's TypeBox schema from `SETTINGS[key].type` (integer, number, string with `maxLength`), keep `DESCRIPTIONS` in one place per key, and compare overrides by `JSON.stringify` per key.
- [ ] **Step 3: Verify and commit.** `pnpm api:generate`, `pnpm check`. Commit `feat(api): let model and printer overrides hold any catalog setting`.

### Task A6: Simulator: bed mesh, read side

**Delegate:** sonnet: fixture work in the simulator, with tests.

**Files:**
- Modify: `packages/moonraker-sim/src/sim.ts`, `packages/moonraker-sim/src/sim.test.ts`

**Interfaces:**
- Produces on the simulator: a `bed_mesh` object (`probed_matrix`, `mesh_matrix`, `mesh_min`, `mesh_max`, `profile_name`, `profiles` as `{ [name]: { points, mesh_params } }`) and a `probe` object in `printer.objects.list`, both optional (`withoutProbe()`, `withoutBedMesh()` for the "no probe" tests); `sim.setSavedProfile(name, matrix)`; `sim.loadProfile(name)` (sets `profile_name` and `probed_matrix` to the profile's points, like `BED_MESH_PROFILE LOAD`); `sim.clearBedMesh()` (empty matrix, empty `profile_name`); `sim.probeOnPrintStart(matrix | null)` (when set, the next job start publishes a fresh `probed_matrix` through `notify_status_update`). Moonraker sends a subscribed field only when it changes: the simulator does too.

- [ ] **Step 1: Write the failing tests:** a client that subscribes to `bed_mesh: ['probed_matrix']` gets the current matrix in the reply and a `notify_status_update` with only `probed_matrix` after `probeOnPrintStart`; `loadProfile` changes `probed_matrix`; `clearBedMesh` sends `[]`; querying `bed_mesh` with `['mesh_min', 'mesh_max', 'profile_name', 'profiles']` answers on demand; `withoutProbe()` removes `probe` from the object list.
- [ ] **Step 2: Implement** in `sim.ts`; do not model `BED_MESH_CALIBRATE` here (A16).
- [ ] **Step 3: Verify and commit.** `pnpm check`. Commit `test(moonraker-sim): simulate a bed mesh and its profiles`.

### Task A7: Adapter: capabilities and quick mesh events

**Delegate:** sonnet: read-only adapter work with fixtures from A6.

**Files:**
- Modify: `packages/core/src/adapter.ts` (event, method, capabilities), `packages/adapter-moonraker/src/adapter.ts`, `packages/adapter-moonraker/src/normalize.ts`, their tests; every fake `PrinterAdapter` in tests (`packages/core/src/*.test.ts`, `packages/api/src/test-app.ts`, others found by `pnpm typecheck`)

**Interfaces:**
- Consumes: `BedMeshReading` (A1), simulator (A6).
- Produces: `Capability` gains `'bed_mesh'` (the `bed_mesh` object exists) and `'bed_probe'` (`probe` or a `probe_eddy_current …` object exists; the builder confirms on recorded fixtures). `AdapterEvent` gains `{ type: 'bed_mesh'; reading: BedMeshReading }`, sent when `bed_mesh.probed_matrix` changes after the adapter is ready. `PrinterAdapter.bedMesh(): Promise<BedMeshReading | null>` reads the current mesh and saved profiles on demand (`printer.objects.query` of `bed_mesh`; null when the object is missing). The subscription adds exactly `bed_mesh: ['probed_matrix']` ({4.1}); `min`, `max`, `profileName` and `savedProfiles` come from an on-demand query when the event fires. The subscribe reply, including after a reconnect, sets the baseline and sends no event ({13.4}).

- [ ] **Step 1: Write the failing tests** (simulator-backed): capabilities include `bed_mesh` and `bed_probe` on a printer with both, only `bed_mesh` without a probe, neither without `bed_mesh`; the subscription parameter for `bed_mesh` equals `['probed_matrix']`; no event for the initial matrix, also after a reconnect; one event after `probeOnPrintStart` with `reading.matrix`, `min`, `max`, `profileName` and `savedProfiles` filled; `loadProfile` also produces an event (the core filters it, A2); `bedMesh()` returns the same shape; `READ_ONLY_METHODS` is unchanged and the guard test still covers every call.
- [ ] **Step 2: Implement** event, method and capabilities; add `bedMesh()` to every fake adapter (returns `null`).
- [ ] **Step 3: Verify and commit.** `pnpm check`. Commit `feat(adapter-moonraker): read bed meshes and tell if a printer has a probe`.

### Task A8: Storage for measurements

**Delegate:** sonnet: one additive table and a repository; the pattern is `printer_log`.

**Files:**
- Create: `packages/db/src/migrations/0023-bed-measurements.ts`, `packages/db/src/bed-measurements.ts`, `packages/db/src/bed-measurements.test.ts`
- Modify: `packages/db/src/migrations.ts`, `packages/db/src/database.ts`, `packages/db/src/index.ts`, `docs/schema.md` (`pnpm docs:schema`)

**Interfaces:**
- Consumes: `BedMeasurement` and friends (A1).
- Produces: table `bed_measurements(id uuid pk, printer_id uuid fk → printers cascade, kind, outcome, trigger null, started_at, duration_s null, bed_temperature_c null, nozzle_temperature_c null, points jsonb null, area_min jsonb null, area_max jsonb null, deviation_mm null, limit_mm null, error null)` with check constraints on `kind`, `outcome`, `trigger`, an index on `(printer_id, started_at desc, id desc)`, every column described. `BedMeasurementRepository` with `add(m: Omit<BedMeasurement, 'id'>): Promise<string>`, `latest(printerId: string): Promise<{ quick: BedMeasurement | null; controlled: BedMeasurement | null; done: BedMeasurement | null }>` (latest of each; `done` is the latest outcome-`done` of either kind), `list(printerId: string, options: { since: Date; before?: Date; kind?: BedMeasurementKind; limit: number }): Promise<Array<Omit<BedMeasurement, 'matrix' | 'min' | 'max'>>>` (newest first, no points), `recentDurationsS(printerId: string, count: number): Promise<number[]>` (controlled, done, newest first).

- [ ] **Step 1: Write the failing tests** (database tests, `pnpm db:up`): round trip keeps the matrix and area; `latest` returns the right row per kind and ignores failed ones for `done`; `list` is newest first, honours `since`, `before`, `kind`, `limit` and omits the matrix; deleting the printer deletes its rows; a bad `kind` is rejected by the check constraint; `recentDurationsS` skips quick, failed and interrupted rows.
- [ ] **Step 2: Implement** migration (with `describeTable` for every column) and repository.
- [ ] **Step 3: Verify and commit.** `pnpm docs:schema`, `pnpm check`. Commit `feat(db): store bed measurements`.

### Task A9: Notifications carry the bed numbers

**Delegate:** sonnet: copies the way `hold` is carried through core, db, API and messages.

**Files:**
- Create: `packages/db/src/migrations/0024-notification-bed.ts`
- Modify: `packages/core/src/hooks.ts`, `packages/db/src/notifications.ts`, `packages/db/src/database.ts`, `packages/db/src/migrations.ts`, `packages/api/src/schemas.ts`, `packages/api/src/routes/notifications.ts`, `packages/ext-telegram/src/messages.ts`, `packages/web/src/features/notifications/kinds.tsx`, locales, `docs/api/events.md`, `docs/schema.md`, SDK; tests beside each

**Interfaces:**
- Produces: `interface BedNotice { kind: BedMeasurementKind; deviationMm: number; limitMm: number }`; `FarmNotification.bed: BedNotice | null` (set for `printer_warning` with `reason: 'bed_out_of_level'`, null otherwise); column `notifications.bed jsonb null`. Texts ({9.1}): English "Mittens: bed deviation 0.67 mm, limit 0.5 (controlled measurement)" and "… (quick mesh)", with Ukrainian equivalents, in the notification centre and in Telegram.

- [ ] **Step 1: Write the failing tests:** a stored notification round-trips `bed`; the API returns it; the Telegram message for `{ kind: 'controlled', deviationMm: 0.67, limitMm: 0.5 }` on printer "Mittens" equals the English sentence above; the web notification row shows the same text in `en` and `uk`; other kinds have `bed: null`.
- [ ] **Step 2: Implement** migration (column described), types, mapping and texts.
- [ ] **Step 3: Verify and commit.** `pnpm docs:schema`, `pnpm api:generate`, `pnpm i18n:extract`, `pnpm check`. Commit `feat: carry the bed numbers in warning notifications`.

### Task A10: The `bed_out_of_level` warning lifecycle

**Delegate:** sonnet: a small state machine; the tests give every transition of {9.1}.

**Files:**
- Create: `packages/core/src/bed-warning.ts`, `packages/core/src/bed-warning.test.ts`
- Modify: `packages/core/src/health.ts` (`WarningCondition`, `WARNING_CONDITIONS`, `WarningTracker`), `packages/core/src/health.test.ts`, `packages/core/src/index.ts`

**Interfaces:**
- Consumes: `BedMeasurementKind`, `exceedsLimit` (A1).
- Produces:
  - `type BedWarningAction = 'none' | 'open' | 'upgrade' | 'close'`.
  - `stepBedWarning(open: { origin: BedMeasurementKind } | null, measurement: { kind: BedMeasurementKind; deviationMm: number; limitMm: number }): BedWarningAction`. With no warning open: over the limit gives `open`, else `none`. Quick-origin warning: any measurement within its limit gives `close`; a controlled measurement over its limit gives `upgrade`; a quick one over gives `none`. Controlled-origin warning: a controlled measurement within its limit gives `close`; everything else `none`.
  - `WarningCondition` gains `'bed_out_of_level'` (severity `warning`, source `'bed'`: a new `WarningSource` that no snapshot detection lists, so the tracker never clears it by itself: `notifies: false`, because the farm raises its notification itself, `quiet: false`, `shown: true`).
  - `WarningTracker.close(condition: WarningCondition, subject: string | null): OpenWarning | null` and `WarningTracker.retitle(condition: WarningCondition, from: string | null, to: string | null): void`. The bed warning's `subject` is its origin, `'quick'` or `'controlled'`; `value` is the deviation; `message` is "0.67 mm over 0.5 mm".

- [ ] **Step 1: Write the failing tests:** one test per cell of the table above (nine cases); a quick bad mesh while a controlled warning is open is `none`; a good controlled measurement closes a controlled-origin warning, a good quick one does not; `detectWarnings` never produces `bed_out_of_level`; `tracker.update` with all sources never clears an open bed warning; `close` returns the warning and removes it from `list()`; `retitle` keeps the id and `raisedAt`.
- [ ] **Step 2: Implement** `stepBedWarning` and the tracker methods.
- [ ] **Step 3: Verify and commit.** `pnpm check`. Commit `feat(core): add the bed_out_of_level warning rules`.

### Task A11: The farm records quick meshes and runs the warning

**Delegate:** sonnet: wiring in `farm.ts`; no command reaches a printer.

**Files:**
- Modify: `packages/core/src/farm.ts` (`FarmStore`, `Entry`, `#onAdapterEvent`, `setFarmSettings`, `refresh`), `packages/core/src/hooks.ts` (`PrinterView.bedLevel`), `packages/api/src/store.ts`, `packages/api/src/app.ts` if the repository is wired there, `packages/db/src/printer-log.ts` (retitle a row), tests: `packages/core/src/farm.test.ts`, `packages/api/src/routes/printers.test.ts`

**Interfaces:**
- Consumes: A1, A2, A4 (`bedLevelSettingsOf`), A7 (event), A8 (repository), A9 (`BedNotice` on notifications), A10.
- Produces:
  - `FarmStore` gains `addBedMeasurement(m: Omit<BedMeasurement, 'id'>): Promise<string>`, `latestBedMeasurements(printerId: string): Promise<{ quick; controlled; done }>`, `retitleWarning(id: string, subject: string): Promise<void>`.
  - `PrinterView.bedLevel: { enabled: boolean; availability: 'available' | 'no_bed_mesh' | 'no_probe' | 'unknown'; limitMm: number; quickLimitMm: number; latest: { quick: BedSummary | null; controlled: BedSummary | null } }` where `BedSummary = { at: Date; deviationMm: number; limitMm: number }`. `availability` is `unknown` until capabilities are known, `no_bed_mesh` without the `bed_mesh` capability, `no_probe` with it but without `bed_probe` ({10.1}).
  - Behaviour: with `checkOn` and the capabilities, each `bed_mesh` event goes through `classifyMeshUpdate` (previous quick mesh read from the store when the printer is opened; `ownRunActive` is an `Entry` flag that A18 sets); a recorded mesh is stored with its deviation and the quick limit, then `stepBedWarning` decides; `open` stores a `bed_out_of_level` row in the printer log and raises one `printer_warning` notification with the `BedNotice`; `upgrade` retitles the row to `controlled` and notifies nothing; `close` clears the row and notifies nothing. A change of `bedLimitMm` or `bedQuickLimitMm` (farm, model or printer) re-runs `stepBedWarning` on the latest done measurement against the new limit. Switching `bedCheck` off closes open bed warnings without a notification and stops recording. A restart does not notify again (open rows are read back, as for the other conditions).

- [ ] **Step 1: Write the failing tests** (fake adapter and store, fixed clock; printers named Mittens, Luna, Socks): off by default, a mesh event records nothing; on, a fresh 0.42 mm quick mesh with quick limit 1.0 is recorded and warns nothing; a 1.20 mm quick mesh opens one warning and one notification "Mittens: bed deviation 1.20 mm, limit 1 (quick mesh)"; a second bad quick mesh adds a row to history and nothing else; the same matrix twice, a loaded profile and an empty matrix record nothing; a good quick mesh closes a quick warning silently; lowering `bedLimitMm` from 0.5 to 0.3 with a latest controlled value of 0.4 opens a warning, raising it closes it; turning the check off closes without a notification; restart with an open row raises no second notification; a printer without `bed_probe` reports `availability: 'no_probe'` and records nothing; three printers sharing a copied `default` profile record nothing at start-up.
- [ ] **Step 2: Implement** the wiring and view fields.
- [ ] **Step 3: Verify and commit.** `pnpm api:generate`, `pnpm check`. Commit `feat: record quick bed meshes and warn when a bed is out of level`.

### Task A12: History route

**Delegate:** sonnet: one read route in the existing style.

**Files:**
- Create: `packages/api/src/routes/bed-measurements.ts`, `packages/api/src/routes/bed-measurements.test.ts`
- Modify: `packages/api/src/app.ts`, `packages/api/src/schemas.ts`, `docs/api/permissions.md` (mention), SDK regenerated

**Interfaces:**
- Consumes: repository `list` (A8).
- Produces: `GET /api/printers/{id}/bed-measurements?since&before&kind&limit` (`printers.view`), newest first, no points: `{ items: Array<{ id, kind, outcome, trigger, startedAt, durationS, bedTemperatureC, nozzleTemperatureC, deviationMm, limitMm, error }> }`; `since` defaults to 365 days before now, `limit` to 500 and at most 5000 **[default]**; 404 `printer_not_found`.

- [ ] **Step 1: Write the failing tests:** viewer can read, a token without `printers.view` gets 403; rows are newest first; `kind=controlled` filters; `limit=2` cuts; an unknown printer is 404; the body has no `points`.
- [ ] **Step 2: Implement** the route.
- [ ] **Step 3: Verify and commit.** `pnpm api:generate`, `pnpm check`. Commit `feat(api): serve a printer's bed measurement history`.

### Task A13: Settings screens

**Delegate:** sonnet: ordinary UI on an existing pattern, designed through better-design.

**Files:**
- Create: `packages/web/src/features/settings/BedLevelSettings.tsx` (+ test)
- Modify: `packages/web/src/features/settings/FarmSettingsView.tsx`, `packages/web/src/features/models/ModelDialog.tsx`, `packages/web/src/features/printer/PrinterOwnSettings.tsx`, `packages/web/src/features/settings/SettingLevels.tsx` only if the icons need it, locales, `packages/web/src/test/fixtures.ts`, the tests of those screens

**Interfaces:**
- Consumes: settings API (A5), `PrinterView.bedLevel.availability` (A11).
- Produces: one component `BedLevelSettings` used at the three levels (farm, model, printer) with the inherited-value display of the other catalog settings. The form opens with the "Bed level check" switch; the rest shows only when it is on ({7.4}); "Automatic controlled measurement" is disabled while the check is off. "Quick limit" shows "2 × L" when unset; "Measurement temperature" is a choice between "as the next plate" and a number; "Forced measurement every" and "Nozzle temperature while measuring" have an off state; the command is a multi-line text with the validator's message under it. On a printer without a probe or `bed_mesh` the group shows a red cross with "No bed probe" or "No bed mesh section in the printer configuration" and keeps the switches disabled ({10.1}).

- [ ] **Step 1: Write the failing tests** (en and uk): the form with the check off shows one switch; turning it on reveals the rest; the quick limit reads "2 × L" and, after typing 0.8, saves `bedQuickLimitMm: 0.8`; an invalid command shows the message and does not save; the printer level shows "inherited from model" for a model value; a printer with `availability: 'no_probe'` shows the red cross and disabled switches.
- [ ] **Step 2: Implement**, following `better-design` (principles first, review rules after).
- [ ] **Step 3: Verify and commit.** `pnpm i18n:extract`, `pnpm i18n:check`, `pnpm check`; render the three screens and look at them. Commit `feat(web): set the bed level check on the farm, a model and a printer`.

### Task A14: History chart and warning on the printer page

**Delegate:** sonnet: SVG chart in the style of the temperature chart.

**Files:**
- Create: `packages/web/src/features/printer/BedLevelPanel.tsx`, `packages/web/src/features/printer/BedChart.tsx`, `packages/web/src/features/printer/bedChart.ts` (+ tests)
- Modify: `packages/web/src/features/printer/PrinterDetail.tsx`, `packages/web/src/features/printer/HealthPanel.tsx` (the warning appears with the others), `packages/web/src/features/notifications/kinds.tsx` if the text needs it, locales

**Interfaces:**
- Consumes: A12 route, `PrinterView.bedLevel` and `warnings` (A11).
- Produces: a "Bed level" panel shown when the check is on: the latest controlled and quick values against their limits; a chart of deviation over time with two series, controlled (steady, rare) and quick (noisy, frequent), and a limit line for each; range selector 30 days / 1 year; a table of the same numbers that assistive technology reads (the SVG is decorative, as in `TemperatureChart`); failed and interrupted runs listed under the chart with their error text, not drawn. The open `bed_out_of_level` warning shows in the printer's warnings and on the dashboard tile like other warnings, and not in "Needs you" ({9.1}).

- [ ] **Step 1: Write the failing tests:** with Mittens' controlled values 0.18, 0.19, 0.21 and quick values scattering between 0.15 and 0.30, two series and two limit lines are drawn; the table lists the numbers; an empty history shows an empty state; the range toggle refetches with `since`; a failed run appears in the list with its error; the warning shows with the text "0.67 mm over 0.5 mm"; uk texts.
- [ ] **Step 2: Implement**, following `better-design`.
- [ ] **Step 3: Verify and commit.** `pnpm i18n:extract`, `pnpm check`; render and look. Commit `feat(web): chart a printer's bed deviation`.

### Task A15: Printers menu badge

**Delegate:** sonnet: small UI change, but it lives in shared navigation.

**Files:**
- Create: `packages/web/src/app/printerBadge.ts` (+ test)
- Modify: the main menu component that holds the notifications badge (find it with `grep -rn "99+" packages/web/src`), locales

**Interfaces:**
- Consumes: `PrinterView.warnings`, `needsCheck`, `state` (existing), so it also counts the bed warning (A11).
- Produces: `printersWithProblems(views: PrinterView[]): number`: printers with at least one open warning, a needs-check, or the state `error`; a printer with three warnings counts once; offline printers do not count **[default]**. The Printers item shows a badge like the notifications one; 100 or more reads "99+"; zero shows no badge.

- [ ] **Step 1: Write the failing tests:** Mittens with three warnings and Luna with a needs-check count 2; Socks, offline and otherwise fine, counts 0; 100 problem printers show "99+"; no problems, no badge; an accessible name such as "Printers, 2 need attention" in en and uk.
- [ ] **Step 2: Implement.**
- [ ] **Step 3: Verify and commit.** `pnpm i18n:extract`, `pnpm check`; render the menu. Commit `feat(web): count printers with problems on the Printers menu item`.

**Step 1 is done here.** It is useful alone: with the check on, a farm sees which beds drift and gets one notification, with no command sent to a printer.

## Step 2: measure on request (A16-A22)

### Task A16: Adapter write path and simulator commands

**Delegate:** strong: the first commands the manager sends to a printer; the guard must permit exactly the commands of {5.3}-{5.5} and nothing else.

**Files:**
- Modify: `packages/core/src/adapter.ts`, `packages/adapter-moonraker/src/adapter.ts`, `packages/adapter-moonraker/src/index.ts`, `packages/moonraker-sim/src/sim.ts`, their tests; every fake adapter (add a `runBedStep` that throws unless a test sets it)
- Create: `packages/adapter-moonraker/src/bed-steps.ts`, `packages/adapter-moonraker/src/bed-steps.test.ts`

**Interfaces:**
- Consumes: `parseMeasurementCommand`, `BED_PROFILE` (A3, A1), simulator mesh read side (A6).
- Produces in core: 
  ```ts
  type BedStep =
    | { kind: 'home' }
    | { kind: 'heat'; heaters: Array<{ id: string; targetC: number }> }
    | { kind: 'park'; x: number; y: number; z: number }
    | { kind: 'probe'; lines: readonly string[] }
    | { kind: 'restore'; profile: string | null }
    | { kind: 'off'; heaterIds: readonly string[] };
  PrinterAdapter.runBedStep(step: BedStep, options: { timeoutMs: number }): Promise<void>;
  ```
- Produces in the adapter: `WRITE_METHODS = ['printer.gcode.script'] as const`, separate from `READ_ONLY_METHODS`, enforced by `createWriteGuard(allowed)` in `packages/adapter-moonraker/src/write-guard.ts` (create it if the M3 plan has not landed, else extend its allowlist); `scriptFor(step: BedStep): string[]` turns a step into G-code lines: `home` → `G28`; `heat` → one `SET_HEATER_TEMPERATURE HEATER=<id> TARGET=<n>` per heater; `park` → `G90`, `G1 Z<z> F600`, `G1 X<x> Y<y> F6000`; `probe` → the validated lines unchanged (re-validated here); `restore` → `BED_MESH_PROFILE REMOVE=plastic_barrel`, then `BED_MESH_PROFILE LOAD=<name>` or `BED_MESH_CLEAR`; `off` → `SET_HEATER_TEMPERATURE … TARGET=0` per heater, then `M84`. The adapter sends each line as its own `printer.gcode.script` call with the step's timeout; a heater id must be one the printer listed (so no injection through a name), `x`, `y`, `z` and targets must be finite numbers in sane ranges (`targetC` 0-300). Nothing else can reach `printer.gcode.script`: no `M112`, no `SAVE_CONFIG`, no `RESTART`, no `TEMPERATURE_WAIT`. Timeouts **[default]**: 180 s for `home`, 1800 s for `probe`, 30 s for the rest; the caller passes them, the adapter refuses a `probe` or `home` call with less than 60 s.
- Produces in the simulator: `G28` (homes, takes simulated time), `SET_HEATER_TEMPERATURE` (heater physics already exist), `G1`, `G90`, `M84`, `BED_MESH_CALIBRATE PROFILE=<name>` (adds a profile `<name>`, sets `profile_name` and `probed_matrix` to `sim.nextProbe`, or fails with a Klipper-style error when `sim.failNextProbe(message)` was called), `BED_MESH_PROFILE REMOVE|LOAD`, `BED_MESH_CLEAR`, and a `pendingSaveConfig` flag that is set by any command that would need `SAVE_CONFIG`; `sim.sentScripts` records every line for assertions. A calibrate without `PROFILE` stores the result as `default`, like Klipper.

- [ ] **Step 1: Write the failing tests:** `scriptFor` for each step kind gives exactly the lines above (e.g. `heat` for `heater_bed` 60 and `extruder` 0 gives two `SET_HEATER_TEMPERATURE` lines); `restore` with `'default'` ends with `BED_MESH_PROFILE LOAD=default`, with `null` with `BED_MESH_CLEAR`; the guard refuses: a `probe` line `SAVE_CONFIG`, a heater id the printer never listed, `targetC: 301`, `x: NaN`, a `probe` timeout of 10 s, and any direct call of an unlisted method through `#call`; the READ_ONLY list still contains no write method; against the simulator, a full `home` → `heat` → `park` → `probe` → `restore` sequence leaves `profiles` without `plastic_barrel`, `profile_name` as before and `pendingSaveConfig` false; a failing probe rejects with Klipper's message; a run without `PROFILE` in the simulator replaces `default` (proving why the validator insists).
- [ ] **Step 2: Implement** the guard, `scriptFor`, `runBedStep` and the simulator commands.
- [ ] **Step 3: Verify and commit.** `pnpm check`. Commit `feat(adapter-moonraker): add a guarded write path for bed measurements`.

### Task A17: The measurement runner

**Delegate:** strong: the sequence that moves and heats a real printer, with every exit path.

**Files:**
- Create: `packages/core/src/bed-measurement.ts`, `packages/core/src/bed-measurement.test.ts`
- Modify: `packages/core/src/index.ts`

**Interfaces:**
- Consumes: `BedStep`, `bedMesh()` (A16, A7), `BedLevelSettings` (A4), `deviationMm`, `BED_PROFILE` (A1), `Clock`.
- Produces:
  ```ts
  interface PowerGate { acquire(printerId: string, purpose: 'bed_measurement', signal: AbortSignal): Promise<PowerHold> }
  interface PowerHold { release(): void }
  const unlimitedPower: PowerGate;                       // grants at once; part B/M2 replace it
  type RunGuard = (state: { snapshot: PrinterSnapshot; runtime: PrinterRuntime }) => { ok: true } | { ok: false; reason: string };
  type BedRunPhase = 'waiting_for_power' | 'homing' | 'heating' | 'soaking' | 'measuring' | 'restoring' | 'finishing';
  interface BedRunRequest { printerId: string; trigger: BedMeasurementTrigger; settings: BedLevelSettings; bedTemperatureC: number; centre: { x: number; y: number }; handOver: boolean }
  interface BedRunDeps { adapter: PrinterAdapter; state(): { snapshot: PrinterSnapshot; runtime: PrinterRuntime }; guard: RunGuard; power: PowerGate; clock: Clock; sleep(ms: number, signal: AbortSignal): Promise<void>; onPhase(phase: BedRunPhase): void }
  runBedMeasurement(request: BedRunRequest, deps: BedRunDeps, signal: AbortSignal): Promise<Omit<BedMeasurement, 'id' | 'printerId'>>;
  ```
  The result is always a record (outcome `done`, `failed` or `interrupted`), never a throw. `bedTemperatureC` is resolved by the caller (A18, B4). `centre` comes from the model's bed polygon (add `bedCentre(polygon)` to `bed.ts` if missing) or the adapter's axis limits ({13.7}).
- Sequence ({5.3}-{5.5}): acquire the power hold (phase `waiting_for_power` while it waits); `home` when the printer is not homed; read `bedMesh().profileName`; `heat` every heater of kind `bed` to the bed temperature and the extruder when `nozzleTempC` is set; `park` over the centre at `soakHeightMm`; wait until every heater is within 2 °C of its target (30 minutes at most **[default]**, then `failed`, "heating timed out"), then sleep `soakMin`; `probe` with `settings.command`; read `bedMesh()` for `matrix`, `min`, `max`; `restore` with the profile that was active; then `off` for the heaters the run turned on (unless `handOver`, in which case heaters stay and the hold passes on in part B). Before every command the runner calls `guard`; a failed guard ends the run as `interrupted` and sends nothing more; a printer that is no longer idle (job printing or paused) also sends nothing more, not even `off` or `restore`. `signal` abort (cancel, shutdown) interrupts the same way, after the current command returns. A rejected command ends the run as `failed` with the printer's text in `error`, then does `restore` and `off` unless the printer is busy. A lost connection ends the run as `interrupted`; the runner reports through the result that `off` is still owed, and A18 sends it when the printer is back.

- [ ] **Step 1: Write the failing tests** with a fake adapter that records steps and a manual `sleep`: (a) happy path on Mittens, bed 60, soak 20 min: steps are `home`, `heat`, `park`, `probe`, `restore`, `off` in that order, result `done`, `deviationMm` from `matrix`, `bedTemperatureC` 60, `durationS` from the clock; (b) already homed printer skips `home`; (c) `nozzleTempC: 200` heats the extruder too; (d) profile `default` active before: `restore` carries `'default'`; none active: `null`; (e) probe rejects with "Probe triggered prior to movement": result `failed`, `error` holds the text, `restore` and `off` were still sent; (f) the guard fails between `heat` and `park`: the result is `interrupted`; when the cause is a busy printer (job `printing` or `paused`) no further step is sent, for any other cause `off` is sent once and nothing else; (g) abort during soak: `interrupted`, `restore` not needed (nothing probed) and `off` sent; abort during `probe`: the call returns, then `restore` and `off`; (h) a print starts (job `printing`) during soak: nothing more is sent; (i) heating never reaches target: `failed` after 30 simulated minutes; (j) `waiting_for_power` is reported while the gate is pending and the run starts when it resolves; (k) no step ever contains `SAVE_CONFIG` (the fake adapter asserts the script of each step through `scriptFor`); (l) the power hold is released on every exit.
- [ ] **Step 2: Implement** `runBedMeasurement`; keep it a single function of explicit dependencies with no module state.
- [ ] **Step 3: Verify and commit.** `pnpm check`; then run the sequence once against `pnpm dev:sim` by script and read the printed steps. Commit `feat(core): run a controlled bed measurement`.

### Task A18: The farm starts and cancels a manual measurement

**Delegate:** strong: decides when a person may move a machine, and guards each command from the printer's live state.

**Files:**
- Modify: `packages/core/src/farm.ts`, `packages/core/src/hooks.ts` (`PrinterView.bedLevel.running`), `packages/api/src/store.ts` if storing needs it, tests: `packages/core/src/farm.test.ts`
- Create: `packages/core/src/bed-guard.ts`, `packages/core/src/bed-guard.test.ts`

**Interfaces:**
- Consumes: A11, A17.
- Produces:
  - `manualGuard: RunGuard` (A17): ok only when the snapshot is online, Klipper `ready`, `job.state` not `printing` or `paused`, and `runtime.plateCleared` ({5.9}). It does not look at mode, the needs-check latch or print blocks, and it does not use `technicalState` (the run's own heating would read as `heating`).
  - `FarmRuntime.measureBed(id: string, request: { confirmOutOfService: boolean }): Promise<PrinterView>`; rejects with `BedMeasurementRefused` (`reason: 'unavailable' | 'not_ready' | 'awaiting_clear' | 'running' | 'out_of_service_unconfirmed'`) before any command; otherwise starts the run in the background, sets `Entry.ownRunActive` (read by A11), publishes `bedLevel.running = { trigger: 'manual', phase, startedAt }` on every phase, stores the finished measurement with the limit that applied, and runs the warning step for a controlled `done`. `FarmRuntime.cancelBedMeasurement(id: string): void` aborts the run.
  - Outcomes: a failed manual measurement sets no latch and no needs-check ({5.8}); the error stays in the stored record. A print started from the printer's screen during a run ends it as `interrupted` with no latch, and the existing adoption of that print goes on ({4.2.12} of the main spec). A lost connection: when the printer is back and idle and the run owed `off`, the farm sends `off` once. The run works in every mode and with needs-check set, and changes neither ({5.9}). Power is `unlimitedPower` here; print blocks do not exist yet.

- [ ] **Step 1: Write the failing tests** (fake adapter, fake clock, printers Mittens, Luna): `measureBed` on an idle cleared auto printer starts, publishes phases in order and stores one controlled measurement with `trigger: 'manual'`; refusals for each reason leave the fake adapter untouched (`runBedStep` never called): offline, Klipper not ready, awaiting clear, already running, `bedLevel.availability !== 'available'`, mode `out_of_service` without `confirmOutOfService` (with it, the run starts); works in `manual` mode and with needs-check set and leaves both unchanged; a failed run sets no latch; a controlled `done` over the limit opens the warning (A11), one within it closes a controlled warning; a snapshot with `job.state: 'printing'` mid-run ends the run `interrupted` with no further `runBedStep` call; `cancelBedMeasurement` during soak ends it `interrupted`; the quick-mesh event produced by the run's own probe is not recorded (`ownRun`, A2); `manualGuard` returns not ok for `awaiting_clear`, `paused`, `klippy: 'shutdown'`.
- [ ] **Step 2: Implement** guard and farm methods.
- [ ] **Step 3: Verify and commit.** `pnpm check`. Commit `feat(core): let the farm measure a bed on request`.

### Task A19: Permission and measurement routes

**Delegate:** sonnet: a new permission, a role migration of the existing kind, two routes.

**Files:**
- Create: `packages/db/src/migrations/0025-printers-measure.ts`
- Modify: `packages/api/src/permissions.ts`, `packages/api/src/routes/bed-measurements.ts` (+ test), `packages/api/src/errors.ts`, `packages/db/src/migrations.ts`, `docs/api/permissions.md`, `docs/api/errors.md`, SDK, web role editor labels if permissions are listed there

**Interfaces:**
- Consumes: `FarmRuntime.measureBed`, `cancelBedMeasurement` (A18).
- Produces: permission `printers.measure` ("Measure a printer's bed: heats and moves the printer"), added to the stored `admin` and `operator` roles by the migration, the way `0012-clearing-holds` added `clearing.hold` (the built-in roles design of 2026-10-29 will move this into its constant). `POST /api/printers/{id}/bed-measurements` with body `{ confirmOutOfService?: boolean }` (`printers.measure`): 202 with the printer view when started; 409 with code `bed_measurement_refused` and `reason` from `BedMeasurementRefused`; 404 `printer_not_found`. `DELETE /api/printers/{id}/bed-measurements/current` (`printers.measure`): 204, also when nothing runs. The migration's `down` removes the permission from every role.

- [ ] **Step 1: Write the failing tests:** viewer gets 403; operator and admin can start; a printer awaiting clear answers 409 `bed_measurement_refused` with `reason: 'awaiting_clear'` and sent nothing to the adapter; out of service without the flag is 409 `out_of_service_unconfirmed`, with the flag 202; `DELETE` stops a running measurement; migration test: after `up`, `admin` and `operator` hold `printers.measure`, `viewer` does not, `down` removes it.
- [ ] **Step 2: Implement.**
- [ ] **Step 3: Verify and commit.** `pnpm api:generate`, `pnpm docs:schema`, `pnpm check`. Commit `feat(api): add the printers.measure permission and the measure-bed routes`.

### Task A20: "Measure bed" in the web app

**Delegate:** sonnet: button, progress and two dialogs, designed through better-design.

**Files:**
- Create: `packages/web/src/features/printer/MeasureBed.tsx` (+ test)
- Modify: `packages/web/src/features/printer/BedLevelPanel.tsx` (A14), `packages/web/src/features/printer/PrinterDetail.tsx`, locales

**Interfaces:**
- Consumes: A19 routes, `PrinterView.bedLevel.running` (A18), the user's permissions.
- Produces: a "Measure bed" button on the printer page whenever the check is on and `availability` is `available`, shown only to people with `printers.measure`; disabled with the reason as text while the printer awaits clearing, is offline or not ready, or is measuring. While a run is on, the panel shows its phase ("Waiting for power", "Homing", "Heating", "Soaking, 12 min left", "Measuring", "Putting the printer back") and a "Cancel" button. On a printer out of service the button opens a confirmation dialog with a red warning that the hotend or the bed may be removed ({5.9}, main spec 2.3.3); confirming sends `confirmOutOfService: true`. A failed run shows its error under the button.

- [ ] **Step 1: Write the failing tests** (en and uk): hidden without the permission; disabled with "Clear the plate first" for Luna awaiting clear; a click on idle Mittens posts once; phases render; out-of-service Socks opens the red dialog and posts the flag only after confirming; a 409 shows its reason; cancel posts `DELETE`.
- [ ] **Step 2: Implement**, following `better-design`.
- [ ] **Step 3: Verify and commit.** `pnpm i18n:extract`, `pnpm check`; render and look. Commit `feat(web): measure a printer's bed from its page`.

### Task A21: Documentation

**Delegate:** haiku: mechanical edits listed here; read the diff of A1-A20 for names.

**Files:**
- Modify: `docs/superpowers/specs/2026-10-27-bed-level-check-design.md` (a status line under the title: step 1 and step 2 built, part B waits for the scheduler; the 12.6 milestone sentence), `docs/superpowers/specs/2026-10-25-farm-manager-design.md` ({12.4i} points at the bed level design and this plan), `docs/api/events.md` (`printer_warning` reason `bed_out_of_level`, the `bed` field), `docs/api/permissions.md`, `CONTRIBUTING.md` only if a setup step changed
- Regenerate: `docs/schema.md`, SDK

- [ ] **Step 1:** make the edits; no prose beyond facts, cats in any example.
- [ ] **Step 2:** `pnpm docs:schema`, `pnpm api:generate`, `pnpm check`. Commit `docs: describe the bed level check`.

### Task A22: Check against a real printer

**Delegate:** strong: needs the owner and a real printer; an agent prepares the script and reads the result.

**Files:**
- Create: `docs/research/bed-level-check-real-printer.md` (what was tried and seen, no hosts, names or addresses; printers named like cats)

- [ ] **Step 1:** with the owner at the printer (bed empty, a spare printer first): confirm D9: a `probed_matrix`-only subscription sends an update when a print's mesh finishes and when `BED_MESH_PROFILE LOAD` runs; record both.
- [ ] **Step 2:** run one measure-now with the setting `bedCommand` default; afterwards check with `GET /printer/objects/query?configfile` and the console that no `SAVE_CONFIG` is pending and `profiles` has no `plastic_barrel`; confirm the previously active profile is back; then repeat on a printer whose macro wrapper drops `PROFILE` and see what the validator and the result say.
- [ ] **Step 3:** time a run for the estimator (B2) and note homing, heat-up, soak and probing separately. Commit `docs(research): record the first bed measurements on a real printer`.

### Parallel work in part A

Waves (tasks in a wave can run at the same time; each needs the earlier waves merged):

1. A1.
2. A2, A3, A6, A8, A9, A10. (A9 and A8 each add a migration: use the numbers given, rebase on the other.)
3. A4 (needs A3), A7 (needs A6).
4. A5 (needs A4). Then A11 (needs A2, A4, A5, A7, A8, A9, A10); A5 and A11 both touch `farm.ts`, so run them one after the other.
5. A12 (A11), A13 (A5, A11), A15 (A11). Then A14 (A12, A13).
6. A16 may start after A3 and A7 and runs next to wave 4 and 5 because it touches only the adapter, simulator and `core/adapter.ts`; it must not run at the same time as A7.
7. A17 (A16, A1, A4). A18 (A17, A11). A19 (A18). A20 (A19, A14). A21 after A20. A22 after A18 (A19 is not needed: it uses a script).

## Part A at a glance

| | haiku | sonnet | strong |
|---|---|---|---|
| Tasks | A1, A21 | A2, A4, A5, A6, A7, A8, A9, A10, A11, A12, A13, A14, A15, A19, A20 | A3, A16, A17, A18, A22 |

---

# Part B: with the scheduler

Needs the M3 scheduler (`2026-10-28-scheduler-design.md`) and the power budget (main spec 4.4). Nothing in part B runs until the scheduler exists; B1 only fixes the contract, with a fake scheduler, so the M3 plan can be checked against it now.

## Scheduler interfaces part B expects

The bed side owns the first one. The scheduler (or the power budget it uses) must provide the next three and extend itself for the last four. Names describe the capability, not the consumer. All live in `packages/core/src/bed-level-scheduling.ts` (B1).

**Bed side provides to the scheduler**

```ts
interface BedMeasurementSource {
  /** Null when the check or automatic measurement is off, the printer has no probe, or nothing is due. */
  due(printerId: string, now: Date): BedMeasurementDue | null;
}
interface BedMeasurementDue {
  forced: boolean;            // older than bedForceDays: may add idle time and delay an order at risk ({6.5})
  expectedDurationS: number;  // whole run: homing, heat-up, soak, probing, restore ({8.3})
  heatUpS: number;            // the part that holds a power slot ({6.4})
  tempC: number | null;       // fixed bedTempC, or null for "as the next plate"
  overdue: boolean;           // older than twice the interval ({6.6})
}
interface BedMeasurements {
  start(request: BedMeasurementRequest): Promise<void>;   // returns once the run is under way
  onFinished(listener: (event: { printerId: string; outcome: BedMeasurementOutcome }) => void): () => void;
}
interface BedMeasurementRequest {
  printerId: string;
  trigger: 'automatic' | 'forced';
  tempC: number | null;       // the plate's bed temperature when tempC of the settings is "as the next plate"; null: bedNoPlateTempC
  next: { preheatStartsAt: Date; tempC: number } | null;   // the plate that follows, for the hand-over of {5.5}
  decisionId: string;         // so explanations can point at it
}
```

**Scheduler (or power budget) provides**

```ts
interface PowerGate {          // A17 already declares the 'bed_measurement' purpose
  acquire(printerId: string, purpose: 'bed_measurement' | 'preheat', signal: AbortSignal): Promise<PowerHold>;
}
interface PowerHold { release(): void; handOverToPreheat(): void }   // handOver keeps the slot for the pre-heat that follows ({5.5})
interface PrintBlocks {
  /** Merged over every block on the printer's chain, strictest wins (scheduler 5.6, bed level D8). */
  at(printerId: string, at: Date): { measurementsAllowed: boolean; preheatAllowed: boolean; blocking: Array<{ id: string; note: string; endsAt: Date | null }> };
  /** False when any window that forbids measurements begins inside [from, to), end margin of scheduler 5.5 applied ({13.6}). */
  measurementFits(printerId: string, from: Date, to: Date): boolean;
  onChange(listener: (printerId: string) => void): () => void;       // set, changed, lifted, begins, ends
}
```

**Names in the M3 plan** (`docs/superpowers/plans/done/2026-10-30-m3-scheduler.md`, branch `claude/plan-m3-scheduler-91f816`). The M3 plan fixed its own names after this section was drafted. Where they differ, the M3 names win and part B adapts; B1 is the single place that maps them.

| This plan | M3 plan |
|---|---|
| `BedMeasurementSource.due` / `BedMeasurementDue` | `SchedulerPrinter.measurement: { due, forced, expectedS } | null` (no `heatUpS`, no `overdue`, no `tempC`; the power hold uses the `preheatMin` setting until history exists, and the overdue note stays on the bed side) |
| `BedMeasurements.start(request)` | `Dispatcher.runMeasurement(printerId, { thenPlate: SchedulerPlate | null })`; the bed side implements it, `thenPlate` replaces `next` and gives the plate's bed temperature and pre-heat start |
| `BedMeasurements.onFinished` | `SchedulerEvent` kind `measurement_finished` |
| the `measure` decision | `MeasureDecision { printerId, kind: 'measure', at, endsAt, reason: 'nothing_to_print' | 'forced' }` and `StartDecision.measurementFirst: { at, endsAt } | null` |
| `PrintBlocks.at` / `measurementFits` | `PrintBlockPolicy.measurementsAllowed` and `blockAllowsMeasurement(stretches, at)` in `packages/core/src/scheduler/blocks.ts`; `preheatAllowed` and `onChange` are not in the M3 plan yet |
| write path allowlist | `createWriteGuard(allowed)` in `packages/adapter-moonraker/src/write-guard.ts`; whichever plan lands first creates it, A16 adds `printer.gcode.script` to its allowlist and keeps the step checks |
| `PowerGate` | not named in the M3 plan; the power hold is internal to the scheduler, so the M3 plan must expose it or accept the gate (gap 8 below) |

M2 is not built, so there is no farm-side pre-heat to lean on. Part A does not need it: the runner heats the bed itself and `unlimitedPower` stands in for the power budget.

**What the scheduler's own spec must also say** (gaps in `2026-10-28-scheduler-design.md` today):

1. Output 2.2 has `start` and `wait`; it needs a third decision, `measure`, which calls `BedMeasurements.start` with a `BedMeasurementRequest`. A printer with nothing to print gets one whenever it is ready ({6.2}).
2. The event list in 3.1 has no "measurement finished". Add it (`BedMeasurements.onFinished`), otherwise a printer that finishes a measurement waits for the five-minute tick.
3. The dispatch check must refuse a printer with `view.bedLevel.running !== null` (B5). `technicalState` is `idle` during the first seconds of homing, so the scheduler cannot rely on it.
4. Step 5 of 3.4 plays the plate forward twice. The second play starts at `now + expectedDurationS` (or the power slot's start plus `heatUpS`), not at `now`, and the measurement goes first only when the plate still ends in the same round. `forced` skips that comparison and the deadline rule, never the safety conditions.
5. Explanation reasons in section 11 need these kinds: `measurement_in_free_time`, `measurement_nothing_to_print`, `measurement_forced`, `measurement_skipped_would_add_idle`, `measurement_skipped_deadline_at_risk`, `measurement_skipped_block`, `measurement_waiting_for_power`.
6. The print block field `measurementsAllowed` (scheduler 5.3) is `false` when unset, and a block that begins during a run cancels it through `PrintBlocks.onChange` (B3).
7. Pre-heat must accept a bed that is already hot: after `handOverToPreheat()` it continues from the current temperature instead of starting a new slot.
8. The scheduler's power hold must be reachable by the bed side (`PowerGate`) so a measurement waits for a slot like a pre-heat ({6.4}), and `PrintBlockPolicy` needs the `preheatAllowed` answer and a change notification for the hand-over and the cancel of {6.7}.

Part A already stubs the defaults: `unlimitedPower` (A17) for `PowerGate`, and B1 adds `noPrintBlocks` so the code works before the scheduler exists.

## Scheduler acceptance cases

B8 turns these into tests against the real scheduler. The M3 plan can check its own tests against the same list.

| # | Given | Expect |
|---|---|---|
| 1 | Mittens due, plate ends in the same round with or without the measurement | `measure` first, then the plate |
| 2 | Mittens due, the measurement pushes the plate into a later round | plate first, `measurement_skipped_would_add_idle` |
| 3 | Luna due, nothing to print | `measure` at once |
| 4 | Mittens due, the best candidate belongs to an order whose forecast misses its deadline | plate first, `measurement_skipped_deadline_at_risk` |
| 5 | Mittens forced (older than `bedForceDays`), the measurement adds idle time | `measure` first with `forced: true` |
| 6 | Socks due, a block with `measurementsAllowed: false` covers the run | no `measure`; `measurement_skipped_block` |
| 7 | Two overlapping blocks, one allows measurements, one does not | not allowed (strictest wins) |
| 8 | Mittens in `manual` mode or with needs-check set, due | no `measure` |
| 9 | Mittens measuring, a run is in `running` | no `start` for any plate; after `onFinished` the loop runs at once |
| 10 | Power capacity for one heater, Luna pre-heating | Mittens' `acquire` waits; the run shows `waiting_for_power` |

### Task B1: Contract types, stubs and a fake scheduler

**Delegate:** sonnet: types and a test double, but the names must match the section above exactly.

**Files:**
- Create: `packages/core/src/bed-level-scheduling.ts`, `packages/core/src/bed-level-scheduling.test.ts`, `packages/core/src/fake-scheduler.ts` (test support)
- Modify: `packages/core/src/index.ts`

**Interfaces:**
- Produces: the interfaces of the section above, `noPrintBlocks: PrintBlocks` (`measurementsAllowed: true`, `preheatAllowed: true`, `blocking: []`, `measurementFits` true), and `fakeScheduler(deps)` that, given a `BedMeasurementSource`, `BedMeasurements` and a list of ready printers, calls `due` and `start` like acceptance cases 1, 3 and 9 and exposes `decisions`.

- [ ] **Step 1: Write the failing tests:** `noPrintBlocks` allows everything; the fake scheduler starts a measurement on a ready printer whose `due` is not null, never on one whose `due` is null, never while `running`, and runs again on `onFinished`.
- [ ] **Step 2: Implement.**
- [ ] **Step 3: Verify and commit.** `pnpm check`. Commit `feat(core): define the interfaces between bed measurements and the scheduler`.

### Task B2: Due logic and duration estimate

**Delegate:** haiku: pure functions with the numbers in the tests.

**Files:**
- Create: `packages/core/src/bed-due.ts`, `packages/core/src/bed-due.test.ts`
- Modify: `packages/core/src/index.ts`

**Interfaces:**
- Consumes: `BedLevelSettings` (A4), `BedMeasurementDue` (B1).
- Produces: `dueState(input: { settings: BedLevelSettings; lastControlledDoneAt: Date | null; now: Date }): { due: boolean; forced: boolean; overdue: boolean }`; `expectedDurationS(input: { recentDurationsS: number[]; settings: BedLevelSettings; points: number; preheatS: number }): { durationS: number; heatUpS: number }`.
- Rules: due when `lastControlledDoneAt` is null or older than `intervalDays` ({6.1}); `forced` when `forceDays` is set and the last one is older than it (never done counts as older); `overdue` when older than twice the interval and `autoOn` ({13.5}); only `done` controlled runs count, so a failed or interrupted run leaves the due state unchanged. Duration is the median of the last 5 durations when there are 3 or more; otherwise the formula {8.3}: homing 90 s **[default]** + `preheatS` + `soakMin` × 60 + `points` × 5 s **[default]**; `heatUpS` is `preheatS` in the formula and 40% of the median otherwise **[default]**.

- [ ] **Step 1: Write the failing tests:** interval 7 days, last done 6 days ago: not due; 8 days: due, not forced, not overdue; 15 days with `autoOn`: overdue; `forceDays` 14, last done 15 days ago: forced; never measured: due and forced when `forceDays` is set; `autoOn` false: never overdue; durations `[1800, 1900, 2100]` give 1900; two durations fall back to the formula: `preheatS` 600, `soakMin` 20, 25 points: 90 + 600 + 1200 + 125 = 2015.
- [ ] **Step 2: Implement.**
- [ ] **Step 3: Verify and commit.** `pnpm check`. Commit `feat(core): decide when a bed measurement is due`.

### Task B3: The hard safety check of automatic and forced runs

**Delegate:** strong: the check that stands between an unattended farm and a moving printer ({6.2a}).

**Files:**
- Create: `packages/core/src/bed-auto-guard.ts`, `packages/core/src/bed-auto-guard.test.ts`
- Modify: `packages/core/src/index.ts`

**Interfaces:**
- Consumes: `RunGuard` (A17), `manualGuard` (A18), `PrintBlocks` (B1), `Clock`.
- Produces: `automaticGuard(deps: { blocks: PrintBlocks; clock: Clock; printerId: string }): RunGuard`: ok only when `manualGuard` is ok **and** `runtime.mode === 'auto'` **and** `runtime.needsCheck === null` **and** `blocks.at(printerId, now).measurementsAllowed`. An unknown or missing state counts as not cleared. Failures carry a reason that A17 stores as the interruption text.

- [ ] **Step 1: Write the failing tests:** ok for an idle, cleared, auto printer without latch and block; each of these makes it not ok, with its own reason: mode `manual`, mode `out_of_service`, a needs-check latch, `plateCleared: false` (awaiting clear), an unconfirmed manual clear, `connection: 'unreachable'`, `klippy: 'startup'`, `job.state: 'paused'`, a block with `measurementsAllowed: false` ("Block 'neighbours sleep' …" in the reason); with `noPrintBlocks` the block condition never fails; the guard reads the state on each call (a test flips the runtime between two calls).
- [ ] **Step 2: Implement.**
- [ ] **Step 3: Verify and commit.** `pnpm check`. Commit `feat(core): add the safety check for automatic bed measurements`.

### Task B4: Automatic and forced runs, hand-over and the latch

**Delegate:** strong: the first path where the farm moves and heats a printer without a person present.

**Files:**
- Create: `packages/core/src/bed-auto.ts`, `packages/core/src/bed-auto.test.ts`
- Modify: `packages/core/src/farm.ts`, `packages/core/src/printer.ts` (`NeedsCheckReason` gains `'bed_measurement_failed'`), `packages/core/src/hooks.ts`, `packages/web/src/features/notifications/kinds.tsx` and `packages/ext-telegram/src/messages.ts` (the reason's text), locales, `docs/api/events.md`

**Interfaces:**
- Consumes: A17, A18, B1, B2, B3.
- Produces: `FarmRuntime` implements `BedMeasurements` and `BedMeasurementSource` (B1 adapts them to the M3 names, `Dispatcher.runMeasurement(printerId, { thenPlate })` and `SchedulerPrinter.measurement`); `start` builds the `BedRunRequest` with `automaticGuard`, the real `PowerGate` and `PrintBlocks`, and fires `onFinished`. Temperature ({5.6}): `settings.tempC` when set; else `request.tempC` (the plate's); else `noPlateTempC`. Hand-over ({5.5}, {13.6}): after a `done` run, when `request.next` exists and `now >= next.preheatStartsAt - 60 s` **[default]** and `blocks.at(...).preheatAllowed`, the heaters stay on and `PowerHold.handOverToPreheat()` is called; otherwise `off` is sent. A failed run of trigger `automatic` or `forced` sets needs-check with reason `bed_measurement_failed` and notifies like other latches ({5.8}); an interrupted run sets nothing and is due again at the next free slot ({13.5}). A block that begins during a run reaches the guard through `PrintBlocks.onChange`: the next guard call fails, heaters go off, the head stays where it is.

- [ ] **Step 1: Write the failing tests** (fake blocks, fake power, fake adapter): hand-over case: next plate pre-heats in 30 s, `preheatAllowed` true: no `off` step, `handOverToPreheat` called; pre-heat in 20 minutes: `off`; pre-heat due but the block forbids pre-heat: `off`; temperature resolution for the three cases (fixed 55 beats the plate's 70; "as the next plate" with a plate of 70; no plate gives 60); a failed automatic probe sets needs-check `bed_measurement_failed` and one notification; a failed manual one does not (A18); an interrupted run does not and `due` stays non-null; a block that begins during soak interrupts the run, heaters off, no `G1` after; the farm refuses `start` for a printer in `manual` mode; `onFinished` fires once per run with the outcome.
- [ ] **Step 2: Implement.**
- [ ] **Step 3: Verify and commit.** `pnpm api:generate`, `pnpm i18n:extract`, `pnpm check`. Commit `feat(core): measure beds automatically when the scheduler asks`.

### Task B5: A measuring printer is not ready for a print

**Delegate:** haiku: one predicate with the tests written out.

**Files:**
- Modify: `packages/core/src/printer.ts` (or the module where the scheduler's readiness check lives, see below), `packages/core/src/printer.test.ts`

**Interfaces:**
- Produces: `readyForDispatch(view: Pick<PrinterView, 'snapshot' | 'mode' | 'needsCheck' | 'state' | 'bedLevel'>): boolean`: today's `canDispatch` conditions plus `bedLevel.running === null`. The scheduler's own readiness check calls this one (case 9 of the acceptance table).

- [ ] **Step 1: Write the failing tests:** an idle, cleared, auto printer is ready; the same with `bedLevel.running = { trigger: 'automatic', phase: 'homing', … }` is not, even though `state` is `idle`; after the run ends it is ready again.
- [ ] **Step 2: Implement.**
- [ ] **Step 3: Verify and commit.** `pnpm check`. Commit `feat(core): treat a printer that is measuring its bed as busy`.

### Task B6: Manual measurement under a print block

**Delegate:** sonnet: an extra confirmation path on A18/A19.

**Files:**
- Modify: `packages/core/src/farm.ts`, `packages/api/src/routes/bed-measurements.ts` (+ test), `packages/api/src/errors.ts`, `docs/api/errors.md`, SDK

**Interfaces:**
- Consumes: `PrintBlocks.at` (B1), A18, A19.
- Produces: with a block that forbids measurements on the printer, `POST …/bed-measurements` answers 409 `bed_measurement_refused` with `reason: 'print_block_unconfirmed'` and `blocks: [{ id, note, endsAt }]`; the body field `confirmBlockIds: string[]` accepts the run when it lists every blocking id ({5.9}, {12.1a}). While a run goes on, the manual guard still ignores blocks (the person decided); blocks that begin later do not cancel a manual run **[default]**, only automatic ones ({6.7} speaks of a measurement in general; see Open questions).

- [ ] **Step 1: Write the failing tests:** block "neighbours sleep" until 07:00 gives the 409 with that note and end; the same request with `confirmBlockIds` containing its id starts; a wrong id still refuses; no block, no change; the adapter is untouched on refusal.
- [ ] **Step 2: Implement.**
- [ ] **Step 3: Verify and commit.** `pnpm api:generate`, `pnpm check`. Commit `feat: ask before measuring a bed under a print block`.

### Task B7: Web: overdue note, power wait, block confirmation

**Delegate:** sonnet: three small UI pieces on the A14 and A20 components.

**Files:**
- Modify: `packages/web/src/features/printer/BedLevelPanel.tsx`, `packages/web/src/features/printer/MeasureBed.tsx` (+ tests), locales

**Interfaces:**
- Consumes: `BedMeasurementDue.overdue` through `PrinterView.bedLevel.overdueDays: number | null` (add in B4), the 409 body of B6.
- Produces: next to the button, a quiet note "Controlled measurement overdue: no free time for 15 days" when `overdueDays` is set and automatic measurement is on ({6.6}), with no notification; the phase "Waiting for power" is already there (A20) and now actually occurs; a confirmation dialog that names the blocks and their notes ("Block 'neighbours sleep' until 07:00. Measure anyway?") and sends `confirmBlockIds`; automatic and forced runs show their trigger ("Automatic", "Forced") in the history list and the running panel, with no Cancel for runs the person did not start **[default]**: they can only pause the printer's mode, which the guard respects.

- [ ] **Step 1: Write the failing tests** (en and uk): note shows at 15 days and not at 13, not when automatic is off; block dialog text and posted ids; trigger labels.
- [ ] **Step 2: Implement**, following `better-design`.
- [ ] **Step 3: Verify and commit.** `pnpm i18n:extract`, `pnpm check`; render and look. Commit `feat(web): show overdue measurements and confirm measuring under a block`.

### Task B8: Acceptance tests against the real scheduler

**Delegate:** sonnet: turns the table above into tests once the scheduler code exists.

**Files:**
- Create: `packages/core/src/scheduler/bed-measurement.acceptance.test.ts` (path follows where the M3 plan puts the scheduler)

**Interfaces:**
- Consumes: the scheduler, `FarmRuntime` as `BedMeasurementSource` and `BedMeasurements`, B1-B5.

- [ ] **Step 1: Write the ten cases** of the acceptance table as tests with cat-named printers and plates; each asserts the decision and the explanation reason. Run: they fail where the scheduler lacks a hook, and the failures list what the M3 plan still owes.
- [ ] **Step 2: Fix the gaps on the bed side;** the scheduler side goes back to the M3 plan as a note, not as code here.
- [ ] **Step 3: Verify and commit.** `pnpm check`. Commit `test: check bed measurements against the scheduler`.

### Task B9: Documentation

**Delegate:** haiku: mechanical.

**Files:**
- Modify: the bed level spec's status line (part B built), main spec {12.4i}, `docs/api/events.md`, `docs/api/errors.md`, scheduler spec only to point at this plan's interface section

- [ ] **Step 1:** make the edits. **Step 2:** `pnpm check`. Commit `docs: describe automatic bed measurements`.

### Parallel work in part B

1. B1. 2. B2, B3, B5 at the same time (B3 and B5 touch different files). 3. B4 (B1-B3). 4. B6 (needs B1; touches the same route file as A19, which is merged by then). 5. B7 (B4, B6). 6. B8 after the scheduler exists. 7. B9 last.

## Part B at a glance

| | haiku | sonnet | strong |
|---|---|---|---|
| Tasks | B2, B5, B9 | B1, B6, B7, B8 | B3, B4 |

---

## Self-review against the spec

Coverage: {3.x} A1, A11; {4.x} A2, A6, A7, A11; {5.1} A4, A11; {5.2} A16; {5.3}-{5.5} A17 (hand-over B4); {5.6}-{5.7} A4, A17, B4; {5.8} A17, A18, B4; {5.9} A18-A20, B6; {6.x} B1-B8; {7.x} A4, A5, A13; {8.1} A8; {8.2} A14; {8.3} B2; {9.1} A9, A10, A11; {9.2} A15; {10.1} A7, A11, A13; {13.x} A2 ({13.4}), A16 ({13.3}), B2 ({13.5}), B4 ({13.6}), A4 and A17 ({13.7}).

Not covered on purpose: deviation against a reference mesh, regional drift, heat map, per-printer statistics, levelling help ({2.2}, {12.7}).

## Open questions

Everything below was not settled by the spec. Each has a **[default]** that the plan already uses; the owner can overrule any of them before the task that uses it starts.

1. **Profile level.** The spec says the settings use the `catalog` scale with farm, model, profile and printer. The code only has farm, model, printer (a printer resolves through its profile's model). **[default]** use the levels that exist; a profile level would be a separate change to ADR 0013 and the settings code (A4, A5).
2. **"Off" values.** Settings that can be off or unset use `0` (quick limit = 2 × L, forced measurement off, nozzle off, temperature = as the next plate) instead of a null value, because the registry has no null values. **[default]** (A4)
3. **Decimal and text setting kinds.** L in millimetres needs decimals and the command needs text. **[default]** two new kinds, validated in the registry (A4).
4. **Command validator.** What a configured measurement command may contain (named commands only, at most 5 lines, a deny list, `PROFILE=plastic_barrel` required on `BED_MESH_CALIBRATE`). **[default]** as in A3. A printer whose wrapper hides the profile argument cannot use a wrapper that drops it; A22 tests that case.
5. **Typed steps instead of raw G-code.** The adapter takes `BedStep` values, not strings, so the guard is small. **[default]** (A16)
6. **Timeouts and waits.** Home 180 s, probe 1800 s, other commands 30 s; heating wait 30 minutes; heaters count as ready within 2 °C. **[default]** (A16, A17)
7. **Heating zones.** `SET_HEATER_TEMPERATURE` for every heater of kind `bed` and, with a nozzle temperature, for the extruder. **[default]** (A16, A17)
8. **Extra record fields.** `trigger` (manual, automatic, forced) and `error` on a measurement, beyond the list in {8.1}. **[default]** (A1, A8)
9. **Notification numbers.** The deviation and limit need a place in the notification, so it gets a `bed` field and one column. **[default]** (A9)
10. **Cancel button for a manual run.** The spec does not mention cancelling. **[default]** a person who started a run can cancel it (A18-A20); automatic runs have none.
11. **Block that begins during a manual run.** {6.7} says a block that comes into force cancels "a measurement". The person is present for a manual run and confirmed it. **[default]** only automatic and forced runs are cancelled by a block (B6). The spec could say otherwise.
12. **Manager restart during a run.** Heaters the run turned on stay on, because the new process cannot tell its own heat from a person's. **[default]** accepted; a lost connection (not a restart) switches them off when the printer is back and idle (A17, A18). A restart marker is a possible follow-up.
13. **History size.** All meshes are kept ({2.1}); the chart route returns 365 days by default and at most 5000 rows without points. **[default]** (A12)
14. **Menu badge.** Counts printers with an open warning, a needs-check or the state `error`; offline printers do not count. **[default]** (A15)
15. **Role delivery.** `printers.measure` is added to `admin` and `operator` by a migration, as `clearing.hold` was; the built-in roles design (2026-10-29) will move it into its constant. **[default]** (A19)
16. **Duration estimate.** Median of the last five controlled runs from the third run on; before that homing 90 s + pre-heat time + soak + 5 s per probe point; hand-over when the next pre-heat is due within 60 s. **[default]** (B2, B4)
17. **Needs-check reason.** `bed_measurement_failed`, with the printer's error text kept on the measurement record. **[default]** (B4)
18. **Scheduler gaps.** The eight points under "What the scheduler's own spec must also say" are for the M3 plan; B1 and B8 make them testable.

---

# Changes after the scheduler rethink (27 November)

Step 1 (A1-A15) is built. Step 2 and part B were never built, and the code they were written against has
moved on: the write guard of H19, printer control (F171) with its screw measurement, the power budget
and the queue player of `docs/superpowers/specs/2026-11-23-scheduler-rethink-design.md` replaced the M3
scheduler. This section says what changes in each task. Where it differs from the task text above, this
section wins.

## Step 2

**A16.** The adapter already has a write guard with typed steps (`GcodeStep` and `stepLine` in
`packages/adapter-moonraker/src/write-guard.ts`); `printer.gcode.script` takes nothing else. No
`WRITE_METHODS` list and no second guard. The guard gains these steps:

- `park` with `x`, `y`, `z`: `G90`, `G1 Z<z> F600`, `G1 X<x> Y<y> F6000` between `SAVE_GCODE_STATE` and
  `RESTORE_GCODE_STATE` of its own name, one block like `move`; each coordinate a finite number inside
  the printer's axis limits.
- `bed_measure` with `lines`: the measurement command of the setting. The guard parses it again with
  `parseMeasurementCommand` and refuses it unless it parses; a `BED_MESH_CALIBRATE` line must carry
  `PROFILE=plastic_barrel`.
- `mesh_remove`: `BED_MESH_PROFILE REMOVE=plastic_barrel`, no other name.
- `mesh_load` with `profile`: `BED_MESH_PROFILE LOAD=<name>` for a profile the printer listed in
  `bed_mesh.profiles`.
- `mesh_clear`: `BED_MESH_CLEAR`.

Homing, heating and switching off use the steps that exist (`home`, `set_heater` per heater, `motors_off`).
Switching off sets each heater the run turned on to 0 and never sends `TURN_OFF_HEATERS`, which would
also switch off a heater a person set. In core, `PrinterAdapter.runBedStep?(step: BedStep, options: {
timeoutMs: number })` takes the `BedStep` union of A16 and is optional like the other write methods.

**A17.** As written, in `packages/core/src/bed-measurement.ts`. `PowerGate` and `PowerClaim` exist in
`packages/core/src/power-budget.ts` with the purpose `bed_measurement`; the runner takes that gate (and
`claim.handOverToPreheat()` for the hand-over) instead of declaring its own. The runner reports each
heater target it sets through a callback, so the dispatcher's heat records (`HeaterWrites`) and the
stray heat guard know the heat is the farm's own.

**A18.** The orchestration moves out of `farm.ts` into the API package, next to printer control
(`packages/api/src/bed-measure.ts`): it needs `writesAllowed` (so an agent's server only writes to the
simulator), the printer lock of printer control (a person's control action and a measurement never
overlap), the power budget and the heat records, which all live there. The farm keeps what belongs to the
printer: `FarmRuntime.bedRun(id, running | null)` sets `ownRunActive` and publishes
`PrinterView.bedLevel.running`, and `FarmRuntime.recordBedMeasurement(id, measurement)` stores a
controlled measurement and runs the warning step, as `#onBedMesh` does for a quick mesh. The refusals
and guard of A18 are unchanged.

**A19.** Built-in roles are a constant now (`packages/core/src/builtin-roles.ts`). `printers.measure`
goes into the constant for admin and operator; the migration adds it to stored roles only if stored
roles still exist then.

**A20.** UI follows `docs/design/style-guide.md` (ADR 0019) instead of the `better-design` skill.

**A21.** Also the user documentation: `docs/user/` in English and Ukrainian, with the screenshots of the
bed level panel retaken.

**A22.** Stays with the owner at a real printer. The pull requests of step 2 and part B are tested on the
simulator only; no agent sends `BED_MESH_CALIBRATE` to a live printer.

## Part B

The player is the scheduler now, and it already has the measurement rule of {10.6} of the rethink spec:
`DecidePrinter.measurement` (`MeasurementNeed` with `due`, `forced`, `expectedS`, `heatUpS`) goes in,
`StartDecision.measurementFirst` (`endsAt`, `forced`) comes out, and `Dispatcher.runMeasurement(printerId,
{ thenPlate, preheatAt })` is the call the farm implements. So:

**B1.** No contract module and no fake scheduler. The interfaces of the section "Scheduler interfaces
part B expects" are replaced by the names above. `noPrintBlocks` is not needed: `BlockSchedule.at(id,
at).measurementsAllowed` answers with the strictest-wins rule, and no block means allowed.

**B2.** As written. `dueState` and `expectedDurationS` give `MeasurementNeed`: `expectedS` is the run
without heating, `heatUpS` the heating part. `packages/api/src/player-input.ts` fills
`DecidePrinter.measurement` from them for a printer whose check, automatic measurement and probe are
on; `null` otherwise. The same goes into `packages/api/src/scheduler-input.ts` for the outside
scheduler's view, which places no measurement itself ({11.6f} of the rethink spec).

**B3.** As written; the block answer comes from `BlockSchedule.at`.

**B4.** `PlayerRuntime` acts on `measurementFirst`: it calls `runMeasurement` with the chosen plate as
`thenPlate` and does not start the plate. The printer is `measuring` until the run ends (B5); then the
player decides again, the measurement is no longer due, and the plate starts with its own pre-heat. The
hand-over of {5.5} becomes: after a `done` run with a `thenPlate`, the heaters stay at the plate's
temperature, and the power claim passes to pre-heat, for at most 10 minutes **[default]**; a start that
does not come by then switches them off. The decision log records the measurement as part of the start
decision, as it does today.

A printer with nothing to print gets a due measurement too ({6.2}: "a printer with nothing to print has
time for it whenever it is ready"). The player adds `measurement: { endsAt, forced } | null` to
`NothingDecision`, under the same block rule, and the runtime runs it at the temperature without a plate.

**B5.** `stateOf` in `scheduler-input.ts` already names a state `measuring`; it reads
`view.bedLevel.running` now, so the player never starts a plate on a printer that measures.

**B6, B7.** As written; the blocks come from `BlockSchedule.at`.

**B8.** The acceptance cases run against `decide()` of the player and `PlayerRuntime`, not against a
fake. Case 2 (would add idle time) is the player's "same visit" rule; case 4 (an order at risk) has no
counterpart in the player, which has no deadlines, and goes.

**B9.** Also the user documentation (automatic measurement on the bed level page, the `measuring` state).
