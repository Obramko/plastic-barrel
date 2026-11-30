# Web bundle size: design and plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The sign-in page and the farm page load far less JavaScript, and a check in `pnpm check` keeps
them from growing back. Today every page, the printer page and both languages' messages load before the
sign-in page can show.

**Architecture:** Measure first, with a small tool that builds the web app and adds up, per page, the
gzipped JavaScript the page needs before it can show. Budgets for four pages live in
`packages/web/bundle-budget.json`; the tool fails when a page is over. Then split: the signed-in shell,
the farm page and the printer page load on demand like the other pages already do, `@plastic-barrel/core`
tells the bundler it has no side effects so unused modules (and `tapable`) drop out, only the language in
use loads its messages, and the printer page's System tab loads when it is opened. The service worker
learns to keep what the page loaded before it took control, so the app still opens offline after one
visit. Design and plan share this file because the task is small (contributor agent workflow design,
"What can become an issue"). Backlog item F49.

**Tech Stack:** Vite 8 (Rolldown), React 19 `lazy`, TanStack Router `lazyRouteComponent`, Lingui 6, Node 24
scripts in `tools/`, Vitest.

**Spec:** this file, and main design 7.6 (the PWA; amended with this plan) and
`docs/superpowers/plans/done/2026-10-27-m1-tails.md` ("load rarely used pages on demand"), which split the
rare pages and kept the farm and printer pages in the main chunk.

**Checked against main at:** `58456d4`

**Phases and issues:** two phases, each one issue. Phase 2 is blocked by phase 1.

## Global Constraints

- Write the failing test first. The size check is the test of the splitting tasks: lower the budget
  first, see the check fail, then split.
- Behaviour does not change: every page shows what it shows today, in the same language, and the
  whole-app tests pass. A page that now loads on demand shows the router's pending text
  (`RoutePending`) for the moment it loads, as the other lazy pages do.
- Add no package dependency. The tool uses Node's own `zlib` and `child_process`, and Vite from the web
  package.
- The tool builds into a temporary folder and never touches `packages/web/dist`, which the server
  serves.
- Sizes are gzip at Node's default level, in kB of 1000 bytes, JavaScript only. CSS is one file of
  10.8 kB gzip for the whole app and is out of scope; fonts load by `unicode-range` and are out of scope.
- `Date.now()` and `new Date()` are rejected in package sources (Biome plugin
  `tools/biome/no-direct-time.grit`); the tool lives in `tools/` and needs no time.
- Never edit the message catalogs by hand. This task adds no message.
- Examples use cats and cat toys. No Russian. Commits end with the `Co-Authored-By` trailer
  (`AGENTS.md`). Every decision the owner gives is written into "Rulings" with a link to the comment.

## Scope

- `tools/bundle-size/` (new): `sizes.ts`, `sizes.test.ts`, `check.ts`
- `package.json` (scripts), `.github/workflows/ci.yml`
- `packages/web/bundle-budget.json` (new)
- `packages/core/package.json` (`sideEffects`)
- `packages/web/src/app/router.tsx`, `Root.tsx`, `Shell.tsx`, `navItems.tsx` (new)
- `packages/web/src/features/settings/SetupView.tsx`
- `packages/web/src/main.tsx`, `packages/web/public/sw.js`, `packages/web/src/pwa.test.ts`
- `packages/web/src/i18n/i18n.ts`, `packages/web/src/i18n/i18n.test.ts`, `packages/web/src/test/setup.ts`,
  `packages/web/src/app/LanguageSwitch.tsx`, `packages/web/src/app/settings.ts`
- `packages/web/src/features/printer/PrinterDetail.tsx`, `HealthPanel.tsx`, `ActiveWarnings.tsx` (new),
  `SystemTab.tsx` (new)
- `docs/superpowers/specs/2026-10-25-farm-manager-design.md` (7.6, already amended with this plan)

## What happens at `58456d4`

Measured with `pnpm build:web` and the method of "Measuring" below, gzip in kB:

| Page | JavaScript before it shows | Files |
|---|---|---|
| Sign-in | 327.3 | 27 |
| Farm page (signed in) | 327.3 | 27 |
| Printer page | 327.3 | 27 |
| Farm settings | 425.6 | 37 |
| Account | 422.2 | 36 |
| Every chunk together | 480.1 (1545 kB raw) | 52 |

The sign-in page, the farm page and the printer page load the same 27 files, because:

- `app/router.tsx` imports `FarmPage` and `PrinterPage` statically (lines 12 to 14), so the farm and
  printer features, the cameras, the charts and the System tab's panels are in the first load.
- The router's root route is `Root`, which imports `Shell` statically (`app/Root.tsx`, line 3), so the
  sidebar, the event stream and the hold banner load before `Root` knows whether anyone is signed in.
- `i18n/i18n.ts` imports both catalogs (lines 2 and 3), 137.5 kB of the first load before compression.
- `@plastic-barrel/core` has no `sideEffects` field, so the bundler keeps every module the web reaches
  through its `index.ts` re-exports, `tapable` included (16.3 kB raw). The web uses only small parts of
  core (settings, clock, a few constants).

The first load before compression, by source: `react-dom` 202 kB, `react-aria` 151 kB, the two
catalogs 138 kB, the printer feature 60 kB, Carbon icons 51 kB (tree-shaken already), the router 50 kB,
the farm feature 50 kB, `react-aria-components` 48 kB, TanStack Query 32 kB, `react-stately` 24 kB,
`tapable` 16 kB.

What is already right and stays: the rare pages load through `lazyRouteComponent` with
`defaultPreload: 'intent'`; `countries-and-timezones` (32 kB raw) is only in the lazy Personalisation
chunk and is needed there (browsers list some zones under names IANA has replaced); `uqr` is only in the
lazy account chunk; Carbon icons are imported one by one.

`public/sw.js` keeps, at install, the files `index.html` names and the woff2 fonts their CSS names
(`keepShell`), and later every `/assets/` file the app fetches through it. It keeps at most 100 assets
(`ASSET_LIMIT`) and prunes the oldest first. The build has 52 JavaScript files, 1 CSS file and 27 woff2
fonts today, so the limit is nearly reached already.

An experiment on a scratch copy at `58456d4` (the farm and printer pages and the shell lazy, core
without side effects, one catalog) measured: sign-in 184.7, farm page 285.3, printer page 287.7, farm
settings 353.4 (with the English catalog; the Ukrainian one adds about 7). The targets below come from
it.

## Design

### Measuring

A page's size is the gzipped size of every JavaScript file it needs before it shows: the closure, over
the static `imports` of Vite's build manifest (`.vite/manifest.json`), of a list of manifest keys.
Dynamic imports are not followed: they are other pages.

`tools/bundle-size/sizes.ts`, pure:

```ts
/** One entry of Vite's build manifest; only the fields the closure needs. */
export interface ManifestChunk {
  file: string;
  imports?: string[];
}
export type Manifest = Record<string, ManifestChunk>;

/** A page: the manifest keys it starts from, and its budget in kB of gzip. */
export interface PageBudget {
  modules: string[];
  maxKB: number;
}

export interface PageSize {
  name: string;
  kB: number;
  files: number;
  maxKB: number;
  /** Manifest keys of `modules` the build does not have; a page that names one fails. */
  missing: string[];
}

/** Each page's size: the files reachable through static imports, summed once each with `sizeOf`. */
export function pageSizes(
  manifest: Manifest,
  pages: Record<string, PageBudget>,
  sizeOf: (file: string) => number,
): PageSize[]
```

`tools/bundle-size/check.ts`, the command `pnpm size:web`:

1. Builds the web app into a new temporary folder (`fs.mkdtempSync(path.join(os.tmpdir(),
   'pb-bundle-'))`) with `pnpm --filter @plastic-barrel/web exec vite build --manifest --outDir <tmp>
   --emptyOutDir`, through `execFileSync` with `stdio: 'inherit'`.
2. Reads `<tmp>/.vite/manifest.json` and `packages/web/bundle-budget.json`.
3. Calls `pageSizes` with `sizeOf = (file) => zlib.gzipSync(fs.readFileSync(path.join(tmp, file))).length`.
4. Prints one line per page: `sign-in      184.9 kB of 190 kB (5 files)`, with `over by 3.1 kB` for a
   page over its budget and `missing src/pages/WhiskersPage.tsx` for a key the build lacks.
5. Removes the folder, and exits 1 when any page is over or misses a key.

The budget file, `packages/web/bundle-budget.json`, names each page by the manifest keys it starts from.
The keys are source paths relative to `packages/web`; only entries Vite gives a source key (the entry
`index.html` and every module loaded through a dynamic import) can be named, which is why the shell
becomes its own dynamic import below. The Ukrainian catalog, the larger one, counts for every page.

```json
{
  "$comment": "Gzipped JavaScript each page needs before it shows; checked by pnpm size:web. See docs/superpowers/plans/done/2026-11-03-web-bundle-size.md.",
  "pages": {
    "sign-in": { "modules": ["index.html"], "maxKB": 334 },
    "farm": { "modules": ["index.html"], "maxKB": 334 },
    "printer": { "modules": ["index.html"], "maxKB": 334 },
    "farm-settings": { "modules": ["index.html", "src/pages/FarmSettingsPage.tsx"], "maxKB": 434 }
  }
}
```

This is the file at `58456d4`: today's sizes plus 2 %, and the farm and printer pages name only
`index.html` because they are still in the first load. Task 1.3 gives them their own keys. The tool
reads only `pages`.

Root scripts: `"size:web": "node tools/bundle-size/check.ts"`, and `pnpm check` runs it after
`pnpm test`. CI runs it after the API check. `check:changed` does not run it (it builds the app; once is
enough before a branch is handed over).

### Targets

The acceptance criteria. Each phase ends with the budgets lowered to what it reached, plus at most 2 %
and never above its targets.

| Page | Today | After phase 1 | After phase 2 |
|---|---|---|---|
| Sign-in | 327.3 | at most 215 | at most 190 |
| Farm page | 327.3 | at most 315 | at most 290 |
| Printer page | 327.3 | at most 315 | at most 285 |
| Farm settings | 425.6 | at most 390 | at most 365 |

The page keys after phase 1: sign-in `index.html`; farm `index.html`, `src/app/Shell.tsx`,
`src/pages/FarmPage.tsx`; printer `index.html`, `src/app/Shell.tsx`, `src/pages/PrinterPage.tsx`; farm
settings `index.html`, `src/app/Shell.tsx`, `src/pages/FarmSettingsPage.tsx`. Phase 2 adds
`src/i18n/locales/uk/messages.po` to each.

### Splitting (phase 1)

- **Core without side effects.** `packages/core/package.json` gets `"sideEffects": false`. Check first
  that no module of `packages/core/src` does something at import time that another module relies on
  (registering, patching a global): `grep -n "^[a-z].*(" packages/core/src/*.ts` and read what is not a
  declaration. The server runs core from source with Node and is not affected.
- **The farm and printer pages on demand.** `router.tsx` loads `FarmPage` and `PrinterPage` through
  `lazyRouteComponent` like the rest, and the comment above the lazy pages says every page now loads on
  demand. `NotFoundPage` stays static: it is tiny and shows when a lazy page cannot be found.
- **The shell on demand.** `useNavItems` and the `NavItem` type move from `app/Shell.tsx` to
  `app/navItems.tsx`, and `SetupView.tsx` imports them from there, so nothing but `Root` imports
  `Shell.tsx`. `Root` loads it with `lazy`:

  ```ts
  /** The signed-in frame loads on its own, so the sign-in page does not wait for it. */
  const loadShell = () => import('./Shell.tsx');
  const Shell = lazy(() => loadShell().then((module) => ({ default: module.Shell })));
  ```

  While `GET /api/auth/me` is pending, `Root` calls `void loadShell()`, so a signed-in person does not
  wait for the shell after the answer **[default]**. A signed-out visitor sees the sign-in page as soon
  as the answer comes; the shell finishes downloading in the background. The signed-in branch renders
  `<Suspense fallback={loading}><Shell me={me.data} /></Suspense>`, where `loading` is the existing
  "Loading…" `<main>` of `Root`.
- **What the worker keeps.** After registering, `main.tsx` waits for `navigator.serviceWorker.ready`
  and posts `{ type: 'keep', paths }` to `registration.active`, where `paths` are the distinct
  pathnames of `performance.getEntriesByType('resource')` that start with `/assets/`. `sw.js` handles
  the message: it keeps each path that is a string starting with `/assets/` and containing no `..`
  (`cache.add`, one at a time, a failure skipped), then prunes, inside `event.waitUntil`. This covers
  what the page loaded before the worker took control: on a first visit the farm page's chunks load
  before the worker is active, and without it the app could not open offline after that one visit.
  `ASSET_LIMIT` goes from 100 to 200: the split adds about 16 chunks, and with the fonts the build is
  near 100 files.

### Splitting (phase 2)

- **One catalog at a time.** `i18n.ts` no longer imports the catalogs. It gets:

  ```ts
  const CATALOGS: Record<Locale, () => Promise<{ messages: Messages }>> = {
    en: () => import('./locales/en/messages.po'),
    uk: () => import('./locales/uk/messages.po'),
  };

  /** Loads a language's messages once; the app shows a language only after this. */
  export async function loadLocale(locale: Locale): Promise<void>

  /** Loads the language, then switches to it and remembers it when asked. */
  export async function switchLocale(locale: Locale, remember = false): Promise<void>
  ```

  `activateLocale` stays synchronous and is for a language already loaded; it throws
  `Error('The messages of <locale> are not loaded')` otherwise, so a missing load shows in tests.
  `main.tsx` awaits `loadLocale(initialLocale())` before `activateLocale` and `createRoot`.
  `LanguageSwitch` and `useEffectiveLanguage` (`app/settings.ts`) call `void switchLocale(...)` where
  they call `activateLocale` today. `test/setup.ts` awaits `loadLocale('en')` and `loadLocale('uk')`
  at the top (setup files may use top-level `await`), so the tests' many `activateLocale('uk')` calls
  keep working unchanged.
- **The System tab on demand.** `ActiveWarnings` and the helpers only it and `HealthPanel` share move
  from `HealthPanel.tsx` to `ActiveWarnings.tsx`; `HealthPanel.tsx` imports them. A new `SystemTab.tsx`
  exports `SystemTab({ printer, canManage })` with what the System tab panel holds today (`HealthPanel`,
  and `HostPanel` and `ConfigFilesPanel` in their grid). `PrinterDetail` loads it with
  `lazy(() => import('./SystemTab.tsx').then(...))` inside `<Suspense fallback={<p role="status"
  className="m-0 text-muted"><Trans>Loading…</Trans></p>}>`, and calls the import when the pointer
  rests on the System tab (`onHoverStart` of its `Tab`), so it is usually there when the tab opens. The
  overview tab keeps the bed level, the temperature chart and the cameras: people open the printer page
  to see them.

## Order and other issues

- Phase 2 is blocked by phase 1: it lowers budgets phase 1 creates and adds catalog keys to its pages.
- The farm walk-through plan (`docs/superpowers/plans/done/2026-11-03-farm-walkthrough.md`, F62) changes
  `app/router.tsx` (phase A: the farm page's search; phase C: the `/walk` route) and `app/Shell.tsx`
  (phase C: no chrome on `/walk`). Neither blocks the other; whichever merges second rebases. A
  `/walk` route added after phase 1 is lazy like every other page, and walk-through code stays out of
  the farm and printer pages' chunks, which the budgets will catch.
- The light log plan (`2026-11-03-light-log-message.md`, F67) adds tests to
  `features/printer/HealthPanel.test.tsx` and changes no `HealthPanel.tsx` code; phase 2 moves code out
  of `HealthPanel.tsx`. No overlap in lines.

## Questions for the owner

Where a task depends on an answer below, the agent first looks in the issue for the owner's answer. If
there is none, it builds the **[default]**. A new question that comes up while building goes to the
issue, and the agent waits.

1. The targets. Default: the table in "Targets", sign-in at most 190 kB and the farm page at most
   290 kB of gzipped JavaScript. Example: Whiskers opens the app on a phone at the farm; today the sign-in
   page waits for 327 kB, after this for under 190. Recommended: these; they are what the experiment
   reached with a little room.
2. Start loading the shell while the server is asked who is signed in? Default: yes. Example: Mittens's
   owner, signed in, opens the app; the shell downloads at the same time as `/api/auth/me` instead of
   after it. A signed-out visitor downloads it too, in the background, after the sign-in page shows.
   Recommended: yes; signed-in visits are the usual case, and the sign-in page does not wait for it.
3. Run the size check in `pnpm check` and CI? Default: yes, not in `check:changed`. Example: a pull
   request that imports the whole charts module into the farm page fails `pnpm check` with "farm 301.2
   kB of 290 kB, over by 11.2 kB". Recommended: yes; the build takes about a second.
4. Load the Ukrainian or English messages on demand, at the cost of one more request before the first
   screen? Default: yes. Example: a phone at the farm downloads only the Ukrainian messages (about 27 kB)
   instead of both (about 47 kB). Recommended: yes; the extra request is small and on the same server.

## Phase 1: measure, and split the shell and the pages

**Goal:** a size check with budgets for four pages, the shell and the farm and printer pages loaded on
demand, core without side effects, and the service worker keeping what the first visit loaded.

**Blocked by:** nothing.

### Task 1.1: The size check

**Delegate:** sonnet. A pure closure over a manifest with table tests, and a small command around it.

**Files:**
- Create: `tools/bundle-size/sizes.ts`, `tools/bundle-size/check.ts`, `packages/web/bundle-budget.json`
- Modify: `package.json`, `.github/workflows/ci.yml`
- Test: `tools/bundle-size/sizes.test.ts`

- [ ] **Step 1: Failing tests** in `sizes.test.ts`, with a hand-written manifest: `index.html` imports
  `_react-luna.js` and `_aria-socks.js`; `src/pages/FarmPage.tsx` imports `_aria-socks.js` and
  `_tiles-tiger.js`; `_tiles-tiger.js` imports `_react-luna.js`; sizes from a map.
  - `adds up the files a page reaches through static imports`
  - `counts a file shared by two modules of one page once`
  - `does not follow dynamic imports` (`dynamicImports` on `index.html` are ignored)
  - `reports a module the build does not have` (`src/pages/WhiskersPage.tsx` in `missing`)
  - `compares each page with its budget` (`kB` rounded to one decimal, `maxKB` passed through)
- [ ] **Step 2: Run** `pnpm exec vitest run tools/bundle-size/sizes.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** "Measuring". The budget file starts with the four pages, each listing only
  `index.html` except farm settings (`index.html`, `src/pages/FarmSettingsPage.tsx`), and the budgets
  of today plus 2 %: 334, 334, 334 and 434.
- [ ] **Step 4: Run** the tests again and `pnpm size:web`. Expected: PASS; the printed sizes match
  "What happens" within 1 kB. Write them into the commit message.
- [ ] **Step 5: Commit** `build(web): check the size of what each page loads first`.

### Task 1.2: Core without side effects

**Delegate:** haiku. One field after a read of the package.

**Files:**
- Modify: `packages/core/package.json`, `packages/web/bundle-budget.json`

- [ ] **Step 1: Lower** every budget to today's size plus 2 % minus 4 kB (the experiment measured
  4.4 kB of gzip for `tapable` and the unused core modules) and run `pnpm size:web`. Expected: FAIL on
  all four.
- [ ] **Step 2: Read** core as "Core without side effects" says, add the field, and run
  `pnpm size:web`. Expected: PASS.
- [ ] **Step 3: Run** `pnpm exec vitest run packages/web packages/core` and
  `pnpm --filter @plastic-barrel/web typecheck`. Expected: PASS.
- [ ] **Step 4: Set** the budgets to the new sizes plus 2 % and commit
  `perf(web): let the bundler drop unused core modules`.

### Task 1.3: The shell and the farm and printer pages on demand

**Delegate:** sonnet. Two lazy routes, a lazy component with a preload, and a move of one hook.

**Files:**
- Create: `packages/web/src/app/navItems.tsx`
- Modify: `app/router.tsx`, `app/Root.tsx`, `app/Shell.tsx`, `features/settings/SetupView.tsx`,
  `packages/web/bundle-budget.json`

- [ ] **Step 1: Set** the budgets and keys of "Targets" after phase 1 (sign-in 215, farm 315, printer
  315, farm settings 390, with `src/app/Shell.tsx` and the page modules), and run `pnpm size:web`.
  Expected: FAIL, the shell and page keys are missing and sign-in is over.
- [ ] **Step 2: Implement** "The farm and printer pages on demand" and "The shell on demand".
- [ ] **Step 3: Run** `pnpm size:web`. Expected: PASS, every page within its target. Then
  `pnpm exec vitest run packages/web` and `pnpm --filter @plastic-barrel/web typecheck`. Expected: PASS.
  A whole-app test that now fails because a page appears a moment later waits for it with `findBy...`;
  change nothing else in it.
- [ ] **Step 4: Set** the budgets to the measured sizes plus 2 %, never above the targets, and commit
  `perf(web): load the shell and the farm and printer pages on demand`, with the sizes before and after
  in the message.

### Task 1.4: The worker keeps what the page loaded

**Delegate:** sonnet. A message between the page and the service worker, tested with the worker fake of
`pwa.test.ts`.

**Files:**
- Modify: `packages/web/public/sw.js`, `packages/web/src/main.tsx`
- Test: `packages/web/src/pwa.test.ts`

- [ ] **Step 1: Failing tests** in `pwa.test.ts`, `describe('the service worker')`:
  - `keeps the assets the page says it loaded, so the app opens offline after one visit`: a started
    worker gets `{ type: 'keep', paths: ['/assets/FarmPage-mittens.js', '/assets/uk-socks.js'] }`;
    offline, both are served from the cache.
  - `keeps only the app's own hashed assets`: `'/api/printers'`, `'/sw.js'`,
    `'/assets/../manifest.webmanifest'`, `'https://cat-toys.example/assets/x.js'` and `42` are not
    fetched or kept.
  - `skips an asset that cannot be fetched and keeps the rest`.
  - change `keeps a bounded number of assets` to 250 fetches and at most 200 kept.
- [ ] **Step 2: Run** `pnpm exec vitest run packages/web/src/pwa.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** "What the worker keeps" in `sw.js` and `main.tsx`, and set `ASSET_LIMIT` to
  200. Update the comment at the top of `SHELL_FILES`: pages loaded on demand are kept when the app
  loads them or tells the worker it did.
- [ ] **Step 4: Run** the same file. Expected: PASS.
- [ ] **Step 5: Commit** `fix(web): keep the pages the first visit loaded for offline use`.

### Task 1.5: The full check

**Delegate:** haiku. Commands only.

- [ ] **Step 1:** Run `pnpm check`. Expected: it passes, with `pnpm size:web` in it.
- [ ] **Step 2:** `pnpm build:web`, `pnpm dev:sim` and `pnpm dev:server`; open the app, sign in, open
  a printer and the settings, and check the browser console for CSP errors and failed chunk loads.
  Expected: none.

### Review Focus (phase 1)

- The tool never writes into `packages/web/dist`, and it fails on a missing key instead of passing a
  page it cannot measure.
- No page except `Root` imports `Shell.tsx`; `SetupView` still shows the same links.
- `sideEffects: false` drops nothing the web needs at run time.
- The worker keeps only same-origin `/assets/` paths a message names.

## Phase 2: one language at a time, and the System tab on demand

**Goal:** only the messages of the language in use load, and the printer page's System tab loads when it
is opened; the budgets reach the final targets.

**Blocked by:** phase 1.

### Task 2.1: One catalog at a time

**Delegate:** sonnet. An async load before the first render and in the two places that switch language,
with the tests' setup loading both.

**Files:**
- Modify: `packages/web/src/i18n/i18n.ts`, `packages/web/src/main.tsx`, `app/LanguageSwitch.tsx`,
  `app/settings.ts`, `test/setup.ts`, `packages/web/bundle-budget.json`
- Test: `packages/web/src/i18n/i18n.test.ts`

- [ ] **Step 1: Failing tests** in `i18n.test.ts`:
  - `loads a language's messages once` (two `loadLocale('uk')` calls; `i18n.messages` holds the
    Ukrainian text of "Close", «Закрити»)
  - `switchLocale loads, then switches and remembers` (`switchLocale('uk', true)`: `i18n.locale` is
    `uk`, `localStorage` holds it, `<html lang>` is `uk`)
  - `activateLocale refuses a language that is not loaded` (on a fresh `i18n` instance through
    `vi.resetModules()` and a dynamic import of `i18n.ts`)

  Then add `src/i18n/locales/uk/messages.po` to every page of the budget file and lower sign-in to 190,
  and run `pnpm size:web`. Expected: FAIL (the key is missing, sign-in over).
- [ ] **Step 2: Run** `pnpm exec vitest run packages/web/src/i18n/i18n.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** "One catalog at a time".
- [ ] **Step 4: Run** the same file, `pnpm exec vitest run packages/web`, `pnpm size:web` and
  `pnpm --filter @plastic-barrel/web typecheck`. Expected: PASS; sign-in within 190.
- [ ] **Step 5: Commit** `perf(web): load only the messages of the language in use`.

### Task 2.2: The System tab on demand

**Delegate:** sonnet. A move of one component into its own file and a lazy tab panel.

**Files:**
- Create: `features/printer/ActiveWarnings.tsx`, `features/printer/SystemTab.tsx`
- Modify: `features/printer/HealthPanel.tsx`, `features/printer/PrinterDetail.tsx`,
  `packages/web/bundle-budget.json`

- [ ] **Step 1: Lower** the printer budget to 285 and run `pnpm size:web`. Expected: FAIL, or PASS
  with less than 2 kB to spare; note which in the commit.
- [ ] **Step 2: Implement** "The System tab on demand".
- [ ] **Step 3: Run** `pnpm exec vitest run packages/web/src/features/printer` (the System tab tests open
  the tab and wait for its content with `findBy...`), `pnpm size:web` and
  `pnpm --filter @plastic-barrel/web typecheck`. Expected: PASS; the printer page within 285.
- [ ] **Step 4: Commit** `perf(web): load the printer page's System tab when it opens`.

### Task 2.3: Final budgets and the full check

**Delegate:** haiku. Numbers and commands.

- [ ] **Step 1:** Set every budget to its measured size plus 2 %, never above the final targets (190,
  290, 285, 365). Commit `build(web): tighten the page size budgets`, with the table of sizes before
  phase 1 and now in the message.
- [ ] **Step 2:** Run `pnpm check`. Expected: it passes.
- [ ] **Step 3:** As in Task 1.5, Step 2, and also switch the language on the sign-in page and on the
  account page: the texts change at once, with no English flash after a reload in Ukrainian.

### Review Focus (phase 2)

- No screen renders before its language's messages are loaded; no test needed a change besides the
  setup file and `findBy...` waits.
- The overview tab of the printer page shows exactly what it showed before.
- The budget file's numbers are the measured sizes plus at most 2 %.

## Rulings

The owner confirmed every **[default]** in this file on 2026-11-03.

The pull request adds its own rulings here, each with a link to the owner's comment when it records a
decision.
