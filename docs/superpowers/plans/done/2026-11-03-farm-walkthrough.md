# Farm walk-through: plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A person looks over the farm one printer after another: previous and next on the printer page, a
full-screen walk-through with the camera big and the state beside it, an optional slideshow, and lights
switched on ahead of time on the printers around the one on screen.

**Architecture:** Web only, plus four settings in the core registry. One pure function puts the printers
in the dashboard's order and narrows them by the page's context (the tag), and every part walks that
list. The dashboard's tag moves into the address so links carry it. The walk-through is a lazy route
`/walk` that the shell draws without its sidebar and bottom bar. The slide reuses the printer page's
camera view and the dashboard's tile. The neighbours' lights go through the existing lease hook, which
learns to hold a lease for a camera without a box on screen. No API, no table and no migration.
Backlog item F62.

**Tech Stack:** TypeScript, React 19, TanStack Router and Query, React Aria Components, Tailwind v4 with
our tokens, Lingui, Vitest with Testing Library.

**Spec:** `docs/superpowers/specs/2026-11-01-farm-walkthrough-design.md` (all of it; section 12 lists the
defaults, items 14 to 20 were added with this plan). Also section 4 of
`docs/superpowers/specs/2026-10-31-camera-light-design.md` (leases, amended with this plan), section 12
of `docs/superpowers/specs/2026-10-29-kiosk-mode-design.md` and main design 4.1.10, 4.9.5 and 9.4a.
Mockups: `docs/design/walkthrough/`.

**Checked against main at:** `58456d4`

**Phases and issues:** five phases that each make one issue, A to E, and a kiosk phase F that waits for
kiosk mode. See "Order and other issues".

## Global Constraints

- Write the failing test first.
- Tests use the fake clock, `fakeFetch` and the fixtures in `packages/web/src/test/`. They never talk to
  a real printer, camera or light. Fake printers, places and tags use cats and cat toys: Mittens,
  Whiskers, Fluffy, Tigger and Snowball in "Cat tower" and "Window rack", the tag "tall".
- `Date.now()` and `new Date()` are rejected in package sources (Biome plugin
  `tools/biome/no-direct-time.grit`). Web code takes the time from `useClock()` or `useNow()`.
- UI follows ADR 0010 and `AGENTS.md`: React Aria Components, our tokens in
  `packages/web/src/styles/tokens.css`, Carbon icons from `@carbon/icons-react` (already a dependency).
  The layouts and classes below are the decision; the mockups show them. If you have the `better-design`
  MCP, run its review rules on what you build; without it, check by hand: every state has an icon and a
  word, touch targets are at least 44 px (`min-h-11`, `size-11`), no critical text is cut, contrast AA.
- Add no package dependency.
- Every new string goes through Lingui (`t`, `<Trans>`). Run `pnpm i18n:extract`, then fill in the
  Ukrainian `msgstr` of each new message with the exact text from the phase's string table. The
  Ukrainian UI uses the formal «ви». Change nothing else in the catalogs.
- Never edit `packages/sdk/openapi.json`, `packages/sdk/src/schema.d.ts` or `docs/schema.md` by hand;
  phase B regenerates the SDK with `pnpm api:generate`.
- Examples use cats and cat toys. No Russian. Commits end with the `Co-Authored-By` trailer
  (`AGENTS.md`). Every decision the owner gives is written into "Rulings" with a link to the comment.

## What happens at `58456d4`

- **The dashboard order.** `Places` in `packages/web/src/features/farm/Places.tsx` draws one block per
  place in the order of `placeGrids(places, placed)` (line 37), each place's printers in
  `inCellOrder` (line 284: row, then column, then name), then a block "Unplaced" sorted by name
  (line 483). The "One table" style sorts by the table's own column instead.
- **The tag.** `FarmOverview` (`packages/web/src/features/farm/FarmOverview.tsx`, line 120) keeps the tag
  in `useState(ALL)`; a tag no printer has falls back to all (line 127). The tag narrows the places only,
  never "Needs you" (line 138). The route `/` has no search parameters (`app/router.tsx`, line 53).
- **Links to a printer.** `PrinterTile`, `PrinterCards`, `PrinterTables` and `NeedsYou` link to
  `/printers/$printerId` without search. The printer route takes `tab` only (`printerSearch` in
  `features/printer/printerTabs.ts`).
- **The printer page head.** `PrinterDetail` (`features/printer/PrinterDetail.tsx`, line 159) draws a
  "Back to the farm" link to `/`, then the photo and a `PageHeader` with the name, the state line and the
  mode, settings and archive actions. `PrinterPage` gives each printer a fresh `PrinterDetail` by `key`.
- **The camera.** `Cameras.tsx` draws each enabled, not hidden camera as a `CameraView`: an MJPEG stream
  live, any other stream as a snapshot every 5 s, a caption with the name, "Open stream", the light
  control, "Full screen" and the light's note (`LightNote`). The stream stays open while the tab is
  hidden.
- **The lease hook.** `useCameraLight(printerId, camera, ref)` (`features/printer/useCameraLight.ts`)
  holds a lease while the camera's box is in the viewport (`IntersectionObserver`), the tab is shown, the
  page is not going away, the person has `lights.use` and is not idle. Activity is pointer, touch, key
  and scroll on the window.
- **The shell.** `Shell` (`app/Shell.tsx`) draws the sidebar, `<main>` with the connection and hold
  banners and the page, and the phone's bottom bar, around every route. Routes are in
  `app/router.tsx`; rarely used pages load through `lazyRouteComponent`.
- **Settings.** The registry is `SETTINGS` in `packages/core/src/settings.ts`; `BOTH` (`['farm',
  'user']`) is the scope of a farm value with a personal override. The API lists each user setting in
  `USER_FIELDS` and the two TypeBox objects of `packages/api/src/routes/settings.ts`. The Personalisation
  tab is `features/settings/Personalisation.tsx`, keyed by `PERSONALISATION_KEYS`.
- **Kiosk mode** is designed (`2026-10-29-kiosk-mode-design.md`) but not built: the web has no kiosk
  screens and the core no `kiosk` scope.

## Design

### The list (phase A)

New file `packages/web/src/features/farm/farmOrder.ts`. `placeGrids` and `inCellOrder` move here from
`Places.tsx`, unchanged, and `Places.tsx` imports them, so the dashboard and the walk share one order.

```ts
/** The page context that narrows the walk: today the tag; later dashboard filters join it (spec 2). */
export interface PrinterListSearch {
  tag?: string;
}

/** Every printer in the dashboard's order: places in their order, each by cell row by row, then the unplaced by name. */
export function farmOrder(printers: PrinterView[], places: Place[]): PrinterView[]

/**
 * The printers a page walks: `farmOrder` narrowed by the context. A tag no printer has narrows nothing,
 * as on the dashboard. A current printer outside the narrowed list walks the whole list (spec 12.14).
 */
export function walkList(
  printers: PrinterView[],
  places: Place[],
  search: PrinterListSearch,
  current?: string,
): PrinterView[]

/**
 * Up to `count` printers before and after `id`, nearest first, wrapping at the ends. Each side stops
 * before it reaches `id` again, so it never holds `id` or one printer twice; in a short list the same
 * printer can be on both sides. An `id` outside the list has no neighbours.
 */
export function around(
  list: readonly PrinterView[],
  id: string,
  count: number,
): { before: PrinterView[]; after: PrinterView[] }

/**
 * Where to go when `id` left the list: the first printer that followed it in `previous` and is still in
 * `next`, wrapping; the first of `next` when none is; null when `next` is empty (spec 3).
 */
export function successor(previous: readonly string[], next: readonly string[], id: string): string | null
```

With Mittens, Whiskers and Fluffy and `count` 2, around Whiskers is `before: [Mittens, Fluffy]` and
`after: [Fluffy, Mittens]`; with Whiskers and Tigger and `count` 1, around Whiskers both sides are
`[Tigger]`. The printer page shows `before[0]` and `after[0]`; the neighbours' leases (phase E) take
the set of both sides.

`walkSearch(search: Record<string, unknown>): PrinterListSearch` keeps `tag` when it is a non-empty
string of at most 100 characters and drops everything else. The dashboard route gets
`validateSearch: walkSearch`; `printerSearch` keeps `tab` and adds the same `tag`. Unknown parameters are
dropped, as spec 11 says.

### The tag in the address (phase A)

`FarmOverview` reads the tag with `useSearch({ from: '/' })` instead of `useState`. Choosing a tag calls
`navigate({ to: '/', search: tag === ALL ? {} : { tag }, replace: true })`. The rest of its logic is
unchanged. A context `ListSearchContext` (`createContext<PrinterListSearch>({})`, in `farmOrder.ts`)
is provided by `FarmOverview` around `Places`; `PrinterTile`, `PrinterCards` and `PrinterTables` read it
and pass it as `search` on their link to the printer page. `NeedsYou` links carry no context (spec 12.14)
and do not read it.

### Previous and next on the printer page (phase A)

`PrinterDetail` gets a prop `search: PrinterListSearch` (from `PrinterPage`, out of the route's search)
and computes `walkList(printers, places, search, printerId)` and `around(list, printerId, 1)`.

The row that holds "Back to the farm" becomes the head row (`printer-computer.png`, `printer-phone.png`):

```tsx
<div className="flex min-h-11 items-center justify-between gap-4">
  {back}                       {/* "Back to the farm", now to "/" with the tag */}
  <nav aria-label={t`Other printers`} className="flex items-center gap-1 desk:gap-2">
    {previous} {next} {walk}   {/* walk comes in phase C */}
  </nav>
</div>
```

The buttons are TanStack `Link`s to `/printers/$printerId` with
`search={{ ...search, ...(tab === 'system' ? { tab } : {}) }}` and `replace`, styled with the classes of
`Button` variant `plain` (`buttonClass('plain', 'md')` in `ui/Button.tsx`, line 41; on a phone
`buttonClass('plain', 'icon')`).

| | Computer (`desk:`) | Phone |
|---|---|---|
| Previous | `ChevronLeft` 16 px, then the name: "‹ Whiskers" | `ChevronLeft` 16 px only, `size-11` |
| Next | the name, then `ChevronRight` 16 px | `ChevronRight` only |
| Accessible name | `Previous printer: {name}` / `Next printer: {name}`, on both | the same |

Use `useDevice()` (`app/device.ts`) to pick the look. The names are truncated with `max-w-40 truncate`
on a computer. When the list holds only this printer, the nav and its buttons are not drawn (spec
12.16). The "Back to the farm" link goes to `/` with `search={search}`, so the dashboard opens with the
same tag.

### Settings (phase B)

In `packages/core/src/settings.ts`:

```ts
export const WALK_BUTTONS = ['beside', 'above', 'below'] as const;
export type WalkButtons = (typeof WALK_BUTTONS)[number];
```

| Key | Type | Default | Scopes |
|---|---|---|---|
| `walkButtonsComputer` | `{ kind: 'choice', values: WALK_BUTTONS }` | `'beside'` | `BOTH` |
| `walkButtonsPhone` | `{ kind: 'choice', values: WALK_BUTTONS }` | `'below'` | `BOTH` |
| `walkIntervalS` | `{ kind: 'integer', minimum: 3, maximum: 120 }` | `10` | `BOTH` |
| `walkLightAhead` | `{ kind: 'integer', minimum: 0, maximum: 2 }` | `1` | `BOTH` |

Each gets a doc comment in `Settings` ("Where the walk-through's previous and next buttons sit on a wide
screen (walk-through spec 10)", and so on), joins `UserSettingKey`, and goes into `USER_FIELDS`,
`AllSettings` and `AllChanges` of `packages/api/src/routes/settings.ts` like `tabBadge`, with these API
descriptions:

- `walkButtonsComputer`: "Where the walk-through's previous and next buttons sit on a wide screen:
  `beside`, `above` or `below` the camera."
- `walkButtonsPhone`: "The same on a phone."
- `walkIntervalS`: "How long the walk-through's slideshow stays on each printer, in seconds, 3 to 120."
- `walkLightAhead`: "How many printers on each side of the one on the walk-through screen hold a light
  lease, 0 to 2. It switches nothing while `lightAuto` is off for the person."

The kiosk setting `kioskWalkTimers` and the board's "Screen" are not added here; they need the kiosk
scope, which kiosk mode brings (phase F).

The Personalisation tab gets three sections after "Badge on the tab icon" (`settings.png`). They follow
the code of the existing sections: `Section` with `SettingLevels` as `aside`, `FarmLine` at a person's
level, controls inside `InGroupContext.Provider value={true}`.

1. **"Walk-through"**, aside `SettingLevels setting="walkButtonsComputer"`. Text: "Where the previous
   and next buttons sit on the walk-through screen." Then `grid gap-8 desk:grid-cols-2` with two
   columns headed like `DeviceDisplay` (Laptop / Mobile icon, "On a computer" / "On a phone"), each with
   a `SegmentedControl` labelled "Previous and next", `layout="stacked"`, options "Beside the camera",
   "Above the camera", "Below the camera". At a person's level one `FarmLine` per column, reset label
   "Use the farm’s buttons", farm value the option's label.
2. **"Slideshow interval"**, aside for `walkIntervalS`. Text: "How long the slideshow stays on each
   printer." A `NumberField` labelled "Seconds per printer", 3 to 120, step buttons "More seconds" /
   "Fewer seconds". `FarmLine` reset label "Use the farm’s interval", farm value "{n} s".
3. **"Light the neighbours"**, aside for `walkLightAhead`. Text: "Turns on the camera light of the
   printers on each side of the one on screen, so the next picture is already bright. Works only while
   Auto light is on." A `SegmentedControl` labelled "Light the neighbours", options "Off" (0),
   "1 on each side", "2 on each side"; values are kept as numbers in the draft and turned into strings
   only for the control's ids. `FarmLine` reset label "Use the farm’s value".

The three sections show only to people with `printers.view`, like the badge (`showsBadge`), since they
change a screen only those people see.

### The walk-through screen (phase C)

**Route.** `/walk`, lazy (`lazyRouteComponent(() => import('../pages/WalkPage.tsx'), 'WalkPage')`),
`validateSearch: walkScreenSearch`:

```ts
export interface WalkScreenSearch extends PrinterListSearch {
  /** The printer on screen; the first of the list when missing or not in it. */
  printer?: string;
  /** The printer page the screen was opened from; Close goes back there, else to the dashboard. */
  back?: string;
}
```

`printer` and `back` are kept when they are strings of 1 to 64 characters. Moving to another printer
calls `navigate({ search: (s) => ({ ...s, printer: id }), replace: true })` (spec 12.15). Close goes to
`/printers/$printerId` with `params: { printerId: back }` and `search: { tag }` when `back` is set,
otherwise to `/` with `search: { tag }`.

**No chrome.** `Shell` checks `useMatchRoute()({ to: '/walk' })`. On that route it renders only
`<LiveContext value={live}>`, the `TabBadge` as now, and `<Outlet />`: no skip link, sidebar, `<main>`
padding, banners or bottom bar. The walk screen draws its own `<main>` and `ConnectionBanner`.

**Files.** `packages/web/src/pages/WalkPage.tsx` (reads the search, renders `WalkScreen`), and in a new
folder `packages/web/src/features/walk/`: `WalkScreen.tsx`, `Slide.tsx`, `SlideState.tsx`,
`WalkButtons.tsx`, `useSwipe.ts`, `walkSearch.ts`. `PrinterTile`'s inside moves into an exported
`TileBody` in `PrinterTile.tsx`, so the slide shows the tile without its link.

**Layout, computer** (`desk:` and up; `computer.png`, `computer-below.png`):

```
<main className="fixed inset-0 flex flex-col bg-ground">           // id="main", aria-label "Walk-through"
  [countdown bar: phase D]
  <header className="flex h-16 shrink-0 items-center gap-4 bg-chrome px-6 shadow-[inset_0_-1px_0_var(--color-rule)]">
    <div className="flex min-w-0 flex-1 flex-col">
      <h1 className="m-0 truncate font-semibold text-heading">{name}</h1>
      <p className="m-0 truncate text-meta text-muted">{place line} · {position of count}</p>
    </div>
    [Play / Pause: phase D]  [Full screen, variant quiet]  [Close, variant plain]
  </header>
  <ConnectionBanner />
  <div className="grid min-h-0 flex-1 items-start gap-4 p-6 [container-type:size] {columns}">
    ...
  </div>
</main>
```

The place line is `placeLine` of `PrinterDetail` (move it to `features/farm/position.ts` as
`placeLine(place, places)` and import it in both); "Unplaced" when the printer has no place. The
position is `{position} of {count}`, for example "2 of 5".

`{columns}` and the cells by button position:

| Position | Grid columns | Cells in order |
|---|---|---|
| `beside` | `grid-cols-[5rem_minmax(0,1fr)_20rem_5rem]` | previous, camera, state, next |
| `above` | `grid-cols-[minmax(0,1fr)_20rem]` | camera (with the button row above the picture), state |
| `below` | `grid-cols-[minmax(0,1fr)_20rem]` | camera (with the button row below the picture), state |

- The beside buttons are `Button`s, `variant="quiet"`, class `flex h-full w-20 flex-col items-center
  justify-center gap-1 self-stretch rounded-control text-center hover:bg-surface-hover`: `ChevronLeft`
  or `ChevronRight` at 24 px, under it the neighbour's name in `text-meta`, `max-w-18 truncate`. They
  stretch to the height of the picture's row, so the whole strip is the target.
- The button row of `above` and `below` is `<nav aria-label={t\`Other printers\`} className="flex
  justify-between gap-4">` with two `Button`s `variant="plain"`: "‹ Mittens" and "Fluffy ›", icons 16 px.
- The camera cell is `flex min-w-0 flex-col gap-3`. The picture keeps its shape and is as large as fits:
  width `min(100%, calc((100cqh - var(--walk-rows)) * {ratio}))`, where `--walk-rows` is `3.5rem` with a
  button row and `0rem` without, and `{ratio}` comes from `frame(camera).ratio` (`Cameras.tsx`).
- The state cell is `flex min-w-0 flex-col gap-4`: the camera switch (several cameras), the light's
  note, the tile, the file, the check's reason and "Open printer". See "The slide".

**Layout, phone** (`phone.png`, `phone-nocamera.png`):

- Header `h-14 px-4`: the name in `text-label font-semibold`, the line under it as on a computer; on
  the right Play / Pause (phase D) and Close as `size="icon"` buttons with the accessible names "Start
  the slideshow" / "Pause the slideshow" and "Close". No Full screen (spec 12.19).
- Body `flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4`, with `touch-action: pan-y pinch-zoom`
  (class `touch-pan-y` plus `[touch-action:pan-y_pinch-zoom]`): the picture at full width in its own
  shape, the camera switch and the light's note under it, then the tile, the file, the reason and
  "Open printer".
- Buttons by position:
  - `below` (default): `<nav aria-label="Other printers" className="grid shrink-0 grid-cols-2 gap-2
    bg-chrome px-4 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))]
    shadow-[inset_0_1px_0_var(--color-rule)]">` after the body, two `size="lg"` plain buttons,
    `min-w-0`, the name `truncate`;
  - `above`: the same nav between the header and the body, `pb-2`;
  - `beside`: no nav; two `size="icon"` buttons with `bg-chrome/80` lie over the picture's left and
    right edges, vertically centred (`absolute top-1/2 left-2 -translate-y-1/2`, `right-2`).

**The slide** (`Slide.tsx`, `SlideState.tsx`):

- Cameras: the enabled cameras not in `hiddenCameras`, in the printer's order. With none, a box in the
  picture's place: `flex aspect-video w-full flex-col items-center justify-center gap-2 rounded-control
  border border-rule border-dashed text-muted`, `VideoOff` 20 px and "This printer has no camera", or
  "The cameras are hidden in the printer settings." when it lists some but hides all.
- One camera at a time. With several, a `SegmentedControl` labelled "Camera" with the cameras' names;
  the first in the printer's order is chosen when the slide opens. Changing printers starts at the
  first again. Only the chosen camera is mounted.
- The camera is `CameraView` from `Cameras.tsx`, exported, with a new prop `layout: 'section' |
  'slide'` (default `'section'`, the printer page unchanged). In `'slide'`:
  - no caption row: the slide places the switch and the note itself; `CameraView` takes
    `onLight?: (light: CameraLight) => void` and calls it when the light changes, so the slide shows
    the `LightNote`;
  - no light control and no per-camera Full screen (spec 12.18); "Open stream" stays, under the
    picture, for a stream that is not MJPEG;
  - the stage box is the picture box, rounded, with the width rule above;
  - while `document.visibilityState` is `hidden` the picture's URL is null, so the stream closes; when
    the tab shows again it loads afresh (spec 7).
- The state (`SlideState`): a `div` with `surface h-24 p-4` (`px-4 py-3` with extras, as the tile) holding
  `<TileBody printer now />`; then, when the job has a file, a `dl` with "File" (`text-meta
  text-muted`) and the name in `mono break-all`; then, when `needsCheck` is set, the reason from
  `useCheckReason()` in `text-check` with `WarningAlt` 16 px; then a `Link` to `/printers/$printerId`
  with `search={{ tag }}`: "Open printer" and `ArrowRight` 16 px, class `inline-flex min-h-11
  items-center gap-1.5 font-medium text-text underline decoration-control-edge underline-offset-4
  hover:decoration-text`.
- The tile already shows "Needs a check", "No filament", a pause, the cooling and the plate to clear in
  the dashboard's colours, which is what spec 3 asks for.

**Controls** (`WalkScreen.tsx`):

- Keyboard, on `window` `keydown`: `ArrowLeft` previous, `ArrowRight` next, `Escape` closes. Ignore the
  event when `event.defaultPrevented`, when a modifier key is held, or when the target is inside an
  `input`, `textarea`, `select`, `[role="radiogroup"]` or `[role="slider"]` (the camera switch moves
  with the arrows). In browser full screen the browser takes Esc and leaves full screen itself; the
  page sees no keydown, so Esc closes only outside full screen.
- Swipe (`useSwipe(ref, { onNext, onPrevious })`): on `pointerdown` with `pointerType` `touch` or `pen`
  remember the point and the clock time; on `pointerup` of the same pointer, a move of at least 60 px
  sideways, more than twice the vertical move, within 800 ms, is a swipe: to the left is next, to the
  right previous. `pointercancel` forgets it. It is attached to the slide's body.
- Full screen: on a computer only, and only where `document.fullscreenEnabled` is true (spec 12.19).
  `Button variant="quiet"` with `Maximize` and "Full screen"; in full screen `Minimize` and "Exit full
  screen" (existing strings). It calls `requestFullscreen()` on the `<main>` and
  `document.exitFullscreen()`; a refusal leaves the screen as it is. It follows `fullscreenchange`.
- Close: `Button variant="plain"`, `Close` icon, "Close".

**When the list changes.** `WalkScreen` keeps the previous list's ids in a ref. When the current printer
is no longer in the list, it moves to `successor(previous, next, id)`. When the address names a printer
outside the list at first render, it starts from the first (no error). An empty list shows, in the
body, `<p role="status">` "No printers to show" and the Close button stays in the header. While the
printers load: `<p role="status">` "Loading the printers…" (existing string). Without `printers.view`:
`NoPrinterAccess`, as the dashboard.

**Entry points.**

- Dashboard: in `FarmOverview`'s header actions, before the archive link, when the farm has at least one
  printer: a `Link` to `/walk` with `search={tag === ALL ? {} : { tag }}`, the classes of
  `buttonClass('plain', 'md')`, `CarouselHorizontal` 16 px and "Walk-through".
- Printer page: the third item of the head row's nav: a `Link` to `/walk` with `search={{ ...search,
  printer: printer.id, back: printer.id }}`. On a computer `buttonClass('quiet', 'md')` with
  `CarouselHorizontal` and "Walk-through"; on a phone `buttonClass('quiet', 'icon')` with the accessible
  name "Walk-through". It shows also when the list has only this printer.

### The slideshow (phase D)

- `useSlideshow({ playing, intervalS, onNext })` in `features/walk/useSlideshow.ts` returns
  `{ startedAt: number | null; durationMs: number; restart: () => void }` and uses `useClock()` and
  `setTimeout`.
- Playing starts a countdown of `intervalS` seconds (`walkIntervalS`); at the end `onNext()` runs and a
  new countdown starts.
- `restart()` starts the countdown again from full. The screen calls it on `pointerdown`, `keydown` and
  `touchstart` on `window` while playing, and when the camera switch changes (spec 5).
- A hidden tab pauses the countdown and keeps what was left; showing the tab resumes it with that rest.
- The screen starts paused, always (spec 5). Pressing next or previous while playing moves and
  restarts.
- The button: on a computer `Button variant="plain"` with `PlayOutline` and "Play", or `PauseOutline`
  and "Pause"; on a phone `size="icon"` with the accessible names "Start the slideshow" and "Pause the
  slideshow". It sits first in the header's right group.
- The bar: while playing, `<div aria-hidden="true" className="absolute inset-x-0 top-0 z-10 h-0.5">`
  holding `<div className="h-full bg-brass" />`. With `useAnimations()` true the inner bar goes from 0
  to 100 % width with a CSS transition of the remaining time, `linear`; restarted, it jumps back to 0.
  With animations off it sets its width once a second (spec 12.20).

### Light on the neighbours (phase E)

- `useCameraLight(printerId, camera, ref)` accepts `ref: RefObject<Element | null> | null`. `null` means
  a camera without a box: `useLooking(null)` counts it as in view and still follows the tab's
  visibility and `pagehide`. The doc comment of the hook says so (camera light spec 4, amended). No
  other rule changes.
- `NeighbourLight({ printerId, camera })` in `features/walk/NeighbourLight.tsx` calls
  `useCameraLight(printerId, camera, null)` and renders nothing.
- `WalkScreen` renders one `NeighbourLight` per printer in the set of both sides of
  `around(list, current, walkLightAhead)` whose first shown camera exists (spec 6, "which camera"). It is keyed by printer id, so
  a printer that stays a neighbour keeps its lease when the screen moves, and one that stops being a
  neighbour unmounts and gives its lease back; the server's off grace does the rest.
- The printer on screen holds its own lease through its `CameraView`, as now.
- A neighbour that is offline or has no camera renders no `NeighbourLight`. A neighbour whose camera
  has no light costs nothing: the hook asks the server for nothing when no light lights the camera.
- Without `lights.use`, or with `lightAuto` off for the person, nothing changes: the hook already sends
  no lease without `lights.use`, and the server switches nothing for a holder whose `lightAuto` is off
  (camera light spec 4).
- A slideshow's page turns are not activity, so the idle limit ends every lease after the person's idle
  limit. The hook needs no change for this; the test pins it.

### Kiosks (phase F, later)

Waits for kiosk mode (`docs/superpowers/plans/done/2026-10-29-kiosk-mode.md`) to be built. Then: the
`kioskWalkTimers` setting and the board's "Screen" (kiosk spec section 12, amended), the touch screen's
"Walk-through" button on the Printers tab, a board that starts the slideshow by itself, and the timers.
Its plan is written when kiosk mode has landed; it is not an issue now.

### Strings

New messages and their Ukrainian text. Existing messages ("Close", "Full screen", "Exit full screen",
"Camera", "File", "Off", "On a computer", "On a phone", "Loading the printers…") are reused.

| Phase | English | Ukrainian |
|---|---|---|
| A | Other printers | Інші принтери |
| A | Previous printer: {name} | Попередній принтер: {name} |
| A | Next printer: {name} | Наступний принтер: {name} |
| B | Walk-through (section title) | Обхід принтерів |
| B | Where the previous and next buttons sit on the walk-through screen. | Де стоять кнопки «Попередній» і «Наступний» на екрані обходу. |
| B | Previous and next | Попередній і наступний |
| B | Beside the camera | Обабіч камери |
| B | Above the camera | Над камерою |
| B | Below the camera | Під камерою |
| B | Use the farm’s buttons | Використати кнопки ферми |
| B | Slideshow interval | Інтервал автопоказу |
| B | How long the slideshow stays on each printer. | Скільки часу автопоказ показує кожен принтер. |
| B | Seconds per printer | Секунд на принтер |
| B | More seconds | Більше секунд |
| B | Fewer seconds | Менше секунд |
| B | {n} s | {n} с |
| B | Use the farm’s interval | Використати інтервал ферми |
| B | Light the neighbours | Підсвічувати сусідів |
| B | Turns on the camera light of the printers on each side of the one on screen, so the next picture is already bright. Works only while Auto light is on. | Вмикає світло камер у принтерів обабіч того, що на екрані, щоб наступна картинка вже була світлою. Працює, лише коли ввімкнено автосвітло. |
| B | 1 on each side | По 1 з кожного боку |
| B | 2 on each side | По 2 з кожного боку |
| B | Use the farm’s value | Використати значення ферми |
| C | Walk-through (button, screen label) | Обхід |
| C | {position} of {count} | {position} з {count} |
| C | Open printer | Відкрити принтер |
| C | This printer has no camera | У цього принтера немає камери |
| C | No printers to show | Немає принтерів для показу |
| C | Unplaced (existing, reused) | — |
| D | Play | Автопоказ |
| D | Pause | Пауза |
| D | Start the slideshow | Запустити автопоказ |
| D | Pause the slideshow | Призупинити автопоказ |

Messages with the same English text and a different use take a Lingui `context`: "Walk-through" as the
settings section (`context: 'settings section'`) and as the button (`context: 'walk-through button'`);
"Pause" with `context: 'slideshow'`.

## Order and other issues

```
A: list and printer page ──┐
                           ├──> C: walk-through screen ──┬──> D: slideshow
B: settings ───────────────┘                             └──> E: light on the neighbours
                                                  kiosk mode built ──> F: kiosks (plan later)
```

- A and B have no dependency and touch different files; they can be built at the same time.
- C is blocked by A (the list, the context, the printer page head) and B (the button position).
- D and E are blocked by C. Both add a few lines to `WalkScreen.tsx`; whichever merges second rebases.
  Otherwise they touch different files.
- F is blocked by kiosk mode and is not posted as an issue now.
- The web bundle plan (`docs/superpowers/plans/done/2026-11-03-web-bundle-size.md`, F49) changes
  `app/router.tsx`, `app/Root.tsx` and `app/Shell.tsx`. Phase A adds `validateSearch` to the `/` route
  and phase C adds the `/walk` route and the bare shell. Neither blocks the other; the second to merge
  rebases. If F49 phase 1 has merged, phase C's route follows its pattern (every page lazy). Phase C must
  not make the farm or the printer page heavier: they are what F49 keeps small, so `features/walk/`
  stays behind the lazy route.

## Questions for the owner

Where a task depends on an answer below, the agent first looks in the issue for the owner's answer. If
there is none, it builds the **[default]**. A new question that comes up while building goes to the
issue, and the agent waits.

1. Split into five issues A to E, with F later? Default: yes, as in "Order and other issues". Example:
   one contributor builds A (Fluffy's page gets "‹ Whiskers" and "Tigger ›") while another builds B (the
   Personalisation rows); C starts once both are merged. Recommended: yes; each is one sitting to review.
2. Where do the printer page's previous and next go? Default: in the row of "Back to the farm", on the
   right, above the name (`printer-computer.png`); the spec says "beside the name". Example: on Fluffy's
   page the row reads "← Back to the farm … ‹ Whiskers · Tigger › · Walk-through". Recommended: this row;
   the head beside the name already holds the mode switch, settings and archive, and a long name would
   push the buttons around.
3. Where do the camera switch, the light's note and the state sit on a computer? Default: one column
   beside the camera, 20rem wide (`computer.png`, spec 12.17). Example: Whiskers with "Frame | Toolhead"
   shows the switch above the "Printing 62 % 15:10" tile, right of the picture. Recommended: this; under
   the picture the switch would float far below a wide camera.
4. Beside buttons as tall quiet strips with the neighbour's name? Default: yes (`computer.png`). Example:
   the left strip reads "‹ Mittens" and the whole strip as tall as the picture is the target.
   Recommended: yes; a finger or a mouse finds it without aiming.
5. Ukrainian name of the feature? Default: «Обхід» on buttons, «Обхід принтерів» as the settings
   section, «Автопоказ» for the slideshow. Example: the dashboard button reads «Обхід», the Play button
   «Автопоказ». Recommended: these; they are short enough for a phone's header.

## Phase A: the list and previous/next on the printer page

**Goal:** the printer page has previous and next buttons that walk the farm in the dashboard's order,
keeping the dashboard's tag, which now lives in the address.

**Blocked by:** nothing.

**Scope:**

- `packages/web/src/features/farm/farmOrder.ts`, `farmOrder.test.ts` (new)
- `packages/web/src/features/farm/Places.tsx`, `FarmOverview.tsx`, `PrinterTile.tsx`,
  `PrinterCards.tsx`, `PrinterTables.tsx`, `FarmOverview.test.tsx`
- `packages/web/src/features/printer/printerTabs.ts`, `PrinterDetail.tsx`, `PrinterPage.test.tsx`
- `packages/web/src/pages/FarmPage.tsx`, `packages/web/src/pages/PrinterPage.tsx`
- `packages/web/src/app/router.tsx`
- `packages/web/src/i18n/locales/*/messages.po` (extracted; Ukrainian filled from the table)

### Task A1: The order and the list

**Delegate:** sonnet. Pure functions moved and added, with table tests.

**Files:**
- Create: `packages/web/src/features/farm/farmOrder.ts`
- Modify: `packages/web/src/features/farm/Places.tsx` (import `placeGrids` and `inCellOrder`)
- Test: `packages/web/src/features/farm/farmOrder.test.ts`

- [ ] **Step 1: Failing tests** in `farmOrder.test.ts`, with the fixtures `printer`, `place` and `cell`
  from `test/fixtures.ts`: "Cat tower" (2 × 2) with Mittens A1, Whiskers A2, Fluffy B1; "Window rack"
  (1 × 2) with Tigger A1 and Snowball A2, listed second; Socks without a place.
  - `farmOrder puts places in their order, cells row by row, then the unplaced by name`: Mittens,
    Whiskers, Fluffy, Tigger, Snowball, Socks, whatever order the printers came in.
  - `walkList narrows the list by the tag`: tag `tall` on Whiskers and Tigger gives Whiskers, Tigger.
  - `walkList ignores a tag no printer has`: tag `round` gives all six.
  - `walkList walks the whole list for a printer outside the tag`: tag `tall`, current Mittens, gives
    all six.
  - `around wraps at both ends`: around Mittens with 1 gives before Socks, after Whiskers.
  - `around stops a side before it comes back to the current printer`: Mittens, Whiskers, Fluffy,
    count 2, around Whiskers gives before Mittens, Fluffy and after Fluffy, Mittens.
  - `around names the only other printer on both sides`: Whiskers and Tigger, count 1.
  - `around has no neighbours for a printer outside the list`.
  - `successor takes the next printer still in the list`: previous Mittens, Whiskers, Fluffy; next
    Mittens, Fluffy; id Whiskers gives Fluffy.
  - `successor wraps and falls back to the first`: id the last one gives the first remaining one.
  - `successor is null for an empty list`.
  - `walkSearch keeps a tag and drops everything else`: `{ tag: 'tall', cat: 'Socks' }` gives
    `{ tag: 'tall' }`; `{ tag: '' }`, `{ tag: 5 }` and a 101-character tag give `{}`.
- [ ] **Step 2: Run** `pnpm exec vitest run packages/web/src/features/farm/farmOrder.test.ts`.
  Expected: FAIL.
- [ ] **Step 3: Implement** "The list". Move `placeGrids` and `inCellOrder` out of `Places.tsx`
  unchanged.
- [ ] **Step 4: Run** the same file and `pnpm exec vitest run packages/web/src/features/farm`
  (`Places` tests still pass). Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): put the printers in the farm's walking order`.

### Task A2: The tag in the address

**Delegate:** sonnet. A state moved into the route's search, a context and links that carry it.

**Files:**
- Modify: `packages/web/src/app/router.tsx`, `packages/web/src/pages/FarmPage.tsx` (if it needs the
  search), `features/farm/FarmOverview.tsx`, `PrinterTile.tsx`, `PrinterCards.tsx`, `PrinterTables.tsx`,
  `features/printer/printerTabs.ts`
- Test: `packages/web/src/features/farm/FarmOverview.test.tsx`

- [ ] **Step 1: Failing tests** in `FarmOverview.test.tsx`, next to the existing tag tests, through the
  whole app with a memory history:
  - `choosing a tag puts it in the address`: choose "tall"; the history's location search is
    `?tag=tall`, and choosing "All printers" removes it.
  - `a tag in the address filters the places`: open `/?tag=tall`; only Whiskers and Tigger are in the
    places; "Needs you" still lists Fluffy, which needs a check.
  - `a printer opened from a filtered farm keeps the tag`: open `/?tag=tall`, press Whiskers's tile; the
    location is `/printers/<whiskers>?tag=tall`.
  - `"Needs you" opens a printer without the tag`: open `/?tag=tall`, press Fluffy in "Needs you"; the
    location has no `tag`.
- [ ] **Step 2: Run** `pnpm exec vitest run packages/web/src/features/farm/FarmOverview.test.tsx`.
  Expected: FAIL.
- [ ] **Step 3: Implement** "The tag in the address". `printerSearch` keeps `tab` and the `tag` of
  `walkSearch`.
- [ ] **Step 4: Run** the same file and `pnpm exec vitest run packages/web/src/features/farm
  packages/web/src/features/printer`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): keep the farm page's tag in the address`.

### Task A3: Previous and next on the printer page

**Delegate:** sonnet. A head row with three links, by device, from the list of A1.

**Files:**
- Modify: `features/printer/PrinterDetail.tsx`, `pages/PrinterPage.tsx`
- Test: `packages/web/src/features/printer/PrinterPage.test.tsx`

- [ ] **Step 1: Failing tests** in `PrinterPage.test.tsx`, `describe('other printers')`, with the farm of
  A1 served by the fake fetch:
  - `previous and next name the neighbours and open their pages`: on Whiskers, the links named
    "Previous printer: Mittens" and "Next printer: Fluffy"; pressing next goes to
    `/printers/<fluffy>`.
  - `the list wraps at both ends`: on Socks (last), next is Mittens; on Mittens, previous is Socks.
  - `the tag narrows the neighbours`: on `/printers/<whiskers>?tag=tall`, both links name Tigger, and
    next goes to `/printers/<tigger>?tag=tall`.
  - `a printer outside the tag walks the whole farm`: on `/printers/<mittens>?tag=tall`, previous is
    Socks and next Whiskers.
  - `the System tab stays open on the next printer`: on `?tab=system`, next keeps `tab=system`.
  - `moving replaces the address`: after next, `history.back()` leaves the printer pages (the entry
    before is the one the test started from).
  - `a farm of one printer shows no previous or next`.
  - `"Back to the farm" keeps the tag`: from `?tag=tall` it goes to `/?tag=tall`.
  - `shows arrows with the names as labels on a phone`: with `matchMedia` stubbed to a phone, the links
    have no visible name text and keep their accessible names.
  - `reads in Ukrainian`: with `activateLocale('uk')`, the link is named "Наступний принтер: Fluffy".
- [ ] **Step 2: Run** `pnpm exec vitest run packages/web/src/features/printer/PrinterPage.test.tsx`.
  Expected: FAIL.
- [ ] **Step 3: Implement** "Previous and next on the printer page".
- [ ] **Step 4: Run** `pnpm i18n:extract`, fill in the Ukrainian messages of phase A from the table,
  then the command of Step 2 and `pnpm --filter @plastic-barrel/web typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): previous and next printer on the printer page`.

### Task A4: The full check

**Delegate:** haiku. Commands only.

- [ ] **Step 1:** Run `pnpm check`. Expected: it passes.

### Review Focus (phase A)

- The order on the printer page is the dashboard's in every display style except "One table", whose
  sort is not carried (spec 12.13).
- "Needs you" links carry no tag; tiles, cards and table rows do.
- Moving between printers replaces the history entry; `PrinterDetail` still starts fresh per printer.
- No new request: the list comes from the printers and places queries the page already has.

## Phase B: the walk-through settings

**Goal:** a person and the farm can set where the walk-through's buttons sit, the slideshow interval and
how many neighbours to light.

**Blocked by:** nothing.

**Scope:**

- `packages/core/src/settings.ts`, `packages/core/src/settings.test.ts`
- `packages/api/src/routes/settings.ts`, `packages/api/src/routes/settings.test.ts`
- `packages/web/src/features/settings/Personalisation.tsx`, `Personalisation.test.tsx`
- Regenerated: `packages/sdk/openapi.json`, `packages/sdk/src/schema.d.ts`
- `packages/web/src/i18n/locales/*/messages.po` (extracted; Ukrainian filled from the table)

### Task B1: The four settings

**Delegate:** sonnet. Four registry entries and their API fields, following `tabBadge` and `lightIdleMin`.

**Files:**
- Modify: `packages/core/src/settings.ts`, `packages/api/src/routes/settings.ts`
- Regenerate: `packages/sdk/openapi.json`, `packages/sdk/src/schema.d.ts`
- Test: `packages/core/src/settings.test.ts`, `packages/api/src/routes/settings.test.ts`

- [ ] **Step 1: Failing tests.**
  - `settings.test.ts`: add the four defaults to the expected `DEFAULT_SETTINGS` and the four keys to the
    expected user keys; a new `it('the walk-through settings have a farm value and a personal one')`
    checks scopes `['farm', 'user']`, the types and defaults of "Settings", and `isValidSetting`:
    `walkButtonsPhone` takes `above` and refuses `around`; `walkIntervalS` takes 3 and 120 and refuses
    2, 121 and 7.5; `walkLightAhead` takes 0 and 2 and refuses 3.
  - `routes/settings.test.ts`: the four defaults in `DEFAULTS`; refusals added to the table of bad
    values: `['an unknown button position', 'mine', { walkButtonsComputer: 'around' }]`,
    `['an interval under 3 s', 'farm', { walkIntervalS: 2 }]`,
    `['more than 2 neighbours', 'mine', { walkLightAhead: 3 }]`; and
    `it('a person keeps their own walk-through values')`: `PUT` mine with `walkButtonsPhone: 'above'`
    and `walkIntervalS: 20`, then `GET` shows them in `mine` and `effective`, and the farm's values are
    unchanged.
- [ ] **Step 2: Run** `pnpm exec vitest run packages/core/src/settings.test.ts packages/api/src/routes/settings.test.ts`
  (the API test needs `pnpm db:up`). Expected: FAIL.
- [ ] **Step 3: Implement** "Settings" for core and the API.
- [ ] **Step 4: Run** `pnpm api:generate`, the command of Step 2, and the typecheck of core, api and
  web (`pnpm --filter @plastic-barrel/core typecheck`, and the same for `api` and `web`). Expected: PASS.
- [ ] **Step 5: Commit** `feat(core): settings for the farm walk-through`, with the regenerated SDK.

### Task B2: The rows on the Personalisation tab

**Delegate:** sonnet. Three sections built from existing controls, at both levels.

**Files:**
- Modify: `packages/web/src/features/settings/Personalisation.tsx`
- Test: `packages/web/src/features/settings/Personalisation.test.tsx`

- [ ] **Step 1: Failing tests** in `Personalisation.test.tsx`:
  - `the farm sets where the walk-through buttons sit on each device`: on the farm form choose "Above the
    camera" under "On a phone" and save; the request body is `{ walkButtonsPhone: 'above' }`.
  - `a person sets the slideshow interval and goes back to the farm's`: on the account form type 20 in
    "Seconds per printer", save (`{ walkIntervalS: 20 }`); then "Use the farm’s interval" and save
    (`{ walkIntervalS: null }`).
  - `the interval stays within 3 and 120 seconds`: typing 500 and leaving the field gives 120.
  - `a person chooses how many neighbours to light`: "2 on each side" saves `{ walkLightAhead: 2 }`,
    "Off" saves 0.
  - `the walk-through rows show only to people who see printers`: a person without `printers.view` sees
    none of the three sections.
  - `reads in Ukrainian`: the section «Обхід принтерів» and the option «Під камерою» are shown.
- [ ] **Step 2: Run** `pnpm exec vitest run packages/web/src/features/settings/Personalisation.test.tsx`.
  Expected: FAIL.
- [ ] **Step 3: Implement** the three sections and add the four keys to `PERSONALISATION_KEYS`.
- [ ] **Step 4: Run** `pnpm i18n:extract`, fill in the Ukrainian messages of phase B, then the command
  of Step 2 and `pnpm --filter @plastic-barrel/web typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): walk-through settings on the Personalisation tab`.

### Task B3: The full check

**Delegate:** haiku. Commands only.

- [ ] **Step 1:** Run `pnpm check`. Expected: it passes, including the API check.

### Review Focus (phase B)

- The integers refuse fractions and values out of range in core and in the API.
- The SDK files are regenerated, not edited.
- A person's empty value follows the farm (null), at every one of the four settings.

## Phase C: the walk-through screen

**Goal:** a full-screen walk-through at `/walk` shows one printer at a time with its camera big and its
state beside it, with previous and next where the setting says, keys, swipes, full screen and Close.

**Blocked by:** phase A and phase B.

**Scope:**

- `packages/web/src/app/router.tsx`, `packages/web/src/app/Shell.tsx`
- `packages/web/src/pages/WalkPage.tsx` (new)
- `packages/web/src/features/walk/` (new): `WalkScreen.tsx`, `Slide.tsx`, `SlideState.tsx`,
  `WalkButtons.tsx`, `useSwipe.ts`, `walkSearch.ts`, `Walk.test.tsx`, `useSwipe.test.ts`
- `packages/web/src/features/printer/Cameras.tsx`, `Cameras.test.tsx`, `PrinterDetail.tsx`,
  `PrinterPage.test.tsx`
- `packages/web/src/features/farm/PrinterTile.tsx`, `position.ts`, `FarmOverview.tsx`,
  `FarmOverview.test.tsx`
- `packages/web/src/i18n/locales/*/messages.po` (extracted; Ukrainian filled from the table)

### Task C1: The camera view for a slide

**Delegate:** sonnet. A second layout of an existing component, and a stream closed in a hidden tab.

**Files:**
- Modify: `packages/web/src/features/printer/Cameras.tsx`
- Test: `packages/web/src/features/printer/Cameras.test.tsx`

- [ ] **Step 1: Failing tests** in `Cameras.test.tsx`, `describe('a camera on a slide')`, rendering the
  exported `CameraView` with `layout="slide"`:
  - `shows the picture without the light control or its own full-screen button`.
  - `reports the light's state to the slide` (`onLight` receives `{ state: 'manual', note: 'Light
    switched on by hand' }` for a light set on by hand).
  - `closes the stream while the tab is hidden and opens it again when it shows`: the `img` disappears
    on `visibilitychange` to hidden and comes back with a new `src` on visible.
  - `the printer page's cameras are unchanged`: the existing tests pass without edits.
- [ ] **Step 2: Run** `pnpm exec vitest run packages/web/src/features/printer/Cameras.test.tsx`.
  Expected: FAIL.
- [ ] **Step 3: Implement** the `'slide'` layout of "The slide".
- [ ] **Step 4: Run** the same file. Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): a camera view for the walk-through`.

### Task C2: The swipe

**Delegate:** haiku. One small pointer hook with its tests.

**Files:**
- Create: `packages/web/src/features/walk/useSwipe.ts`
- Test: `packages/web/src/features/walk/useSwipe.test.ts`

- [ ] **Step 1: Failing tests** (`renderHook` with a `div` ref, `fireEvent.pointerDown` and
  `pointerUp` with `pointerType: 'touch'`, a `FakeClock` through `ClockContext`):
  - `a swipe to the left is next and to the right is previous` (80 px in 300 ms)
  - `a short move is no swipe` (40 px)
  - `a mostly vertical move is no swipe` (80 px sideways, 100 px down)
  - `a slow move is no swipe` (80 px in 1 s)
  - `a mouse drag is no swipe` (`pointerType: 'mouse'`)
  - `a cancelled pointer is forgotten`
- [ ] **Step 2: Run** `pnpm exec vitest run packages/web/src/features/walk/useSwipe.test.ts`.
  Expected: FAIL.
- [ ] **Step 3: Implement** the swipe of "Controls".
- [ ] **Step 4: Run** the same file. Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): swipe between printers`.

### Task C3: The screen

**Delegate:** strong. A new route, a chrome-less shell, two layouts by device and three button positions,
keys and list changes; the hardest part of the feature to get right.

**Files:**
- Create: `packages/web/src/pages/WalkPage.tsx`, `features/walk/WalkScreen.tsx`, `Slide.tsx`,
  `SlideState.tsx`, `WalkButtons.tsx`, `walkSearch.ts`
- Modify: `app/router.tsx`, `app/Shell.tsx`, `features/farm/PrinterTile.tsx` (`TileBody`),
  `features/farm/position.ts` (`placeLine`), `features/printer/PrinterDetail.tsx` (imports
  `placeLine`)
- Test: `packages/web/src/features/walk/Walk.test.tsx`

- [ ] **Step 1: Failing tests** in `Walk.test.tsx`, through the whole app (`App` with a memory history,
  `SilentSocket`, the farm of A1, Whiskers with cameras "Frame" and "Toolhead", Snowball without a
  camera):
  - `shows the printer in the address with its state, file and place`: `/walk?printer=<whiskers>` shows
    the heading "Whiskers", "Cat tower · A2 · 2 of 6", "Printing", the file and "Open printer".
  - `has no sidebar and no bottom navigation`: no navigation named "Main menu" or "Sections".
  - `next and previous move through the list and wrap`: next from Socks shows Mittens; previous from
    Mittens shows Socks.
  - `moving replaces the address`: after two presses of next, `history.back()` leaves `/walk`.
  - `the arrow keys move and Esc closes`: `ArrowRight` shows Fluffy; `Escape` goes to `/`.
  - `the arrow keys on the camera switch change the camera, not the printer`.
  - `Close goes back to the printer page that opened it`: `/walk?printer=<tigger>&back=<fluffy>&tag=tall`,
    Close goes to `/printers/<fluffy>?tag=tall`.
  - `the tag narrows the walk`: `/walk?tag=tall` starts at Whiskers, next is Tigger, next is Whiskers.
  - `a printer outside the list starts the walk at the first`: `/walk?printer=<unknown>` shows Mittens.
  - `a printer that leaves the list hands over to the one after it`: on Whiskers, the printers query is
    refetched without Whiskers; the screen shows Fluffy.
  - `says so when no printer is left`: the list becomes empty; "No printers to show" and Close.
  - `a printer without a camera says so`: Snowball shows "This printer has no camera".
  - `several cameras show one at a time`: Whiskers shows one picture named "Frame"; choosing "Toolhead"
    shows that one only.
  - `the buttons sit where the setting says`: with `walkButtonsComputer: 'above'` the navigation "Other
    printers" comes before the picture in document order; with `'beside'` there is no such navigation
    and the buttons are named "Previous printer: …"; on a phone with the default the navigation comes
    after the body.
  - `full screen is offered only where the browser has it`: with `document.fullscreenEnabled` false
    there is no "Full screen" button; with it true pressing it calls `requestFullscreen` on the main
    element.
  - `the dashboard and the printer page open it`: "Walk-through" on `/?tag=tall` goes to
    `/walk?tag=tall`; on Fluffy's page it goes to `/walk?printer=<fluffy>&back=<fluffy>`.
  - `reads in Ukrainian`: «2 з 6», «Відкрити принтер», «У цього принтера немає камери».
- [ ] **Step 2: Run** `pnpm exec vitest run packages/web/src/features/walk/Walk.test.tsx`.
  Expected: FAIL.
- [ ] **Step 3: Implement** "The walk-through screen": route, shell, layouts, slide, controls, list
  changes, entry points.
- [ ] **Step 4: Run** `pnpm i18n:extract`, fill in the Ukrainian messages of phase C, then
  `pnpm exec vitest run packages/web/src/features` and `pnpm --filter @plastic-barrel/web typecheck`.
  Expected: PASS.
- [ ] **Step 5: Look at it.** `pnpm dev:sim`, `pnpm dev:server` and `pnpm dev:web`; open `/walk` at
  1280 × 800 and 390 × 844 with each button position and compare with `docs/design/walkthrough/`. Fix
  what differs from "Design". If you have the `better-design` MCP, run its review rules on the screen.
- [ ] **Step 6: Commit** `feat(web): the farm walk-through screen`.

### Task C4: The full check

**Delegate:** haiku. Commands only.

- [ ] **Step 1:** Run `pnpm check`. Expected: it passes.

### Review Focus (phase C)

- Only the camera on screen opens a stream; switching cameras or printers closes the previous one; a
  hidden tab closes it.
- Esc and the arrows never fight a focused control.
- The farm and printer pages load nothing from `features/walk/` (it stays behind the lazy route).
- No action buttons on a slide besides "Open printer" (spec 3).
- The beside strips stay at least 44 px wide and as tall as the picture.

## Phase D: the slideshow

**Goal:** "Play" turns the walk-through's pages by itself every few seconds, with a countdown bar.

**Blocked by:** phase C.

**Scope:**

- `packages/web/src/features/walk/useSlideshow.ts`, `useSlideshow.test.tsx` (new),
  `Countdown.tsx` (new), `WalkScreen.tsx`, `Walk.test.tsx`
- `packages/web/src/i18n/locales/*/messages.po` (extracted; Ukrainian filled from the table)

### Task D1: The countdown

**Delegate:** sonnet. A timer hook with restart and pause on a hidden tab, tested with fake timers.

**Files:**
- Create: `packages/web/src/features/walk/useSlideshow.ts`
- Test: `packages/web/src/features/walk/useSlideshow.test.tsx`

- [ ] **Step 1: Failing tests** (`vi.useFakeTimers()`, a `FakeClock` advanced with the timers, as in
  `useCameraLight.test.tsx`):
  - `moves on after the interval and starts again` (10 s: `onNext` once at 10 s, twice at 20 s)
  - `does nothing while paused`
  - `a restart counts from full again` (restart at 7 s: no `onNext` at 10 s, one at 17 s)
  - `a hidden tab pauses the countdown and showing it resumes with the rest` (hidden at 4 s for a
    minute, shown: `onNext` 6 s later)
  - `a new interval applies from the next countdown`
- [ ] **Step 2: Run** `pnpm exec vitest run packages/web/src/features/walk/useSlideshow.test.tsx`.
  Expected: FAIL.
- [ ] **Step 3: Implement** `useSlideshow`.
- [ ] **Step 4: Run** the same file. Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): a countdown for the walk-through slideshow`.

### Task D2: Play, Pause and the bar

**Delegate:** sonnet. A button, a bar and the screen's wiring of restarts.

**Files:**
- Create: `packages/web/src/features/walk/Countdown.tsx`
- Modify: `packages/web/src/features/walk/WalkScreen.tsx`
- Test: `packages/web/src/features/walk/Walk.test.tsx`

- [ ] **Step 1: Failing tests** in `Walk.test.tsx`, `describe('slideshow')`, with fake timers:
  - `starts paused and plays on "Play"`: nothing moves for 30 s; after "Play", Fluffy follows Whiskers
    after 10 s.
  - `uses the person's interval`: with `walkIntervalS: 5`, the next printer comes after 5 s.
  - `a key or a press restarts the countdown without stopping`: a `pointerdown` at 7 s; the next printer
    comes at 17 s.
  - `switching the camera restarts the countdown`.
  - `"Pause" stops it`.
  - `shows a bar while it plays`: an `aria-hidden` bar is present while playing and absent when paused.
  - `on a phone the button is named "Start the slideshow"`.
  - `reads in Ukrainian`: «Автопоказ», then «Пауза».
- [ ] **Step 2: Run** `pnpm exec vitest run packages/web/src/features/walk/Walk.test.tsx`.
  Expected: FAIL.
- [ ] **Step 3: Implement** the rest of "The slideshow".
- [ ] **Step 4: Run** `pnpm i18n:extract`, fill in the Ukrainian messages of phase D, then the command
  of Step 2 and `pnpm --filter @plastic-barrel/web typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): the walk-through slideshow`.

### Task D3: The full check

**Delegate:** haiku. Commands only.

- [ ] **Step 1:** Run `pnpm check`. Expected: it passes.

### Review Focus (phase D)

- The slideshow never starts by itself.
- A press, key or swipe restarts the countdown and does not stop it; "Pause" stops it.
- The bar moves smoothly only with animations on.

## Phase E: light on the neighbours

**Goal:** the printers around the one on the walk-through screen keep their camera light on, so the next
picture is bright at once.

**Blocked by:** phase C.

**Scope:**

- `packages/web/src/features/printer/useCameraLight.ts`, `useCameraLight.test.tsx`
- `packages/web/src/features/walk/NeighbourLight.tsx` (new), `WalkScreen.tsx`, `Walk.test.tsx`

### Task E1: A lease for a camera without a box

**Delegate:** sonnet. One input made optional in a hook with careful lifetime rules.

**Files:**
- Modify: `packages/web/src/features/printer/useCameraLight.ts`
- Test: `packages/web/src/features/printer/useCameraLight.test.tsx`

- [ ] **Step 1: Failing tests** in `useCameraLight.test.tsx`:
  - `holds a lease for a camera without a box while the tab is shown` (`ref` null: one `POST
    /api/camera-leases`, no `IntersectionObserver` created)
  - `a camera without a box lets go when the tab is hidden and on pagehide`
  - `a camera without a box goes idle after the idle limit like any other`
- [ ] **Step 2: Run** `pnpm exec vitest run packages/web/src/features/printer/useCameraLight.test.tsx`.
  Expected: FAIL.
- [ ] **Step 3: Implement** the first bullet of "Light on the neighbours".
- [ ] **Step 4: Run** the same file. Expected: PASS, the existing tests unchanged.
- [ ] **Step 5: Commit** `feat(web): hold a camera light lease without a box on screen`.

### Task E2: The neighbours' leases

**Delegate:** sonnet. A list of invisible components keyed by printer.

**Files:**
- Create: `packages/web/src/features/walk/NeighbourLight.tsx`
- Modify: `packages/web/src/features/walk/WalkScreen.tsx`
- Test: `packages/web/src/features/walk/Walk.test.tsx`

- [ ] **Step 1: Failing tests** in `Walk.test.tsx`, `describe('light on the neighbours')`, with every
  printer given a camera "Frame" lit by an auto light, and the fake fetch recording lease requests:
  - `holds leases on the printer on screen and one neighbour on each side`: on Whiskers with the default
    1, leases are opened for Mittens, Whiskers and Fluffy, and no other.
  - `two on each side reach further`: `walkLightAhead: 2` adds Socks and Tigger.
  - `zero lights only the printer on screen`.
  - `moving on keeps the leases that stay and gives back the one that left`: from Whiskers to Fluffy,
    Mittens's lease is deleted, Whiskers's and Fluffy's are not, and Tigger's is opened.
  - `no leases without lights.use`.
  - `a neighbour without a camera or offline holds no lease`.
  - `a slideshow alone does not keep the lights on`: with `walkIntervalS: 5` playing and no activity,
    every lease ends at the idle limit of 5 minutes and the slide says "The light turned off because of
    inactivity".
- [ ] **Step 2: Run** `pnpm exec vitest run packages/web/src/features/walk/Walk.test.tsx`.
  Expected: FAIL.
- [ ] **Step 3: Implement** the rest of "Light on the neighbours".
- [ ] **Step 4: Run** the same file and `pnpm --filter @plastic-barrel/web typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): light the walk-through's neighbours ahead of time`.

### Task E3: The full check

**Delegate:** haiku. Commands only.

- [ ] **Step 1:** Run `pnpm check`. Expected: it passes.

### Review Focus (phase E)

- At most `2 × walkLightAhead + 1` printers hold a lease at once.
- A neighbour opens no stream: the walk screen loads no picture for it.
- The printer page and every other camera keep their viewport rule (`ref` given).

## Rulings

The owner confirmed every **[default]** in this file on 2026-11-03.

The pull request adds its own rulings here, each with a link to the owner's comment when it records a
decision.

Built on one branch by the project's own session on 2026-11-06, against main at `0ab1a7e`, phases A to E.
The issues found no outside contributor. The owner's addition and what changed from this plan:

- The owner asked for "Cleared" and "Checked" on a slide, so the walk-through spec moves them out of its
  backlog. `SlideActions` uses `useConfirm` of "Needs you", the printer page's strings and its hold question.
  A "Print" button joins that row once the start dialog is in.
- The printer page has a Files tab now. Previous and next keep whichever tab is open.
- `FarmOverview` takes the tag as a prop and `FarmPage` reads the address, as `PrinterDetail` does with its tab.
- A slide's tile leaves the name out and shows the state word on its first line, as spec 3 and the mockups
  say; `TileBody` has a `named` prop for it.
- "Full screen" goes on `<html>`, not on `<main>`: a dialog is drawn in `body` and would not show otherwise.
- The hook needed a change for the idle limit after all. A camera that a slideshow opens counts from its own
  start, and a 5 s slide never reaches a 15 s beat. `PersonWatch` shares the last activity and the idle limit
  among the cameras of the screen.
- A printer that changes role, from the screen to a neighbour or back, swaps its lease; the server's off grace
  covers the swap. A printer that stays a neighbour keeps its lease.
- A question open on a slide holds the slideshow, and a move by hand restarts the countdown.
- Esc closes the screen from the camera switch too; the arrows stay with the switch.
