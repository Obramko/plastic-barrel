# Why a light does not respond: design and plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** When a camera light is "not responding" or stuck on, the interface says why, for example
"`case_light` not found on this printer". The light view of the API carries the reason as a stable code
with an optional detail, and the web shows one short sentence for it next to the existing mark.

**Architecture:** The light runner in `packages/core/src/light` keeps the last failure of each light and
exposes it. `LightView` gets a `reason` field. The API route drops the detail for callers without
`lights.manage`, because the detail can hold device names and addresses. The web turns the code into a
sentence in English or Ukrainian and shows it as one muted line under "Light not responding". No new
route, no new event, no migration, no new layout. Design and plan share this file because the task is
small (contributor agent workflow design, "What can become an issue"). Backlog item F58.2.

**Tech Stack:** TypeScript, Vitest, Fastify with TypeBox, the Moonraker simulator in
`packages/moonraker-sim`, React with React Aria Components, Lingui.

**Spec:** this file. Background: the camera light design,
`docs/superpowers/specs/2026-10-31-camera-light-design.md` (sections 7, 9 and 10), and the camera light
tails plan, `docs/superpowers/plans/done/2026-10-31-camera-light-tails.md` (phase 3, issue #73).

**Checked against main at:** `48759fc`

**Blocked by:** #73 **[default]**. See "Order and other issues".

## Global Constraints

- Write the failing test first.
- Tests use the simulator, the fake clock, the fake scheduler and hand-written fake drivers. They never
  talk to a real printer or device. Core and web tests never use real timers to wait. The end to end
  test waits only through its file's `until` and `advance` helpers, never with a fixed delay.
- `Date.now()` and `new Date()` are rejected in package sources (Biome plugin
  `tools/biome/no-direct-time.grit`).
- `tsconfig.base.json` sets `erasableSyntaxOnly` and `exactOptionalPropertyTypes`. Constructor parameter
  properties (`constructor(readonly x: string)`) do not compile; declare the field and assign it, as
  `CameraLeaseError` in `packages/core/src/light/service.ts` does.
- Do not change when a light becomes `not_responding` or `stuck_on`, its retries, or what goes to the
  printer log. This task only keeps and shows a reason that already exists.
- Never edit `packages/sdk/openapi.json`, `packages/sdk/src/schema.d.ts` or the message catalogs by
  hand. Run `pnpm api:generate` and `pnpm i18n:extract`. The one exception: after `pnpm i18n:extract`,
  fill in the empty Ukrainian `msgstr` of the new messages in `packages/web/src/i18n/locales/uk/messages.po`
  with the exact texts in "Texts". `pnpm i18n:check` fails until they are there.
- The Ukrainian UI addresses people with the formal «ви». The texts below do not address anyone; if
  you add a text that does, use «ви».
- UI work follows the UI rule in `AGENTS.md` (ADR 0010). If you have the `better-design` skill and its
  MCP, check its UI principles before Task 4 and its review rules after it. If you do not have them,
  match the existing components exactly: reuse `StatusMark` and the muted `text-meta` line that the
  light menu already uses for "Shared with ...", add no new classes, colours, icons or tokens, and say
  in the pull request that you worked without the skill.
- The pull request shows rendered screenshots of the change (Task 4, Step 7).
- Examples use cats and cat toys. No Russian. Commits end with the `Co-Authored-By` trailer
  (`AGENTS.md`). Every decision the owner gives is written into "Rulings" with a link to the comment.

## What happens at `48759fc`

A light becomes `not_responding` in the runner (`packages/core/src/light/runner.ts`) in three ways:

1. A command fails with `LightMissingError`: the device does not have the light. Nothing is retried
   (`command`, the rejection handler, line 344).
2. An "on", or a command of a manual mode, fails twice (`retryLater`, line 264).
3. The read at the connection check fails (`settle`, the rejection handler, line 504).

A light becomes `stuck_on` when an "off" has failed for three minutes (`watchStuck`, line 288).

The reason is known at each of these points, but only the log keeps it:

- The rejection handler of `command` passes `message(error)` to the `log` callback (line 334). The API
  writes it into the printer log as a `light_command` event (`lightLogSubject` in
  `packages/api/src/lights.ts`), for example `Head on (lease; held by user ...): failed: case_light not
  found on this printer`. The web shows that log in the health panel (`HealthPanel.tsx`).
- `Track.failure` keeps only what the command wanted, when it first failed and how often. Not the error.
- The read failure in `settle` throws its error away.
- `LightMissingError` has the missing name only inside its message. The Moonraker adapter's
  `LightNotFoundError` builds that message from the name (`packages/adapter-moonraker/src/light-driver.ts`,
  line 38).

`LightView` (`packages/core/src/light/service.ts`, line 73) has `health` and a `note`
(`no_matching_camera`), but no reason. The API schema `LightViewSchema`
(`packages/api/src/routes/lights.ts`, line 160) mirrors it. The route description says "Addresses and
device names are left out", and the route test checks that a viewer's answer does not contain
`case_light`.

The web shows "Light not responding" in two places, for both `not_responding` and `stuck_on`:

- the note under the camera's name: `useCameraLight` (`packages/web/src/features/printer/useCameraLight.ts`,
  line 233) gives `{ state: 'not_responding', note }` and `LightNote`
  (`packages/web/src/features/printer/LightControl.tsx`, line 57) shows it. Everyone with
  `printers.view` sees it;
- the header of each light in the light menu (`LightControl.tsx`, line 230). Only people with
  `lights.control` open the menu.

## Design

### The reason in the API

`LightView` gets one field:

```ts
/** Why a light is not ok (camera light spec, section 9). */
export interface LightReason {
  /** `not_found`: the device does not have the light. `failed`: any other failure. */
  code: 'not_found' | 'failed';
  /**
   * For `not_found`, the name the device lacks, such as `case_light`. For `failed`, the device's or
   * the connection's message, such as `Not connected`. Null when it is not known or not shown.
   */
  detail: string | null;
}

// in LightView
/** Why the light is not ok; null exactly when `health` is `ok`. */
reason: LightReason | null;
```

Rules:

1. `reason` is null exactly when `health` is `ok`. For `not_responding` and `stuck_on` it is the most
   recent failure of the light: a failed command or a failed read at the connection check.
2. The codes are a closed list today. A client must treat a code it does not know like `failed`, so a
   later code (see question 1) does not break old clients. The schema description says so.
3. `not_found` comes from `LightMissingError`. `LightMissingError` gets a field `target: string | null`,
   the name the device lacks. The Moonraker adapter's `LightNotFoundError` sets it. `detail` is `target`.
4. Every other error is `failed`, and `detail` is the error's message.
5. `detail` is trimmed. An empty one is null. One longer than 200 characters is cut to 199 and ends with
   `…` **[default]**, so a long device answer stays one line on a desk screen.
6. Who sees `detail`. The API returns `detail` only to a principal with `lights.manage`
   **[default]**. Everyone else gets the code with `detail: null`. Reason: the detail can hold a pin
   name or a WLED address (`WledAddressRefused` messages name the host), and the light routes leave
   those out for anyone without `lights.manage`. This holds on every route that returns `LightView`:
   `GET /api/lights`, `GET /api/printers/{id}/lights` and `PUT /api/lights/{id}/mode`.
7. A change of the reason while the health stays the same still sends `light.changed`, so open screens
   read the light again. The runner already announces every failed command through `onState`; only the
   read failure in `settle` needs to announce it too.

Example. Mittens has a light `Head` on the pin `whisker_lamp`, which her Klipper does not have. Ann
opens Mittens's page. The "on" fails with `LightNotFoundError`, and the light is `not_responding` at
once. An admin reads `reason: { code: 'not_found', detail: 'whisker_lamp' }`. Socks, a viewer, reads
`reason: { code: 'not_found', detail: null }`.

### Texts

The web turns a reason into one sentence. The sentences have no full stop, like "Light not
responding".

| Code | Detail | English | Ukrainian |
|---|---|---|---|
| `not_found` | the name | `{name} not found on this printer` | `{name} не знайдено на цьому принтері` |
| `not_found` | null | `Not found on this printer` | `Не знайдено на цьому принтері` |
| `failed`, or a code the web does not know | the message | `The last attempt failed: {detail}` | `Остання спроба не вдалася: {detail}` |
| `failed`, or a code the web does not know | null | `The last attempt failed` | `Остання спроба не вдалася` |

The English sentence with a name is the spec's wording (section 7). The message after the colon is
shown as the device sent it, in English, also in the Ukrainian interface (question 3).

In code, use Lingui's `t` with the variable names `name` and `detail`, so the message ids are exactly
`{name} not found on this printer` and `The last attempt failed: {detail}`.

### Where the sentence appears

No new layout. One line of text, in the existing muted style, right under the existing mark:

- In `LightNote`, under the `StatusMark` "Light not responding", in the same `<p>` and with the same
  `text-muted` span the idle hint uses ("Move the mouse or touch the screen to turn it on again."). Only
  in the state `not_responding`. When several lights of the camera are not ok, the note shows the reason
  of the first of them in the list order **[default]** (question 4).
- In the light menu, in the header of each light that is not ok, under its `StatusMark`, as a
  `<p className="m-0 text-meta text-muted">`, like the "Shared with ..." line above it. Each light shows
  its own reason.

A light in a manual mode keeps the note it has today ("Light switched on by hand"), as now. Its reason
shows only in the menu.

## Order and other issues

- Blocked by #73 **[default]**. #73 (tails phase 3, Task 8) makes a light on a Moonraker without the
  `power` or `wled` component fail with `LightNotFoundError` instead of a plain "Method not found". Without
  it, such a light would show `The last attempt failed: Method not found` instead of
  `frame_lamp not found on this printer`. #73 also changes `light-driver.ts`, the file Task 2 changes.
  Task 2 has a test for the missing component that only passes after #73.
- #72 (tails phase 1) changes `runner.ts` heavily (retire jobs in `detach`). This plan changes other
  parts of the same file: the `Track` fields, the rejection handlers in `command` and `settle`, and a new
  method. There is no logical dependency. Whichever lands second rebases. Not blocked by #72
  **[default]** (question 5).
- #74 (tails phase 2) changes `service.ts` in `#seen`, `reload` and `#forgetModes`. This plan changes
  only `LightView` and `#view`. No dependency.

## Questions for the owner

Where a task depends on an answer below, the agent first looks in the issue for the owner's answer. If
there is none, it builds the **[default]**. A new question that comes up while building goes to the
issue, and the agent waits.

1. Which codes? Default: `not_found` and `failed`. A third code `printer_offline` would cover the most
   common case without the device's message. Example: Mittens is unplugged, a lease asks for her light,
   and the note says `The last attempt failed: Not connected`; with the third code it would say
   something like "The printer is offline". Recommended: two codes now. The printer card already shows
   that Mittens is offline, and a new code can be added later because clients treat unknown codes as
   `failed`.
2. Who sees the detail? Default: only `lights.manage` (admins). Example: Whiskers, an admin, sees
   `whisker_lamp not found on this printer`; Socks, a viewer, and Tiger, an operator, see
   `Not found on this printer`. The other option is everyone with `printers.view`. Note that the printer
   log already shows the full message to everyone with `printers.view` (`light_command` events).
   Recommended: `lights.manage` only, which keeps the rule the light routes state today. The printer
   log is a separate question and not part of this task.
3. Show the device's message untranslated in the Ukrainian interface? Default: yes, after the colon:
   `Остання спроба не вдалася: Not connected`. The other option is only `Остання спроба не вдалася`,
   with the message left to the printer log. Recommended: show it. It is the only useful part, and the
   printer log shows the same English text.
4. Several lights of one camera are not ok. Default: the note under the camera shows the reason of the
   first one; the menu shows each light's own. Example: Luna's Frame camera has `Head` and `Frame strip`,
   both failing. The note says `Light not responding` and `whisker_lamp not found on this printer`; the
   menu shows both reasons. The other option is to put the light's name in front in the note
   (`Head: whisker_lamp not found on this printer`). Recommended: the default. Two failing lights on
   one camera are rare, and the menu has the full picture.
5. Wait for #72 too? Default: no, only #73. Recommended: no; the overlap in `runner.ts` is small and
   in different functions.
6. The 200-character cut of the detail. Default: 200. Recommended: keep it; Moonraker's error messages
   are much shorter.

---

## Task 1: Keep the reason in core

**Delegate:** sonnet. The runner is a state machine, but the change only adds a field that every
failure path writes and every success path clears; the paths are listed above.

**Files:**
- Modify: `packages/core/src/light/runner.ts`, `packages/core/src/light/service.ts`
- Test: `packages/core/src/light/runner.test.ts`, `packages/core/src/light/service.test.ts`

- [ ] **Step 1: Failing tests** in `runner.test.ts`, next to the existing failure tests (line 226 and
  line 366). Change `FakeLight` so that `missing` throws
  `new LightMissingError('case_light not found on this printer', 'case_light')`. Add:
  - `a light the device does not have says not_found with the name it lacks`
  - `an on that fails twice says failed with the device's message` (the fake's message is
    `Mittens is not responding`)
  - `a read that fails at the connection check says failed with its message`
  - `a stuck light keeps the message of its last failed off`
  - `the reason goes away when the light answers again`
  - `a healthy light has no reason, even after one failed attempt` (the first "on" fails, the retry is
    not due yet: `health` is `ok` and `reason` is null)
  - `a long device message is cut to 200 characters`
  - `a new reason while the light stays not responding is announced` (the light is `not_responding`,
    then `printerConnected` and a read that fails with another message: an `onState` listener is called
    and `reason` has the new message)
- [ ] **Step 2: Failing test** in `service.test.ts`:
  - `a light that does not respond shows why in its view` (a pin whose driver fails; the view has
    `health: 'not_responding'` and `reason: { code: 'failed', detail: 'Mittens is not responding' }`;
    a healthy light has `reason: null`)
- [ ] **Step 3: Run** `pnpm exec vitest run packages/core/src/light/runner.test.ts packages/core/src/light/service.test.ts`.
  Expected: the new tests fail, the old ones pass.
- [ ] **Step 4: Implement.**
  - Add `LightReason` next to `LightHealth` in `runner.ts`, exported.
  - Give `LightMissingError` a field `target: string | null` and a constructor
    `(message: string, target: string | null = null)`.
  - Add `reason: LightReason | null` to `Track`. Write it in the rejection handler of `command` and in the
    rejection handler of the read in `settle`. Clear it on a successful command and on a successful read
    in `settle` that sets the health back to `ok`.
  - Add `reason(lightId): LightReason | null` to the `LightRunner` interface. It answers null while the
    light's health is `ok`. If a light is not ok and no reason was kept, it answers
    `{ code: 'failed', detail: null }`.
  - In the read failure of `settle`, call the state listeners when the reason changed and the health did
    not.
  - Add `reason` to `LightView` and fill it in `#view` from `this.runner.reason(light.id)`.
- [ ] **Step 5: Run** the same command, then `pnpm exec vitest run packages/core` and
  `pnpm --filter @plastic-barrel/core typecheck`. Expected: PASS. Typecheck of other packages may fail
  now (the API schema and web test factories lack the field); Tasks 3 and 4 fix that.
- [ ] **Step 6: Commit** `feat(core): keep why a light does not respond`.

## Task 2: Name the missing light in the Moonraker adapter

**Delegate:** haiku. A constructor change and three assertions.

**Files:**
- Modify: `packages/adapter-moonraker/src/light-driver.ts`
- Test: `packages/adapter-moonraker/src/light-driver.test.ts`

- [ ] **Step 1: Failing tests:**
  - extend `a pin the printer lacks rejects with "not found on this printer"` (line 240): the rejection
    is a `LightMissingError` whose `target` is the name asked for. Use `whisker_lamp` in place of
    `disco_ball` if you touch the line anyway.
  - `a power device on a Moonraker without the power component is not found under its own name`: the
    rejection of `set` and `read` has `target` `frame_lamp`. This test passes only on top of #73; if #73
    added a test with the same setup, add the `target` assertion to it instead of a new test, and say so
    in the pull request.
- [ ] **Step 2: Run** `pnpm exec vitest run packages/adapter-moonraker/src/light-driver.test.ts`.
  Expected: FAIL on `target`.
- [ ] **Step 3: Implement:** `LightNotFoundError` passes the name as `target` to `super`. The message
  does not change.
- [ ] **Step 4: Run** the same command and `pnpm --filter @plastic-barrel/adapter-moonraker typecheck`.
  Expected: PASS.
- [ ] **Step 5: Commit** `feat(adapter-moonraker): name the missing light in "not found"`.

## Task 3: The reason in the API

**Delegate:** sonnet. A schema field, one mapping by permission on three routes, an end to end test.

**Files:**
- Modify: `packages/api/src/routes/lights.ts`, `docs/api/events.md`, `docs/api/permissions.md`
- Regenerate: `packages/sdk/openapi.json`, `packages/sdk/src/schema.d.ts` (`pnpm api:generate`)
- Test: `packages/api/src/routes/lights.test.ts`, `packages/api/src/camera-light.e2e.test.ts`

- [ ] **Step 1: Failing tests:**
  - `lights.test.ts`, `a viewer lists the lights with their state and no addresses` (line 212): the
    expected object gains `reason: null`. The check that the body does not contain `case_light` stays.
  - `camera-light.e2e.test.ts`: `a light whose pin the printer lacks says why, and only an admin sees the
    name`. Use `simWithPin()`, `addPrinter('Mittens', sim)`, descriptors `[head('whisker_lamp')]`,
    `reloadLights()`, then open a lease as the viewer. Wait with `until` (its check is synchronous, so ask
    `t.lightService.light(id)?.health`) until the light is `not_responding`; then read
    `GET /api/printers/{id}/lights` as each user. Expect for the
    admin `reason: { code: 'not_found', detail: 'whisker_lamp' }`, and for the viewer and the operator
    `reason: { code: 'not_found', detail: null }`. The viewer's and the operator's bodies do not contain
    `whisker_lamp`.
  - same file: `a mode change answers with the reason, without the name for an operator` (the operator
    sets mode `on` on that light through `PUT /api/lights/{id}/mode`; the answer's `reason.detail` is
    null).
- [ ] **Step 2: Run** `pnpm exec vitest run packages/api/src/routes/lights.test.ts packages/api/src/camera-light.e2e.test.ts`.
  Expected: FAIL. Database tests need `pnpm db:up` first.
- [ ] **Step 3: Implement.**
  - Add `reason` to `LightViewSchema`: nullable object with `code` (union of the literals `not_found`
    and `failed`) and `detail` (nullable string, `maxLength: 200`). Descriptions: the field's says
    "Why the light is not ok; null when `health` is `ok`. A client treats a code it does not know like
    `failed`. `detail` is the missing name for `not_found` and the device's message for `failed`; it is
    null for callers without `lights.manage`." Each code gets a one-line description.
  - One small function in the route file that takes a `LightView` and the principal and returns the view
    with `reason.detail` set to null when `principal.permissions.has('lights.manage')` is false. Use it in
    `GET /api/lights`, `GET /api/printers/:id/lights` and `PUT /api/lights/:id/mode`.
  - The description of `GET /api/lights` says that addresses and device names are left out; add "except
    in `reason.detail` for `lights.manage`".
  - `docs/api/events.md`, the `light.changed` paragraph (line 73): a change of the reason also sends it.
  - `docs/api/permissions.md`, the `lights.manage` row: it also shows the detail of a light's failure
    reason.
- [ ] **Step 4: Run** `pnpm api:generate`, then the test command of Step 2, then
  `pnpm --filter @plastic-barrel/api typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(api): show why a light does not respond`, with the regenerated SDK files.

## Task 4: The sentence in the web

**Delegate:** sonnet. Two muted lines in existing components, a text function, tests in two languages
and the screenshots.

**Files:**
- Modify: `packages/web/src/features/printer/lights.ts`, `packages/web/src/features/printer/useCameraLight.ts`,
  `packages/web/src/features/printer/LightControl.tsx`
- Regenerate: `packages/web/src/i18n/locales/en/messages.po`, `packages/web/src/i18n/locales/uk/messages.po`
  (`pnpm i18n:extract`, then the Ukrainian `msgstr` of the new messages by hand, see Global Constraints)
- Test: `packages/web/src/features/printer/useCameraLight.test.tsx`,
  `packages/web/src/features/printer/LightControl.test.tsx`

- [ ] **Step 1: UI check.** With the `better-design` skill: read its UI principles for status text.
  Without it: read `LightNote` and the light menu header and plan to reuse their exact classes.
- [ ] **Step 2: Failing tests.** Add `reason: null` to the `light()` factories of both test files and to
  the `CameraLight` literals in the `LightNote` tests. Then add:
  - `useCameraLight.test.tsx`:
    - `a light that does not respond says why` (`health: 'not_responding'`,
      `reason: { code: 'not_found', detail: 'case_light' }`; `result.current.reason` is
      `case_light not found on this printer`)
    - `without the detail the reason is a general sentence` (`not_found` with null gives
      `Not found on this printer`; `failed` with null gives `The last attempt failed`)
    - `a failed light gives the device's message` (`The last attempt failed: Not connected`)
    - `a code the web does not know reads as a failed attempt`
    - `a camera with two failing lights gives the reason of the first`
    - `no reason while every light responds, and none for a light set by hand`
  - `LightControl.test.tsx`:
    - in `the note by a camera`: `says why the light does not respond, under the mark`
    - in `the light control by a camera`: `shows each light's reason in the menu`
    - `says why in Ukrainian` (`activateLocale('uk')`; the note and the menu show
      `case_light не знайдено на цьому принтері`)
- [ ] **Step 3: Run** `pnpm exec vitest run packages/web/src/features/printer/useCameraLight.test.tsx packages/web/src/features/printer/LightControl.test.tsx`.
  Expected: FAIL.
- [ ] **Step 4: Implement.**
  - `lights.ts`: a function that takes a `LightView['reason']` and Lingui's `t` and returns the sentence
    of "Texts", or null for a null reason. A `switch` on `code` whose default branch gives the `failed`
    sentence.
  - `useCameraLight.ts`: `CameraLight` gets `reason: string | null` ("The line under the note that says
    why, in the app language; null when there is nothing to add"). It is set only in the state
    `not_responding`, from the first light of the camera whose health is not `ok`.
  - `LightNote`: under the `StatusMark`, `{state === 'not_responding' && reason !== null && <span
    className="text-muted">{reason}</span>}`, in the same `<p>` as the idle hint.
  - Light menu header: under the `StatusMark`, `<p className="m-0 text-meta text-muted">` with the
    light's own sentence, only when `light.health !== 'ok'`.
- [ ] **Step 5: Run** `pnpm i18n:extract`, fill in the four Ukrainian texts, then `pnpm i18n:check` and
  the test command of Step 3, then `pnpm --filter @plastic-barrel/web typecheck`. Expected: PASS.
- [ ] **Step 6: Review.** With the skill: run its review rules on the two places and fix what it marks
  critical or serious. Without it: compare the rendered lines with "Shared with ..." and the idle hint;
  they must look the same.
- [ ] **Step 7: Screenshots for the pull request.** Start the stack as `CONTRIBUTING.md` describes:
  `pnpm db:up`, `pnpm dev:sim`, `pnpm dev:server`, `pnpm dev:web`. Sign in as an admin, add the printer
  at `http://localhost:17101` with the API key `dev-key`, set Auto light to on in the farm settings, and
  give the printer a light `Head` of the kind Klipper pin with the pin `whisker_lamp`, typed by hand (the
  simulator has no such pin). Open the printer page with the "Whisker cam" in view. Take:
  - the note under the camera, as the admin: "Light not responding" and
    "whisker_lamp not found on this printer";
  - the open light menu, as the admin;
  - the note as a viewer: "Not found on this printer".
  Take each at phone width (375 px) and at desk width, in every theme the app has. At `48759fc` the web
  has one theme, the dark "Instrument" tokens; if `main` has gained a light theme by then, take both.
  Never point the stack at a real printer.
- [ ] **Step 8: Commit** `feat(web): say why a light does not respond`, with the catalogs.

## Task 5: Spec and the full check

**Delegate:** haiku. Two sentences and the checks.

**Files:**
- Modify: `docs/superpowers/specs/2026-10-31-camera-light-design.md`

- [ ] **Step 1:** In section 9, after the bullet about "On", add one sentence: the light's view says
  why it is not responding, as a code (`not_found`, `failed`) with a detail that only `lights.manage`
  sees, and the screen shows it as one line under the mark. In section 10, the "Lights." bullet, add
  that a light's view carries its reason. Link the owner's answers in "Rulings" below if there are any.
- [ ] **Step 2:** Run `pnpm check`. Expected: it passes.
- [ ] **Step 3: Commit** `docs(spec): say why a light does not respond`.

## Review Focus

- A path that sets `not_responding` or `stuck_on` without a reason, or one that clears the health and
  keeps the reason. `reason` must be null exactly when `health` is `ok`.
- The detail reaching a principal without `lights.manage` on any of the three routes, including the
  answer of `PUT /api/lights/{id}/mode`.
- A change to retries, to when the health changes, or to the printer log. There should be none.
- A real timer or a fixed delay in the end to end test instead of `until` and `advance`.
- New layout, classes, colours or icons in the web. The change is two muted lines.
- The Ukrainian texts: exactly the ones in "Texts", grammar included.

## Rulings

The owner confirmed every **[default]** in this file on 2026-11-01.

The pull request adds its own rulings here, each with a link to the owner's comment when it records a
decision.
