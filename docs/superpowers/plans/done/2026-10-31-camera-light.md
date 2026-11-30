# Camera light Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Lights that belong to cameras switch on while someone looks at a camera (auto), can be set by hand, and always end up off when nobody looks.

**Architecture:** A pure lease engine in core decides what each light should do; a reconciler turns that into commands through typed drivers (Klipper and Moonraker through the one write guard, WLED over HTTP through its own limited client). Own lights of a printer are described on models, profiles and printers and resolved when used; shared lights are records. The web app holds a lease through one hook wherever a camera is shown.

**Tech Stack:** TypeScript, Fastify, Kysely and PostgreSQL, React with React Aria Components, Lingui, vitest, the Moonraker simulator.

**Spec:** `docs/superpowers/specs/2026-10-31-camera-light-design.md` (called "the spec"; section numbers below are its sections). Main design 4.9.4.

## Global Constraints

- Node 24; run `pnpm check` before every commit. One logical change per commit, conventional format (`CONTRIBUTING.md`), every commit ends with a blank line and `Co-Authored-By: Claude <noreply@anthropic.com>`.
- Write the failing test first. Domain code never reads the system time: take a `Clock` from `@plastic-barrel/core`; the Biome plugin rejects `Date.now()` and `new Date()` in package sources.
- Name work by capability ("a lease on the light of a camera"), never by consumer.
- Every command to a printer goes through the one write guard (`createWriteGuard`). The bed level plan (A16) and the scheduler plan (6.3) create or extend `packages/adapter-moonraker/src/write-guard.ts`; read the file first, extend it, never build a second guard.
- Defaults from the spec, exact: heartbeat 15 s, lease ends after 45 s without a heartbeat, idle limit 5 min (or never), off grace 10 s, turn-on delay 2 s, enforced check every 30 s, light level 100 % white, "Who controls" = Manager only, auto light off at the farm, "on" retried once after 5 s, "off" retried after 10 s, 30 s, 1 min and then every minute, stuck-off warning after 3 min.
- WLED over HTTP: only `POST /json/state` (`on`, `bri` 1-255, optionally one segment with `col`) and `GET /json/state`; private networks only (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`) checked again at connect; no redirects; 3 s timeout; 64 KB reply cap; an environment variable lifts only the address limit.
- Permissions `lights.use`, `lights.control`, `lights.manage` (**Restricted**). New tables and columns get a description through `describeTable`; run `pnpm docs:schema` and commit `docs/schema.md`. Migrations take the next free number on main (R7).
- Both catalogs: every new message gets a Ukrainian text (`pnpm i18n:extract`, `pnpm i18n:check`); the Ukrainian UI keeps the formal «ви».
- No real products, people or private details; examples use cats (Mittens, Whiskers, Socks, Tiger) and cat toys. No Russian anywhere. UI goes through the `better-design` skill and its review rules (ADR 0010); never commit its kits or token files.
- Never connect to a real printer or device in tests or by hand; use the simulator and injected fakes.

## Rulings against main (2026-10-31)

The plan was written before M3 phases 0 to 6 landed. These rulings fit it to main; where a task below
disagrees with a ruling, the ruling wins. Each one says what it costs.

- **R1. One write guard, typed steps.** M3 created `packages/adapter-moonraker/src/write-guard.ts`
  with typed `GcodeStep`s and `stepLine`. Lights extend it rather than adding `light-commands.ts`
  and `lightScript`: `GcodeStep` gains `set_pin` (`pin`, `value`), `set_led` (`led`, `red`, `green`,
  `blue`) and `run_macro` (`macro`); `GuardedPrinter` gains the printer's light names (`pins` with
  their PWM flag, `leds`, `macros`, `devices`, `strips`); `guard.gcode` checks the three new line
  shapes against those names and limits (spec 8); `guard.rpc(method, params, printer?)` allows
  `machine.device_power.post_device` and `machine.wled.post_strip` only with a listed name, `on` or
  `off`, an optional whole `brightness` 1-255 for a strip, and no other keys, and refuses them
  without the printer's names. `printer.gcode.script` stays refused in `rpc`; the adapter gets one
  private path that builds lines with `stepLine`, passes `guard.gcode` and only then sends
  `printer.gcode.script`, which the scheduler's dispatcher (M3 7.4) reuses. Cost: the guard's
  `gcode` now knows lights as well as heaters, and the third `rpc` argument is optional, so a caller
  that forgets it is refused rather than let through.
- **R2. WLED has its own narrow client, not the printer guard.** `packages/adapter-wled` builds its
  two requests from typed fields. It uses `node:http` with a `lookup` that checks every resolved
  address before the socket opens (an IP literal is checked directly), so the check runs at connect
  time and a changed DNS answer cannot pass. Tests inject `resolve` and run a local server with
  `allowPublicAddresses: true`; the address rules are tested on their own. Cost: no `fetch`, so the
  timeout and the 64 KB cap are written by hand.
- **R3. Settings fit the existing types.** There is no boolean or object setting type. `lightAuto`
  is a choice `on`/`off` (default `off`); `lightIdleMin` is an integer 0-720 where 0 means never, as
  `visitIntervalMin` already does; `lightLevel` becomes two settings, `lightBrightnessPct` (1-100,
  default 100) and `lightColour` (text `#rrggbb`, default `#ffffff`). `lightAuto` and
  `lightIdleMin` have the scopes farm, model, profile, printer, user and join both
  `UserSettingKey` and `PrinterSettingKey`; the comment in `settings.ts` that no setting is in both
  chains changes with them, and the ADR of Task 19 records the new `light` scale. `resolveSetting`
  already orders user before printer, so no new resolver is needed beyond `resolveLightSettings`.
  Cost: seven settings instead of six, and a magic 0.
- **R4. Settings keep their routes and permissions.** Catalog light settings on a model, a profile
  or a printer go through the existing override routes (`printers.manage`), farm values through
  `settings.manage`, personal values through the person's own settings. `lights.manage` covers
  lights, descriptors, addresses and candidates. Cost: someone with `printers.manage` but without
  `lights.manage` can switch auto on for a printer; auto only follows leases, so it chooses no
  address.
- **R5. No kiosk flag.** Main has no "kiosk may hold" permission flag (the kiosk plan is not built).
  `lights.use` reaches a kiosk account through its role like any other permission. Cost: none now;
  the kiosk plan adds its flag for `lights.use` when it lands.
- **R6. A light service next to the farm, not inside `farm.ts`.** `farm.ts` is 1 700 lines. The
  engine, the runner and the resolution are wired in `packages/core/src/light/service.ts`
  (`LightService`), composed in `packages/api/src/app.ts` like `ConfigBackups`. It follows printers
  through `hooks.printerUpdated` and `printerRemoved` (connection, cameras) and reaches devices
  through a narrow port the farm implements: `lightDriver(printerId, light)` and
  `lightCandidates(printerId)`. The farm also gets `setLightStuck(printerId, lightName, stuck)`,
  which opens and closes a farm-owned warning `light_stuck_on` the way `bed_out_of_level` works,
  with a notification. Light commands go to the printer log as a new event `light_command`.
  `PrinterView` does not get `lights`: clients read `GET /api/printers/{id}/lights` and follow
  `light.changed`. Core light files live in `packages/core/src/light/`. Cost: one more request on the
  printer page.
- **R7. Numbers on main.** The next migration is `0041` (main ends at `0040`) and the next ADR is
  `0015`; both may be renumbered when parallel branches merge.
- **R8. Nothing takes a server picture yet.** Main has no end-of-print snapshot. `withCameraLight`
  is built and tested, and the end-to-end test calls it; wiring it into a caller is left to the
  feature that takes pictures. Cost: the helper has no production caller in this branch.
- **R9. The environment variable is `PB_ALLOW_PUBLIC_LIGHT_ADDRESSES`, like every other server variable.** Cost: none.

## Review Focus

1. Two clients hold leases and one disappears: the light stays on until the last lease ends (Task 3, Task 12).
2. The manager restarts with a light on and no lease: a manager-owned light is read and switched off when its printer connects; a light kept "together with the printer" is left alone (Task 4, Task 10).
3. A light names a camera the printer no longer has: it lights nothing and shows "no matching camera"; it must not fall back to all cameras (Task 1, Task 3).
4. A printer is offline while leases start or end: the wanted state is applied, and a pending "off", when the connection returns (Task 4).
5. A setting changes while a lease is alive (auto turned off, idle limit shortened, a descriptor changed on the model): the next renewal uses the new value, and a light whose descriptor changed is switched off under the old one (Task 3, Task 10).

---

## File structure

| Path | Responsibility |
|---|---|
| `packages/core/src/light/light.ts` | types, `resolveLights`, wanted-state rule |
| `packages/core/src/light/settings.ts` | the light settings and their resolution |
| `packages/core/src/light/engine.ts` | leases, modes, grace, idle, expiry; no I/O |
| `packages/core/src/light/runner.ts` | turns wanted state into driver calls, retries, warnings |
| `packages/core/src/light/camera-light.ts` | `withCameraLight` |
| `packages/core/src/light/service.ts` | `LightService`: wiring, resolution, the farm port (R6) |
| `packages/adapter-moonraker/src/write-guard.ts` | the typed light steps and RPC checks (R1) |
| `packages/adapter-moonraker/src/light-driver.ts` | Klipper and Moonraker `LightDriver` |
| `packages/adapter-wled/` | WLED over HTTP driver and its network limits |
| `packages/db/src/lights.ts` | descriptors, shared lights, modes |
| `packages/api/src/routes/lights.ts`, `camera-leases.ts` | HTTP |
| `packages/web/src/features/printer/useCameraLight.ts`, `LightControl.tsx` | hook and control |
| `packages/web/src/features/farm/LightsTab.tsx`, `packages/web/src/features/models/LightsBlock.tsx` | settings screens |

---

## Phase 1: Domain (no devices)

### Task 1: Light types and resolution

**Delegate:** sonnet

**Files:** Create `packages/core/src/light.ts`, `light.test.ts`; modify `packages/core/src/index.ts`.

**Interfaces:**
- Produces:
  ```ts
  export type LightKind = 'klipper_pin' | 'klipper_led' | 'klipper_macro' | 'moonraker_power' | 'moonraker_wled' | 'wled_http';
  export type LightMode = 'auto' | 'on' | 'off';
  export type LightControl = 'together' | 'manager' | 'enforced';
  export interface LightLevel { brightnessPct: number; colour: string | null }   // 1-100, '#rrggbb'
  export interface LightTuning { onDelayS: number; offGraceS: number; control: LightControl; level: LightLevel }
  export type LightParams =
    | { pin: string } | { led: string } | { onMacro: string; offMacro: string }
    | { device: string } | { strip: string } | { address: string };
  export interface LightDescriptor { name: string; kind: LightKind; params: LightParams; cameras: string[]; disabled: boolean; tuning: Partial<LightTuning> }
  export interface ResolvedLight { id: string; printerIds: string[]; shared: boolean; name: string; kind: LightKind; params: LightParams; cameras: string[]; tuning: Partial<LightTuning> }
  export function resolveLights(input: { printerId: string; model: LightDescriptor[]; profile: LightDescriptor[]; printer: LightDescriptor[]; shared: SharedLight[] }): ResolvedLight[]
  export function lightsFor(lights: ResolvedLight[], printerId: string, camera: string, cameraNames: string[]): ResolvedLight[]
  ```
  Own light id is `${printerId}:${name}`; a shared light's id is its record id.

- [ ] **Step 1: Write the failing tests:** `a profile light replaces the model's light of the same name`; `a printer light with disabled true removes the light`; `two lights with different names both stay`; `an own light has the printer id in its id`; `lightsFor returns a light with an empty camera list for any camera`; `lightsFor returns only the lights that name the camera`; `a light naming a camera the printer lacks lights nothing` (cameraNames excludes it, result empty, not all cameras); `a shared light serves every printer it lists`.
- [ ] **Step 2: Run** `pnpm vitest run packages/core/src/light.test.ts` and see it fail.
- [ ] **Step 3: Implement** the types, `resolveLights` (merge by name along model, profile, printer; later wins) and `lightsFor`.
- [ ] **Step 4: Run** the same command; expect PASS. `pnpm check`.
- [ ] **Step 5: Commit** `feat(core): describe lights and resolve them along model, profile and printer`.

### Task 2: Light settings

**Delegate:** sonnet

**Files:** Create `packages/core/src/light-settings.ts`, `light-settings.test.ts`; modify `packages/core/src/settings.ts` (definitions and keys), `docs/api` settings docs if they list keys.

**Interfaces:**
- Consumes: the settings definition mechanism and scopes in `settings.ts` (read its `SettingDefinition`, `resolvePrinterSettings`, `SettingScope`; keys keep their scope lists as the existing ones do).
- Produces (R3): setting keys `lightAuto` (choice on/off, scopes farm, model, profile, printer, user, default off), `lightIdleMin` (integer 0-720, 0 means never, same scopes, default 5), `lightOnDelayS` (catalog scopes, default 2), `lightOffGraceS` (catalog, default 10), `lightControl` (catalog, `'manager'`), `lightBrightnessPct` (catalog, 1-100, default 100), `lightColour` (catalog, `#rrggbb`, default `#ffffff`); `resolveLightSettings(printerId, userId | null): ResolvedLightSettings` where `userId` null skips the user level (server pictures).

- [ ] **Step 1: Failing tests:** `lightAuto defaults to false at the farm`; `a user value beats the printer value, both ways`; `with no user the user level is skipped`; `lightIdleMin accepts 0 (never) and 720 and rejects -1 and 721`; `lightBrightnessPct rejects 0 and 101`; `lightColour rejects a colour that is not #rrggbb`; `every definition has a description` (the existing rule).
- [ ] **Step 2: Run** the test; FAIL.
- [ ] **Step 3: Implement** definitions with descriptions (examples where the choice is not obvious) and `resolveLightSettings`.
- [ ] **Step 4: Run** PASS, `pnpm check`.
- [ ] **Step 5: Commit** `feat(core): settings for the camera light`.

### Task 3: The lease engine

**Delegate:** strong. It decides when a light is on; a mistake leaves it burning at night.

**Files:** Create `packages/core/src/light-engine.ts`, `light-engine.test.ts`; modify `index.ts`.

**Interfaces:**
- Consumes: `Clock`, `LightMode`, `LightLevel`, `ResolvedLight` (Task 1).
- Produces:
  ```ts
  export type LeaseHolder = { kind: 'user'; userId: string } | { kind: 'token'; tokenId: string } | { kind: 'system'; purpose: string };
  export interface LeaseRequest { holder: LeaseHolder; lightIds: string[]; auto: boolean; idleLimitS: number | null }
  export interface Lease { id: string; lightIds: string[]; expiresAt: Date; active: boolean }
  export interface WantedLight { on: boolean; level: LightLevel | null; reason: 'lease' | 'grace' | 'mode_on' | 'mode_off' | 'idle' }
  export interface LightEngine {
    openLease(request: LeaseRequest): Lease
    renew(leaseId: string, idleS: number): { alive: boolean; lease: Lease | null }
    release(leaseId: string): void
    setMode(lightId: string, mode: LightMode, level?: LightLevel): void
    mode(lightId: string): { mode: LightMode; level: LightLevel | null }
    wanted(lightId: string, tuning: { offGraceS: number }): WantedLight
    tick(): string[]                      // ids of lights whose wanted state may have changed
    onChange(listener: (lightIds: string[]) => void): () => void
  }
  export function createLightEngine(options: { clock: Clock; ttlS?: number }): LightEngine   // ttlS default 45
  ```
  Rule (spec 4, 5): mode `on` or `off` wins and ignores leases; in `auto` the light is wanted on while any active lease is alive and for `offGraceS` after the last one ends; a lease with `auto: false` is `active: false` and counts for nothing; `renew` ends the lease when `idleS` reaches its `idleLimitS`.

- [ ] **Step 1: Failing tests** (fake clock): `one lease turns the light on`; `two leases: releasing one keeps it on`; `the last release keeps it on for the off grace, then off`; `45 seconds without renew ends the lease`; `renew with idleS past the idle limit ends the lease`; `idleLimitS null never ends by idleness`; `mode off ignores a live lease`; `mode on ignores the absence of leases`; `a lease with auto false never turns anything on`; `setMode back to auto restores lease behaviour`; `a lease on a light that is not asked for does not change it`; `tick reports the light whose lease expired`; `a lease ended by expiry cannot be renewed (alive false)`.
- [ ] **Step 2: Run** the test; FAIL.
- [ ] **Step 3: Implement** `createLightEngine`; leases in a `Map`, all time from the clock.
- [ ] **Step 4: Run** PASS, `pnpm check`.
- [ ] **Step 5: Commit** `feat(core): the camera light lease engine`.

### Task 4: The runner

**Delegate:** strong. It sends the commands, retries them and decides what to do with a light the printer also controls.

**Files:** Create `packages/core/src/light-runner.ts`, `light-runner.test.ts`; modify `index.ts`.

**Interfaces:**
- Consumes: `LightEngine` (Task 3), `ResolvedLight`, `LightTuning`, `Clock`.
- Produces:
  ```ts
  export interface LightState { on: boolean; level: LightLevel | null }
  export interface LightDriver { read(): Promise<LightState | null>; set(state: LightState): Promise<void> }   // read null: cannot be read
  export type LightHealth = 'ok' | 'not_responding' | 'stuck_on';
  export interface LightRunner {
    attach(light: ResolvedLight, driver: LightDriver, tuning: LightTuning): void
    detach(lightId: string): void
    printerConnected(printerId: string): void          // spec 6: switch off a manager-owned light with no lease
    health(lightId: string): LightHealth
    waitReady(lightIds: string[], signal?: AbortSignal): Promise<void>   // the turn-on delay, in full
    onHealth(listener: (lightId: string, health: LightHealth) => void): () => void
  }
  export function createLightRunner(options: { engine: LightEngine; clock: Clock; schedule: Scheduler; log: (event: LightLogEvent) => void }): LightRunner
  ```
  `Scheduler` is a small injected timer interface (`after(ms, fn): () => void`), so tests need no real time; "enforced" polling uses it.

- [ ] **Step 1: Failing tests** against a fake driver: `a lease starts: the driver is set on`; `the last lease and the grace end: set off`; `together: a light already on at the start of a lease is not set and not turned off afterwards`; `together: a light off at the start is turned on and off again`; `together: an unreadable light counts as off`; `together: a change by the printer during a lease is left alone`; `manager: the light is off after the last lease whatever it was before`; `enforced: a light found on with no lease is set off at the next check`; `enforced checks every 30 seconds`; `on fails: one retry after 5 s, then health not_responding`; `off fails: retries at 10 s, 30 s, 1 min, then every minute`; `off failing for 3 minutes sets stuck_on and clears when it works`; `manual mode on: no retry storm and no change from leases`; `a pending off is sent when printerConnected is called`; `printerConnected switches off a manager-owned light with no lease and leaves a together light`; `waitReady resolves only after onDelayS`; `every command is logged with its holder`.
- [ ] **Step 2: Run** the test; FAIL.
- [ ] **Step 3: Implement** `createLightRunner`: reacts to `engine.onChange`, compares `engine.wanted` with the last known state, calls the driver, owns the backoff table from Global Constraints.
- [ ] **Step 4: Run** PASS, `pnpm check`.
- [ ] **Step 5: Commit** `feat(core): switch lights from the lease engine with retries and the three control modes`.

### Task 5: Pictures the server takes

**Delegate:** sonnet

**Files:** Create `packages/core/src/camera-light.ts`, `camera-light.test.ts`; modify `index.ts`.

**Interfaces:**
- Consumes: `LightEngine`, `LightRunner`, `lightsFor`, `resolveLightSettings` (user level skipped).
- Produces: `withCameraLight<T>(deps, request: { printerId: string; camera: string; purpose: string }, action: () => Promise<T>): Promise<{ result: T; lightFailed: boolean }>`.

- [ ] **Step 1: Failing tests:** `takes a system lease, waits the turn-on delay, runs the action, releases`; `manual mode runs the action at once`; `auto off at the printer runs the action at once`; `a failing light still runs the action and says lightFailed`; `the lease is released when the action throws`; `uses the printer settings, not a user's`.
- [ ] **Step 2: Run** FAIL. **Step 3: Implement.** **Step 4: Run** PASS, `pnpm check`.
- [ ] **Step 5: Commit** `feat(core): a helper that lights a camera for the server's own pictures`.

---

## Phase 2: Printers and devices

### Task 6: Write guard rules for lights

**Delegate:** strong. The guard decides what may reach a printer.

**Files:** Modify `packages/adapter-moonraker/src/write-guard.ts`, `write-guard.test.ts`, `index.ts` (R1). No `light-commands.ts`.

**Interfaces:**
- Consumes: the light names of Task 7, M3's `GcodeStep`, `stepLine`, `GuardedPrinter`, `WriteGuard`.
- Produces:
  ```ts
  export type GcodeStep = /* M3's three */
    | { kind: 'set_pin'; pin: string; value: number }
    | { kind: 'set_led'; led: string; red: number; green: number; blue: number }
    | { kind: 'run_macro'; macro: string };
  export interface PrinterLightNames { pins: Record<string, { pwm: boolean }>; leds: string[]; macros: string[]; devices: string[]; strips: string[] }
  export interface GuardedPrinter { heaters: ...; lights?: PrinterLightNames }
  rpc(method: string, params: unknown, printer?: GuardedPrinter): void
  ```
  `set_pin` → `SET_PIN PIN=<name> VALUE=<v>`; `set_led` → `SET_LED LED=<name> RED=<r> GREEN=<g> BLUE=<b> SYNC=0`; `run_macro` → the bare macro name. Power devices and strips go through `rpc` with `machine.device_power.post_device` (`device`, `action`) and `machine.wled.post_strip` (`strip`, `action`, optional `brightness`).

- [ ] **Step 1: Failing tests:** `SET_PIN for a listed pin with 0.4 passes`; `a non-PWM pin refuses 0.4`; `a pin the printer never listed is refused`; `a name with a space or a semicolon is refused`; `value NaN, -0.1 and 1.1 are refused`; `SET_LED must end with SYNC=0`; `an LED value above 1 is refused`; `a macro not listed is refused; a listed macro with parameters is refused`; `toggle is refused`; `a power device not in the printer's list is refused`; `post_device without the printer's names is refused`; `strip brightness 0, 256 and 12.5 are refused`; `an unknown key on post_strip is refused`; `M112, SAVE_CONFIG and RESTART never pass, even when listed as a macro`; `printer.gcode.script is still refused in rpc`.
- [ ] **Step 2: Run** FAIL. **Step 3: Implement.** **Step 4: Run** PASS, `pnpm check`.
- [ ] **Step 5: Commit** `feat(adapter-moonraker): let the write guard pass light commands and nothing else`.

### Task 7: Discovery of light candidates (read-only)

**Delegate:** sonnet

**Files:** Modify `packages/adapter-moonraker/src/adapter.ts` (add `machine.device_power.devices`, `machine.wled.strips` to `READ_ONLY_METHODS`), `normalize.ts`, `packages/core/src/adapter.ts` (`lightCandidates(): Promise<LightCandidates>` on `PrinterAdapter`), `packages/moonraker-sim/src/sim.ts`, tests; every fake adapter gets a stub.

**Interfaces:**
- Produces: `interface LightCandidates { pins: { name: string; pwm: boolean }[]; leds: string[]; macros: string[]; devices: { name: string; type: string; lockedWhilePrinting: boolean }[]; strips: string[] }`; null lists when the printer lacks the part (no `[power]`, no `[wled]`).

- [ ] **Step 1: Failing tests:** `lists output_pin, pwm_tool, led, neopixel and dotstar sections`; `lists gcode_macro names`; `power devices carry type and locked_while_printing`; `a Moonraker without the power component gives an empty list, not an error`; `the new methods are in READ_ONLY_METHODS`; `the simulator serves devices and strips`.
- [ ] **Step 2: Run** FAIL. **Step 3: Implement** with the simulator support. **Step 4: Run** PASS, `pnpm check`.
- [ ] **Step 5: Commit** `feat(adapter-moonraker): read what a printer could use as a light`.

### Task 8: Klipper and Moonraker light driver

**Delegate:** strong. It sends commands to printers.

**Files:** Create `packages/adapter-moonraker/src/light-driver.ts`, `light-driver.test.ts`; modify `packages/core/src/adapter.ts` (`lightDriver(light: ResolvedLight): LightDriver | null` on `PrinterAdapter`), `adapter.ts`, `packages/moonraker-sim/src/sim.ts` (`SET_PIN`, `SET_LED`, macro calls, `post_device`, `post_strip`, a controllable light delay and failure), tests.

**Interfaces:**
- Consumes: the light steps and `rpc` checks of Task 6 (R1), `LightDriver`, `LightState` (Task 4), `ResolvedLight` (Task 1). Commands go through one private adapter path: steps → `stepLine` → `guard.gcode` → `printer.gcode.script`; power and strip calls → `guard.rpc` with the printer's names.
- Produces: `read()` uses `printer.objects.query` (`output_pin <name>.value`, LED `color_data`, `device_power` status) and returns null for a macro; `set()` goes only through the guard, using the light's level (brightness maps 1-100 % to 0-1 for a PWM pin and LED, and 1-255 for a strip; kinds without brightness ignore it).

- [ ] **Step 1: Failing tests** against the simulator: `a pin set on writes SET_PIN VALUE=1 and nothing else`; `a PWM pin at 40 % writes VALUE=0.4`; `a non-PWM pin ignores brightness`; `an LED at 60 % white writes RED=0.6 GREEN=0.6 BLUE=0.6 SYNC=0`; `a macro light calls the on macro and the off macro`; `a power device uses on and off, never toggle`; `a strip at 50 % sends brightness 128 with on`; `read returns on for a pin with value above 0`; `read of a macro light is null`; `Moonraker refusing a locked device rejects with its message`; `a pin the printer lacks rejects with "not found on this printer"`; `sim.sentScripts shows no other line`.
- [ ] **Step 2: Run** FAIL. **Step 3: Implement.** **Step 4: Run** PASS, `pnpm check`.
- [ ] **Step 5: Commit** `feat(adapter-moonraker): switch Klipper pins, LEDs, macros, power devices and WLED strips`.

### Task 9: WLED over HTTP

**Delegate:** strong. The first request the manager sends to an address someone typed.

**Files:** Create the package `packages/adapter-wled` (`package.json`, `tsconfig.json` like the other adapters, registered in the workspace), `src/wled-driver.ts`, `src/network-limits.ts`, `src/index.ts`, tests.

**Interfaces:**
- Consumes: `LightDriver`, `LightState` (Task 4).
- Produces:
  ```ts
  export interface WledOptions { fetch?: typeof fetch; resolve?: (host: string) => Promise<string[]>; allowPublicAddresses?: boolean }   // allowPublicAddresses comes from the environment variable only
  export function createWledDriver(address: string, options?: WledOptions): LightDriver
  export function assertAllowedAddress(address: string, options?: WledOptions): Promise<void>   // throws WledAddressRefused
  ```
  The environment variable is `PB_ALLOW_PUBLIC_LIGHT_ADDRESSES`; read it once in the server's start-up code (Task 10), not in the driver.

- [ ] **Step 1: Failing tests** with an injected `fetch` and `resolve`: `set on sends POST /json/state with on and bri only`; `a colour adds one segment with col and nothing else`; `bri below 1 and above 255 are clamped by the level rules, not sent raw`; `read parses GET /json/state`; `192.168.1.20, 10.0.0.5 and 172.16.0.9 are allowed`; `8.8.8.8, 127.0.0.1, 169.254.169.254 and ::1 are refused`; `a name that resolves to a public address is refused`; `a name that resolved privately at save but publicly at connect is refused`; `a redirect response is not followed`; `a request over 3 s is aborted`; `a reply over 64 KB is dropped and rejects`; `allowPublicAddresses true allows a public address`; `no other path or method can be produced`.
- [ ] **Step 2: Run** FAIL. **Step 3: Implement** with `redirect: 'manual'`, an `AbortSignal.timeout(3000)` and a streaming size cap. **Step 4: Run** PASS, `pnpm check`.
- [ ] **Step 5: Commit** `feat(adapter-wled): drive WLED over HTTP inside strict network limits`.

---

## Phase 3: Data, farm and API

### Task 10: Storage and farm wiring

**Delegate:** strong. This connects the engine to every printer's devices and decides what happens at start-up.

**Files:** Create `packages/db/src/migrations/0041-lights.ts`, `packages/db/src/lights.ts`, `lights.test.ts`, `packages/core/src/light/service.ts`, `service.test.ts`; modify `packages/db/src/migrations.ts`, `packages/core/src/farm.ts` (the light port and `setLightStuck`, R6), `health.ts` (`light_stuck_on`, `light_command`), `hooks.ts` (hook `lightChanged`), `packages/api/src/app.ts`, `main.ts`, `docs/schema.md`.

**Interfaces:**
- Consumes: Tasks 1-5, 8, 9.
- Produces: tables for descriptors (owner kind `model | profile | printer`, owner id, name, kind, params JSON, cameras, disabled, tuning JSON), shared lights (id, name, kind, params, cameras, tuning, driving printer id or null) with a link table to printers, and the saved mode and level per light id; `LightService` (R6) owns one `LightEngine` and one `LightRunner`, creates a driver per resolved light (the farm port's `lightDriver` for Klipper and Moonraker kinds, `createWledDriver` for `wled_http`), re-resolves lights when descriptors change (a light whose descriptor changed is set off under the old one first), and calls `runner.printerConnected` when `printerUpdated` shows a printer newly connected. It exposes `openCameraLease`, `renewCameraLease`, `releaseCameraLease`, `setLightMode`, `lightsOf(printerId)`, `lightCandidates(printerId)`. The start-up code reads the environment variable once.

- [ ] **Step 1: Failing tests:** `descriptors round-trip per owner`; `a shared light keeps its printers`; `the mode survives a restart, leases do not`; `a light is off after start-up when the manager owns it and nobody holds a lease`; `a together light is left on after start-up`; `changing the model's pin switches the old pin off and uses the new`; `a descriptor that names a missing camera shows "no matching camera"`; `a printer that is offline keeps a pending off and sends it on connect`; every new table has a description.
- [ ] **Step 2: Run** FAIL. **Step 3: Implement** migration (with `describeTable`), repository and farm wiring; run `pnpm docs:schema`. **Step 4: Run** PASS, `pnpm check`.
- [ ] **Step 5: Commit** `feat: store lights and run them in the farm`.

### Task 11: Permissions

**Delegate:** sonnet

**Files:** Modify `packages/core/src/builtin-roles.ts` (operator gets `lights.use` and `lights.control`; viewer gets `lights.use`), `packages/api/src/permissions.ts`, `packages/web/src/features/access/permissions.ts` (labels and hints), `docs/api/permissions.md`, tests. No kiosk flag (R5).

**Interfaces:** Produces the three permissions with English and Ukrainian labels and hints; `lights.manage` is Restricted (documented next to `users.manage`); `admin` holds them through `is_admin`.

- [ ] **Step 1: Failing tests:** `GET /api/permissions lists the three`; `viewer holds lights.use only`; `operator holds use and control`; `an existing install gets the new built-in defaults through the delivery mechanism of the built-in roles design` (read `builtin-delivery.ts`).
- [ ] **Step 2: Run** FAIL. **Step 3: Implement.** **Step 4: Run** PASS, `pnpm check`.
- [ ] **Step 5: Commit** `feat: permissions for the camera light`.

### Task 12: Lease routes

**Delegate:** strong. Who may hold a lease, and the proof that a client cannot keep a light on.

**Files:** Create `packages/api/src/routes/camera-leases.ts`, `camera-leases.test.ts`; modify `schemas.ts`, `routes.ts` registration, `docs/api/errors.md`, `docs/api/events.md`.

**Interfaces:**
- Consumes: `Farm.openCameraLease`, `renewCameraLease`, `releaseCameraLease` (Task 10), `resolveLightSettings` (Task 2).
- Produces: `POST /api/camera-leases` body `{ printerId, camera }` → `{ id, ttlS, idleLimitS: number | null, active }`; `PUT /api/camera-leases/{id}` body `{ idleS }` → `{ alive, active }` (404 `lease_not_found` after expiry); `DELETE /api/camera-leases/{id}`; all need `lights.use` and the printer's `printers.view`; a lease belongs to the session or token that opened it (another one gets 404).

- [ ] **Step 1: Failing tests:** `without lights.use: 403`; `a viewer takes a lease and the light turns on in the simulator`; `two clients hold leases, one DELETEs, the light stays on`; `no PUT for 45 s ends the lease and the light goes off`; `PUT with idleS past the limit ends the lease`; `active is false when the user's auto light setting is off`; `another user's lease id answers 404`; `a camera name the printer lacks answers 404 camera_not_found`; `a token without lights.use is refused`.
- [ ] **Step 2: Run** FAIL. **Step 3: Implement** and regenerate (`pnpm api:generate`). **Step 4: Run** PASS, `pnpm check`.
- [ ] **Step 5: Commit** `feat(api): leases on the light of a camera`.

### Task 13: Light routes

**Delegate:** sonnet

**Files:** Create `packages/api/src/routes/lights.ts`, `lights.test.ts`; modify `schemas.ts`, `routes.ts` registration (no `PrinterView.lights`, R6), `packages/sdk/openapi.json` via `pnpm api:generate`.

**Interfaces:** `GET /api/lights` and a printer's lights with mode, state, health and note (`printers.view`); `PUT /api/lights/{id}/mode` `{ mode, level? }` (`lights.control`); `POST`, `PUT /{id}`, `DELETE` for shared lights and `PUT /api/printer-models/{id}/lights`, `/printer-profiles/{id}/lights`, `/printers/{id}/lights` for descriptors (`lights.manage`); the light settings themselves stay on the existing settings routes (R4); `GET /api/printers/{id}/light-candidates` (`lights.manage`). A WLED address that breaks the limits answers `400 light_address_refused`. Light changes go out on the event stream as `light.changed`.

- [ ] **Step 1: Failing tests:** `a viewer cannot set a mode (403)`; `an operator sets on and the light is on, leases no longer change it`; `setting auto again returns to leases`; `an operator cannot create a shared light`; `an admin creates one with a private WLED address`; `a public address answers light_address_refused`; `a descriptor with an unknown kind answers 400`; `candidates list the simulator's pins`; `light.changed arrives on the event stream`.
- [ ] **Step 2: Run** FAIL. **Step 3: Implement**, run `pnpm api:generate`. **Step 4: Run** PASS, `pnpm check`.
- [ ] **Step 5: Commit** `feat(api): lights, their modes and their descriptors`.

---

## Phase 4: Web

### Task 14: Mockups

**Delegate:** sonnet

**Files:** Create `docs/design/camera-light/` (mockups and notes only; no kits or tokens from the design tool).

**Interfaces:** Produces mockups of: the light control by a camera (menu, sliders, the notes "Light switched on by hand", "Light turned off because of inactivity", "Light not responding"); the Lights block of a model, profile and printer with the candidates list; the shared lights tab; the personal settings. Show a printer with two lights.

- [ ] **Step 1:** Run the `better-design` principles check (UI and UX principles for forms and menus), build the mockups on the chosen design system, screenshot them at phone and desk widths.
- [ ] **Step 2:** Run its review rules and fix what they flag; save English-only mockups.
- [ ] **Step 3: Commit** `docs(design): mockups for the camera light`.

### Task 15: The lease hook

**Delegate:** sonnet

**Files:** Create `packages/web/src/features/printer/useCameraLight.ts`, `useCameraLight.test.tsx`; modify `packages/web/src/app/api.ts`.

**Interfaces:**
- Produces: `useCameraLight(printerId: string, camera: string, ref: RefObject<Element | null>): { state: 'off' | 'on' | 'idle' | 'manual' | 'not_responding' | 'unavailable'; note: string | null }`. It holds a lease while the element intersects the viewport and `document.visibilityState` is `visible`, renews every 15 s with `idleS`, tracks pointer, touch, key and scroll, stops at the idle limit, starts again on the next movement, and releases on unmount, on `pagehide` and when the camera leaves the viewport.

- [ ] **Step 1: Failing tests** (fake timers, fake IntersectionObserver): `opens a lease when the camera enters the viewport`; `no lease while the tab is hidden`; `renews every 15 s with idleS`; `after 5 minutes without activity the lease is dropped and state is idle`; `a mouse move after idle opens a new lease`; `DELETE on unmount and on pagehide`; `no request at all without lights.use`; `state is manual when the server says a light is in a manual mode`; `a kiosk user with idle limit never keeps renewing`.
- [ ] **Step 2: Run** FAIL. **Step 3: Implement.** **Step 4: Run** PASS, `pnpm check`.
- [ ] **Step 5: Commit** `feat(web): hold a lease on the light while a camera is in view`.

### Task 16: The light control by the camera

**Delegate:** sonnet

**Files:** Create `packages/web/src/features/printer/LightControl.tsx`, tests; modify `Cameras.tsx`, `Cameras.test.tsx`, catalogs.

**Interfaces:** Consumes `useCameraLight`, `GET`/`PUT /api/lights` (Task 13). Produces the control from the mockups: a quiet menu with auto, on and off (shown only with `lights.control`), sliders for brightness and, where supported, colour in manual mode, and the three notes; the printer page, any other place that shows `Cameras`, and the kiosk go through it.

- [ ] **Step 1: Failing tests:** `shows nothing without a light on the printer`; `the manual controls are inside a menu, not visible buttons`; `a viewer sees no menu`; `in manual on the note "Light switched on by hand" is shown`; `sliders show only for kinds that support them`; `not responding shows its mark`; `the control is reachable by keyboard`.
- [ ] **Step 2: Run** FAIL. **Step 3: Implement** on React Aria Components with Lingui messages and Ukrainian texts. **Step 4: Run** PASS; `pnpm i18n:extract`, `pnpm i18n:check`, `pnpm check`; open it in the browser and compare with the mockups.
- [ ] **Step 5: Commit** `feat(web): the camera light control`.

### Task 17: Settings screens

**Delegate:** sonnet

**Files:** Create `packages/web/src/features/models/LightsBlock.tsx`, `packages/web/src/features/farm/LightsTab.tsx`, tests; modify the model, profile and printer settings screens and the personal settings (light auto and idle limit).

**Interfaces:** Consumes the descriptor, shared-light and candidates endpoints (Task 13) and the settings API. Produces the Lights block with a candidates drop-down and typed names, the macro warning text, the shared lights tab (needs `lights.manage`), and the two personal settings.

- [ ] **Step 1: Failing tests:** `the drop-down lists the printer's candidates and accepts a typed name`; `choosing a kind shows only the fields it has`; `a macro light shows the warning`; `a power device that is locked while printing shows its note`; `the shared tab is hidden without lights.manage`; `a refused address shows its message`; `the personal idle limit offers "never"`.
- [ ] **Step 2: Run** FAIL. **Step 3: Implement.** **Step 4: Run** PASS; i18n commands; `pnpm check`; check it in the browser against the mockups.
- [ ] **Step 5: Commit** `feat(web): settings for lights`.

---

## Phase 5: Wrap-up

### Task 18: End to end on the simulator

**Delegate:** strong. It proves the whole chain that sends commands.

**Files:** Create `packages/api/src/camera-light.e2e.test.ts`; modify `packages/moonraker-sim/src/sim.ts` if a missing knob is found.

**Interfaces:** Consumes everything above.

- [ ] **Step 1: Failing tests:** `a lease turns the pin on, the delay is awaited, losing the heartbeat turns it off after 45 s`; `two printers sharing one light: it goes off only after both are unwatched`; `restart with the pin on: it is off when the printer connects`; `a together printer's own light stays on after a lease`; `an unreachable WLED fake: off is retried until it works and the printer shows the warning after 3 minutes`; `a server picture waits for the delay and then runs`; `sim.sentScripts holds only the expected light lines`.
- [ ] **Step 2: Run** FAIL. **Step 3: Fix** whatever the run shows. **Step 4: Run** PASS, `pnpm check`.
- [ ] **Step 5: Commit** `test: the camera light end to end on the simulator`.

### Task 19: Docs and generated files

**Delegate:** haiku

**Files:** Create `docs/adr/0015-camera-light.md` (R7: lights described not stored per printer, leases, the `light` scale); modify `docs/api/events.md`, `docs/api/errors.md`, `CONTRIBUTING.md` (the environment variable, with the warning text), the spec's status line (built).

- [ ] **Step 1:** Write the ADR (context, decision, consequences) in plain English.
- [ ] **Step 2:** Run `pnpm docs:schema --check`, `pnpm api:generate --check`, `pnpm i18n:check`, `pnpm check`; fix stale files by regenerating them.
- [ ] **Step 3: Commit** `docs: record the camera light decision and its API`.

---

## Self-review

- Spec coverage: sections 1 and 4 (Tasks 3, 4, 12, 15), 2 (1, 10, 13, 17), 3 (6, 7, 8, 9), 4.5 (5), 5 (3, 13, 16), 6 (4, 10), 7 (2, 17), 8 (6, 9, 11), 9 (4, 16), 10 (10, 12, 13), 12 backlog items are in the main design already, 13 (11, 14, 19).
- Order: Phase 1 has no device code, so it can be reviewed first. Do Task 7 before Task 6, because `PrinterLightNames` is built from the candidates. Nothing in Phases 1-2 needs the database.
- Type names (`LightDriver`, `LightState`, `ResolvedLight`, `LightEngine`, `LightRunner`, `LightCommand`) are the same wherever they appear.
- Delegation: haiku 1 (Task 19); sonnet 10 (Tasks 1, 2, 5, 7, 11, 13, 14, 15, 16, 17); strong 8 (Tasks 3, 4, 6, 8, 9, 10, 12, 18). Anything that sends commands to a device is strong.
