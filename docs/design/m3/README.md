# M3 screens: the owner's decisions

Decided with the owner on 2026-11-03 and 2026-11-04, one question at a time. These are the screens M3
phases 0 to 6 built without a UI. The plan required this review before any screen is built
(`docs/superpowers/plans/done/2026-10-30-m3-scheduler.md`, tasks 0.4, 1.2, 1.3, 2.6, 3.3, 4.6, 6.1, 6.4).

Each screen state has an id, written in backticks below. `<id>.1440.png` is its English screenshot at a
computer width and `<id>.375.png` at a phone width; the layout is responsive, so both are the same page.
`strings.tsv` holds every English and Ukrainian string pair the screens use. They are static prototypes
drawn with the app's tokens, not the app itself; where a picture and the plan disagree, the plan is right.
Everything is cats and cat toys; the only place-like names are IANA time zone identifiers as in the API
docs.

## Rules that came out of the review (use them beyond M3)

1. **A settings page with several sections has a section list on the left, never tabs inside tabs.** On a
   phone the list becomes a row of buttons above the content.
2. **Examples in settings run on live data** (the real queue). A labelled illustration is only the empty
   fallback.
3. **Ukrainian words:** the scheduler's *planned visit* and a person's *visit* are both «обхід»; «раунд» is
   gone (ADR 0017). The UI uses formal «ви».
4. **Menu:** the sidebar has a collapsible group "Scheduler" (Print blocks, Schedules) under Setup. On a
   phone the bottom bar is Farm, Notifications, More, Account; "More" opens a Menu page with the same tree.
   The whole menu will be reviewed later when it fills up (owner). A later idea: sub-items under "Farm",
   one per location, as a tree.
5. **Several questions at once overload the owner.** One question per message, with its screenshots.

## Screens and decisions

**1. Locations (plan 0.4).** Farm settings gets a tab "Locations" (`loc-list`). A location card shows its
time zone (own or following the farm), staffed hours, places and printers, last visit. A yellow strip
warns while the farm zone is still UTC (`loc-utc`). Staffed hours open in a dialog with the weekly editor
and exceptions; an exception row can carry "avoid runouts this day" (`loc-hours`, `exception-dialog`).
The place dialog has a location select (`place-dialog`). With two locations the farm page shows one
"Next visit" block per location and places grouped under a location heading; with one it looks as today
(`farm-places`).

**2. Scheduler tab (plan 1.2).** Farm settings tab "Scheduler" with a section list on the left: Choosing the
plate, Presence and spools, Deadlines (`sched-tab-side`). The strategy example is a bar timeline with a
legend (idle after the print, idle saved against the top plate, the plate that gets printed) and a time label
per row. It runs on the live queue of a chosen printer (default: the one that finishes next); with fewer
than two plates queued it shows a labelled illustration (`sched-tab-side-empty`). "Priority only" hides the
threshold and the minimum-saving fields (`sched-tl-A-priority_only`; `sched-tl-A-cheapest_saving`). The
block margin and "finished prints on blocked printers call people" are NOT here; they live on the Print
blocks page. Print blocks are a feature switch in General > Features (`general-features`): off hides the
menu item, banners and warnings and holds nothing back; stored blocks are kept and work again when it is
switched on (my assumption, the owner did not object).

**3. New fields (plans 1.2, 1.3, 6.1).** Temperature limits (host, MCU), pre-heat time and start-mesh time sit
in the own settings of model, profile and printer; an empty field says what it inherits and from where
(`fields-model`, `fields-printer`). The power source inherits: a printer's own source, else its place's,
else its location's. The field exists on the location dialog, the place dialog and the printer's Power
section; "No source" means no limit. A source serves a whole location, one place or single printers; sources
do not nest. Start cost inherits model, profile, printer (default 1). Spool change duration is a range
beside the clearing duration in Account > Visits (`account-visits`).

**4. Schedules (plan 2.6).**
- *My week* (Account > Schedule): both views with a switch "Rows | Tracks"; Tracks by default on a computer,
  Rows on a phone (`sched-my-A`, `sched-my-B`). On Tracks, pointing at a day shows its hours, clicking it
  opens a dialog for that day (`sched-my-edit`), and a plus at the end of the row opens "Add hours"
  (`sched-my-add`).
- *Quick changes* on the farm page: on a computer four buttons beside "I'm going" plus "My schedule…"; on a
  phone one row with "I'm going" and a "Presence" menu (`quick-main`, `quick-menu`). The "Dropping by" dialog
  asks when and for how long (default the farm's 20 minutes); "Staying until" asks a time (`quick-dropin`,
  `quick-stay`).
- *Schedules page* (its own sidebar item under the Scheduler group, needs `presence.view`; changing a week needs `presence.manage`): a graphic week
  like the personal one with several people on one day row (a thin lane each, plus a lane for the staffed
  hours), a hideable legend, week switch back and forward with "This week", a location switch, exceptions
  marked on the day, a people list with "Change", and "Nobody tomorrow…" (`sched-admin`, `sched-nobody`).

**5. Next visit (planned-visits plan 4.1, decided 2026-11-07).** One card per location; the round card of
plan 3.3 is gone (ADR 0017). The card opens with the big time and how long until it, and "On shift" with the
names of the people there at that time. Beside it, the walk list: one row per printer in the order they
become ready, with its name, what it needs (clear the plate, change the spool, check the printer) and either
"ready at 16:19" or "waiting since 23:12". On a computer that is three columns; on a phone the name and the
time share a line and the action sits under the name. Each row keeps an empty slot for "then likely …", hidden
until Phase 7 fills it.

Under the visit, in this order: the near-miss warning, "With your settings: 16:34" when the viewer's own
values give another time, and "The visit after". The warning's icon takes the check colour, its text stays
plain. It says when the printer is ready, how close that is to the farm emptying, and what staying saves
("Luna is ready at 17:01, 1 min after the farm empties. Staying until 17:02 saves 15 h of idling."). It says
"ready", as the walk list does, because with a cooling time a printer is ready after its print ends. The stay
time comes from the plan's formula, the ready time plus the shortest clearing time, rounded up to the minute.

With no visit planned the card says "Nothing to collect" and when someone is next at the farm ("Next at the
farm: Monday 08:00, Tiger"). When the people away are on a break, it says that instead ("On a break until
13:40: Tiger", scheduler spec 4.1b), and adds "Next at the farm" only when someone comes before they are
back. "I'm going" and the quick changes stay where they were.

"The visit after" shows the time the plan gives, which ignores presence (ruling 2): a printer ready at 06:20
with the first person arriving at 08:00 reads 06:20. The owner accepted this along with the card.

**6. Print blocks (plan 4.6).** A page under Scheduler: In force now, Weekly, Coming up, and "Settings for
all blocks" at the bottom (`blocks-list`). The create dialog starts from four presets (Night at home,
Planned power cut, Moving a printer, Power outage) and shows the four policy fields with their "0 or no
means" texts, the announcement choice (default nobody) and a live warning about running prints that will
not end in time; a farm-wide block says it is in the farm's zone (`block-dialog`, `block-dialog-farm`). A block in force shows a strip across the top of every screen (note, scope, since when, who set it,
"nothing new starts"); the red overrun warning names the printer and the block (`block-banner-A`).

**7. Power (plan 6.1).** Farm settings tab "Power": cards per location, each source with capacity,
heating-now squares and "Serves" chips (location, place, printer) (`power-A`). Deleting a source in use is
refused with the count and what to do (`power-refused`). The add dialog is name, location, capacity
(`power-dialog`).

**8. Spool card (plan 6.4).** The full card on the printer's Overview: coloured disc, material and colour,
source chip, grams with the low-end note, the runout advice, buttons "Spool replaced" and "Change filament"
(`spool-A`). Multi-colour follows Spoolman's type: coextruded is a disc split into sectors, longitudinal is a
radial gradient with the first colour in the centre, colours also in words (`spool-multi`). A plate matches a
multi-colour filament by the whole combination of colours AND the type. On a farm with Spoolman "Change
filament" picks a spool from a list (`spool-dialog`) and the error states never offer to enter by hand
(`spool-states`); a farm without Spoolman gets a manual form (`spool-dialog-manual`,
`spool-multi-dialog`). The real spool picker belongs to M2a (see below).

Dialogs drawn but not reviewed one by one with the owner: drop in, stay until, nobody tomorrow, add
exception, spool states, the manual form. They are recorded as drawn.

## What the build must know

- **Data and API changes the mockups imply.** Locations and places get a nullable power source; a printer's
  own `power_source_id` stays nullable and now means "own"; the effective source is resolved up the chain
  (printer, place, location) and a source must belong to the location of whatever uses it. Start cost
  becomes a catalog-scale setting (farm, model, profile, printer) instead of a plain printer column. A farm
  setting for the print blocks feature (off: engine ignores blocks, UI hides them, rows stay).
- **The Schedules page needs a read for several people over a date range** (weekly stretches plus
  exceptions and announced changes per person and location, for a chosen week). The built routes are per
  person and per location, so expect one new aggregated GET.
- **The live example in the Scheduler tab needs the engine's candidate list** for a chosen printer (Phase 7;
  until then the illustration).
- **Tracks are buttons** (focusable, with the same hours shown on focus), not hover-only.
- **The Tracks/Rows choice** is remembered per device.
- **Banner and feature switch:** when the print blocks feature is off, no strip, no menu item, no
  warnings, no "Settings for all blocks".
- **Left-list rule** applies to the Scheduler tab; the Farm settings tab bar itself now has seven tabs
  (General, Maintenance, Personalisation, Lights, Locations, Scheduler, Power).
- **Not mocked:** the hold's announcement choice (plan 4.7), and the Phase 7 screens (decision panel,
  confirm start, "then likely" on the tile, deadline warnings). Mock them after M2.
- **M2 hand-over:** `m3-mockups-for-m2.md` in the shared notes folder lists what M2a, M2b and M2c must take
  from these mockups (spool picker, multi-colour match rule, live queue, named colours).
- **Ukrainian, "Set by":** drawn as «Поставив(ла)»; replace it with a neutral label in the catalog.

## Checks run

better-design principles loaded before drawing (spacing and grouping, forms, trade-offs), the review rules
read against the result and the generated-layout tells removed (no dot-joined meta lines, no repeated
badges, no second page title). `check-comprehension` on the Scheduler tab, the block dialog and the spool
card reported only word counts (160, 151 and 47 words); these are dense admin forms. `inspect-spacing` was
NOT run: its capture data is too large to relay by hand. Fonts are Geist, icons are Carbon, colours are the
Instrument tokens of `packages/web/src/styles/tokens.css`.

## Strings

`strings.tsv` lists every string in the final frames, English first, Ukrainian second (formal «ви»). It is
generated from the build of the mockups.
