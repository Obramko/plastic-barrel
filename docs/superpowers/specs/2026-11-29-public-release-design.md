# The first public release: design

Status: agreed with the owner on 2026-11-29 in a grilling session. Marks: **[owner]** is the owner's
decision, **[default]** is the author's call that the owner may overturn.

## 1. Goal

After M3 the farm manager runs the owner's own farm. The next milestone makes it something other people
install on their own farms without the owner at their side.

Who it is for: a few people the owner knows, who run Klipper printers and will message him directly when
something goes wrong. One of them is expected to bring a farm of 50 or more printers on the first day.
**[owner]**

What success looks like: such a person installs the manager from the instructions, adds their printers,
connects Telegram and runs a week of printing, and nothing they meet on the way is a lie, a safety hole or
a wall at 50 printers.

Anti-goals:

- A release that only works on nine printers.
- A stranger reads private details of the owner, his business or his employer in the code, the history,
  the issues or the pull requests.
- The release waits for the whole backlog.

## 2. Approaches

Three ways to get there were weighed.

1. **Gate by kind, then pick by hand (chosen).** Everything that is a lie in the UI or the docs, a safety
   hole or a wall at 50 printers goes in. Everything else was put in front of the owner one by one in a
   decision table, with a recommendation, and he chose. The result is section 4.
2. **Ship what is built and fix on messages.** Cheapest, but the first person with 50 printers would find
   the scale problems for us, and the owner would spend the first weeks firefighting.
3. **Clear the backlog first.** About 150 sessions of work; the release would move by months.

## 3. Decisions from the grilling

| # | Question | Decision |
|---|---|---|
| 1 | Who the first users are | People the owner knows, Klipper printers, they write to him directly **[owner]** |
| 2 | Must it hold 50+ printers on day one | Yes; tested on the simulator with 60 printers **[owner]** |
| 3 | Old design documents | Short architecture overview as the entry point; the main spec describes only what exists; what was removed or went wrong moves to `docs/history/` **[owner]** |
| 4 | Git history before going public | Rewrite it with `git filter-repo` **[owner]**, after a second, independent privacy audit **[owner]** |
| 5 | Features never used on the real farm | Walk all of them on the simulator, the hardware ones on a real printer; fix what breaks, hide what is not needed and fails **[owner]** |
| 6 | Which backlog items go in | Chosen one by one by the owner in a decision table (section 4) **[owner]** |
| 7–12 | Notification settings | Section 5 **[owner]** |
| 13 | User documentation as a website | One site built from `docs/user`, on GitHub Pages and served by the image at `/docs` **[owner]**; a project website may replace Pages later |
| 14 | When to move the repository | First, before the other work, while no pull request is open **[owner]** |
| 15 | Transfer or new repository | A new repository under the owner's personal account; the old one is archived and stays private **[owner]** |
| 16 | CLA and the issue-based contributor flow | Removed; revisit the CLA only when an outside contributor appears **[owner]** |
| 17 | Printer writes on a fresh install | The scheduler stays off by default; a new printer starts in manual mode; the `PB_PRINT_WRITE_HOSTS` guard is removed **[owner]** |

## 4. Scope

The decision table had 93 items. Sizes count sessions: S about half a session, M one, L three, XL six or
more. A session is one branch and one pull request.

### 4.1 In the release (34 items, about 33 sessions)

The owner's named parts:

| Ref | Item | Size |
|---|---|---|
| R1 | Notification settings rework (section 5) | L |
| R2 | Load test with 60 simulated printers, and the fixes it calls for (section 9) | M |
| R3 | New repository and history rewrite (section 7) | M |
| R4 | Documentation for agents: architecture overview, `docs/history/`, spec cleanup, finished plans moved (section 8) | L |
| R5 | Walk the features never used on the real farm (section 6) | L |
| R6 | Public images for amd64 and arm64, version tags, release notes, install docs that use them | M |
| R7 | Upgrades from one release to the next without losing data | M |
| R8 | A README a stranger wants to read, `SECURITY.md`, new printers in manual mode, the `PB_PRINT_WRITE_HOSTS` guard removed, the user docs as a website | S, plus M for the site |
| R9 | A clean install from nothing, done by someone other than the author, with notes on where it got stuck | M |

From the audits and the backlog:

| Ref | Item | Size |
|---|---|---|
| A22 | Bed measurement on a real printer before automatic measuring is turned on (the owner, at the printer) | S |
| #414 | Heating during a bed measurement is not written to the heater records | S |
| UI | Recheck what is left of the UI promises audit of 27.11 and close it | S |
| F100 | Does a stopped upload leave part of a file on a real Moonraker | S |
| F103, F108 | Configuration backups are incomplete after a slow file or a power cut | M |
| 12.4bg | Printer notifications for the people who may control printers | S |
| 12.4af | Rules for messages a channel already sent (edit, remove) | M |
| F47 | "I'll drop by" with a named time, in the web app | S |
| F96 | `/status` and the legend count heat of another kind as "heating": check and fix | S |
| 12.4m, 12.4p | The roles matrix and built-in roles that can change | M |
| F76 | Only one server instance per database | S |
| F57 | The event stream: subscribe to visible printers only, priorities | M |
| 12.4am, 12.4aq | Batch reads of objects and of several settings | M |
| F64 | The extra settings request from the camera light | S |
| 12.4bf | Filters on the farm page by state, model and place | M |
| 12.4k | Statistics per printer: prints, hours, failures, idle time | M |
| F86 | "Link the file": create a product inside the dialog | S |
| F116 | Small races in gcode compression | S |
| B10 | Renaming a part on the preview failed once: try to reproduce, close if it does not | S |
| 12.4be | A display style of very large tiles with cameras | M |
| 12.4bm | One copy of a plate version's gcode instead of two | S |
| 12.4bi | "Upload and print once" without a plate: built as one-off files (F175, 16.11) before this list; P26 closed the gap left in the browser | S |
| 12.4bo | Excluding an object from the manager on a picture of the bed | M |
| 12.4bj | Picking objects on a picture of the bed in "Link the file" | M |
| 12.4ap | Review whether "a price for a person's trip" is a leftover of the old scheduler; drop it if so | S |

### 4.2 Later (27 items from the table, five added after it)

First after the release (owner, 2026-12-04):

- force move: move an axis of a printer that is not homed, as Klipper's `FORCE_MOVE` does, from the
  printer page;
- the printer's console: read its output and send G-code commands from the web app;
- choosing how far a move goes: the person picks the step (for example 0.1, 1, 10 or 50 mm) before
  moving an axis, and the farm sets which steps are offered;
- one command to several printers at once. It belongs with the console; where it starts from and how a
  person picks the printers is still to be designed.
- counting parts right in a G-code file that repeats itself with `M808` loops: one file prints the same
  plate several times, on a belt printer or a home-made self-ejecting setup. The farm should count the
  plate's parts as printed at the end of each pass of the loop, not once for the whole file. This is not
  F214, the self-ejecting printer that the manager would drive.

Then the next releases, in no fixed order:

- printers and hardware: F183 second phase (copy and mirror printing on two-head printers), F205 (the farm
  edits gcode before upload), B18 (show the printer's message after a failed measurement), F58.5;
- notifications: F46 (group chats tied to a location or printers), F119 (richer Telegram messages), F126
  (Web Push), external schedulers in the forecast (#411);
- accounts: F41 (password reset, 2FA, passkeys, blocking users), F125 (renaming users), F179 (presence from a
  calendar);
- server: F185 (manager health, second wave), 12.4bq (restoring an archive whose key is lost), 12.4ao
  (dropping the old `images` and `config_blobs` copies), YAML config export and import (12.4);
- interface: F117 (toasts, breadcrumbs, Ctrl+K, a statistics page), F94, F50, 12.4bp (reject reasons and
  statistics);
- catalog, files and queues: 12.4b (clearing hold on chosen printers), 12.4f (preferred print windows),
  12.4as and 12.4at (order groups, several orders at once), 12.4bk (an OrcaSlicer profile export),
  12.4az and 12.4ba (cleaning up old version files), 12.4bt, 12.3 (spool drift and ranking), F88.

### 4.3 Long term (29 items)

Other firmware adapters (12.1), horizontal scaling (12.4), the agent on the printer's side (12.4bh) and what
depends on it (12.4ak, 12.4al), SAML and LDAP (F43), generic OIDC and password-less login (F181, F182),
per-location permissions and queues (12.4, 12.4bn), Cura gcode (12.4ax), multi-slot printers (12.4ay),
slicing on the server (12.4bv), camera failure detection (F105), energy metrics (12.2), Helm, Unraid and Home
Assistant packaging, a mobile app (F42), a self-ejecting printer (F214), the kiosk's screen and "Who are you?"
(F36, F37), and the rest of the long tail (F58.9, F60, F45, F213's time estimate, 12.4d, 12.4y, 12.4n,
12.4bx, 12.4bb, 12.4au, a maintenance log plugin).

### 4.4 Closed

Dropped for good, each recorded in `docs/history/dropped/` by R4: SQLite instead of PostgreSQL, the customer
portal (12.5), the investigation F129, the CLA and the issue-based flow for outside contributors. F139's
leftover (a prepared flag after a failed repeat) is already fixed by #424 and is not in the table. **[owner]**

## 5. Notification settings

Today the settings that decide what a person or a group chat receives sit in five places: Farm settings >
General, Farm settings > Telegram and > Google, Your account > Notifications, Your account > Visits. Which
kinds go where is fixed in code by the four shelves of `2026-11-13-notifications-design.md` (Now, Visit,
Dispatcher, Log). Nobody can tell what goes where, when and how.

### 5.1 One page

A page "Notification settings", reached from the gear in the notification centre and from the account menu.
A section list on the left, as every settings page with several sections has: **[owner]**

- **Mine**: "My channels" (the app, Telegram, Google Chat, later push) and "What and when" (the shelf table,
  quiet hours, reports).
- **Farm**, seen by administrators only: "Groups" (every linked group chat with its own shelf table, quiet
  hours, reports and the day thread switch), "Defaults for people", and "General" (offline after N minutes,
  the grouping window, closed messages, the visit call timings of the notifications design, section 11).

Connecting a bot (the Telegram token, Google) stays in Farm settings > External services, with a link to this page. **[owner]**

### 5.2 Choosing by shelf

What a channel receives is chosen per shelf: a table with the shelves as rows and the channels as columns.
Each cell is "With sound", "Silent" or "Off". A fold "Single kinds" overrides one kind, for example
"Printer offline: silent in Telegram". **[owner]** The table, not one block per channel, so channels compare
at a glance and push becomes one more column (variant A of the mockup in the owner's notes). **[owner]** On a
phone each row becomes a card with one field per channel.

### 5.3 Defaults and freedom

The farm sets defaults per shelf under "Defaults for people". A person who changed nothing gets them; a
changed cell says "changed", an unchanged one "from the farm". A person may change everything, the Now shelf
included: someone who wants silence will leave the chat anyway. **[owner]** Defaults per role are left for
later.

### 5.4 Group chats

A group chat is set up like a person: the same shelf table, set by an administrator, its own quiet hours, its
reports and the day thread switch. **[owner]** A button may fill the group's quiet hours from the location's
staffed hours. **[default]**

### 5.5 Quiet hours and reports

Quiet hours apply to every channel of a person, or to one group. For each shelf they say what happens inside
the window: "As by day", "Silent" or "Into the report". "Into the report" sends nothing at night and puts the
event in the morning report. **[owner]**

Two reports, each a switch per channel, for people and groups alike: **[owner]**

- The evening report, at the start of quiet hours: what is printing for the night, what finishes before
  morning and will stand until then, which printers are free with nothing to do.
- The morning report, at the end of quiet hours: what finished, what failed and why, how many plates wait
  to be cleared, when the first visit is.

In a Telegram group with the day thread, reports go into the day's thread; elsewhere they are a message of
their own. **[default]**

Example of a morning report:

```
Overnight: 7 finished, 1 failed (Whiskers-37: detached from the bed).
8 plates wait to be cleared. First visit at 09:30.
```

### 5.6 What becomes of today's settings **[default]**

- The personal quiet hours and "Do not disturb" keep working and move to "What and when".
  "Danger to the hardware still rings" becomes the Now row inside quiet hours.
- `printFinishedInChat` and `wakeOnFailure` become cells of the table (Visit and Now).
- The farm's current routing becomes the farm defaults, so nobody's messages change on the day the page
  ships.
- `notificationGroupS`, `closedMessages`, `offlineNotifyMin` and the visit call timings move to Farm >
  General unchanged.

### 5.7 Left to the builder

The data model for the table (a setting per shelf and channel on the farm, user and group levels fits the
settings cascade of ADR 0013), the report texts in both languages, and what the bots answer to `/quiet`
after the move. Mockups of the remaining sections go to the owner one screen at a time before code.

## 6. Features never tried on the real farm

Found from the live farm's database on 2026-11-28, read-only: tables with no rows, notification kinds never
created, actions never recorded. Bot commands and API routes are not in the database and were not checked.

| Feature | Evidence | How to test |
|---|---|---|
| Print blocks with start confirmation | no block ever created | Simulator: set a block window, check that nothing starts inside it, confirm a start, check the set, changed and lifted notifications and that they close |
| Quiet hours | none set | Simulator: set a window, finish a print, check the Telegram message arrives silent and a hot-nozzle pause still rings |
| Kiosk | one pairing code, no kiosk | Simulator: pair by QR and by the 8-digit code, clear a plate from the kiosk, restart the server, check the kiosk stays signed in |
| Google sign-in | no Google identity | Needs a Google OAuth client from the owner; then sign in, link, unlink |
| Google Chat bot | not connected on the live farm | `pnpm dev:fake-chat`: link a space and a person, every command and button |
| External schedulers | none registered | Register one through the API, check the queue and the forecast respect it |
| Colour rules on queue rows | none | Simulator: a row with a rule, check the player and a manual start agree |
| Light modes | none | Simulator: a shared light with a mode, check it switches as described |
| Excluding objects (`exclude_object`) | 0 of 970 runs had an excluded object | Real printer: exclude one object mid-print from the printer's own UI, check the run counts it |
| Cold pull | never run | Real printer, from the Control tab |
| Bed measurement before a plate | never run on hardware | Real printer (A22) |
| Restoring a farm backup | backups made, restore never run | A scratch stack: restore the latest archive, compare counts |
| Notifications never sent | kinds below | Trigger each on the simulator, check text, channel, sound and closing in both languages |

Notification kinds the live farm has never created: `clearing_hold_set`, `clearing_hold_changed`,
`clearing_hold_ended`, `print_block_set`, `print_block_changed`, `print_block_lifted`, `distribution_failed`,
`filament_change_needed`, `first_connection`, `left_out_of_service`, `manual_left`, `one_off_waiting`,
`plate_version_added`, `print_start_failed`, `printer_online`, `printers_reachable`, `printers_unreachable`,
`run_needs_details`, `software_warning`, `spoolman_mismatch`, `unclean_shutdown`, `visit_declined`,
`catalog_rate_limited`, and `light_stuck_on` as a notification (the printer log has 127 of them). Some are
new since the last deploy (#426). The owner asked to check notifications with special care. **[owner]**

What fails and is not needed goes behind an "Experimental" mark in Farm settings > General > Features.

## 7. The new repository

### 7.1 History

A privacy scan of all 2372 commits against the private denylist, then a second audit by a fresh agent with
no context, found: 7 commits authored with an employer email; one absolute home path in an old plan; a few
Cyrillic first names in tests and plans; about 20 mockups and design docs that say "the owner"; every
timestamp in one time zone; local-only refs (backup branches, review refs) that must never be pushed. No
secrets, no real hosts or addresses, no metadata in images, no private data files. The pull request and issue
texts on GitHub were not audited; they stay in the old private repository.

The rewrite with `git filter-repo`:

- authors and committers mapped to the personal identity;
- the home path and the denylisted name replaced in every version;
- `(#N)` references to old pull requests removed from commit subjects: they point nowhere in the new
  repository **[owner]**;
- only `main` is pushed, never `--mirror` or `--all`.

Before the repository becomes public, the denylist scan runs again on the rewritten history and on
everything merged since.

### 7.2 Checklist

The owner runs or approves each step; no agent pushes, creates or changes anything on GitHub, GHCR or the
server on its own.

1. Merge or close every open pull request. Note the last commit of the old `main`.
2. Run the privacy scan and the rewrite in a fresh clone; check the result with the scan again.
3. Create the new private repository under the personal account; push the rewritten `main`.
4. No labels and no CLA issue: the project no longer works through public issues, and outside reporters
   would not label their bugs anyway. **[owner]**
5. Set up GitHub Actions on the new repository (free once it is public); check `ci.yml`, `gitleaks.yml` and
   `pr-title.yml` run.
6. Connect the two GHCR packages to the new repository; keep them private until release day.
7. Change the live stack in Portainer to pull from the new repository (its git address and, while private,
   its access token); redeploy without changing the image tag and check the farm.
8. Point the main checkout's `origin` at the new repository; remove the old worktrees and recreate the ones
   still needed.
9. Update the owner's local notes, briefs and tools that name the old repository.
10. Archive the old repository; it stays private.
11. On release day: run the scan once more, make the repository and both packages public, publish the
    first release.

### 7.3 What goes with it

R3 also removes `CLA.md`, `docs/contributing/agent-contributors.md`, the CLA part of `CONTRIBUTING.md` and the
"Taking an issue" part of `AGENTS.md`. **[owner]**

## 8. Documentation for agents

New sessions spend a long time reading the brief and the project, and the main spec still describes removed
concepts such as batches (25 mentions) next to the current ones.

- `docs/architecture.md`, 200 to 300 lines: the packages and what each owns, how data flows from a printer
  to the screen and the bots, a glossary of current terms, where things live in the code. `AGENTS.md` points
  there first.
- `docs/history/`: `README.md` as an index, one line per entry; `dropped/` for removed concepts (what it
  was, why it went, what replaced it, links); `lessons/` for mistakes (what we tried, what went wrong, what
  we do now). Sources: the parts cut from the main spec, ADRs that undid something, session notes, the
  owner's memory of what went wrong.
- `AGENTS.md` gets a rule: before proposing a new concept, feature or change of approach, check
  `docs/history/README.md`; if it was tried or dropped, say so and say what is different now. **[owner]**
- The main spec describes only what exists; what is cut moves to `docs/history/`, nothing is deleted
  outright. ADRs stay as they are. **[owner]**
- Finished plans move to `docs/superpowers/plans/done/`, and `AGENTS.md` says: you do not need them to start
  a task; read the one that built a feature when you debug or extend it, since it explains why the code has
  its shape. **[owner]**
- `AGENTS.md` describes the recommended way of working: a coordinator session that briefs side sessions,
  brainstorming and grilling for design, plans before code, review before merge. **[owner]**

## 9. Load test

`pnpm dev:sim` grows to 60 printers with a realistic mix of states, faults and pauses, and the server runs a
night against them with the scheduler on. Measured: server CPU and memory, event loop delay, database time,
the farm page's render time and data volume on a phone, messages per hour in a group chat. Fixed: what breaks
or crosses a limit agreed in the plan. F57, 12.4am/12.4aq, F64 and 12.4bf are the expected fixes. Horizontal
scaling stays long term.

## 10. Day one for a stranger

- Images: `ghcr.io/<owner>/plastic-barrel` and `-nginx`, built for amd64 and arm64, tagged with the version.
  `docker-compose.yml` uses the published image and tag by default instead of a local build. **[default]**
- Versions: semantic versions from `v0.1.0`; GitHub Releases with notes made from the Conventional Commit
  messages, and a `CHANGELOG.md`. **[default]**
- Upgrades: each release states its migrations; the docs say to back up first, and how to roll back. A test
  upgrades a database from the previous release's image to the new one.
- Safe defaults: the scheduler is off on a new install (already so), and a newly added printer starts in
  manual mode (today it starts in auto, `initialRuntime` in `packages/core/src/printer.ts`), so nothing
  starts by itself. **[owner]** The
  `PB_PRINT_WRITE_HOSTS` guard goes away: it protected the early stages and is no longer needed. R8 removes
  the variable, its checks and the rule in `AGENTS.md` and the session rules that agents' servers set it;
  an agent's server sees only the simulator printers in its own database. **[owner]**
- README: what it is, who it is for, a screenshot, install in ten minutes, links to the docs site.
  `SECURITY.md`: how to report a vulnerability.
- The docs site: built from `docs/user` in both languages, published to GitHub Pages and served by the image
  at `/docs`, with a "Help" item in the app's menu.

## 11. Order and limits

- **The move freezes merges.** Between the rewrite (7.2 step 2) and the push to the new repository (step 3)
  nothing merges to the old `main`. After the push all work happens in the new private repository; it
  turns public on release day. **[default]**
- **The plan lives in the repository** and passes the same private-terms check as every document.
  **[default]**
- **Load test limits** are set in the plan against a 4-core x86 server with 8 GB of memory and a mid-range
  phone. A Raspberry Pi is for smaller farms; the docs say so. **[default]**
- **The notification walk of R5 runs after R1**, so the new settings are what gets tested. **[default]**
- **R9's clean install** is done by an agent on a clean virtual machine that follows the docs word for word
  and writes down every place it had to guess. The first friend's install is the real test. **[default]**
- **R7's upgrade test** starts from the image the live farm runs today and ends at `v0.1.0`. Migrations are
  kept as they are, never squashed, so the live farm upgrades like everyone else. **[default]**
- **API compatibility:** settings keys that R1 replaces may leave the API without aliases. This is `v0.1`
  and the only API users are the project's own bots and slicer plugin, which change in the same pull
  request. **[default]**

## 12. Risks

- **A large release.** 34 items, about 33 sessions at the current pace. The plan splits it into waves so
  that the repository move, safety and scale land first.
- **A private term slips in after the rewrite.** The pre-commit check covers new commits; the scan runs again
  before going public.
- **The live farm during the move.** Step 7 changes where the stack pulls from; a wrong token stops the
  next redeploy, not the running farm.
- **Notification migration.** People's messages must not change the day R1 ships; 5.6 maps today's settings
  onto the defaults.
- **Scale beyond the test.** 60 simulated printers do not behave like 60 real ones (network, Moonraker
  versions). The first large farm will still find things.

## 13. The author's calls

- The size scale and the session estimates.
- Reports go into the day thread where there is one.
- A button to take a group's quiet hours from the location's staffed hours.
- How today's notification settings map onto the new page (5.6).
- Semantic versions from `v0.1.0`, release notes from commit messages.
- No GitHub issues for this milestone: the plan file is the queue, since the issue-based flow is removed.
- Everything in section 11.
