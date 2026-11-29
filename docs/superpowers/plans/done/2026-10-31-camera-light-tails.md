# Camera light tails: design and plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Close five loose ends the camera light build left behind, so that a light whose settings changed
is always switched off in the end, the server starts without piling up reloads, a picture for a report
never waits for a light without a limit, a missing Moonraker component gives a clear "not found", and the
lease engine does not keep modes of lights that are gone.

**Architecture:** Three phases, each one issue for one agent session. All work is in the existing light
code: the lease engine, the runner and the service in `packages/core/src/light`, the camera picture
helper next to them, and the Moonraker light driver in `packages/adapter-moonraker/src`. No new package,
no migration, no new API route, no screen. Design and plan share this file because each tail is small
(contributor agent workflow design, "What can become an issue").

**Tech Stack:** TypeScript, Vitest, the Moonraker simulator in `packages/moonraker-sim`, the fake clock and
fake scheduler in `packages/core/src` (`FakeClock`, `FakeScheduler`).

**Spec:** this file. Background: the camera light design,
`docs/superpowers/specs/2026-10-31-camera-light-design.md` (sections 4.5, 5, 6 and 9), its plan,
`docs/superpowers/plans/done/2026-10-31-camera-light.md`, and ADR 0015, `docs/adr/0015-camera-light.md`.

**Checked against main at:** `4a33ee4`

The tail numbers follow the owner's list. Tails 2 and 5 are web tails and are not part of this plan.

## Global Constraints

- Write the failing test first. A test that only fails sometimes counts once you have a command that
  makes it fail reliably.
- Tests use the Moonraker simulator, the fake clock, the fake scheduler and hand-written fake drivers.
  They never talk to a real printer or device, and they never use real timers to wait.
- No retries and no longer timeouts as the fix for a flaky test. Report such a test in the pull request.
  (A retry schedule that is part of the product, such as the "off" retries of the spec, section 9, is not
  a test fix.)
- `Date.now()` and `new Date()` are rejected in package sources (Biome plugin
  `tools/biome/no-direct-time.grit`). Time comes from the `Clock` in `@plastic-barrel/core`, and timers
  from the `Scheduler` the light code already takes.
- Where this file says "ask in the issue", the agent writes one comment with numbered questions, each with
  its options and its recommendation, sets `needs-decision` and stops. It does not guess.
- Where a phase depends on an answer under "Questions for the owner", the agent first looks in the issue
  for the owner's answer. If there is none, it asks in the issue before it writes code that depends on it.
  Work that does not depend on the answer may go ahead.
- Examples use cats and cat toys. No Russian. Commits end with the `Co-Authored-By` trailer
  (`AGENTS.md`). Every decision the owner gives is written into "Rulings" with a link to the comment.
- Do not change behaviour that the camera light spec fixes and this file does not mention. Where the
  spec and the code disagree, ask in the issue.

## The five tails at `4a33ee4`

| Tail | Real? | Where it lives | Phase |
|---|---|---|---|
| 1. One attempt to switch off an old light | Yes | `runner.ts`, `detach` (line 565); called by `service.ts`, `#reload` (line 520) | 1 |
| 3. `withCameraLight` has no overall timeout | Yes | `camera-light.ts`, `withCameraLight` (line 52), the call `deps.waitReady(lightIds)` at line 81 | 3 |
| 4. Several full reloads at server start | Yes | `service.ts`, `#seen` (line 460), `reload` (line 222); wiring order in `packages/api/src/app.ts` and `main.ts` | 2 |
| 6. A missing component gives a generic error | Yes | `light-driver.ts`, `powerDriver` and `stripDriver` (lines 141-175); `adapter.ts`, `#lightPort` (line 367) | 3 |
| 7a. A disabled light's mode is forgotten | Yes, but it is today's design, not a slip | `service.ts`, `#forgetModes` (line 557) | 2 |
| 7b. Modes of deleted printers stay in memory | Yes, a small leak | `service.ts`, `#forgetModes` skips printers it does not know; `engine.ts`, the `modes` map | 2 |

Tail 7 is two things. 7b is a leak. 7a is a question of behaviour that the spec does not settle, so it is
listed under "Questions for the owner".

## Phases and their order

| Phase | Name | Tails | Blocked by |
|---|---|---|---|
| 1 | Retire a changed light until it is off | 1 | nothing |
| 2 | Start-up reloads and forgotten modes | 4, 7 | Phase 1 merged |
| 3 | A bounded wait and a clear "not found" | 3, 6 | nothing |

Phase 2 waits for Phase 1 only to keep the two pull requests from fighting over `service.ts` (Phase 1
changes `#reload`, `#syncStuckWarnings` and the `printerRemoved` tap; Phase 2 changes `#seen`, `reload`,
`#forgetModes` and the same tap). There is no logical dependency. Phase 3 touches other files and can run
at the same time as the others.

Each phase is about 150 to 300 changed lines with tests, which one reviewer can read in one sitting.

## Questions for the owner

**Answered by the owner on 2026-10-31: (a) for all five.** A stuck switch-off raises the usual warning;
the switching off lives in memory only; a disabled light forgets its manual mode; a server picture waits
for the longest turn-on delay plus 30 seconds; and a missing component keeps the spec's wording. The
"Ask first" steps below are therefore already satisfied. The questions stay here as the record of what
was decided and why.

**1. Should a light that is still being switched off after a change raise "Could not switch the light off"?**
This is about the "retire" retries of Phase 1. Example: Ann moves Mittens's `Head` light from the pin
`case_light` to the pin `lamp_two` while Mittens is switched off at the mains. The old pin may still be on.
The manager keeps trying. After 3 minutes without success, should Mittens get the same warning that a
stuck light gets today (spec, section 9), with the light's old name as its subject, closing by itself when
the switching off works?
- (a) Yes, same warning, same text. Recommended: the room may be lit by a pin nobody sees in the list any
  more, and the warning is the only place that says so.
- (b) No warning, only the entries in the printer's event log.

**2. Should the switching off of an old light survive a server restart?**
Example: Ann changes `Head` while Mittens is offline, then the server restarts before Mittens comes back.
The manager no longer knows that the old pin may be on.
- (a) No. The retries live in memory, as leases and light states do (ADR 0015). Recommended: keeping it
  needs a new table and a migration, which is another plan.
- (b) Yes, store the pending switch-offs. This plan then covers Phase 1 only up to the in-memory part, and
  the stored part becomes a separate plan.

**3. Should a light that someone disabled keep its manual mode?**
Example: Ann sets Whiskers's `Head` to "on by hand". Later an operator disables `Head` on Whiskers's own
printer settings (the light disappears from the list). A month later a second operator enables it again.
Today the manual mode was dropped when the light was disabled, so `Head` comes back in auto. The spec says
only that "Auto is the mode a light starts in" and wants to keep people from forgetting a light on.
- (a) Keep today's behaviour: disabling forgets the mode, enabling starts in auto. Recommended: a light
  that comes back on by itself weeks later is the surprise the spec warns about. The phase then adds a test
  and one sentence to the spec, and changes nothing else.
- (b) Keep the mode while the light is disabled, and bring it back when the light is enabled again.

**4. How long may a picture the server takes for itself wait for the light?**
Example: a print ends on Mittens, and the server wants the end-of-print picture. Mittens was switched off
at the mains, so the light cannot come on. Today the wait ends by itself after about 25 seconds: a request
that times out after 10 seconds, the retry 5 seconds later, a second timeout. Nothing else limits it. The
turn-on delay of a light can be set up to 60 seconds, so a fixed limit would cut a slow light off.
- (a) The longest turn-on delay among the camera's lights plus 30 seconds. Recommended: it does not change
  what happens today (about 25 seconds covers the failing case), and it only stops a wait that would never
  end.
- (b) The longest turn-on delay plus 15 seconds. Pictures from an offline printer come about 10 seconds
  earlier, but the retry after a failed "on" has little room.
- (c) A fixed number of seconds, to be named by the owner. This cuts off any light whose delay is longer.

**5. What should the reason say when the printer has no power or WLED component at all?**
Example: Whiskers's Moonraker has no `power` component, and a light is set to the power device
`frame_lamp`. The spec's wording for a missing light is "`case_light` not found on this printer".
- (a) Keep the spec's wording: `frame_lamp not found on this printer`. Recommended: the same sentence for
  every missing light, and the candidates list already shows that the component is missing.
- (b) Add the cause: `frame_lamp not found on this printer (Moonraker has no power component)`.

For any new question that comes up while building, the agent asks in the issue and waits. It does not
pick a recommendation by itself.

---

## Phase 1: Retire a changed light until it is off (tail 1)

### What happens

When a light's descriptor changes in a way that needs a new driver (another pin, another kind, another
driving printer), or when the light is deleted or disabled, the light service resolves the lights again.
For a light that ran before and does not run in the same form any more it calls
`runner.detach(lightId)` (`packages/core/src/light/service.ts`, `#reload`, line 516 to 522). The signature
of a light is its kind, its params and its driving printer (`#signature`).

`detach` (`packages/core/src/light/runner.ts`, line 565) deletes the track, cancels its timers and, if the
manager may have turned the light on (`track.mayBeOn`) and did not leave it to the printer
(`track.leftAlone`), makes one call to the old driver: `set({ on: false })`. On failure it writes the
failed command to the log and stops. Nothing tries again.

Example: Mittens is offline because her power strip was switched off. Ann changes the pin of `Head` from
`case_light` to `lamp_two`. Before that, a lease had switched `case_light` on, and the manager could not
switch it off when the lease ended, so it still believes the pin may be on (`mayBeOn`). The reload
detaches the old track. The call fails with "Not connected". The old track is gone, and so is every retry.
When Mittens comes back, her firmware may restore `case_light` as it was, and the manager never finds out.
`printerConnected` only looks at tracks that exist, and the old one does not.

The spec, section 9, says an "off" is retried "until it works or someone takes the light into manual mode".
A retired light has no manual mode any more, so the right end is: until it works, or until nothing is
left to switch.

### Intended behaviour

1. `detach` on a light that may be on starts a retire job. It keeps what it needs: the old driver, the
   light's id, name and printer ids, and the printer the driver goes through (`via`). The job is kept in
   its own collection in the runner, with its own key, not under the light's id, because a new light with
   the same id can be attached while the old one is still being switched off.
2. The job tries to switch off at once. Each attempt is written to the light log with the reason
   `retire` (the reason already exists in `LightLogEvent`).
3. A failed attempt is tried again after 10 seconds, 30 seconds, one minute, then every minute: the same
   table as an automatic "off" (`OFF_RETRY_MS` and `OFF_RETRY_EVERY_MS`).
4. `printerConnected(printerId)` makes every job whose `via` is that printer try again at once, so the
   old pin is not left on until the next minute. A job that is in the middle of an attempt tries again
   right after it ends.
5. A job ends when the switch off succeeds; when the driver says the light is not on the device at all
   (`LightMissingError`: the old pin no longer exists, so it is not on); when its printer is removed from
   the farm (the service tells the runner); or when the runner stops.
6. A job does not block the new light. A reload that attaches a new track with the same id goes on while
   the old job retries.
7. `detach` still returns after the first attempt, as today, so a reload that detaches a light on an
   online printer finishes only after the old pin has been switched off. Later attempts run in the
   background.
8. If the owner answers question 1 with (a): a job that has been failing for 3 minutes raises the printer
   warning `light_stuck_on` with the old light's name as the subject, through the same path as a stuck
   light (`farm.setLightStuck`), and closes it when the job ends. `#syncStuckWarnings` in the service must
   not close a warning that a retire job holds, even if a new light of the same name is healthy.

Not in this phase: state that survives a restart (question 2).

### Task 1: The retire job in the runner

**Delegate:** strong. The runner is a state machine with many timers, and a mistake leaves a light on in
a dark room.

**Files:**
- Modify: `packages/core/src/light/runner.ts`
- Test: `packages/core/src/light/runner.test.ts`

- [ ] **Step 1: Failing tests** in `runner.test.ts`, next to the two existing `detach` tests (line 528).
  Use `FakeLight` and `FakeScheduler`:
  - `a retired light whose off fails is tried again after 10 s, 30 s, 1 min and then every minute`
  - `a retired light is tried again at once when its printer connects` (call
    `runner.printerConnected('mittens')`, with the light attached `via: 'mittens'`)
  - `a retired light stops being retried when the device says it has no such light`
    (`FakeLight.missing = true`)
  - `a retired light is switched off even when a new light with the same id was attached meanwhile`
  - `every attempt to switch off a retired light is logged with the reason retire`
  - `stop() cancels the retries of a retired light` (check that no timer is left, as the other tests do)
  - `a retired light that the manager never turned on is left alone` (the existing test keeps passing)
  - `an on that is still in flight when the light is detached ends with the light off` (hold the
    `set({ on: true })` of the fake open, detach, then release it; the last state must be off). If this
    fails, the retire job must wait for the command in flight before it sends its own, and the fix goes
    into this task.
- [ ] **Step 2: Run** `pnpm exec vitest run packages/core/src/light/runner.test.ts`. Expected: the new tests
  fail, the old ones pass.
- [ ] **Step 3: Implement** the job collection, the retry table, the reaction to `printerConnected`, the
  end conditions of Intended behaviour 5, and a way to end the jobs of one printer (for example
  `runner.dropPrinter(printerId)`). Keep `detach(lightId): Promise<void>` returning after the first attempt.
- [ ] **Step 4: Run** the same command. Expected: PASS. Then `pnpm exec vitest run packages/core`.
  Expected: PASS.
- [ ] **Step 5: Commit** `fix(core): keep switching off a changed light until it is off`.

### Task 2: The service and the warning

**Delegate:** sonnet. The shape is set by Task 1; the work is wiring and one test per rule.

**Files:**
- Modify: `packages/core/src/light/service.ts`, and `runner.ts` for what the service needs to read
- Test: `packages/core/src/light/service.test.ts`

- [ ] **Step 1: Ask first** if the owner has not answered questions 1 and 2 in the issue. Task 1 does not
  depend on them; this task does.
- [ ] **Step 2: Failing tests** in `service.test.ts`, using `Store`, `setup` and the fake drivers there:
  - `changing the pin of a light while its printer is offline switches the old pin off when the printer
    connects`: make the old pin's driver fail, start a lease so the pin was on, change the descriptor,
    reload, then announce the printer ready through `hooks.printerUpdated` (the way the test at line 369
    does). Expected: the old pin ends up off.
  - `removing a printer ends the retries of its lights` (`hooks.printerRemoved`).
  - If question 1 is (a): `a light that cannot be switched off for 3 minutes after a change raises the
    stuck warning under its old name, and closes it when the switch off works`, and
    `a warning held by a retire job survives a reload` (the new light of the same name is healthy).
- [ ] **Step 3: Run** `pnpm exec vitest run packages/core/src/light/service.test.ts`. Expected: FAIL.
- [ ] **Step 4: Implement.** The `printerRemoved` tap calls `runner.dropPrinter(id)` besides `reload()`.
  If question 1 is (a), report the job's stuck state through `farm.setLightStuck` and let
  `#syncStuckWarnings` count a retiring light as stuck.
- [ ] **Step 5: Run** `pnpm exec vitest run packages/core packages/api/src/camera-light.e2e.test.ts`.
  Expected: PASS. Then `pnpm check`. Expected: it passes.
- [ ] **Step 6: Commit** `fix(core): follow a changed light's switch off through reloads and reconnects`.

### Task 3: Spec

**Delegate:** haiku. One short edit.

- [ ] **Step 1:** In the camera light spec, section 9, add what happens when a light is changed or removed
  while it may be on: the switch off is retried on the same schedule as an automatic "off" until it works,
  the light is gone, or the printer is gone; and, if question 1 is (a), the warning. Link the owner's
  answers in "Rulings" below. Keep the new text to a short paragraph.
- [ ] **Step 2:** Run `pnpm lint`. Commit `docs(spec): say how a changed light is switched off`.

### Review Focus (Phase 1)

- A retire job and a new track of the same light id touching the same pin: the old job's "off" must not
  switch off a pin that the new light has just switched on for a lease. Say in the pull request what the
  code does when the old and the new light name the same pin (rename of `Head` to `Top` with the same
  `case_light`). If it cannot tell, ask in the issue.
- Timers left behind after `stop()` or after the job ends.
- A job that never ends: a printer removed from the farm, a device that answers "not found", a light that
  was `leftAlone`.
- The stuck warning closing too early, or never (question 1).
- A change to the `LightRunner` interface that the service or API needs but the plan does not list.

---

## Phase 2: Start-up reloads and forgotten modes (tails 4 and 7)

### What happens: tail 4, reloads at start

`startLights` runs inside `buildApp` (`packages/api/src/app.ts`, line 268), and `farm.start()` runs after
that, in `packages/api/src/main.ts` (line 162). So when the light service starts, the farm has no printers.
`farm.start()` then opens the stored printers one by one, and each one fires `hooks.printerUpdated`.

For a printer the service has not seen, or one whose profile changed, `LightService.#seen`
(`service.ts`, line 460) calls `reload()`. `reload()` (line 222) joins a reload that is queued and has not
started. A reload that is already running does not count: the next request queues a new one. A reload reads
every descriptor, every shared light, every profile, and the settings for every light.

Measured with the service's own test setup (a store whose reads take a few ticks, six printers announced
one after the other): when the printers arrive faster than a reload takes, the reads are merged and the
service reads 3 times in all (the start, one reload for the first printer, one for the rest). When each
printer arrives after the previous reload has begun, the service reads 8 times: one for the start, one
full reload for each of the six printers and one asked for at the end.
The cost grows with the number of printers twice: more reloads, and each one is bigger.

### Intended behaviour: tail 4

1. Reloads asked for by printers (a new printer, a changed profile) are collected and run as one. A short
   quiet window starts when the first one is asked for. All printers announced inside it, and while a
   reload is running, are served by one reload that runs after the window ends. Use the `Scheduler` the
   service already has; the window is an internal constant (start with 250 ms). It is a pure speed measure
   and changes no rule of the spec.
2. Reloads asked for by the API (a light or a setting changed, `deps.lights.reload()` in
   `packages/api/src/routes/lights.ts` and `startLights`) stay immediate. The route replies after the
   reload and must see its own change.
3. `runner.printerConnected(printerId)` for a printer that waited for a reload still runs after the reload
   that covers it, once per printer.
4. A printer that appears while a reload is running is covered by the reload that follows, not skipped.
5. The order in `main.ts` does not change.

Acceptance in numbers: with the store of the measurement above, `N` printers announced one after another,
each less than the quiet window after the previous one, cause exactly one read of the descriptors after
the one made at `start()`. Printers announced with a gap longer than the window may cause one reload each;
that is fine.

### What happens: tail 7b, modes in memory

`LightService.start` copies every stored manual mode into the engine (`engine.setMode`, line 190). The
database deletes a printer's modes through a foreign key cascade when the printer is deleted, but the
engine is not told. `#forgetModes` (`service.ts`, line 557) reads the stored modes, which no longer
include the deleted printer's, so it never sees them. Its own rule also keeps modes of printers it does not
know, on purpose: at start the farm has no printers yet, and the modes of printers that load later must
survive. The engine's `modes` map (and `endedAt`) keep these entries until the process restarts.
Measured: after `hooks.printerRemoved` and a reload, `engine.mode('mittens:Head')` still answers `on`.

It has no visible effect today, because printer ids are UUIDs and a light that is not in the service's list
is not shown. It is a small leak that grows with every printer deleted after a manual mode was set.
`#ready` also keeps the removed printer's id.

### Intended behaviour: tail 7b

On `hooks.printerRemoved`, the service drops the engine's modes (and the "off grace" memory) for the removed
printer's own lights, and its entry in `#ready`. It does not guess from "unknown printer", because that is
wrong during start. The engine gets a small, general way to do it, for example `forget(lightIds)` and a
list of the lights that have a mode, named by what they do and not by who calls them. Shared lights are
unchanged: `#forgetModes` already handles a deleted shared light, because it knows the records.

### What happens: tail 7a, a disabled light

A light is disabled by a descriptor with `disabled: true` on a later layer. `resolveLights` leaves it out,
so it is not in `#lights`, and `#forgetModes` treats it like a removed one: it saves mode `auto` for it and
drops it from the engine (service test at line 412 covers the removed case; the disabled case runs through
the same code). The comment on `#forgetModes` names this choice: "so a light added again later starts in
auto rather than in a forgotten 'on'". The spec does not say whether that holds for a disabled light, so
this is question 3.

### Intended behaviour: tail 7a

- If the owner picks (a): nothing changes in behaviour. The phase adds a test named
  `the manual mode of a disabled light is forgotten, so enabling it again starts in auto` and one sentence
  to the spec, section 5.
- If the owner picks (b): a light that is disabled keeps its stored mode and its engine mode, but does
  nothing while disabled (it is not driven, not listed and holds no leases). When it is enabled again its
  mode applies again, and a manual "on" is sent. `#forgetModes` must be able to tell "disabled" from
  "gone"; `resolveLights` today drops disabled lights, so either it also reports them or the service asks
  the layers directly. Deleting the descriptor still forgets the mode.

### Task 4: Collect the reloads that printers ask for

**Delegate:** strong. A timer that coalesces and a queue that must not lose a printer.

**Files:**
- Modify: `packages/core/src/light/service.ts`
- Test: `packages/core/src/light/service.test.ts`

- [ ] **Step 1: Failing tests** (same file, with a `Store` whose `descriptors()` counts its calls and yields
  a few ticks; `scheduler.advance` moves time):
  - `printers announced one after another inside the quiet window cause one reload`
  - `a printer announced while a reload runs is covered by the next reload`
  - `a reload the API asks for does not wait for the quiet window`
  - `printerConnected runs once per connected printer, after the reload that covers it`
  - Reproduce the measurement first: write the six-printer version without the window and keep the
    count it prints in the pull request, before and after.
- [ ] **Step 2: Run** `pnpm exec vitest run packages/core/src/light/service.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** in `#seen` and a small helper. `reload()` itself keeps its behaviour for the API.
  Tests that announce a printer and expect lights at once (line 369) advance the scheduler by the window;
  list each such test in the pull request.
- [ ] **Step 4: Run** the same command, then `pnpm exec vitest run packages/core packages/api`. Expected:
  PASS.
- [ ] **Step 5: Commit** `perf(core): run one light reload for printers that start together`.

### Task 5: Forget the modes of a removed printer

**Delegate:** sonnet.

**Files:**
- Modify: `packages/core/src/light/engine.ts`, `packages/core/src/light/service.ts`
- Test: `packages/core/src/light/engine.test.ts`, `packages/core/src/light/service.test.ts`

- [ ] **Step 1: Failing tests:**
  - engine: `forgetting a light drops its manual mode and its off grace`
  - service: `the engine keeps no mode for a printer that was removed` (set a mode, empty the store as the
    cascade does, fire `printerRemoved`, check the engine's list of lights with a mode)
  - service: `a start before the printers load keeps every stored mode` (the existing test at line 421
    keeps passing)
- [ ] **Step 2: Run** `pnpm exec vitest run packages/core/src/light/engine.test.ts packages/core/src/light/service.test.ts`.
  Expected: FAIL.
- [ ] **Step 3: Implement** the engine method and the call from the `printerRemoved` tap (which Phase 1
  changed to call `runner.dropPrinter`; keep that call).
- [ ] **Step 4: Run** the same command and `pnpm check`. Expected: PASS.
- [ ] **Step 5: Commit** `fix(core): forget the manual modes of a removed printer's lights`.

### Task 6: The disabled light

**Delegate:** sonnet for (a), strong for (b).

- [ ] **Step 1: Ask first** if the owner has not answered question 3 in the issue.
- [ ] **Step 2:** For (a): add the test named in Intended behaviour and the sentence to the spec, section 5
  (`docs(spec): ...`). For (b): add failing tests `a disabled light keeps its manual mode and gets it back
  when enabled`, `deleting the descriptor still forgets the mode`, `a disabled light holds no lease and is
  not listed`, then implement.
- [ ] **Step 3: Run** `pnpm exec vitest run packages/core/src/light/service.test.ts`, then `pnpm check`.
  Expected: PASS.
- [ ] **Step 4: Commit** `test(core): pin the mode of a disabled light` for (a), or `feat(core): keep the
  manual mode of a disabled light` for (b).

### Review Focus (Phase 2)

- A printer that is never reloaded because it arrived at the wrong moment (during a running reload, or on
  the edge of the window).
- The window slowing down something a person waits for: only printer-triggered reloads wait; routes must
  not.
- `printerConnected` called before the reload that covers its printer, so a light is judged against old
  descriptors.
- Dropping a mode for a printer that is only not loaded yet (the start case).
- For (b): a stored mode applied to a light that comes back with another kind.

---

## Phase 3: A bounded wait and a clear "not found" (tails 3 and 6)

### What happens: tail 3, no overall timeout

`withCameraLight` (`packages/core/src/light/camera-light.ts`, line 52) opens a lease for the server, waits
until every light wanted on has been on for its turn-on delay or has failed (`deps.waitReady(lightIds)`,
line 81), runs the action and releases the lease. `waitReady` in the runner accepts an `AbortSignal`, but
the helper never passes one.

Today the wait ends because the runner gives up: a failed "on" is tried once more after 5 seconds
(`ON_RETRY_MS`), and each command is limited by the Moonraker request timeout (10 seconds, the adapter's
`requestTimeoutMs`). That is about 25 seconds in the worst case. Nothing in the helper itself ends the
wait: if a driver never answers, or a wait condition is never met, the picture never comes.

There is a second gap. If `waitReady` rejects, the helper releases the lease and rethrows, and the action
never runs (test `the lease is released when waitReady rejects`). The spec, section 9, says "A dark picture
beats none, so an automatic picture is taken anyway".

### Intended behaviour: tail 3

1. `withCameraLight` limits the time from opening the lease until the action may start. When the limit
   passes it stops waiting, runs the action and returns `lightFailed: true`. The limit is the longest
   turn-on delay among the camera's lights plus the allowance from question 4. The timer is a `Scheduler`
   timer, cancelled when the wait ends first.
2. The lease keeps being renewed while the action runs, as today, and is released when the action ends.
   A light that comes on late during the action stays on until the lease ends.
3. Any rejection of `waitReady`, not only the timeout, runs the action with `lightFailed: true`. The old
   test changes to say so; list that change in the pull request as a departure the spec asks for.
4. The action itself is not limited: it belongs to the caller.

### What happens: tail 6, no power or WLED component

Moonraker answers `machine.device_power.devices` and `machine.wled.strips` only when the `power` and `wled`
components are configured. The adapter knows the components from `server.info` (`#components`,
`adapter.ts` line 234, set at line 732). `lightCandidates` (line 344) checks them and answers `null` lists.
The light port the drivers use does not: `#lightPort.devices` and `strips` (line 367) call
`#readDevices` and `#readStrips` straight away.

So for a light of kind `moonraker_power` or `moonraker_wled`, `powerDriver.set` and `stripDriver.set`
(`light-driver.ts`, lines 148 and 166) ask for the list first, and Moonraker answers "Method not found"
(JSON-RPC error -32601). That is a plain error. The runner treats a plain error as a failure to retry; only
`LightMissingError` (`LightNotFoundError` in the adapter) means "not on the device, do not retry".

Example: Whiskers's Moonraker has no `power` component, and a model says light `Lamp` is the power device
`frame_lamp`. The first lease tries "on", gets "Method not found", retries after 5 seconds and marks the
light "not responding". Since the "on" went out, the manager believes the light may be on, so when the
lease ends it tries "off", gets the same error and retries every minute. After 3 minutes Whiskers gets
"Could not switch the light off" for a light that does not exist. With `LightMissingError` the light is
"not responding" with a clear reason and nothing is retried.

### Intended behaviour: tail 6

1. For a power device or a strip, when the adapter knows the components and the needed one is missing, both
   `read()` and `set()` reject with `LightNotFoundError` (the wording follows question 5), without sending
   `machine.device_power.devices` or `machine.wled.strips`.
2. When the adapter does not know the components yet (never connected, Klipper not ready since start), the
   behaviour is as today: a plain "Not connected" style failure that the runner retries. "Missing" and
   "not known yet" are different answers; `#components` needs a "not known" state (for example `null`) in
   place of the empty list it starts as. An empty list that came from a real `server.info` is "known and
   missing".
3. Components that are present behave as today, including a name Moonraker lists no device for
   (`LightNotFoundError`, existing test at line 240).
4. The write guard and `READ_ONLY_METHODS` do not change.

### Task 7: The overall timeout of `withCameraLight`

**Delegate:** sonnet.

**Files:**
- Modify: `packages/core/src/light/camera-light.ts`, and `service.ts` (`cameraLightDeps`) if the turn-on
  delay must come from the service
- Test: `packages/core/src/light/camera-light.test.ts`

- [ ] **Step 1: Ask first** if the owner has not answered question 4 in the issue.
- [ ] **Step 2: Failing tests** (the file has its own `FakeDeps` and `FakeScheduler`):
  - `a wait that never ends is cut off at the limit, the action runs and lightFailed is true`
  - `the limit is the longest turn-on delay plus the allowance` (two lights with different delays)
  - `the lease is renewed and then released after the timeout` and `no timer is left behind`
  - `a wait that ends before the limit cancels the timer`
  - change `the lease is released when waitReady rejects` to expect the action to run and `lightFailed`
    true
- [ ] **Step 3: Run** `pnpm exec vitest run packages/core/src/light/camera-light.test.ts`. Expected: FAIL.
- [ ] **Step 4: Implement** with an `AbortController` aborted from a `deps.schedule.after(...)` timer, and
  catch the rejection of `waitReady`.
- [ ] **Step 5: Run** the same command, then
  `pnpm exec vitest run packages/core packages/api/src/camera-light.e2e.test.ts`. Expected: PASS. Then
  `pnpm check`.
- [ ] **Step 6: Commit** `fix(core): stop waiting for a camera light after a limit`.
- [ ] **Step 7:** Add the limit to the camera light spec, section 4.5, in one sentence, and commit
  `docs(spec): give the picture helper a limit`.

### Task 8: A clear "not found" without the component

**Delegate:** sonnet.

**Files:**
- Modify: `packages/adapter-moonraker/src/adapter.ts`, `packages/adapter-moonraker/src/light-driver.ts`
- Test: `packages/adapter-moonraker/src/light-driver.test.ts`

- [ ] **Step 1: Ask first** if the owner has not answered question 5 in the issue.
- [ ] **Step 2: Failing tests** (use `ready({ pins: { case_light: { pwm: false } } })`, a simulator
  without devices or strips, as the test at line 121 does):
  - `a power device on a Moonraker without the power component is "not found", and nothing is requested`
    (`set` and `read` reject with `LightMissingError`; `sim.received` has no
    `machine.device_power.devices`)
  - the same for a strip and the `wled` component
  - `before the adapter knows its components the failure is a plain one` (an adapter that was never
    started: `set` rejects, and the rejection is not a `LightMissingError`)
  - keep `a pin the printer lacks rejects with "not found on this printer"`
- [ ] **Step 3: Run** `pnpm exec vitest run packages/adapter-moonraker/src/light-driver.test.ts`.
  Expected: FAIL.
- [ ] **Step 4: Implement** the check in the port (`devices`, `strips`, and the two `powerDevice` and
  `wledStrip` paths), or in the drivers, and the "not known" state.
- [ ] **Step 5: Run** `pnpm exec vitest run packages/adapter-moonraker packages/core/src/light` and
  `pnpm check`. Expected: PASS. The runner already stops retrying on `LightMissingError` (existing
  runner tests), so no new runner test is needed.
- [ ] **Step 6: Commit** `fix(adapter-moonraker): say "not found" when the printer has no power or wled`.

### Review Focus (Phase 3)

- A limit that cuts off a light with a long turn-on delay (the setting allows up to 60 seconds).
- The action running twice, or a lease released while the action still runs.
- A timer that outlives the call.
- "Missing" decided from a component list that is empty only because Klipper has not been ready yet.
- A change to the write guard or to `READ_ONLY_METHODS`; there should be none.

---

## Self-review

- Every tail has a location, a phase and a test that fails first.
- The pull requests do not collide except where noted: Phase 1 and 2 share `service.ts` and are ordered;
  Phase 3 touches `camera-light.ts` and the Moonraker adapter, which the other phases do not.
- Open choices are all under "Questions for the owner"; none is decided by this file.
- Not covered, on purpose: the web tails 2 and 5; a restart-proof retire (question 2); whether two lights
  on the same pin should know about each other; limiting the picture action itself.

## Rulings

The owner's answers are the ones under "Questions for the owner"; nothing was asked in the issues. The
rulings below were made while building Phases 1 and 3 from main at `d7541a1`, where the light code was as
this file describes, apart from what follows.

### Phase 1

- **G-code can wait 20 minutes.** Since #129 a pin, LED or macro command waits up to `gcodeTimeoutMs`
  behind Klipper's queue. Intended behaviour 7 would then hold a reload, and the route behind it, for as
  long as the printer heats its bed. `detach` waits 10 seconds at most for the first attempt, which goes on
  in the background. A new light's "on" may then go out before the old "off" is answered. Klipper runs G-code
  in the order it was sent; power and WLED calls have no such order, but they are not held up by the queue.
- **The same pin under a new name.** Review Focus, first point: `attach` ends a retire job on the same device
  (same kind, params and driving printer), and the new light inherits `mayBeOn`. The old "off" cannot put out
  the new light, and the new light still switches the pin off when nobody needs it. One gap stays: an "on" still in Klipper's
  queue at the moment of the rename lands after the new light has read the pin as off, and nobody owes the
  "off" until the next lease. Two lights that run on one pin at the same time remain out of scope.
- **A printer removed.** The `printerRemoved` tap reloads first and calls `dropPrinter` after, because the
  reload itself retires the printer's own lights. `dropPrinter` ends the jobs driven through that printer; a
  light with no driving printer (WLED over HTTP) ends when the last of its printers is gone.
- **One check for the warning.** The service decides the warning from running and retired lights together,
  also on a health change, so a healthy new light of the same name does not close a retire job's warning.
- **A stuck light that is changed.** The job takes over the failure time and the stuck state of the light it
  replaces, so the warning stays open instead of closing and notifying again 3 minutes later.

### Phase 2

- **A window that restarts.** The quiet window starts again with every printer that asks, so printers that
  arrive less than 250 ms apart share one reload however many there are; that is what the acceptance in numbers
  asks for. Printers that keep arriving faster than that hold the reload back until they stop, which a farm's
  start does not do for long. Measured with the service test's slow store and six printers 100 ms apart: 7 reads
  of the descriptors before, 2 after (the start and one reload).
- **A printer that connects while it waits.** It is checked by `printerConnected` after the reload that covers
  it, and only if it is still ready then. A printer already known that connects is checked at once, as before.
- **Forgetting a removed printer's lights** also drops them from the leases that held them, so a lease that runs
  out later does not write a new off grace for a light that no longer exists. The lights are the printer's own
  lights known before the reload, and every light with a mode whose id starts with the printer's id; shared
  lights are left to `#forgetModes`.

### Phase 3

- **The limit and #129.** Since #129 a pin, LED or macro command may wait 20 minutes behind Klipper's queue,
  so the "about 25 seconds" under tail 3 and question 4 holds only for Moonraker's power and WLED calls. The two
  limits sit on different layers: `gcodeTimeoutMs` bounds a command, the new limit bounds a picture's wait.
  The abort stops `waitReady` and nothing else, so #129 keeps working: while the bed heats, the picture comes
  after the turn-on delay plus 30 seconds, dark and marked `lightFailed`, and the command stays in the queue.
  The light then comes on late and goes off with the lease.
- **Where the delay comes from.** Only the runner holds a light's tuning, so `CameraLightDeps` gets
  `onDelayS(lightId)` through a new `runner.onDelayS`.
- **The check for a missing component** is in the port: `devices` and `strips` answer null, and the drivers
  turn that into `LightNotFoundError`. `powerDevice` and `wledStrip` stay as they are, because the drivers
  always ask for the list first.
- **Pins, LEDs and macros before Klipper was ready.** A new adapter, after a printer's address changed, has
  empty lists until Klipper is ready, so a pin looked missing and a retire job ended with the pin still on.
  `objects()` now fails plainly while the components are not known, which goes beyond tail 6. A lease on a
  printer that has been off since the server started therefore retries like one that went offline later,
  including the warning after 3 minutes, instead of showing "not found".
