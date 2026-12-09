# The first public release (M4): plan

> **For agentic workers:** this is a milestone plan. Each piece below is one session: one branch, one pull
> request. The session reads this plan, the spec, and the parts of the code its piece touches, then writes
> its own task-level plan with superpowers:writing-plans (or follows superpowers:test-driven-development
> directly for an S piece) before code.

**Goal:** make the farm manager something a few people install on their own Klipper farms, one of them with
50 or more printers, without the owner at their side.

**Architecture:** no new architecture. The work is a repository move with a history rewrite, safe defaults,
scale fixes found by a 60-printer load test, a rebuilt notification settings page, a walk through features
never used for real, release mechanics (images, versions, upgrades, a docs site) and the backlog items the
owner chose.

**Tech stack:** as today (Node 24, TypeScript, Fastify, Kysely and PostgreSQL, React with React Aria and
Tailwind v4, Lingui, vitest), plus a static site generator for the docs site, chosen in piece P34.

**Spec:** `docs/superpowers/specs/2026-11-29-public-release-design.md`. Item references (R1, F57, 12.4bf…)
are the spec's section 4.1.

## Global constraints

- Everything in `AGENTS.md` holds: failing test first; `Clock`, never the system time; `describeTable` for
  new tables and columns, then `pnpm docs:schema`; `pnpm api:generate` after API changes; every message in
  English and Ukrainian, `pnpm i18n:extract`; UI follows `docs/design/style-guide.md` and its Review section.
- A change people can see updates its `docs/user/` page in both languages in the same pull request and
  retakes its screenshots (`pnpm docs:screenshots --only <shot>`); `pnpm docs:user --stamp` after a Ukrainian
  page changes.
- A migration takes the next free number on `main` at pull request time.
- Examples use cats and cat toys. No real products, people, places or infrastructure; the pre-commit check
  runs against `.private-terms`, which a worktree must copy from the main checkout first.
- Commits carry `Co-Authored-By: Claude <noreply@anthropic.com>`; every pull request ends with the exact AI
  disclosure line from `AGENTS.md`.
- Sessions run only the tests and typecheck of what they touch; the coordinator runs the one full
  `pnpm check` before merging.
- No session writes to the live farm, a real printer, a real chat, GitHub settings, GHCR or the server.
  Steps marked **owner** are done or approved by the owner.
- Mockups go to the owner one screen at a time, A and B side by side in one picture, before UI code.

## Review focus

The spec does not test these directly; the named piece adds the test.

1. **Nobody's messages change the day R1 ships.** A person with quiet hours, "Do not disturb", "Print
   finished in chat" and "Wake on failure" set, and a group with the day thread, get exactly the same
   messages before and after the migration. Test in P12.
2. **A whole location goes dark at once.** 60 printers drop off together: one notice (as #426 built), the
   farm page stays responsive on a phone, the server does not spin on reconnects. Test in P7.
3. **A quiet night.** The morning report after a night where nothing happened sends one short line, not an
   empty template and not nothing. Test in P14.
4. **Quiet hours across midnight and a clock change.** A window of 23:00–08:00 on the night summer time
   ends still sends the morning report once, at 08:00 local time. Test in P14.
5. **Existing printers on upgrade.** Making new printers start in manual mode leaves the mode of every
   existing printer as it was. Test in P3.

---

## Wave 0: the move (first, while no pull request is open)

### P1. Remove the CLA and the issue-based contributor flow (S)

- Delete `CLA.md` and `docs/contributing/agent-contributors.md`; remove the CLA part of `CONTRIBUTING.md`
  and the "Taking an issue" part of `AGENTS.md`; drop references to the `agent-task` label.
- Done: `grep -ri 'cla\b\|agent-task\|agent-contributors' --include=*.md .` finds nothing outside
  `docs/superpowers` history; `pnpm docs:user --check` passes.
- Depends on: nothing. Merge before P2.

### P2. History rewrite and the new repository (M, owner)

- An agent prepares, in a scratch clone outside the worktrees: the denylist scan of every commit, message,
  author field and file version; a `git filter-repo` run that maps authors and committers to the personal
  identity, replaces the home path and the denylisted name in every version, and removes `(#N)` from commit
  subjects; the scan again on the result; a short report of what changed. It pushes nothing.
- **Owner** runs spec 7.2 steps 3 to 10: new private repository, push `main` only, Actions, GHCR packages
  linked, the live stack's git address and token, `origin` of the main checkout, old worktrees removed, notes
  and briefs updated, old repository archived.
- Done: the new repository's `main` passes the scan; CI runs on it; the live farm redeployed from it with the
  same image tag.
- Depends on: P1 merged; merge freeze from the rewrite to the push.

## Wave 1: foundation

### P3. Safe defaults: new printers in manual mode, no write guard (S)

- `initialRuntime.mode` in `packages/core/src/printer.ts` becomes `'manual'`; check where a printer is
  created that nothing overrides it.
- Remove `PB_PRINT_WRITE_HOSTS`: `printWriteHosts` in `packages/api/src/config.ts`, its checks
  (`packages/core/src/printer-config/sync.ts` and every caller), docs and compose examples, the rule in
  `AGENTS.md` and in the coordinator's session rules (owner's notes).
- Tests: a new printer starts in manual mode; an existing printer keeps its mode after the change (review
  focus 5); nothing reads the variable any more.
- Docs: `docs/user/*/getting-started/printers.md` says a new printer starts in manual mode and how to switch
  it to auto.
- Depends on: P2.

### P4. Agent documentation (L)

- `docs/architecture.md` (200 to 300 lines): packages and what each owns, the data flow from a printer to the
  screen and the bots, a glossary of current terms, where things live.
- `docs/history/README.md` (index), `docs/history/dropped/` (batches, stock, the shadow scheduler, colour
  mixing, reservations, the CLA, SQLite, the customer portal, F129 and the rest of spec 4.4), and
  `docs/history/lessons/` (mistakes, from session notes the coordinator hands over and the owner's memory).
- Clean the farm manager spec of removed concepts; what is cut goes to `docs/history/`, nothing is deleted
  outright; ADRs untouched. Section 12 loses the items built since (the backlog audit of 27.11, section 3,
  lists them).
- Move finished plans to `docs/superpowers/plans/done/` and fix links.
- `AGENTS.md`: point to `docs/architecture.md` first; the history rule (spec 8.3); the finished plans line
  (spec 8.5); the recommended way of working (spec 8.6).
- Done: `grep -ciw batch` on the main spec counts only the history pointer; links resolve (`pnpm docs:user
  --check` and a link check over `docs/`); a fresh agent given only `AGENTS.md` and `docs/architecture.md`
  can name the package that owns a given feature (the coordinator asks three such questions).
- Depends on: P2. Run it early: every later session reads less.

### P5. Only one server instance per database (S)

- F76: a PostgreSQL advisory lock taken at start-up and held for the life of the process; a second instance
  fails to start with a clear message naming the lock.
- Tests: two servers against one database, the second exits with that message; a restart after a crash
  takes the lock again.
- Depends on: P2.

### P6a. Bed measurement on a real printer (S, owner)

- A22: the owner runs a bed measurement from the printer page on one real printer, before automatic
  measuring is turned on, and answers the open question of #414: does Klipper still report
  `save_config_pending` after the measured profile is removed.
- Depends on: a deploy that has #414.
- Answer (9 December): yes. After the farm's measurements the printer that measured into
  `plastic_barrel` reported the item `bed_mesh plastic_barrel` as null and `save_config_pending` true.
  Klipper's `configfile.remove_section` marks a section set since the start for removal instead of
  forgetting it, and nothing but `SAVE_CONFIG` or a restart clears the flag. The measurement now
  probes an adaptive mesh over one object that covers the whole mesh area, which Klipper saves into no
  profile (bed level spec 5.4). The `bed_mesh default` items on the other printers came from their own
  start macros, which probe into `default` on every print; on two of them a wrapping
  `BED_MESH_CALIBRATE` macro that drops every parameter also put the farm's mesh into `default`.

### P6b. Heating during a bed measurement in the heater records (S)

- #414's leftover: the bed measurement writes its heating to `heater_actions` like any other purpose (one
  migration for the purpose value if needed).
- Depends on: P2.

## Wave 2: scale

### P7. Load test with 60 printers (M)

- `pnpm dev:sim` takes a printer count and a mix (printing, paused, faults, offline, a location that goes
  dark); a script runs the server against 60 of them for a night with the scheduler on and records server
  CPU and memory, event loop delay, database time per query kind, the farm page's render time and payload
  at 390 px, and messages per hour per chat.
- Limits on a 4-core x86 server with 8 GB: event loop delay p99 under 100 ms, server memory under 1 GB, farm
  page usable (interaction under 200 ms) on a mid-range phone, no chat over 30 messages an hour by day with
  the default settings. A session that finds a limit unreasonable says so in its pull request.
- Output: a report in `docs/research/` and a list of fixes, each mapped to P8 to P11 or a new piece.
- Test: the whole-location-dark case of review focus 2.
- Depends on: P2.

### P8. The event stream (M)

- F57: the web app subscribes only to the printers it shows; updates carry priorities so state changes beat
  temperatures.
- Done: P7's numbers for the farm page meet the limits.
- Depends on: P7.

### P9. Batch reads (M)

- 12.4am and 12.4aq: the API reads many objects by id in one request; `resolveSetting` takes a list of keys.
- Depends on: P7. Can run beside P8 if the files do not overlap.

### P10. The camera light's extra settings request (S)

- F64. Depends on: P7.

### P11. Filters on the farm page (M)

- 12.4bf: by state, model and place; a walk-through or printer page opened from a filtered page inherits the
  filter. Mockup first.
- Depends on: P7 (the shape of the data the page loads).

## Wave 3: notifications

### P12. Notification routing by shelf and channel (L)

- Spec 5.2, 5.3, 5.4, 5.6: a setting per shelf and channel on the farm, user and group levels (the settings
  cascade of ADR 0013), with per-kind overrides; the router reads it instead of the fixed table of the
  notifications design, section 9; a migration turns today's settings and routing into farm defaults and
  personal values.
- Test: review focus 1, nobody's messages change.
- Depends on: P2. Mockups are not needed for this piece; P13 shows the settings.

### P13. The notification settings page (L)

- Spec 5.1, 5.2: the page, its section list (Mine: My channels, What and when; Farm: Groups, Defaults for
  people, General), variant A of the shelf table, the "Single kinds" fold; the old places link here. Mockups of
  each section, one at a time, before code.
- Docs: a new `docs/user/*/daily-work/notification-settings.md`; the Telegram and Google Chat pages point to
  it; screenshots.
- Depends on: P12.

### P14. Quiet hours modes and the evening and morning reports (M)

- Spec 5.5: per-shelf "As by day", "Silent", "Into the report"; the two reports per channel; the day thread
  where there is one; the button that takes a group's quiet hours from staffed hours.
- Tests: review focus 3 and 4.
- Depends on: P12; its UI sits in P13's page, so run after P13 or agree the files.

### P15. Notifications for people who control printers (S)

- 12.4bg. Depends on: P12.

### P16. Rules for messages a channel already sent (M)

- 12.4af: decide with the owner, one question at a time, what may be edited or removed; then build it.
- Depends on: P12.

### P17. "I'll drop by" with a named time in the web app (S)

- F47. Depends on: nothing beyond P2.

### P18. `/status` and the legend count other heat as heating (S)

- F96: check whether #402 and #427 fixed it; fix what is left. Depends on: P2.

## Wave 4: the owner's picks

Pieces in this wave are independent of each other unless noted; run them in any order, two at a time.

| Piece | Item | Size | Note |
|---|---|---|---|
| P19 | 12.4m, 12.4p: the roles matrix and editable built-in roles | M | Grill the owner first: which roles a farm of 50 printers needs |
| P20 | 12.4k: statistics per printer | M | Mockup first |
| P21 | F86: create a product inside "Link the file" | S | |
| P22 | F116: races in gcode compression | S | Reproduce with a test first |
| P23 | B10: renaming a part on the preview | S | Try to reproduce on the simulator; close with a note if it does not |
| P24 | 12.4be: a display style of very large tiles with cameras | M | Mockup first; only streams in the viewport play |
| P25 | 12.4bm: one copy of a plate version's gcode | S | A migration that merges existing pairs |
| P26 | 12.4bi: "Upload and print once" | S | Built as one-off files (F175) on 16.11; P26 checked it against the spec and fixed a second one-off row for a file dropped in the browser again |
| P27 | 12.4bo: exclude an object on a picture of the bed | M | Builds the bed picture P28 reuses |
| P28 | 12.4bj: pick objects on a picture of the bed in "Link the file" | M | After P27 |
| P29 | 12.4ap: is "a price for a person's trip" left over from the old scheduler | S | Drop it if so, with a `docs/history/dropped/` entry |
| P30 | F100 and F103/F108: partial files after a stopped upload; incomplete config backups | M | The owner checks F100 on a real printer; the session fixes both |
| P30b | What is left of the UI promises audit of 27.11 | S | Check each item against `main`, fix or close |
| P30c | One public address (owner, 30.11) | S | Today the Telegram bot reads `PB_WEB_URL` from its environment, while Google sign-in and the Google Chat bot read "Public address" from the farm settings; a new farm sets one and misses the other. Make it one address: the server reads it from its environment (`PB_WEB_URL` keeps working), and when it is set there, the settings page shows the value in a disabled field and says the server's environment sets it. Every bot and link uses the address the server reports. Update the Docker Compose and Google pages in `docs/user` |

## Wave 5: the walk

### P31a. Features never used, on the simulator (M)

- Spec 6.1 to 6.8 and 6.12: each feature by its "how to test" line; fix what breaks; what fails and is not
  needed goes behind "Experimental" in Farm settings > General > Features.
- Depends on: wave 4 done, so the walk sees the release as it will ship.

### P31b. Notifications never sent (M)

- Spec 6.13: trigger every kind in the list on the simulator; check text, channel, sound and closing in both
  languages under the new settings. The owner asked for special care here.
- Depends on: P12 to P14.

### P31c. Hardware checks (S, owner)

- Spec 6.9 to 6.11: `exclude_object` mid-print, a cold pull, a bed measurement before a plate. The coordinator
  hands the owner a checklist; sessions fix what he finds.
- Depends on: a deploy with waves 1 to 4.

## Wave 6: release mechanics

- Display name (S, done early): people read "Plastic Barrel" in the page title, the installed app, the bot
  replies, the OrcaSlicer plugin and `docs/user`; `plastic-barrel` stays where it is an identifier.

### P32. Public images, versions and release notes (M)

- A workflow builds `plastic-barrel` and `plastic-barrel-nginx` for amd64 and arm64 on a `v*` tag and pushes
  them to GHCR; `docker-compose.yml` uses `ghcr.io/<owner>/plastic-barrel:${PB_IMAGE_TAG}` by default;
  `CHANGELOG.md` and GitHub Release notes come from Conventional Commit messages; the install docs use the
  published images.
- Depends on: P2 (Actions on the new repository).

### P33. Upgrades between releases (M)

- A test that starts from the image the live farm runs, with a database of realistic size, upgrades to the
  release candidate and checks the data; docs on backing up first and rolling back; each release's notes
  list its migrations.
- Depends on: P32.

### P34. README, `SECURITY.md` and the docs site (M)

- A README for a stranger (what, for whom, a screenshot, install in ten minutes, links), `SECURITY.md`; a
  static site from `docs/user` in both languages, published to GitHub Pages by a workflow and served by the
  image at `/docs`, with a "Help" item in the app's menu.
- Depends on: P32.

### P35. A clean install by someone else (M)

- An agent on a clean virtual machine follows the install docs word for word, on amd64 and on an arm64
  image, to a first print on the simulator and a linked Telegram test bot, and writes down every place it had
  to guess; fixes go into the docs.
- Depends on: P32, P34.

### P36. Release day (S, owner)

- Spec 7.2 step 11: the scan once more over everything since P2; the repository and both packages public;
  tag `v0.1.0`; the release notes; the docs site live; the live farm upgraded to `v0.1.0` like everyone else.
- Depends on: everything above.

## Order at a glance

```
P1 → P2 → ┬─ P3, P4, P5, P6b, P17, P18           (wave 1, parallel by files)
          ├─ P7 → P8, P9, P10, P11                 (wave 2)
          ├─ P12 → P13 → P14; P12 → P15, P16       (wave 3)
          ├─ P19 … P30c                            (wave 4, two at a time)
          ├─ P31a, P31b, P31c                      (wave 5, after 3 and 4)
          └─ P32 → P33, P34 → P35 → P36            (wave 6; P32 may start right after P2)
```

About 34 sessions, plus the owner's steps P2, P6a, P31c and P36.
