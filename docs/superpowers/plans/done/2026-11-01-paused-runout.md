# Runout pause behind a PAUSE macro that turns the sensor off: design and plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A printer that paused because its filament ran out shows "Paused, no filament" and sits in the
"Load filament" group, also when its PAUSE macro turns the runout sensor off. A pause for any other
reason stays a plain pause.

**Architecture:** The Moonraker adapter remembers which filament sensors saw the filament end during
the current job, and reports the job's pause cause in the snapshot. The web app reads that cause.
Design and plan share this file because the task is small (contributor agent workflow design, "What can
become an issue").

**Tech Stack:** TypeScript, Vitest, the Moonraker simulator in `packages/moonraker-sim`, React.

**Spec:** this file. Background: spec `docs/superpowers/specs/2026-10-25-farm-manager-design.md`, items
4.5.10 (filament sensors) and 4.10.7 (sensors that firmware turns off).

**Checked against main at:** `48759fc`

## Global Constraints

- Write the failing test first.
- `Date.now()` and `new Date()` are rejected in package sources (Biome plugin
  `tools/biome/no-direct-time.grit`). This task needs no time at all.
- Never connect to real printers. The simulator and the fakes in the tests are enough.
- Never edit `packages/sdk/openapi.json` or the SDK types by hand: run `pnpm api:generate`.
- Examples use cats and cat toys: printers named Murka, Barsik, Pushok. No real printer models. No
  Russian. Commits end with the `Co-Authored-By` trailer (`AGENTS.md`).

## What happens on the printer

Klipper's `[filament_switch_sensor]` with `pause_on_runout: True` handles a runout like this:

1. The switch opens. The sensor's `filament_detected` turns `false` at once; `enabled` is still `true`.
2. Klipper pauses the print file. `print_stats.state` turns `paused`.
3. After `pause_delay` (1 s by default) Klipper runs the `PAUSE` macro, then `runout_gcode`.

Some printers have a `PAUSE` macro that runs `SET_FILAMENT_SENSOR SENSOR=<name> ENABLE=0`, so the
sensor does not fire again while a person changes the spool. Their `RESUME` macro turns it back on.
After step 3 such a printer reports `enabled: false`, `filament_detected: false`, `paused`.

Klipper keeps no reason for a pause. `print_stats`, `pause_resume`, `display_status` and `idle_timeout`
look the same for a runout pause and a pause from the PAUSE button. Only the sensor's change in steps 1
and 2 shows the difference.

## Why the manager says "paused" today

- The adapter subscribes to `filament_detected` and `enabled` of every filament sensor
  (`packages/adapter-moonraker/src/adapter.ts`, `#onReady`) and reports the current values
  (`toSnapshot` in `packages/adapter-moonraker/src/normalize.ts`).
- The web app decides "no filament" from the current values only: `pausedWithoutFilament` in
  `packages/web/src/features/farm/attention.ts` needs a sensor that is `enabled` and sees no filament.
  `status.ts`, `PrinterTile.tsx` and the "Needs you" list all use it.
- Spec 4.10.7 says an off sensor's reading says nothing, so `enabled: false` hides the runout as soon
  as the macro has run. Steps 1 and 2 were visible for about a second, and nothing kept them.

## Design

### The rule

A filament sensor **ran out** during the current job when it reported no filament while:

- the job was printing or paused, and
- the sensor was switched on in that update, or in the update before it.

The second half covers a PAUSE macro that turns the sensor off in the same Moonraker update as the
runout. A sensor that was already off when its reading went to "no filament" does not count: a person
may have turned a faulty sensor off by hand.

The mark goes away when:

- the job goes from paused back to printing. A person resuming the print is the confirmation that the
  spool was changed, so loading a new spool alone does not clear the mark: until RESUME the printer
  still shows that it needs filament;
- the print runs on and the sensor sees filament again, so a sensor that flickers to "empty" for one
  update does not turn a later manual pause into a runout;
- the job ends (any state other than printing or paused);
- another file starts (`print_stats.filename` changes).

The job's **pause cause** is `runout` while the job is paused and at least one sensor ran out;
otherwise it is `null`.

### Cases

| Case | Updates the adapter sees | Pause cause |
|---|---|---|
| Runout, macro leaves the sensor on | detected false (on), then paused | `runout` (same as today) |
| Runout, PAUSE macro turns the sensor off | detected false (on), paused, then enabled false | `runout` |
| Same, all in one update | detected false + enabled false + paused | `runout` (sensor was on in the update before) |
| Pause button, macro turns the sensor off, filament loaded | paused, enabled false, detected true | `null` |
| Pause button, sensor turned off by hand earlier | enabled false ... paused | `null` |
| Faulty sensor turned off by hand, reads no filament | enabled false, detected false, paused | `null` |
| Pause button, sensor stays on, person unloads filament | paused, detected false (on) | `runout` (same as today) |
| Runout pause, person loads a new spool, sensor still off | detected true | `runout` until RESUME |
| Runout pause, then RESUME | printing | `null` |

### Where it lives

- `packages/core/src/printer.ts`: `JobSnapshot` gets `pauseCause: PauseCause | null`, with
  `export type PauseCause = 'runout'`. `emptySnapshot` in `packages/core/src/adapter.ts` sets `null`.
  A union with one member leaves room for other causes later without a breaking change.
- `packages/adapter-moonraker/src/normalize.ts`: a pure function `ranOutSensors(ranOut, before, after)`
  returns the new set of sensor names. `SnapshotMeta` gets `ranOut: ReadonlySet<string>`, and
  `toSnapshot` sets `job.pauseCause`.
- `packages/adapter-moonraker/src/adapter.ts`: a field `#ranOut: Set<string>`, updated with
  `ranOutSensors` wherever `#status` changes: on `notify_status_update` (before vs merged state) and
  after the subscribe reply in `#onReady` (old cached state vs the new one). After a reconnect the old
  cached state counts as "the update before", so a runout that happened while the manager was away is
  still found when the sensor was on before and the job and file are the same.
- `packages/api/src/schemas.ts`: the job object gets `pauseCause`, a nullable union of literals, with a
  description. Then `pnpm api:generate`.
- `packages/web/src/features/farm/attention.ts`: `pausedWithoutFilament` is true for a paused printer
  whose `snapshot.job.pauseCause` is `runout`, or (as today) one with a switched-on sensor that sees no
  filament. The second half keeps the app right for snapshots that never carry a cause.

### Known limit

The mark lives in the adapter's memory. When the manager restarts during a runout pause on a printer
whose macro turned the sensor off, the new adapter has no "update before" and shows a plain pause. The
owner accepted this limit (Rulings); keeping the cause across a restart is a separate task.

## Tasks

### Task 1: Simulator: a PAUSE macro that turns the sensor off

**Delegate:** haiku — one small simulator method and one test, the shape copies `setFilamentSensorEnabled`.

**Files:**
- Modify: `packages/moonraker-sim/src/sim.ts`
- Test: `packages/moonraker-sim/src/sim.test.ts`

- [ ] **Step 1:** Write the failing test in `sim.test.ts`, next to "has a runout sensor; running out
  pauses a print, unless the sensor is off":
  `it('turns the runout sensor off after a runout pause when its PAUSE macro does so', ...)`.
  It calls `sim.setPauseMacroDisablesSensor(true)`, starts a print
  (`sim.setStatus({ print_stats: { state: 'printing' } })`), calls `sim.setFilament(false)`, and
  expects two separate `notify_status_update` messages in this order: first one with
  `filament_detected: false` and `print_stats.state: 'paused'`, then one with `enabled: false` for
  `filament_switch_sensor runout`. A final `printer.objects.query` returns
  `{ filament_detected: false, enabled: false }` and `paused`.
- [ ] **Step 2:** Run `pnpm exec vitest run packages/moonraker-sim -t "PAUSE macro"`.
  Expected: FAIL, `setPauseMacroDisablesSensor is not a function`.
- [ ] **Step 3:** Add `setPauseMacroDisablesSensor(on: boolean): void` to `MoonrakerSim`, documented as
  "Makes the printer's PAUSE macro turn the runout sensor off, as some printers do with
  `SET_FILAMENT_SENSOR ENABLE=0`; a runout pause then switches the sensor off in a later update." In
  `setFilament`, when `runout` is true and the option is on, call `setFilamentSensorEnabled(false)`
  after the pause update. Off by default, so no other test changes.
- [ ] **Step 4:** Run `pnpm exec vitest run packages/moonraker-sim`. Expected: all pass.
- [ ] **Step 5:** Commit: `test(moonraker-sim): a PAUSE macro that turns the runout sensor off`.

### Task 2: Adapter: remember a runout and report the pause cause

**Delegate:** strong — state carried across updates and reconnects; the rule has edge cases that are
easy to get subtly wrong, and the new field ripples through types in four packages.

**Files:**
- Modify: `packages/core/src/printer.ts`, `packages/core/src/adapter.ts`, `packages/core/src/index.ts`
  (export `PauseCause` if the index lists types one by one)
- Modify: `packages/adapter-moonraker/src/normalize.ts`, `packages/adapter-moonraker/src/adapter.ts`
- Modify: `packages/api/src/schemas.ts`; regenerate `packages/sdk/openapi.json` and the SDK types
- Modify: test fixtures that build a `job` literal (find them with `pnpm typecheck`)
- Test: `packages/adapter-moonraker/src/normalize.test.ts`, `packages/adapter-moonraker/src/adapter.test.ts`

- [ ] **Step 1:** Write failing unit tests in `normalize.test.ts`, in a new
  `describe('ranOutSensors', ...)`. Sensor object `filament_switch_sensor runout`, file
  `murka-wand-handle.gcode`:
  - `it('marks a sensor that sees no filament while it is on during a job', ...)`
  - `it('marks a sensor that is turned off in the same update as the runout', ...)`: before
    `{ enabled: true, filament_detected: true }`, after `{ enabled: false, filament_detected: false }`,
    paused.
  - `it('keeps the mark after a PAUSE macro turns the sensor off', ...)`: the set already holds
    `runout`; before on and empty, after off and empty, paused.
  - `it('does not mark a sensor that was already off', ...)`: before and after `enabled: false`,
    after `filament_detected: false`, paused.
  - `it('keeps the mark when the sensor sees filament again while paused', ...)`: the set holds
    `runout`; after `filament_detected: true`, still paused; the mark stays.
  - `it('drops the mark when the job goes from paused back to printing', ...)`: before paused, after
    printing; the set is empty. A runout seen while printing, before the pause, is still marked.
  - `it('forgets every mark when no job runs or another file starts', ...)`: `standby`, `complete`,
    `cancelled`, and a new filename.
  - `it('marks nothing outside a job', ...)`: `standby`, sensor on and empty.

  And in `describe('toSnapshot', ...)`:
  - `it('reports a runout as the pause cause only while the job is paused', ...)`: `ranOut` holds
    `runout`; `paused` gives `pauseCause: 'runout'`, `printing` gives `null`; an empty set gives `null`.
- [ ] **Step 2:** Run `pnpm exec vitest run packages/adapter-moonraker/src/normalize.test.ts`.
  Expected: FAIL, `ranOutSensors` is not exported.
- [ ] **Step 3:** Add `PauseCause` and `JobSnapshot.pauseCause` in core, `null` in `emptySnapshot`.
  Implement `ranOutSensors` and the `ranOut` meta field exactly as "The rule" says. A sensor counts as
  on when its fields exist and `enabled` is not `false`, the same reading as `toSnapshot`. Add `null`
  to every `job` literal that `pnpm typecheck` reports.
- [ ] **Step 4:** Run `pnpm exec vitest run packages/adapter-moonraker/src/normalize.test.ts`.
  Expected: all pass.
- [ ] **Step 5:** Write failing adapter tests in `adapter.test.ts`, next to "reports the filament sensor
  and follows a runout":
  - `it('reports a runout pause after the PAUSE macro turns the sensor off', ...)`: `connect` with
    `s.setPauseMacroDisablesSensor(true)` and a print running; `sim.setFilament(false)`; wait for a
    snapshot with `filamentSensors[0].enabled === false`; expect `job.state` `paused` and
    `job.pauseCause` `runout`.
  - `it('does not call a pause with the sensor turned off a runout', ...)`: print running,
    `sim.setFilamentSensorEnabled(false)`, then `sim.setStatus({ print_stats: { state: 'paused' } })`;
    expect `pauseCause` `null`. Then `sim.setFilament(false)` with the sensor still off; expect `null`.
  - `it('keeps the runout until the print resumes', ...)`: after the first test's runout,
    `sim.setFilament(true)` while still paused keeps `pauseCause` `runout`; then
    `sim.setStatus({ print_stats: { state: 'printing' } })` gives `null`.
  - `it('still finds a runout that happened while the connection was down', ...)`: print running with
    the sensor on and the PAUSE macro option on; `sim.dropConnections()` as in "keeps the job through
    a Moonraker restart", then `sim.setFilament(false)` right away, before the adapter is back (the
    simulator changes its objects with nobody connected); after the reconnect expect `pauseCause`
    `runout`.
- [ ] **Step 6:** Run `pnpm exec vitest run packages/adapter-moonraker/src/adapter.test.ts -t "runout"`.
  Expected: the new tests FAIL with `pauseCause` `null` (or `undefined` before Step 7).
- [ ] **Step 7:** Add `#ranOut` to the adapter and update it in `notify_status_update` and after the
  subscribe reply in `#onReady`, as "Where it lives" says. Pass it to `toSnapshot` through the meta in
  `#snapshot()`. Other calls that build a narrower meta (`Pick<SnapshotMeta, ...>`) stay unchanged.
- [ ] **Step 8:** Add `pauseCause` to the job object in `packages/api/src/schemas.ts`:
  `Nullable(Type.Union([Type.Literal('runout')]))` with the description "Why the job is paused, when the
  printer's readings show it: `runout` when a filament sensor that was switched on saw the filament end
  during this job and has not seen filament since. Null while the job is not paused or the cause is
  unknown." Run `pnpm api:generate`.
- [ ] **Step 9:** Run `pnpm exec vitest run packages/adapter-moonraker packages/core packages/api` and
  `pnpm typecheck`. Expected: all pass, no type errors.
- [ ] **Step 10:** Commit: `feat(adapter-moonraker): report a runout pause after the sensor is turned off`.

### Task 3: Web: read the pause cause

**Delegate:** haiku — one condition and a few test cases next to existing ones.

**Files:**
- Modify: `packages/web/src/features/farm/attention.ts`
- Modify: `packages/web/src/test/fixtures.ts` only if Task 2 did not already add `pauseCause: null`
- Test: `packages/web/src/features/farm/attention.test.ts`, `packages/web/src/features/farm/PrinterTile.test.tsx`

- [ ] **Step 1:** Write failing tests:
  - in `attention.test.ts`, `describe('load filament')`:
    `it('lists a runout pause as no filament even after the sensor was turned off', ...)`: printer
    Murka, paused, sensor `{ enabled: false, filamentDetected: false }`, `job.pauseCause: 'runout'`;
    expect reason `runout`.
  - in `describe('pausedWithoutFilament')`:
    `it('follows the pause cause the printer reports', ...)`: `runout` with an off sensor gives `true`;
    `null` with an off sensor gives `false`; `runout` while printing gives `false`.
  - in `PrinterTile.test.tsx`:
    `it('shows a runout pause as no filament when the sensor is off', ...)`: expect the tile to read
    "Paused" and "No filament".
- [ ] **Step 2:** Run `pnpm exec vitest run packages/web/src/features/farm/attention.test.ts packages/web/src/features/farm/PrinterTile.test.tsx`.
  Expected: the new tests FAIL; the old "keeps any other pause a plain pause" still passes.
- [ ] **Step 3:** Change `pausedWithoutFilament`: paused, and either `snapshot.job.pauseCause ===
  'runout'` or a switched-on sensor that sees no filament. Update its doc comment and the one on
  `AttentionReason`.
- [ ] **Step 4:** Run the command from Step 2. Expected: all pass. Run `pnpm i18n:check`.
  Expected: passes (no new messages).
- [ ] **Step 5:** Commit: `feat(web): show a runout pause after the sensor is turned off`.

### Task 4: Spec and the development printers

**Delegate:** haiku — text edits and one line in the dev simulator script.

**Files:**
- Modify: `docs/superpowers/specs/2026-10-25-farm-manager-design.md` (4.5.10, 4.10.7)
- Modify: `tools/dev-sim/sim.ts`

- [ ] **Step 1:** In 4.5.10, after "A printer paused while any switched-on sensor sees no filament is in
  the 'Load filament' group", add: "So is a printer that paused while a switched-on sensor saw the
  filament end, even if its PAUSE macro then turns the sensor off; the mark stays until the sensor sees
  the print resumes or the job ends; loading a new spool alone does not clear it." In 4.10.7 replace "The adapter verifies whether `filament_detected`
  is reliable while a sensor is disabled." with "Klipper reports no reason for a pause, so the adapter
  remembers a sensor that saw the filament end while it was switched on and reports the pause as a
  runout (4.5.10)."
- [ ] **Step 2:** In `tools/dev-sim/sim.ts`, call `troubled.setPauseMacroDisablesSensor(true)` and turn
  the sensor back on when the new spool goes in (`setFilamentSensorEnabled(true)` before the print
  resumes), as a RESUME macro would. Update the file's top comment.
- [ ] **Step 3:** Check by hand: `pnpm dev:sim`, `pnpm dev:server`, `pnpm dev:web`. When the fourth
  printer runs out, its tile reads "Paused" and "No filament" and the printer page shows "Sensor off".
  When the new spool goes in, the tile keeps "No filament" until the print resumes, then goes back to
  printing.
- [ ] **Step 4:** Commit: `docs: a runout pause stays a runout after the sensor is turned off`.

### Task 5: Full check

**Delegate:** haiku — runs commands and reads their output.

- [ ] **Step 1:** Run `pnpm check`. Expected: it passes.

## Review Focus

- A manual pause, with the sensor turned off by the macro or by hand, must not become a runout.
- A faulty sensor that a person turned off must never mark a runout, whatever it reads.
- The mark must be cleared on every way out of a job: complete, cancelled, error, standby, a new file,
  a Klipper restart (`print_stats` back to `standby`).
- The reconnect path: the cached state before the subscribe reply counts as "the update before". Check
  that a stale state from an older job cannot mark a runout in a new one (the filename check).
- No change to what the printer page shows for an off sensor ("Sensor off").

## Rulings

The owner ruled on 2026-11-01:

- The cause lives on the job (`job.pauseCause`), not as a flag on each sensor, so other causes such as a
  filament change can join later without breaking the API.
- "Needs filament" stays until a person resumes the print. Resuming by hand is the confirmation that
  the spool was changed; loading a spool alone is not.
- The cause is lost when the manager restarts during such a pause. Accepted for now; storing it is a
  separate task.
- A mark set while the print runs is dropped once the print runs on with filament seen again; it
  does not wait for the end of the print (ruled after the final review).

Checked on a real printer on 2026-11-01: during a runout pause its PAUSE macro had turned the sensor off,
and Moonraker reported `enabled: false` with `filament_detected: false`. Klipper keeps updating
`filament_detected` while the sensor is off. The console showed the runout macro's messages about 28 s
apart, and the manager was running at the time, so the fix would have caught this pause.
