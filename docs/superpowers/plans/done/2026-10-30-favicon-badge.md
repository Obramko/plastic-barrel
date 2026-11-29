# Favicon badge Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A coloured dot on the browser tab icon and a word in the tab title that say whether to go to the
printers (four levels), with one `tabBadge` setting and an explainer on the Personalisation tab.

**Architecture:** Web only, plus one setting in the registry. A `TabBadge` component in the signed-in
`Shell` reads the printers and the visit plan (`GET /api/visit`, already worked out per viewer by the
server), turns them into a level with a pure function, and paints the tab icon on a canvas and sets the
title. Time comes from the app's `Clock`. No new endpoint.

**Tech Stack:** TypeScript, React 19, TanStack Query, React Aria Components, Lingui, Vitest (jsdom).

**Spec:** `docs/superpowers/specs/2026-10-29-favicon-badge-design.md` (main spec item {12.4z}). Kiosk
context: `docs/superpowers/plans/done/2026-10-29-kiosk-mode.md` (not built yet).

## Global Constraints

- Levels: Quiet (no dot, title `plastic-barrel`), Can go (`#5ec796`), Time to go (`#f29452`, title
  `● Time to go · plastic-barrel`), Trouble (`#f27474`, title
  `▲ Trouble · plastic-barrel`). Ukrainian words: `Пора`, `Біда`; formal «ви» in the UI.
- Dot: centre (47, 47), radius 14, ring 4 wide in `#181A1F` (so ring radius 18), on the 64 × 64 icon.
  Fully opaque.
- No animation: the dot is still at every level, no pulse and no fading (owner's decision, 2026-10-30,
  after trying a pulse on a real tab). The Animations setting does not touch the badge.
- The `favicon.svg`, touch icon and manifest icons stay as they are. No server endpoint.
- No `printers.view`: no dot, no title change, no setting. Kiosks and the signed-out pages: plain icon.
- `Date.now()` and `new Date()` are rejected in package sources; read time through `Clock`.
- Examples use cats and cat toys. No Russian. Commits end with the `Co-Authored-By` trailer.

## Review Focus

Failure modes the spec implies; each has a test in the task named.

1. A printer in `error` that is out of service must not turn the dot red (Task 2).
2. A clearing hold makes `shouldGoAt` null; the dot must stay green, not orange (Task 2).
3. The visit or printers query failing (403, network) must leave the plain icon and title (Task 4).
4. Turning the setting off, signing out or losing `printers.view` must put back the original icon and
   the original title (Task 4).
5. The should-go time passing while nothing else happens must change the level without a fetch (Task 4).

## File map

| File | Responsibility |
|---|---|
| `packages/core/src/settings.ts` | `tabBadge` registry entry |
| `packages/api/src/routes/settings.ts` | its API field and description |
| `packages/web/src/features/farm/time.ts` | `NOW_WITHIN_S`, shared with `NextVisit` |
| `packages/web/src/app/badgeLevel.ts` | the four levels and `badgeLevel()` |
| `packages/web/src/app/tabIcon.ts` | colours and `drawBadge()` on a canvas context |
| `packages/web/src/app/TabBadge.tsx` | component: level, title, icon painter, timers |
| `packages/web/src/app/Shell.tsx` | mounts `TabBadge` for `printers.view` |
| `packages/web/src/features/settings/Personalisation.tsx` | the setting and the explainer |
| `packages/web/src/features/settings/TabIconExplainer.tsx` | the collapsible "What is this icon?" |

---

### Task 1: The `tabBadge` setting

**Delegate:** haiku — copy of the `animations` setting (commit 2ae877f) with the pattern to follow and tests to write first.

**Files:**
- Modify: `packages/core/src/settings.ts`, `packages/core/src/settings.test.ts`
- Modify: `packages/api/src/routes/settings.ts`, `packages/api/src/routes/settings.test.ts`
- Regenerate: `packages/sdk/openapi.json`, `packages/sdk/src/schema.d.ts`

**Interfaces:**
- Produces: `Settings.tabBadge: OnOff`; `'tabBadge'` in `UserSettingKey`; `effective.tabBadge` in `GET /api/settings`.

- [ ] **Step 1: Write the failing tests.** In `settings.test.ts`, next to the `animations` test: `tabBadge`
  has `scopes` `['farm', 'user']`, type `{ kind: 'choice', values: ['on', 'off'] }`, default `'on'`;
  `isValidSetting('tabBadge', 'off')` is true, `'auto'`, `true` and `null` are false; add `tabBadge: 'on'` to
  the defaults object and the key list those tests already compare. In the API `settings.test.ts` add
  `tabBadge: 'on'` to the defaults object and the row `['a tabBadge value other than on or off', 'mine',
  { tabBadge: 'auto' }]`.
- [ ] **Step 2:** `pnpm vitest run packages/core/src/settings.test.ts packages/api/src/routes/settings.test.ts` — FAIL.
- [ ] **Step 3: Implement.** Add `tabBadge: OnOff` to `Settings` (doc comment: shows a coloured dot on the
  tab icon and a word in the tab title when the farm needs a person), `'tabBadge'` to `UserSettingKey`, the
  `SETTINGS` entry `{ type: choice ON_OFF, default: 'on', scopes: BOTH }`. In the API file add the field to
  `USER_FIELDS` (description: "Whether the browser tab shows a dot on its icon and a word in its title
  when the farm needs a person: `on` or `off`."), `field<'tabBadge'>` in the farm fields and
  `nullable<'tabBadge'>` in the personal ones, exactly where `animations` appears.
- [ ] **Step 4:** `pnpm api:generate`, then rerun the two test files — PASS. `pnpm typecheck`.
- [ ] **Step 5: Commit** `feat(core): add the tabBadge setting` (all files above).

---

### Task 2: The level

**Delegate:** sonnet — ordinary logic, but the edge cases in the tests need judgement.

**Files:**
- Modify: `packages/web/src/features/farm/time.ts` (export `NOW_WITHIN_S = 60`, moved from `NextVisit.tsx`), `packages/web/src/features/farm/NextVisit.tsx` (import it)
- Create: `packages/web/src/app/badgeLevel.ts`, `packages/web/src/app/badgeLevel.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export const BADGE_LEVELS = ['quiet', 'canGo', 'timeToGo', 'trouble'] as const;
  export type BadgeLevel = (typeof BADGE_LEVELS)[number];
  export function badgeLevel(
    printers: readonly PrinterView[] | undefined,
    plan: VisitPlan | undefined,
    now: Date,
  ): BadgeLevel;
  ```
  Types come from `./api.ts`.

Rules (spec 2): the highest applicable level wins. Trouble: any printer with `state === 'error'` and
`mode !== 'out_of_service'`. Time to go: `plan.next.shouldGoAt` is not null and is less than
`NOW_WITHIN_S` seconds ahead of `now` or already past (the same test `NextVisit` uses for "Time to go", so
the tab and the page agree). Can go: `plan.next` exists and its `canGoAt` is less than `NOW_WITHIN_S`
seconds ahead (the page's "Go now"). Otherwise Quiet. A latched check (`needsCheck`) is not Trouble. Missing
data (`undefined`) is Quiet.

- [ ] **Step 1: Write the failing tests** in `badgeLevel.test.ts` with fixtures `printer`, `printing`,
  `visitPlan`, `TEST_NOW` and a local `visit(canGoAt, shouldGoAt)` helper. Names and assertions:
  - `is quiet with no data`: `badgeLevel(undefined, undefined, TEST_NOW)` is `'quiet'`.
  - `is quiet while the can-go time is ten minutes away` → `'quiet'`.
  - `can go once the can-go time has come, before the should-go time` (canGo −1 min, shouldGo +20 min) → `'canGo'`.
  - `can go counts a can-go time within a minute as now` (canGo +30 s) → `'canGo'`.
  - `is time to go at the should-go time, within a minute before it and long after` (+30 s, −5 min) → `'timeToGo'`.
  - `stays can-go during a clearing hold` (`shouldGoAt` null, `onHold: true`, canGo past) → `'canGo'` (Review Focus 2).
  - `is trouble for a printer in error` (`state: 'error'`, quiet plan) → `'trouble'`; also with a due should-go time → `'trouble'`.
  - `does not call an out-of-service printer in error trouble` (`mode: 'out_of_service'`) → `'quiet'` (Review Focus 1).
  - `does not call a latched check trouble` (`state: 'awaiting_clear'`, `needsCheck: 'print_failed'`, plan can-go) → `'canGo'`.
- [ ] **Step 2:** `pnpm vitest run packages/web/src/app/badgeLevel.test.ts` — FAIL (module missing).
- [ ] **Step 3: Implement** `badgeLevel` in `badgeLevel.ts` and move the constant; use `secondsUntil` from `features/farm/time.ts`.
- [ ] **Step 4:** the new test file and `pnpm vitest run packages/web/src/features/farm` — PASS.
- [ ] **Step 5: Commit** `feat(web): work out the tab badge level`.

---

### Task 3: The icon drawing

**Delegate:** sonnet — small canvas and maths code; the tests pin the numbers.

**Files:**
- Create: `packages/web/src/app/tabIcon.ts`, `packages/web/src/app/tabIcon.test.ts`

**Interfaces:**
- Consumes: `BadgeLevel` from `./badgeLevel.ts`.
- Produces:
  ```ts
  export const BADGE_COLORS: Record<'canGo' | 'timeToGo' | 'trouble', string>; // #5ec796 #f29452 #f27474
  export const RING_COLOR = '#181A1F';
  /** Draws the ring and dot on a 64 × 64 icon; nothing for Quiet. */
  export function drawBadge(ctx: BadgeContext, level: BadgeLevel): void;
  export type BadgeContext = Pick<CanvasRenderingContext2D, 'arc' | 'beginPath' | 'fill' | 'fillStyle'>;
  ```

- [ ] **Step 1: Write the failing tests:**
  - `uses the colours of the design tokens`: read `src/styles/tokens.css` as `pwa.test.ts` does; `--color-done`, `--color-check`, `--color-err` equal `BADGE_COLORS.canGo/timeToGo/trouble` (case-insensitive).
  - `rings the dot in the icon's own background`: `RING_COLOR` equals the `rect` fill of `public/favicon.svg`.
  - `drawBadge` with a recording fake context: Quiet records nothing; Can go records `arc(47, 47, 18, 0, 2π)` filled `#181A1F` at alpha 1, then `arc(47, 47, 14, 0, 2π)` filled `#5ec796` at alpha 1; Trouble fills `#f27474`.
- [ ] **Step 2:** `pnpm vitest run packages/web/src/app/tabIcon.test.ts` — FAIL.
- [ ] **Step 3: Implement.** `drawBadge` fills the opaque ring, then the dot; it never changes `globalAlpha`.
- [ ] **Step 4:** run the test file — PASS.
- [ ] **Step 5: Commit** `feat(web): draw the tab badge dot`.

---

### Task 4: The `TabBadge` component

**Delegate:** sonnet — DOM side effects, one clock tick and cleanup; ordinary but easy to get subtly wrong.

**Files:**
- Create: `packages/web/src/app/TabBadge.tsx`, `packages/web/src/app/TabBadge.test.tsx`
- Modify: `packages/web/src/app/Shell.tsx`
- Modify: `packages/web/src/i18n/locales/*/messages.po` (generated)

**Interfaces:**
- Consumes: `badgeLevel`, `BadgeLevel` (Task 2); `drawBadge` (Task 3); `useNow` from `./clock.ts`; `useSettings` from `./settings.ts`; `printersQuery`, `visitQuery` from `./printers.ts`.
- Produces:
  ```ts
  export interface IconPainter {
    /** Shows the barrel with the dot; Quiet shows the original icon. */
    paint(level: BadgeLevel): void;
    /** Puts the original icon back. */
    restore(): void;
  }
  export function createIconPainter(doc: Document): IconPainter;
  export const IconPainterContext: React.Context<IconPainter | null>; // null: create the real one
  export function tabTitle(level: BadgeLevel, words: { timeToGo: string; trouble: string }): string;
  export function TabBadge(): null;
  ```

Behaviour:
- `tabTitle`: `plastic-barrel` for Quiet and Can go; `● {words.timeToGo} · plastic-barrel`; `▲ {words.trouble} · plastic-barrel`.
- `TabBadge` reads the printers and the visit plan with `useQuery({ ...printersQuery(api) })` and
  `visitQuery(api)` (mounted only for `printers.view`, so both are allowed), the level from
  `badgeLevel(printers, plan, useNow(10_000))`, and shows nothing (restores) when
  `settings.effective.tabBadge === 'off'`. It captures `document.title` when it mounts and restores it,
  and the icon, on unmount.
- `createIconPainter`: finds `link[rel="icon"]` in `doc.head`, remembers its `href` and `type`, loads
  `/favicon.svg` into an `Image` once, draws it on a 64 × 64 canvas, calls `drawBadge`, and sets the link's
  `href` to `canvas.toDataURL('image/png')` with `type="image/png"`. Caches the data URL per level. Where the canvas context is unavailable (jsdom) or the image has not loaded, it does nothing.
  The touch icon and manifest are not touched.
- No pulse and no timer of its own: the icon is painted once per level change. Only the 10-second clock
  tick (`useNow`) runs.
- Words come from Lingui (`t\`Time to go\``, `t\`Trouble\``).
- `Shell` renders `{can(me, 'printers.view') && <TabBadge />}` next to the skip link. `KioskShell`
  (kiosk plan) must not render it.

- [ ] **Step 1: Write the failing tests** in `TabBadge.test.tsx` using `renderInApp`, a `FakeClock` at
  `TEST_NOW`, `vi.useFakeTimers()`, a `fakeFetch` serving `/api/settings`, `/api/printers`, `/api/visit`,
  and a recording `IconPainter` supplied through `IconPainterContext`. Names and assertions:
  - `tabTitle` unit: the three title forms above (English words).
  - `keeps the plain title and icon when nobody has to go`: title `plastic-barrel`, last paint `'quiet'`.
  - `shows the can-go level with the plain title`: last paint level `'canGo'`, title `plastic-barrel`.
  - `says Time to go in the title`: should-go time past → title `● Time to go · plastic-barrel`, level `'timeToGo'`.
  - `says Trouble in the title`: a printer `Whiskers` in `error` → `▲ Trouble · plastic-barrel`.
  - `moves on to Time to go when the should-go time passes` (Review Focus 5): can-go level first; advance the
    `FakeClock` and the timers past `shouldGoAt`; title changes, `fakeFetch` saw no second `/api/visit`.
  - `paints the dot once and never repaints it on a timer, at any level`: for Can go, Time to go and Trouble,
    the paint count does not grow after advancing 5 s.
  - `leaves the plain title and icon when the visit cannot be loaded` (`/api/visit` → 403) (Review Focus 3).
  - `shows nothing when the setting is off`: `effective.tabBadge: 'off'` with a due visit → plain title, no paint, `restore` called.
  - `puts the original icon and title back on unmount` (Review Focus 4).
  - A `Shell` test (add to an existing App-level test or here): a user without `printers.view` gets no
    `TabBadge` (no `/api/visit` request).
- [ ] **Step 2:** `pnpm vitest run packages/web/src/app/TabBadge.test.tsx` — FAIL.
- [ ] **Step 3: Implement** `TabBadge.tsx` and the `Shell` mount.
- [ ] **Step 4:** the test file, `pnpm vitest run packages/web/src/app` and `pnpm typecheck` — PASS.
- [ ] **Step 5: i18n.** `pnpm i18n:extract`; fill the Ukrainian entries (`Time to go` already exists; `Trouble` → `Біда`);
  `pnpm i18n:check`.
- [ ] **Step 6: Commit** `feat(web): show the farm's level on the tab icon and title`.

---

### Task 5: The setting and its explainer

**Delegate:** sonnet — UI on the existing Personalisation form; goes through `better-design` (ADR 0010).

**Files:**
- Modify: `packages/web/src/features/settings/Personalisation.tsx`, `Personalisation.test.tsx`
- Create: `packages/web/src/features/settings/TabIconExplainer.tsx`, `TabIconExplainer.test.tsx`
- Modify: `packages/web/src/i18n/locales/*/messages.po` (generated)

**Interfaces:**
- Consumes: `tabBadge` setting (Task 1); `BadgeLevel`, `BADGE_LEVELS` (Task 2); `BADGE_COLORS` (Task 3); `useMe`, `can` from `../../app/session.ts`.
- Produces: `TabIconExplainer(): JSX.Element` — a React Aria `Disclosure` titled "What is this icon?".

Behaviour:
- Before building, call `get-ui-principle` and `get-ux-principle` of the better-design MCP; after, run `get-review-rules`, `check-comprehension`, `inspect-spacing` on the new section and fix critical and serious findings. No kits are committed.
- Add `'tabBadge'` to `PERSONALISATION_KEYS`. A new `Section` after Animations, with `SettingLevels setting="tabBadge"`, the hint, `FarmLine` for a person (reset label `Use the farm’s badge`), and an On/Off `SegmentedControl` like Animations.
- The whole section (and its explainer) renders only when the viewer has `printers.view`, on the farm form and on a person's form alike. Saving other settings from a viewer without it leaves `tabBadge` out of the request.
- The explainer lists the four levels. Each row has a small picture (the `/favicon.svg` image with a dot positioned over it: centre 73.4 % / 73.4 %, diameter 43.75 %, ring from a box-shadow, colours from `BADGE_COLORS`; the dot is still), the level name and one line. It ends with the cat example.

| Where | English | Ukrainian |
|---|---|---|
| Section title and label | Badge on the tab icon | Індикатор на іконці вкладки |
| Hint | Shows a dot on the tab icon when the farm needs you. | Показує крапку на іконці вкладки, коли ферма на вас чекає. |
| Disclosure | What is this icon? | Що це за значок? |
| Quiet | Nothing to do | Тихо |
| Quiet line | No dot. Nobody has to go yet. | Крапки немає. Йти нікому не треба. |
| Can go | Can go | Можна йти |
| Can go line | A green dot. You can go to the printers now, but nobody is calling you yet. | Зелена крапка. Можна йти до принтерів, але вас ще не кличуть. |
| Time to go | Time to go | Пора |
| Time to go line | An orange dot, and “Time to go” in the tab title. It is time to go. | Помаранчева крапка і слово «Пора» в заголовку вкладки. Час іти. |
| Trouble | Trouble | Біда |
| Trouble line | A red dot, and “Trouble” in the title. A printer in service is in error. | Червона крапка і слово «Біда» в заголовку. Принтер у роботі стоїть із помилкою. |
| Example | Mittens waits for her plate: the dot is green until it is time, then orange. | Мурка чекає на свою пластину: крапка зелена, доки не настане час, а тоді помаранчева. |

- [ ] **Step 1: Write the failing tests.** `Personalisation.test.tsx` (existing `serve`/`renderAt` helpers):
  - `shows the badge setting to someone with printers.view`: heading `Badge on the tab icon`, On selected by default.
  - `hides the badge setting from someone without printers.view` (admin with only `settings.manage`): no such heading, no "What is this icon?".
  - `saves the badge off as a personal value`: choose Off, save; the `PUT /api/settings/mine` body is `{ tabBadge: 'off' }`.
  - `follows the farm and can go back to it`: with a personal `off` and farm `on`, the farm line reads `The farm’s value: On`; the reset button clears the override (`tabBadge: null`).
  - `TabIconExplainer.test.tsx`: collapsed at first; after a click the four level names `Nothing to do`, `Can go`, `Time to go`, `Trouble` and the example are visible.
- [ ] **Step 2:** `pnpm vitest run packages/web/src/features/settings` — FAIL.
- [ ] **Step 3: Implement** the section and `TabIconExplainer.tsx`; render the page in a browser tab you control (Playwright, see Task 6) and look at it before review.
- [ ] **Step 4:** the settings tests and `pnpm typecheck` — PASS.
- [ ] **Step 5: i18n.** `pnpm i18n:extract`; fill every Ukrainian message from the table above; `pnpm i18n:check`.
- [ ] **Step 6: Commit** `feat(web): add the tab badge setting and its explainer`.

---

### Task 6: Visual check and status

**Delegate:** sonnet — a throwaway script plus small doc edits.

**Files:**
- Create (not committed, gitignored): `.local-data/shots-f40/` with `render.mjs`, PNGs and `README.md`
- Modify: `docs/superpowers/specs/2026-10-29-favicon-badge-design.md` (status line: built, links the plan), `docs/superpowers/specs/2026-10-25-farm-manager-design.md` ({12.4z}: "Built; designed in …")

- [ ] **Step 1: Render.** Bundle `tabIcon.ts` for a page with esbuild (from the repo's `node_modules`), then with headless Chromium through `playwright@1.48.2` (cache `~/.cache/ms-playwright`) draw `public/favicon.svg` plus `drawBadge` for each level at 16 and 32 px (scaled from the 64 px canvas, as a tab does) on a light and a dark strip, and save the PNGs. Do not use port 18080 or `.local-data/server.env`.
- [ ] **Step 2:** Write `README.md` next to the PNGs: what each file shows, and what was and was not checked.
- [ ] **Step 3:** Look at the PNGs: the dot reads at 16 px, the ring separates it from the barrel, the three colours differ.
- [ ] **Step 4: Docs.** Edit the two status lines above.
- [ ] **Step 5: Final check.** `pnpm check` green (rerun the file for a flaky moonraker host-stats or ext-telegram test); `pnpm docs:schema --check` and `pnpm api:generate --check` pass.
- [ ] **Step 6: Commit** `docs(spec): mark the favicon badge built`.

---

## Open questions

All were decided by the builder and stay open for the owner.

1. **Decided by the owner, 2026-10-30:** no animation. A first build pulsed the dot (eight frames per cycle,
   35–100 % opacity). On a real tab it drew a few frames a second and the faint frames were hard to see,
   so the dot is now still and fully opaque at every level; the Animations setting does not affect it.
2. **[default]** "The should-go time has come" uses the overview's one-minute window (`NOW_WITHIN_S`), so the
   tab turns orange when the page says "Time to go", not up to a minute later.
3. **[default]** The icon is painted on a canvas and set as a PNG data URL, not as an SVG data URL, so
   browsers that ignore SVG icons still get the dot.
4. **[default]** The server's content security policy allows `data:` images, which the canvas icon needs
   (commit `84b9c42`).
5. **[default]** The clock is read every 10 seconds; the event stream still changes the level at once.
6. **[default]** The printers and the visit plan load in the shell for anyone with `printers.view`, on every
   page, not only the farm page.
7. **[default]** The setting sits under Animations on the Personalisation tab.
8. **[default]** Kiosks are covered by mounting `TabBadge` in `Shell` only; the kiosk plan's `KioskShell`
   must not mount it. No kiosk code exists yet, so nothing tests this.
9. **[default]** The overview already says "Пора йти" for "Time to go"; the owner chose "Пора" for the tab
   and the level name, so those two use a message context (`tab badge`) and the overview keeps its text.
10. **[default]** The setting stays off until the settings have loaded, so a person who turned it off never
    sees a dot flash.
