# Each printer's own scheduler settings: design and plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The scheduler takes each printer's swap threshold, swap strategy, reservation saving, pre-heat
time and start mesh time from that printer's own levels, the value its settings route gives. Today every
printer gets the farm's value, and a value set on a location, a place, a profile or a printer is ignored.

**Architecture:** One change in the api package. `SchedulerInputs` (`packages/api/src/scheduler-input.ts`)
reads the stored values each printer reaches, keeps them with the presence it already keeps, and
resolves five settings per printer with `resolveSetting` from `@plastic-barrel/core`. The engine in
`packages/core/src/scheduler/` already reads these values per printer and does not change. Design and
plan share this file because the task is small (contributor agent workflow design, "What can become an
issue").

**Tech Stack:** TypeScript, Fastify, Kysely and PostgreSQL (through the existing repositories), vitest.

**Spec:** this file and `docs/superpowers/specs/2026-10-28-scheduler-design.md`, sections 12.1 and
12.1a. Levels and chains: ADR 0013 (`docs/adr/0013-settings-cascade.md`).

**Checked against main at:** `6ca171f`

## Global Constraints

- Write the failing test first, then the code.
- Domain code never reads the system time. Nothing here needs it; the tests use the `FakeClock` of
  `createTestApp`.
- The engine (`packages/core/src/scheduler/`) and the settings registry (`packages/core/src/settings.ts`)
  do not change. Another branch is changing the engine; a change there is a question in the issue first.
- No API schema, database or web change. `pnpm api:generate --check` and `pnpm docs:schema --check`
  pass without regenerating anything.
- Database tests need docker: run `pnpm db:up` first.
- Never connect to a real printer. The printers in the tests point at `http://127.0.0.1:9`, where nothing
  listens, so they stay offline.
- Examples use cats and cat toys. No Russian. Every commit ends with the `Co-Authored-By` trailer
  (`AGENTS.md`).

## Scope

- `packages/api/src/scheduler-input.ts`
- `packages/api/src/scheduler-input.test.ts`
- `docs/superpowers/plans/done/2026-11-03-scheduler-settings-per-printer.md` (the "Rulings" section only)

## What happens today

`SchedulerInputs.build()` (`packages/api/src/scheduler-input.ts`, about line 220 at `6ca171f`) fills
every `SchedulerPrinter` with the farm's values:

```ts
preheatS: farm.preheatMin * 60,
startMeshS: farm.startMeshMin * 60,
settings: {
  swapThresholdS: farm.swapThresholdMin * 60,
  swapStrategy: farm.swapStrategy,
  reservationMinSavingS: farm.reservationMinSavingMin * 60,
},
```

The class comment says so: "A printer's pre-heat, mesh and swap values are the farm's, not yet its own."

The settings registry allows these values on more levels (scheduler spec 12.1, `SETTINGS` in
`packages/core/src/settings.ts`):

| Setting | Levels (most specific first) | Default |
|---|---|---|
| `swapThresholdMin` | printer, place, location, farm | 120 |
| `swapStrategy` | printer, place, location, farm | `step_by_step` |
| `reservationMinSavingMin` | printer, place, location, farm | 15 |
| `preheatMin` | printer, profile, farm | 10 |
| `startMeshMin` | printer, profile, farm | 3 |

The API already stores them on every level the registry allows, and `GET /api/printers/:id/settings`
(`packages/api/src/routes/setting-overrides.ts`, `printerAnswer`) resolves each one with
`resolveSetting` over `SettingsService.valuesFor` and the printer's context: printer, place (when it
has one), location, profile (when it has one) and model. The web app has no controls for them yet
(`SCHEDULER_SETTING_KEYS` in `packages/web/src/features/settings/texts.ts` holds only their texts), so
today they are set through the API.

The engine reads the values per printer and only for that printer: `pickIndex` and the reservation rule
in `packages/core/src/scheduler/decide.ts` take `printer.settings`, and the power slots, the print start
and the end take `printer.preheatS` and `printer.startMeshS`. No decision combines the values of several
printers.

Today the only live reader of the input is the rounds forecast (`GET /api/rounds`), which runs without
decisions, so the change is not yet visible on a screen. It applies as soon as the scheduler runs with
plates.

## Design

### The rule

A printer's value of each of the five settings is what `resolveSetting` gives in the printer's own
context, the same value `GET /api/printers/:id/settings` gives for it (owner, 2026-11-03; scheduler spec 12.1a). For example,
with the farm's swap threshold at 120 minutes and the location "Cattery" at 60, Luna on the place
"Cat tree" in the Cattery gets 60, Mittens in the Cattery without a place gets 60, and Tiger in another
location gets 120. The pre-heat time ignores locations and places; it follows printer, profile, farm.

### Two exported helpers

Add to `packages/api/src/scheduler-input.ts`:

```ts
/** The scheduler settings a printer takes from its own levels (scheduler spec 12.1a). */
const SCHEDULER_KEYS = [
  'swapThresholdMin',
  'swapStrategy',
  'reservationMinSavingMin',
  'preheatMin',
  'startMeshMin',
] as const;

/**
 * The context a printer's settings resolve in: the printer, its place when it has one, its
 * location and its profile when it has one. The view carries no model, and none of the scheduler
 * settings may be stored at the model level.
 */
export function settingContextOf(view: PrinterView): SettingContext;

/** A printer's pre-heat, mesh and swap values in seconds, from the stored values its context reaches. */
export function schedulerSettingsOf(
  values: SettingValues,
  context: SettingContext,
): Pick<SchedulerPrinter, 'preheatS' | 'startMeshS' | 'settings'>;
```

- `settingContextOf` takes `printer: view.id`, `location: view.location.id`, `place: view.place.id` when
  `view.place` is not null, and `profile: view.profileId` when it is not null. A key that has no target
  is left out, not set to `undefined`.
- `schedulerSettingsOf` resolves each key with `resolveSetting(settingDefinition(key), values, context)`
  and turns minutes into seconds as `build()` does today.
- Use `resolveSetting` key by key **[default]**. Issue #84 adds a batch form; five keys per printer do
  not need it, and this task must not wait for it.

### Reading the values

The stored read (`#load`) already runs when presence or a setting changed, a location appeared, or 15
minutes passed. Extend it:

- `Stored` gets `printerValues: Map<string, { context: string; values: SettingValues }>`, keyed by
  printer id. `context` is `JSON.stringify(settingContextOf(view))`, so a moved printer can be told
  from one that stayed.
- `#load` calls `settings.valuesFor(settingContextOf(view))` for each printer of `runtime.views()`, one
  after another **[default]**. A farm has tens of printers and the read runs a few times an hour, so a
  batch query is not worth a repository change.
- `#read` reuses the stored read only when, besides the checks it makes now, every printer of
  `runtime.views()` has an entry whose `context` equals its current context. A new printer, a printer
  moved to another place or location, or a printer with another profile makes the stored read stale
  **[default]**.
- `build()` takes each printer's values from `stored.printerValues`. When a printer has no entry (it
  cannot, after the check above, but the types allow it), it falls back to
  `{ farm: { [FARM_TARGET]: <stored farm values> } }`, which gives the farm's values.

The farm values stay as they are for every farm-only setting (`runoutPolicy`, `blockMarginPct` and the
rest).

### Changes made on a level

`SettingsService.setOverrides` (location, place, model, profile, printer, order) calls the listeners of
`onOverridesChange`, not those of `onChange`. Today `SchedulerInputs` listens to `onChange` only, so a
value set on a place would wait up to 15 minutes. Listen to both **[default]**: the constructor also subscribes
`deps.settings.onOverridesChange(() => this.#changed())`, and `close()` stops both subscriptions. The
listeners of `SchedulerInputs.onChange` then run, as they do after a farm change, and the rounds stream
sends the rounds again (`packages/api/src/events.ts`).

### Comments

Remove "A printer's pre-heat, mesh and swap values are the farm's, not yet its own." from the class
comment. The `Stored` comment becomes "What takes a database read: presence, the people on it, the farm
settings and the values each printer's settings reach."

## Tasks

### Task 1: Resolve a printer's scheduler settings

**Delegate:** sonnet — two small pure functions, but the tests must cover each level of both chains.

**Files:**
- Modify: `packages/api/src/scheduler-input.ts`
- Test: `packages/api/src/scheduler-input.test.ts`

- [ ] **Step 1:** In `packages/api/src/scheduler-input.test.ts`, add `describe('a printer\'s scheduler settings', ...)`
  with these tests. Build `SettingValues` by hand with `FARM_TARGET` from `@plastic-barrel/core`; the
  context is `{ printer: 'luna', place: 'cat-tree', location: 'cattery', profile: 'kitten-fine' }`
  unless a test says otherwise.

  - `it('takes the defaults when nothing is stored')`: `schedulerSettingsOf({}, context)` equals
    `{ preheatS: 600, startMeshS: 180, settings: { swapThresholdS: 7200, swapStrategy: 'step_by_step', reservationMinSavingS: 900 } }`.
  - `it('takes the swap settings from the location, then the place, then the printer')`: farm
    `swapThresholdMin: 120`, location `cattery` 60 gives 3600; add place `cat-tree` 45, gives 2700; add
    printer `luna` 30, gives 1800. The same steps for `swapStrategy` (`priority_only`,
    `cheapest_saving`, `step_by_step`) and `reservationMinSavingMin` (20, 10, 5).
  - `it('skips the place for a printer without one')`: context without `place`, values with location 60
    and place `cat-tree` 45; `swapThresholdS` is 3600.
  - `it('takes the pre-heat and mesh times from the profile, then the printer, never from a place')`:
    farm `preheatMin: 10`, location and place `preheatMin: 30` (store them although the registry would
    not), profile `kitten-fine` 6 gives `preheatS` 360; printer `luna` 4 gives 240. The same for
    `startMeshMin` (profile 2, printer 1).
  - `it('builds the context from the view')`: `settingContextOf` on a view cast like `view()` in the
    file's existing test, with `id: 'luna'`, `location: { id: 'cattery' }`, `place: { id: 'cat-tree' }`,
    `profileId: 'kitten-fine'`, equals the context above; with `place: null` and `profileId: null` it
    equals `{ printer: 'luna', location: 'cattery' }` and has no `place` or `profile` key
    (`expect(Object.keys(...)).toEqual(['printer', 'location'])`).

- [ ] **Step 2:** Run `pnpm exec vitest run packages/api/src/scheduler-input.test.ts`. Expected: the new
  tests fail, because the functions are not exported.
- [ ] **Step 3:** Add `SCHEDULER_KEYS`, `settingContextOf` and `schedulerSettingsOf` as in "Design".
- [ ] **Step 4:** Run the same command. Expected: every test passes.
- [ ] **Step 5:** Run `pnpm --filter @plastic-barrel/api typecheck` and `pnpm lint`. Expected: no errors.
- [ ] **Step 6:** Commit: `feat(api): resolve a printer's scheduler settings on its own levels`.

### Task 2: The scheduler input uses them

**Delegate:** strong — the stored read is shared by the rounds and the visit routes, and a stale or
leaking read is easy to miss.

**Files:**
- Modify: `packages/api/src/scheduler-input.ts`
- Test: `packages/api/src/scheduler-input.test.ts`

- [ ] **Step 1:** In the same test file, add `describe('the scheduler input', ...)` backed by the
  database. `beforeAll` calls `createTestApp()` (from `./test-app.ts`) and creates:

  - a location `Cattery` (`t.locations.create({ name: 'Cattery', timeZone: null })`) and in it the
    place `Cat tree` (`t.places.create({ name: 'Cat tree', kind: 'table', rows: 1, columns: 3, locationId })`);
  - a model and a profile, as in `packages/api/src/routes/setting-overrides.test.ts`;
  - three printers with `t.printers.create`, all at `baseUrl: 'http://127.0.0.1:9'`, `apiKey: null`:
    `Luna` on the place (`placement: { placeId, row: 0, column: 0 }`) with the profile, `Mittens` on
    the place (`row: 0, column: 1`) without a profile, and `Tiger` with no place; then
    `t.farm.refreshAll()`.

  Each test builds its own `SchedulerInputs` with
  `{ farm: t.farm, hooks: t.hooks, clock: t.clock, settings, schedules: t.schedules, accounts: t.accounts }`,
  where `settings = new SettingsService(t.settings, t.clock)`, and closes it at the end. Find a printer
  in `(await inputs.build()).printers` by name. Tests:

  - `it('gives each printer the values of its own levels')`: through `settings.setFarm`, the farm's
    `swapThresholdMin` is 120; through `settings.setOverrides`, the Cattery's is 60, the profile's
    `preheatMin` 6 and Tiger's own `swapStrategy` `priority_only`. Expect Luna `swapThresholdS` 3600
    and `preheatS` 360, Mittens 3600 and 600, Tiger 7200, 600 and `priority_only`. Clear the values at
    the end of the test (`setOverrides` with `null`) so the tests do not depend on each other.
  - `it('reads a value set on a place at once, without waiting for the quarter hour')`: build once, then
    `settings.setOverrides('place', placeId, { swapThresholdMin: 45 })`, then build again without moving
    the clock. Expect Luna and Mittens at 2700 and Tiger unchanged, and a listener given to
    `inputs.onChange` called once.
  - `it('reads the values again after a printer moved')`: build once with the Cattery at 60, then move
    Tiger to the free cell of the place
    (`t.printers.update(tigerId, { placement: { placeId, row: 0, column: 2 } })`, then
    `t.farm.reload(tigerId)`), then build again without moving the clock. Expect Tiger at 3600. Move
    Tiger back (`placement: null`, then `t.farm.reload(tigerId)`) at the end of the test.
  - `it('keeps one read while nothing changed')`: spy on `settings.valuesFor` with `vi.spyOn`, build
    twice, and expect the call count after the second build to equal the count after the first.

- [ ] **Step 2:** Run `pnpm db:up`, then `pnpm exec vitest run packages/api/src/scheduler-input.test.ts`.
  Expected: the first three new tests fail on the values (every printer has the farm's); the fourth may
  already pass.
- [ ] **Step 3:** Implement "Reading the values", "Changes made on a level" and "Comments" from
  "Design".
- [ ] **Step 4:** Run the same file, then `pnpm exec vitest run packages/api/src/routes/rounds.test.ts packages/api/src/rounds-events.test.ts packages/api/src/routes/visit.test.ts`.
  Expected: every test passes.
- [ ] **Step 5:** Run `pnpm check`. Expected: it passes.
- [ ] **Step 6:** Commit: `fix(api): give the scheduler each printer's own settings`.

## Review Focus

- A printer's values in `build()` match `GET /api/printers/:id/settings` for the same printer, level by
  level. The test of Task 2 is the guard; read it against `printerAnswer`.
- The stored read is dropped after a change on any level (`onOverridesChange`), after a move and after a
  profile change, and is not dropped by an ordinary printer update: the rounds stream must not query the
  database on every printer status.
- `close()` stops both subscriptions.
- No change under `packages/core/`.

## Rulings

- **R1.** Each printer takes the value its own levels give, the same value its settings route gives. No
  decision combines the values of several printers, because every decision of the engine is about one
  printer. Owner, 2026-11-03, while planning this task.

The owner confirmed every **[default]** in this file on 2026-11-03.

The pull request adds its own rulings here, each with a link to the owner's comment when it records a
decision.
