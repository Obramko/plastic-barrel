# Style guide

How plastic-barrel looks and reads, and how to check a screen before it is handed over. It records what the
app already does and what the owner decided in the reviews under `docs/design`. A change to a rule here is
the owner's decision. Anti-goal 2.3.1 of the design spec is the reason it exists: the product must not look or
read like another AI-generated tool.

The direction is "Instrument": a dark metrics console with a machined brass accent and dense technical data.
Hairlines separate things, one raised surface holds what opens or moves as a unit, and colour means state. The
stack is React Aria Components, Tailwind v4 and our own tokens (ADR 0006, ADR 0019).

Where the rules live:

| What | Where |
|---|---|
| Colours, type sizes, radii, shadows, the breakpoint | `packages/web/src/styles/tokens.css` |
| Utilities (`surface`, `popup`, `popup-item`, `field`, `mono`), the `kiosk:` variant, focus, motion | `packages/web/src/styles/app.css` |
| Components | `packages/web/src/ui` |
| Printer states as a word, an icon and a colour | `packages/web/src/features/farm/states.tsx` |
| Everything a screen must not do | this file, section "Review" |

## Colour

Tailwind's palette is removed, so only the tokens exist. `pnpm colours:check` fails on any other colour in the
web sources.

| Token | Use |
|---|---|
| `ground` | The page |
| `chrome` | The sidebar and the bottom bar; the tile of a printer out of service |
| `surface`, `surface-hover` | The one raised surface: tiles, dialogs, menus, popovers |
| `field` | Inside a text field or a progress track |
| `rule` | Hairlines between sections, rows and cells |
| `furniture` | How a place is drawn: rack uprights and boards, a table's edge, a floor marking |
| `control-edge` | The edge of a control, at least 3:1 against every surface |
| `text`, `muted`, `faint` | Text, three levels; every pair with a surface is at least 4.5:1 |
| `brass`, `brass-hi`, `brass-lo`, `brass-hover-*`, `brass-tint`, `on-brass` | The accent |
| `busy`, `done`, `check`, `err`, `pause`, `off` | States; `on-check`, `on-done` and `on-err` are text on a filled `check`, `done` or `err` |
| `series-1` to `series-6` | Chart lines, one per heater or sensor, in this order |
| `caution` | Caution tape: a planned bed measurement on the time bars, in stripes with `chrome` (`caution-tape`) |

Never put a raised surface on another one. A part of a page is a heading and a rule (`Section`), not a box.

A list, a menu or a small panel that opens over the page is a `popup`. It often opens over a dialog of the same
fill, so its edge is `control-edge`, 3.7:1 against the dialog and 4:1 against the page. `rule` gives 1.3:1 there
and the list runs into what lies behind it.

Brass marks the primary action, focus and the current navigation item, and a chosen option: the current tab, a
switch that is on, a chosen card (`brass-tint`). It is the colour of "Time to go", the headline of the next visit.
It carries no other meaning, so it is never decoration.

A state colour goes on a status icon and its label, never on a tinted box. `Alert` goes further: only its icon
takes the colour, its text keeps full contrast. Small marks that have no room for a word take the fill, such as
the live dot and the count badge on a navigation link; the word then sits beside them or in `sr-only` text.

| State | Colour | Icon |
|---|---|---|
| Printing, heating, cooling | `busy` | `InProgress`, `TemperatureHot`, `TemperatureFrigid` |
| Paused | `pause` | `PauseOutline` |
| Finished, clear the plate | `done` | `CheckmarkOutline` |
| Idle | `muted` | `CircleDash` |
| Needs a check, heaters on with no print | `check` | `WarningAlt`, `TemperatureHot` |
| Klipper error, out of service | `err` | `MisuseOutline`, `Construction` |
| Offline | `off` | `ConnectionSignalOff` |

A raw colour is allowed only for something that is not a look of the app, and each one is listed by file and
value in `tools/raw-colours/exceptions.ts` with its reason:

- data a person picks or the server stores, such as filament swatches and light colours;
- a drawing with fixed colours: the logo, a QR code, the height scale of a bed mesh (Fluidd's, blue through
  yellow to red, owner 2026-11-15);
- a place that cannot read a CSS variable, such as the canvas of the tab icon.

`index.html` and the web manifest cannot read a token either; the check holds their colours to a token's value.

## Type

Geist for words, Geist Mono for numbers that change (temperatures, times, progress) and for file names, through
the `mono` utility, which also sets tabular figures. Both fonts carry Cyrillic. Weights are 400, 500 and 600.

| Token | Size / line | Use |
|---|---|---|
| `text-meta` | 12 / 16 | Captions, descriptions, secondary lines; nothing is smaller |
| `text-body` | 14 / 20 | The default |
| `text-label` | 16 / 24 | Names on tiles, form text on a phone, the big button |
| `text-heading` | 20 / 28 | Section titles, dialog titles, the page title on a phone |
| `text-title` | 28 / 36 | The page title on a computer |
| `text-clock` | 44 / 44 | The time of the next visit, nothing else |

At most three of the five steps in one view. Titles and legends are `font-semibold`; labels, buttons and
navigation are `font-medium`. Long explanations stop at `max-w-prose`.

A lone field's label is `text-heading`; inside a `FieldGroup` it steps down to `text-label`. `FieldLabel` does
this by itself.

## Spacing and shape

Spacing is Tailwind's 4 px scale, by the distance between things:

| Step | Between |
|---|---|
| `gap-0.5`, `gap-1` | A title and its line; items in a tight list |
| `gap-1.5` | A label and its field; an icon and its word in a status |
| `gap-2` | Items in a row; an icon and its word in a button |
| `gap-3` | Rows of a list or a form part |
| `gap-4` | Things inside a section; dialog content |
| `gap-6` | Sections of a page; `pt-6` under a section's rule |

A control's inner padding is `px-3` (`px-4` for a `Button`). A tile is `p-4`. The page is `px-4 pt-4` on a phone.
A dialog is `p-4`, `p-6` from the desk breakpoint.

Radii are `rounded-surface` (8 px) for surfaces, `rounded-control` (6 px) for controls and `rounded-full` for
badges and dots. Shadows are `shadow-surface` on what floats and `shadow-brass` on the brass button. The inset
shadows in the code are hairlines in `rule` or `control-edge`, not depth.

## Components

Use what is in `packages/web/src/ui`. Looks come from a component's `variant` and `size`; its `className` is for
layout only.

| Need | Use |
|---|---|
| An action | `Button`: `brass` for the one main action of a view, `plain` for the others, `quiet` for a low one |
| Deleting or revoking | `Button` `danger` to confirm, `quietDanger` in a list of them, always through `ConfirmDialog` when it cannot be undone |
| Halting a machine | `Button` `alarm`, the one button meant to be found at a glance |
| The main action on a phone | `Button` size `lg` |
| A button with only an icon | `Button` size `icon`, with an `aria-label` |
| Work in progress on a button | `isPending`: a spinner, presses ignored |
| A link that looks like a button | `buttonClass()` |
| Copying a value | `CopyButton` |
| One of a few, all visible | `SegmentedControl` |
| One of a few, each with a line of explanation | `ChoiceCards` |
| One of many | `Select`; with search or free text `ComboBox`; a time zone `TimeZoneField` |
| One value from usual ones, or typed | `PresetField` |
| A menu, or another list that opens | React Aria's, with the class `popup` on the `Popover` and `popup-item` on each choice |
| On or off | `Switch` for a setting, `Checkbox` to pick or confirm something |
| Text, several lines, a number | `TextField`, `TextAreaField` (technical text), `NumberField` |
| A colour | `ColourChooser` |
| A picture | `PictureUpload` |
| A small picture that opens over the whole screen | `PictureViewer` |
| Fields that make one setting | `FieldGroup` |
| A part of a page | `Section` |
| Several sections on a settings page | `SectionList` |
| Tabs of a page | `pageTabs.ts` classes on React Aria tabs |
| The head of a page | `PageHeader` |
| A state | `StatusMark`: an icon and a word |
| A message about the page | `Alert`: `info`, `warning`, `error` |
| Progress of a print | `ProgressBar` |
| A dialog | `Modal` (`wide` up to 60rem, 30rem otherwise); `ConfirmDialog` to ask before something final |
| A form that can lose work | `useUnsavedChanges` |
| A code for a phone | `QrCode` |

One `brass` button per view. Rows of the same action may repeat it, as "Mark as checked" does on the farm page.

The row of a printer's actions has colours of its own (owner, 2026-12-22): print, pause and the filament button
`brass`, the filament button only while filament can be changed; resume `go`, green, which no other place uses;
cancel `danger`, a red outline; the emergency stop filled red, the only one; restart plain. See
`docs/design/filament-change/3-row-colours.png`.

### Elements decided but not built

The owner reviewed drawn examples of elements the app does not have yet (2026-11-07); the frames are in
`docs/design/elements`. A screen that needs one builds it in `packages/web/src/ui` as described here.

| Element | Decision |
|---|---|
| Toast | Yes, narrowly: where an action removes its own row or can be undone. A short line with an icon and "Undo", at the bottom right on a computer and above the bottom bar on a phone, gone after a few seconds. Offer "Undo" only when the server can really undo the action. Errors stay in `Alert` next to the action |
| Skeleton | No. Loading stays a line of text that names what is loading |
| Stat tiles | Yes, numbers only: a row of counts by state (printing, waiting to be cleared, need you, idle) under the next visit on the farm page, on hairlines and not on a surface. An icon and a word in the state's colour, the number in `mono`. Two columns on a phone. Charts of these counts belong on a statistics or history page later, not here |
| Table | Yes, one shared component with everything shown: headers that sort (an arrow in `brass-hi` on the sorted column, `aria-sort`), numbers right-aligned in `mono`, and page numbers under it ("1–5 of 5" and previous and next buttons), which take the place of "Show more" in a table. On a phone the rows become two-line cards with a sort menu above them. The 19 hand-built tables move to it one by one, when someone works on them |
| Breadcrumbs | Yes, on detail pages: the whole path above the title on a computer, links in `brass-hi`, `ChevronRight` between them, the current page plain. A phone keeps one link a level up (`BackLink`). A thing with several parents, such as a plate in two products, shows the path the person came by |
| Side panel | Later, on a printer list page that does not exist yet: the farm page stays as it is, and that page is about upkeep rather than the moment (service, history, condition, which nozzles are fitted, share of work and idle time). A surface against the right edge, 26rem wide, the list staying beside it; on a phone it rises from the bottom like a dialog. See `docs/design/elements/6-drawer.*` |
| Quick search | Built in `features/search`: one field over the whole farm on Ctrl+K, in the sidebar and in the phone's bottom bar, full screen on a phone. It only opens things. A row is an icon, the name, a line under it and one short word at the right; the chosen row is `brass-tint` with a `brass` ring, and the focus stays in the field. Results stand by section or in one list, as the person chose. None on a kiosk, which has no keyboard. See the quick search spec (2026-12-23) |
| Calendar | Yes, in place of the browser's date field: React Aria's date picker in a popover, weeks from Monday, the chosen day in brass, today outlined, days 44 px. On a phone it rises from the bottom with a button that names the day. The four forms with a date field (order, print block, clearing hold, schedule exceptions) move to it |
| Presence calendar | Not the date picker above: a page of its own. A month grid on hairlines, today ringed in `brass-hi`, a person's colour from the series with the name always beside it; a week of hour columns with a block per person; planned visits in `brass-hi`. Built in `features/calendar` (presence calendar spec 12.1) |
| Steps in a dialog | Only for a flow of four or more steps that depend on each other; a shorter form stays one dialog. The filament change is the one flow that has it. When a step waits for the person, its head is `TouchInteraction` with "Your move" and one line in `text-title`, both in `brass-hi`, that says what to do; a step the machine works on is headed in `busy` and asks for nothing. A numbered strip on a computer, "Step 2 of 4" and a thin scale on a phone, Back and Next at the bottom. See `docs/design/elements/9-stepper.*` |

## Layout

The breakpoint is `desk`, 761 px. Above it the app has a sidebar (`w-56`, on `chrome`); below it the phone layout
has a bottom bar. Content is one column of sections, up to `max-w-[100rem]`; forms and lists hold their own limit,
usually 40 to 62.5rem.

The sidebar groups navigation: the farm and notifications, then Production, then Setup. On a phone the bottom bar
is Farm, Notifications, Search, More and Account, and More opens a page with the same tree. Search is a button that
opens the quick search; the sidebar has the same one under the logo, drawn as a field with its keys in it.
A page that belongs to another sits under it, always open, under a rule like an open fold's: Print schedule under
Calendar, Printer condition and Printer models under Printers and places (owner, 2026-11-26). Someone who cannot
open the page above sees the pages under it in its place.

The farm page opens with the next visit, large, at the top (spec 2.1.8). No review or redesign moves it down or
makes it quieter.

A form that creates something stays behind the button that opens it. A list shows the list first.

### Settings pages

- A settings page with several sections has a section list on the left (`SectionList`). On a phone the list
  becomes a row of buttons above the content.
- No tabs inside tabs.
- Every setting has a description next to its control, with an example where it helps.
- Examples in settings run on live data, such as the real queue. A labelled illustration is only the fallback
  while there is no data.
- An empty field that inherits says what it inherits and from where.
- Optional features go to Farm settings > General > Features, never a new place.

## States

Every screen that loads something has all of these. Each is drawn in the place the content will take, not on a
screen of its own.

| State | How |
|---|---|
| Loading | A line in `text-muted` with `role="status"`: "Loading the locations…". It names what is loading. No skeletons, no spinner on a page |
| Working | `isPending` on the button pressed |
| Empty | One plain line that says what is missing and, when it helps, what to do: "No blocks. Printers start whenever the scheduler sends a plate." A filter that finds nothing says so: "No plate fits these filters" |
| Load failed | The same place, `role="alert"`: "Could not load the locations." A page that fails whole offers Reload |
| Refused | `Alert` `error` near the action, with the server's reason when it gave one. The form keeps what was typed |
| A field refused | Under the field, in `text-err`, read with the field |
| Disabled | `isDisabled`: the control dims and the cursor changes. Say why nearby when the reason is not plain |
| Stale | `LastKnown` greys the state colours and says when the data was last known; the data stays usable. The live indicator and the connection banner say the stream is down |

Focus is a 2 px `brass-hi` outline, 2 px off the element. Hover styles apply only to a mouse.

## Icons

Icons come from `@carbon/icons-react`, one set, nothing mixed in.

- Sizes: 16 by default, 14 in `text-meta` lines, 20 in navigation and for a dialog's close button, 32 for a large
  mark.
- An icon beside a word is `aria-hidden`. An icon alone has a label on its button.
- A state never rests on its icon or its colour alone: there is a word too, visible unless there is no room,
  and then in `sr-only` text.
- The same thing has the same icon everywhere; take it from `states.tsx` or the place that already uses it.
- A printer's name line ends with the mark of who starts its next print (owner, 2026-11-16, after the
  scheduler rethink): `Automatic` in `done` when the farm starts it by itself, its queues giving the
  printer a plate now or once their conditions allow; `Tools` in `check` when a person must, for a
  printer in manual, a start that waits for a confirmation, or queues that give it nothing. There is no
  mark while auto starts are off or for a printer out of service. The mark's words, with the player's
  reason, are its title and `sr-only` text; `ModeMark` in `features/farm` draws it everywhere. The
  printer page says the same in words under the mode (`NextStarterLine`), auto starts off included.
- A printer with a filament sensor carries a spool beside its name (owner, 2026-12-22, from two drawn
  variants): full in `done` when the sensor sees filament, empty in `muted` when it does not and nothing
  waits for it, empty with an exclamation mark in `check` when a print or an automatic start needs filament,
  crossed out in `faint` for a sensor off in Klipper, dashed with a question mark in `faint` when the
  printer does not answer. No sensor, no mark. With several heads each spool follows its `T0`, `T1`; a narrow
  line keeps only the worst. Its words are its title and `sr-only` text. `FilamentMark` in `features/farm`
  draws it everywhere; `FilamentMarkButton` in a page's header opens the words and the sensor's name on a tap.
- A print time carries the mark of where it comes from, in `muted` right after it (owner, 2026-11-12):
  `RecentlyViewed` for the time from the version's finished prints, `Layers` for the slicer's. Only
  the time the farm counts with is shown, never both. `PrintTimeSource` explains the mark on hover and
  on a tap; inside a link or a button it is a plain mark with a title.
- Grams left on a spool that the farm corrects carry `Scales` in `muted` right after them (owner,
  2026-12-23). A press shows Spoolman's number with `DataBase` in its place, for that number only and while
  the page is open; the bar and the words under it follow. `SpoolGramsSource` explains whichever is shown on
  hover and on a tap; inside a link, a choice or a table row it is a plain mark with a title.
- Carbon has no nozzle and no heated bed. `ui/heaterIcons.tsx` draws the two on Carbon's 32-unit grid with
  its stroke weight (owner, 2026-11-10). The owner added a third on 2026-11-15, a spool for the filament
  button of the printer page (printer control design, 12.2), and on 2026-12-22 the spools of the filament
  sensor. These are the only icons from outside
  Carbon. Add another only on the owner's word.
- A heater is its icon in a ring: the icon in `busy` while the heater has a target and in `faint` without
  one, the ring's arc its power, roughly. The temperature and the target stand beside it in words; there
  is no bar.

## Words

The interface has English and Ukrainian, and both are written by hand. Ukrainian addresses people with «ви» and
stays on it. There is no Russian.

Terms in Ukrainian:

| English | Ukrainian | Never |
|---|---|---|
| plate | плита | пластина |
| folder | тека | папка |
| planned visit, a person's visit | обхід | раунд |
| clearing hold | заборона зняття | пауза очищення |
| print block | блокування | |
| clearing duration per printer | тривалість зняття одного принтера | |
| cold pull | cold pull | холодна протяжка |

Sizes in Ukrainian take a decimal comma and «МБ». Plurals go through ICU in the catalog, never by hand. The UI
never says "role" for the colours of a part: a part has named colours ("body", "ears").

How the app talks:

- Say what happened or what to do, in the fewest words that stay clear. Controls are verbs ("Mark as checked").
- A message that refuses says why and what would help.
- A wait has a reason: "waiting for a power slot in source A". The scheduler explains itself the same way.
- A meta line joins its parts with a comma or a middle dot (` · `): "4 printers, 4 online · live · 18:44".
- No abbreviation a new operator would not know, or explain it on the spot.

What marks text as machine-made, and is never used:

- "Seamless", "powerful", "effortless", "smart", "simply", "Oops", "Please", "Successfully", and in Ukrainian
  «будь ласка», «успішно», «упс».
- Praise for the person ("Great!", "All set!"), exclamation marks, emoji.
- A sentence that restates the heading above it, and a tagline under a page title.
- Title Case in headings and buttons; sentence case everywhere.
- Three parallel benefits where one fact would do.

After a change to strings, run `pnpm i18n:extract`, write the Ukrainian, and read both aloud on the rendered
screen.

## Dark only

The app has one theme, dark, and `color-scheme: dark`. There is no light theme and no theme switch; a token
change is the way to change the look. Contrast comes from the token pairs above, so a new pair of colours needs
its ratio checked: 4.5:1 for text, 3:1 for control edges and chart lines.

## Phone and kiosk

The phone is a first-class screen, since operators clear plates with one in hand.

- Every target is at least 44 px (`min-h-11`, `size-11`); the main action uses `Button` size `lg` (52 px).
- Text in a field is `text-label` (16 px) below the breakpoint, so a phone does not zoom in on focus.
- Dialogs rise from the bottom and take the full width. Grids of `desk:grid-cols-*` become one column.
- Tabs that do not fit scroll sideways. The page itself never does.
- A row of the next visit keeps the name and the time on one line, the action under the name.
- The bottom bar leaves room for `env(safe-area-inset-bottom)`.

Sizes are in rem, because a kiosk scales the root font size to 150 %. A size in px does not scale; px is for
hairlines and icons only.

Lists and menus on a kiosk:

- A choice is at least 64 px high (`4rem`) with 4 px between two of them, and its text is `text-label`; a line under
  it is `text-body`. People reach for a kiosk with an outstretched arm, and choices in a list touch each other, so
  they are larger than a button that stands alone (52 px). The field that opens the list is 52 px.
- The chosen one has `brass-tint`, a brass ring, `brass-hi` text and a check mark. A pressed one takes the tint and
  the ring until the finger lifts.
- A tap beside an open list closes it and presses nothing.
- `popup-item`, `Select` and `ComboBox` do this by themselves. For anything else a kiosk needs larger, use the
  `kiosk:` variant. `desk:` is true on a kiosk too, since the screen is as wide as a computer's.

A denser size for a computer is `desk:pointer-fine:`, so a phone held sideways and a tablet keep 44 px.

## Motion

Almost none. The logo's top layer prints in a 4 s loop while it runs, and spinners turn. The Animations setting and
`prefers-reduced-motion` stop everything except spinners, which show that work is going on.

## Review

An agent runs this on every UI change before handing it over, without any outside service. A failed line is
fixed, or written into the hand-over with the reason.

### Render

Run your own stand: `pnpm build:web`, your own database and port, and `pnpm dev:sim` for the printers.
Then take a real screenshot of every screen you changed, in both languages,
at widths 1728, 1440, 390 and 375. Look at each one. Code that was not rendered is not reviewed.

Render each state the change can reach: loading, empty, error, disabled, long names. Use a long Ukrainian
string and a name of 40 characters, since that is what breaks a layout.

### Checklist

1. Targets. Every control is at least 44 × 44 px at 390 and 375. The script below lists the ones that are not. A
   screen a kiosk shows is also rendered as a kiosk at 1280 × 800, with its lists open.
2. State. Each state shows an icon and a word. Cover the colour with your eyes: can you still tell?
3. Critical data is not cut. Printer names, times, temperatures, errors and warnings wrap or stay whole; an
   ellipsis is for secondary text only, and the full value is reachable.
4. Width. No sideways page scroll at 375 (`document.documentElement.scrollWidth <= innerWidth`). Nothing overlaps
   at 1728.
5. Tokens. `pnpm colours:check` passes. No size in px where rem belongs, no `text-[…]`, no arbitrary spacing
   apart from sums with a safe area.
6. Surfaces. No raised surface on another, no tinted box for a state, one `brass` button in the view.
7. Components. Nothing hand-built that `packages/web/src/ui` has.
8. States. The table in "States" holds for this screen.
9. Keyboard. Tab reaches every control in order, focus shows, Escape closes a dialog.
10. Words. Both languages read aloud on the screen; the terms and the ban list in "Words" hold; `pnpm i18n:check`
    passes.
11. Comprehension. Look at the screenshot alone. What is this screen, and what is the main action? If that takes
    more than 15 seconds, cut words. Count them on dialogs: more than about 60 needs a reason. Dense
    administrator forms are the known exception: their lines are the content.
12. Spacing. Compare with a neighbouring screen at the same width. Steps come from "Spacing and shape"; a gap that
    is on no step needs a reason.
13. Spec. Walk the spec's requirements for this screen and tick each on the render.

Targets, pasted into the page's console at a phone width:

```js
[...document.querySelectorAll('a,button,input,select,textarea,[role=button],[role=radio],[role=switch],[role=tab]')]
  .filter((el) => el.checkVisibility())
  .map((el) => [el, el.getBoundingClientRect()])
  .filter(([, box]) => box.width < 44 || box.height < 44)
  .map(([el, box]) => `${Math.round(box.width)}×${Math.round(box.height)} ${el.textContent.trim().slice(0, 40)}`);
```

The script cannot see every hit area, so read what it reports. The skip link and an inline link in a sentence are
exempt. A hidden input inside a `Checkbox` or `Switch` reports its own size; the label around it holds the hit
area. A small control may reach 44 px through a `before:` area, as `SettingLevels` does.

### Mockups

A new screen is drawn first and the owner reviews it (spec 7.8): static HTML from the tokens, rendered at the
same widths, one screen per message with its question. Where a picture and the plan disagree, the plan wins.
