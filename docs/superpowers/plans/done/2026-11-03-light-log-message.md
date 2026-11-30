# A light's device message in the printer log: design and plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The printer log keeps showing every command sent to a camera light to everyone who sees the
printer, but the device's message of a failed command, which can name a pin or a WLED address, reaches
only people with `lights.manage`. That is the rule the light routes already follow.

**Architecture:** The light's log line is split in two when it is written: the line itself
(`Head on (lease; held by user ...): failed`) stays in `subject`, and the device's message goes into the
existing `message` column of `printer_log`. A migration splits the rows already stored. The printer log
route returns `message: null` on `light_command` entries to callers without `lights.manage`. The web
already shows `message` as the line under an entry, so it needs a test and no code. Design and plan
share this file because the task is small (contributor agent workflow design, "What can become an
issue"). Backlog item F67.

**Tech Stack:** TypeScript, Vitest, Kysely migrations, Fastify with TypeBox, React with Lingui.

**Spec:** this file and section 9 of `docs/superpowers/specs/2026-10-31-camera-light-design.md`
(amended with this plan). Background: section 8 of the same spec (who sees addresses and device names)
and `docs/superpowers/plans/done/2026-11-01-light-failure-reason.md`, question 2, which left the printer log
to a separate task.

**Checked against main at:** `6ca171f`

**Blocked by:** nothing. See "Order and other issues".

## Global Constraints

- Write the failing test first.
- Tests use the simulator, the fake clock and hand-written fakes. They never talk to a real printer or
  WLED controller.
- `Date.now()` and `new Date()` are rejected in package sources (Biome plugin
  `tools/biome/no-direct-time.grit`).
- Do not change which commands are logged, when, or for which printers. Only where the device's message
  is kept and who reads it change.
- The new migration takes the next free number on `main` when you open the pull request (`0046` at
  `6ca171f`). Its `up` and `down` both update the description of `printer_log.message` through
  `describeTable`. Run `pnpm docs:schema` and commit `docs/schema.md` with it.
- Never edit `packages/sdk/openapi.json`, `packages/sdk/src/schema.d.ts`, `docs/schema.md` or the message
  catalogs by hand. Run `pnpm api:generate` and `pnpm docs:schema`. This task adds no web text, so the
  catalogs do not change.
- Examples use cats and cat toys. No Russian. Commits end with the `Co-Authored-By` trailer
  (`AGENTS.md`). Every decision the owner gives is written into "Rulings" with a link to the comment.

## Scope

- `packages/db/src/printer-log.ts`, `packages/db/src/printer-log.test.ts`
- `packages/db/src/migrations.ts`, `packages/db/src/migrations/00NN-light-log-message.ts` (new, next
  free number), `packages/db/src/migrations/light-log-message.test.ts` (new)
- `packages/api/src/lights.ts`, `packages/api/src/lights.test.ts` (new)
- `packages/api/src/routes/printers.ts`, `packages/api/src/routes/printer-log.test.ts`
- `packages/api/src/schemas.ts`
- `packages/web/src/features/printer/HealthPanel.test.tsx`
- `docs/api/permissions.md`
- Regenerated: `packages/sdk/openapi.json`, `packages/sdk/src/schema.d.ts`, `docs/schema.md`

## What happens at `6ca171f`

The light runner (`packages/core/src/light/runner.ts`, lines 318, 334, 582 and 584) reports every
command through its `log` callback as a `LightLogEvent` (`runner.ts`, line 48) with `ok` and
`error: string | null`, the device's message. `startLights` in `packages/api/src/lights.ts` (line 92)
writes one printer log event per printer of the light:

```ts
{ condition: 'light_command', subject: lightLogSubject(name, event) }
```

`lightLogSubject` (line 33) puts everything into one string, the error included:

`Head on 100 % (lease; held by user 0b6e...): failed: whisker_lamp not found on this printer`

`PrinterLogRepository.addEvent` (`packages/db/src/printer-log.ts`, line 87) always writes
`message: null`. The table already has a `message` column ("The printer's own words, such as Klipper's
shutdown reason"), unused for events.

`GET /api/printers/{id}/log` (`packages/api/src/routes/printers.ts`, line 128) needs `printers.view` and
returns every entry as stored. Any viewer reads the pin name, or a WLED address such as
`litter-box-strip.local is outside the private networks` (`WledAddressRefused` in
`packages/adapter-wled/src/network-limits.ts`). The light routes leave addresses and device names out
for everyone without `lights.manage` (`packages/api/src/routes/lights.ts`, line 368, and camera light
spec section 8).

The web shows the log on the printer page's System tab (`HealthPanel.tsx`). The entry's title is
`Light: {subject}` (line 95), and `useWarningDetail` (line 113) shows `message` as the line under any
entry other than a bed measurement. The archive page reads the same route
(`packages/web/src/features/archive/queries.ts`).

No other route or event carries printer log entries: open warnings travel with the printer view, and a
`light_command` entry is never open.

## Design

### Writing

`PrinterLogEventEntry` (`printer-log.ts`, line 25) gets an optional field:

```ts
/** The device's or the printer's own words about it, such as why a light command failed; null for none. */
message?: string | null;
```

`addEvent` writes `message: event.message ?? null`. Callers that pass no message are unchanged.

In `packages/api/src/lights.ts`, `lightLogSubject` is replaced by one exported pure function:

```ts
/** One command to a light as a printer log event: the line, and the device's message apart from it. */
export function lightLogEntry(name: string, event: LightLogEvent): PrinterLogEventEntry
```

- `condition`: `light_command`.
- `subject`: as today, but the outcome is `done` or `failed`, without the message:
  `Head on 100 % (lease; held by user 0b6e...): failed`.
- `message`: `event.error` when `event.ok` is false, otherwise null. A failed command without an error
  gives `message: null` (today it gives `failed: unknown`).

`startLights` passes `lightLogEntry(name, event)` to `addEvent`. `lightLogSubject` goes away; nothing
else imports it.

### Rows already stored

A migration `00NN-light-log-message` moves the message of old rows:

- `up`: for every row with `condition = 'light_command'` whose `subject` contains `'): failed: '`, the
  part after the first occurrence goes into `message`, and `subject` keeps everything up to and including
  `failed`. In SQL, with `p = strpos(subject, '): failed: ')`: `message = substr(subject, p + 11)`,
  `subject = left(subject, p + 8)`. Holder texts and reasons never contain `): failed: `; a light whose
  own name contains it is not worth a special case. Then the new description of `message`.
- `down`: for every `light_command` row with a message, `subject = subject || ': ' || message` and
  `message = null`. Then the old description.

New description of `printer_log.message`:

`The printer's own words, such as Klipper's shutdown reason; for light_command, the device's message
when the command failed, which only lights.manage may read because it can name pins and addresses; null
when there are none.`

### Reading

In the printer log route, one small function in `routes/printers.ts`:

```ts
/** A light's device message can name pins and addresses: only `lights.manage` reads it (camera light spec 8). */
function forReader(entry: PrinterLogEntry, canManageLights: boolean): PrinterLogEntry
```

`PrinterLogEntry` here is the repository's type from `@plastic-barrel/db`. It returns the entry with `message: null` when `entry.condition === 'light_command'` and
`canManageLights` is false, and the entry unchanged otherwise.
`canManageLights` is `request.principal?.permissions.has('lights.manage') === true`. Every other
condition keeps its message for every reader, as today: Klipper's shutdown reason stays visible to
`printers.view`.

The `message` description in `PrinterLogEntry` (`packages/api/src/schemas.ts`; the field comes from
`WarningFields`, line 199, so give `PrinterLogEntry` its own `message` with the longer description and
leave `OpenWarning` as it is) becomes:

`The printer's own words, when it gave any. For light_command, the device's message when the command
failed; null for callers without lights.manage, since it can name pins and addresses.`

The route's description gains one sentence: `A light command's device message is shown only to
lights.manage.`

`docs/api/permissions.md`, the `lights.manage` row: add "and read the device's message of a failed light
command in the printer log".

Example. Mittens has a light `Head` on the pin `whisker_lamp`, which her Klipper does not have. A lease
asks for it and the command fails. The log row has subject
`Head on 100 % (lease; held by user 0b6e...): failed` and message
`whisker_lamp not found on this printer`. Whiskers, an admin, sees both on the System tab. Socks, a
viewer, and Tiger, an operator, see the line `Light: Head on 100 % (...): failed` with nothing under it.

## Order and other issues

- #88 (why a light does not respond) changes `packages/core/src/light/runner.ts`,
  `packages/api/src/routes/lights.ts` and section 9 of the camera light spec, and applies the same
  `lights.manage` rule to the light views. It does not touch the printer log or the files of this plan.
  Not blocked by #88 **[default]**; neither is blocked by this one.
- Another pull request may take migration number `0046` first. Then renumber yours while rebasing, as
  `docs/contributing/agent-contributors.md` says.

## Questions for the owner

Where a task depends on an answer below, the agent first looks in the issue for the owner's answer. If
there is none, it builds the **[default]**. A new question that comes up while building goes to the
issue, and the agent waits.

1. Keep the device's message for admins, or never store it? Default: keep it in `message` and show it
   only to `lights.manage`. Example: Whiskers wants to know why the `Head` light of Mittens failed last
   night; the log says `whisker_lamp not found on this printer`. Never storing it would leave only
   `failed` in the log, and the reason would survive only in the light's current view, without history.
   Recommended: keep it; it is the only history of what a device said.
2. Split the rows already stored? Default: yes, with the migration, so old rows stop showing pin names
   and addresses to viewers. Recommended: yes; without it the leak stays for every command logged so far.

## Tasks

### Task 1: Keep the message apart in the database

**Delegate:** sonnet. A migration that moves text between two columns, with up and down tested, and one
optional field in a repository.

**Files:**
- Modify: `packages/db/src/printer-log.ts`, `packages/db/src/migrations.ts`
- Create: `packages/db/src/migrations/00NN-light-log-message.ts`
- Test: `packages/db/src/printer-log.test.ts`, `packages/db/src/migrations/light-log-message.test.ts`

- [ ] **Step 1: Failing tests.**
  - `printer-log.test.ts`: `an event keeps a message apart from its subject` (`addEvent` with
    `{ condition: 'light_command', subject: 'Head off (idle; held by nobody): failed', message: 'Mittens is not responding' }`;
    `list` returns that subject and that message) and `an event without a message stores null`.
  - `light-log-message.test.ts`, written like `notification-group.test.ts`: a database at
    `0045-notification-closing`; insert a printer with plain SQL and four `printer_log` rows of severity
    `info`:
    1. `light_command`, `Head on 100 % (lease; held by user 7f3a): failed: whisker_lamp not found on this printer`;
    2. `light_command`, `Head off (idle; held by nobody): done`;
    3. `light_command`, `Rack strip on (lease; held by token 2c9d): failed: litter-box-strip.local is outside the private networks`;
    4. `config_changed`, `printer.cfg`.
    Tests:
    - `moves the device message of a failed light command out of the subject`: after `migrateToLatest`,
      row 1 has subject `Head on 100 % (lease; held by user 7f3a): failed` and message
      `whisker_lamp not found on this printer`; row 3 likewise with the address message.
    - `leaves a light command that succeeded and other entries alone`: rows 2 and 4 are unchanged and
      their message is null.
    - `down puts the message back into the subject`: `migrateTo('0045-notification-closing')` restores
      the four subjects exactly and every message is null.
- [ ] **Step 2: Run** `pnpm exec vitest run packages/db/src/printer-log.test.ts packages/db/src/migrations/light-log-message.test.ts`
  (needs `pnpm db:up`). Expected: FAIL.
- [ ] **Step 3: Implement** "Writing" for the repository and "Rows already stored". Register the
  migration in `MIGRATIONS` in `migrations.ts`.
- [ ] **Step 4: Run** the same command, `pnpm docs:schema`, `pnpm exec vitest run packages/db` and
  `pnpm --filter @plastic-barrel/db typecheck`. Expected: PASS; `docs/schema.md` shows the new
  description of `printer_log.message`.
- [ ] **Step 5: Commit** `feat(db): keep a light's device message apart in the printer log`, with
  `docs/schema.md`.

### Task 2: Write it apart and show it only to `lights.manage`

**Delegate:** sonnet. A pure function with its tests, one mapping by permission in one route, a schema
description and the regenerated SDK.

**Files:**
- Modify: `packages/api/src/lights.ts`, `packages/api/src/routes/printers.ts`,
  `packages/api/src/schemas.ts`, `docs/api/permissions.md`
- Regenerate: `packages/sdk/openapi.json`, `packages/sdk/src/schema.d.ts` (`pnpm api:generate`)
- Test: `packages/api/src/lights.test.ts` (new), `packages/api/src/routes/printer-log.test.ts`

- [ ] **Step 1: Failing tests.**
  - `lights.test.ts` (no database; build `LightLogEvent` literals):
    - `a failed command keeps the device's message apart from the line` (`ok: false`,
      `error: 'whisker_lamp not found on this printer'`, action `on`, level 100 % white, reason `lease`,
      one user holder: subject `Head on 100 % (lease; held by user <id>): failed`, message the error)
    - `a command that worked has no message` (`ok: true`: subject ends in `: done`, message null)
    - `a failed command without an error says failed and has no message`
    - `nobody holding it reads as nobody` (`holders: []`: `held by nobody`)
  - `routes/printer-log.test.ts`: add an operator, `tiger` with `['operator']`, in `beforeAll`. Then a
    new `describe('a light command in the log')` that writes one entry with
    `t.printerLog.addEvent(id, { condition: 'light_command', subject: 'Head on 100 % (lease; held by nobody): failed', message: 'whisker_lamp not found on this printer' }, at)`
    (`at` is `t.clock.now()`):
    - `an admin reads the device's message`
    - `a viewer and an operator read the line without the message` (their entry has the same subject and
      `message: null`; the response body does not contain `whisker_lamp`)
    - `other entries keep their message for a viewer` (a `klipper_shutdown` warning added with
      `t.printerLog.add` and message `MCU 'mcu' shutdown: Timer too close` reaches the viewer with it)
- [ ] **Step 2: Run** `pnpm exec vitest run packages/api/src/lights.test.ts packages/api/src/routes/printer-log.test.ts`.
  Expected: FAIL.
- [ ] **Step 3: Implement** "Writing" for `lights.ts` and all of "Reading".
- [ ] **Step 4: Run** `pnpm api:generate`, the command of Step 2,
  `pnpm exec vitest run packages/api/src/routes/camera-leases.test.ts packages/api/src/camera-light.e2e.test.ts`
  (they read `light_command` subjects; they should pass unchanged) and
  `pnpm --filter @plastic-barrel/api typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `fix(api): show a light's device message only to lights.manage`, with the
  regenerated SDK files.

### Task 3: Pin the web behaviour

**Delegate:** haiku. Two tests of behaviour that already works; no web code changes.

**Files:**
- Test: `packages/web/src/features/printer/HealthPanel.test.tsx`

- [ ] **Step 1: Tests**, in `describe('printer health')` next to
  `shows a change of the configuration files as a moment that is no trouble`:
  - `a failed light command shows the device's message under it` (an entry `light_command` with subject
    `Head on 100 % (lease; held by nobody): failed` and message `whisker_lamp not found on this printer`:
    both the title `Light: Head on 100 % ...` and the message are on screen)
  - `a light command without a message shows only its line`
- [ ] **Step 2: Run** `pnpm exec vitest run packages/web/src/features/printer/HealthPanel.test.tsx`.
  Expected: PASS without a code change. If a test fails, the web does not behave as "What happens"
  says: ask in the issue before changing web code.
- [ ] **Step 3: Commit** `test(web): show a light's device message only when the log has it`.

### Task 4: The full check

**Delegate:** haiku. Commands only.

- [ ] **Step 1:** Run `pnpm check`. Expected: it passes, including the schema and API checks.

## Review Focus

- A `light_command` message reaching a caller without `lights.manage` through `GET /api/printers/{id}/log`,
  for an active or an archived printer.
- Another condition losing its message for viewers: only `light_command` is hidden.
- The migration: only `light_command` rows with `): failed: ` change; `down` restores the subjects byte
  for byte; both directions update the column description.
- `docs/schema.md` and the SDK files regenerated, not edited.
- No change to which commands are logged or when.

## Rulings

The owner confirmed every **[default]** in this file on 2026-11-03.

The pull request adds its own rulings here, each with a link to the owner's comment when it records a
decision.
