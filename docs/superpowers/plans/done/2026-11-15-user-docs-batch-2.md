# User Documentation, Batch 2: Daily Work

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan
> task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `docs/user/{en,uk}/daily-work/` holds the pages for the people who work at a farm: what the
farm page asks of them, when to go and how to say "I'm going", how to tell the farm when they are there,
clearing plates, checks, start confirmations, spools and runouts, clearing holds and print blocks, the
printer condition page, the Telegram bot and the kiosk. Phone screenshots come from the same script as
batch 1.

**Spec:** `docs/superpowers/specs/2026-11-15-user-docs-design.md` (sections 3, 4 and 6, batch 2). Batch 1
plan: `docs/superpowers/plans/done/2026-11-15-user-docs.md`; its tools (`pnpm docs:user`,
`pnpm docs:screenshots`) are on `main`.

**Where `main` stands (15 November 2026, `40fdee82`):** the presence calendar has replaced the schedules
page (`/schedules` redirects to `/calendar?view=people`); your own week, breaks and exceptions live under
**Your account → Schedule**; quick presence changes sit on the **Next visit** card. Kiosk mode, the spool
question after a runout, the manual-left reminder and fan control (API only) are merged. The printer
**Control** tab (F171 phase 5) is not on `main`.

## Global Constraints

The batch 1 constraints hold (front matter, `translates` stamps, cats, no Russian, the writing passes).
In addition:

- Every page is written for a person who works at the farm with the **Operator** role. A step that needs
  more names the permission and says that only admins have it by default.
- Names on screen come from the code: English from the source strings, Ukrainian from
  `packages/web/src/i18n/locales/uk/messages.po` and, for the bot, `packages/ext-telegram/src/messages.ts`
  and `commands.ts`.
- Daily-work shots use the **phone** viewport (390×844) and an operator's session, so they show what a
  worker sees, not the admin's extra menus. Kiosk shots use a **tablet** viewport (1280×800) and a kiosk's
  session.
- A shot that needs a farm state other than the shared one (a finished print, a hold, a schedule) gets a
  farm of its own, so `--only <shot>` and a full run take the same picture.
- The printer **Control** tab is left out until it is on `main`; its pull request adds its page.

## Pages

All under `docs/user/<lang>/daily-work/`, in reading order:

| File | Title | What the reader can do at the end | Shots |
|---|---|---|---|
| `your-day.md` | A day at the farm | read the **Farm** page on a phone: the **Next visit** card and its two times, **Needs you** and its groups, the places; press **I'm going**; walk the farm with **Walk-through** | `farm-phone`, `next-visit-going`, `walk-through` |
| `presence.md` | Tell the farm when you are there | set **My week**, breaks and exceptions under **Your account → Schedule**; use **Presence** on the **Next visit** card; answer "Until when are you staying today?"; read the **Calendar** | `my-schedule`, `calendar-month` |
| `clear-plates.md` | Clear a plate | clear from the printer page, **Needs you**, the walk-through, the kiosk or the bot; **Cleared, repeat**; rejects; **All # cleared**; a failed or cancelled print; **Needs details** | `clear-plate-menu`, `rejects-dialog` |
| `checks.md` | Check a printer | know why a printer **Needs a check**, what to look at for each reason, press **Checked, ready to run** or **Mark all # as checked**; restart Klipper after a stop | `needs-you-checks`, `printer-failed-print` |
| `confirm-starts.md` | Confirm a start | find the starts that wait (**Confirm start** group, **Next plate** panel, `/confirm`), know the four reasons, confirm, pick **Another plate…** or **Do not print** | none (see Departures) |
| `spools.md` | Spools and runouts | read the **Filament** panel, say **Spool replaced** or **Change filament**, handle a runout pause and answer "Spool replaced?" | `spool-question` |
| `holds-and-blocks.md` | Clearing holds and print blocks | tell a clearing hold from a print block, know what each stops and what still works, find **Print blocks** | `clearing-hold`, `print-blocks` |
| `printer-condition.md` | Watch the printers' condition | use **Printer condition**: **Need attention**, **Period**, **Columns**, the cards on a phone | `printer-condition` |
| `chat-bot.md` | Work from the Telegram bot | use every worker command, and the buttons under each message | none (spec section 4, other programs) |
| `kiosk.md` | Use the kiosk | work on a touch screen by the printers; for admins: add a kiosk and connect a screen | `kiosk-overview`, `kiosk-printer` |

Batch 1 pages that change: `getting-started/telegram-bot.md` (`/help` replies with the link instructions,
not a command list; the full command table moves to `chat-bot.md`), and both READMEs (a **Daily work**
section).

## Tasks

### Task 1: the screenshot script learns sessions, a tablet and farms of their own

**Files:** `tools/doc-screenshots/{shots.ts,farm.ts,main.ts,shots.test.ts}`

- [ ] **Step 1: Failing tests** in `shots.test.ts`: every kiosk shot uses the tablet viewport and every
  other `as` value a known account; a shot with `setUp` is marked to run on a farm of its own.
- [ ] **Step 2: `Shot` gets** `as?: 'admin' | 'operator' | 'kiosk'` (default admin, so batch 1 shots do
  not change), `viewport: 'tablet'` (1280×800) and `setUp?: (farm) => Promise<void>`, which runs once on
  a farm started for that shot alone, before either language. `prepare` stays for clicks on the page.
- [ ] **Step 3: `farm.ts`** adds the operator `socks` with its session, a touch kiosk "Farm screen" with
  one connected screen and its session (redeemed through `/api/kiosks/{id}/codes` and
  `/api/kiosk/redeem`), `apiAs(account, path, init)`, and an option that puts Spoolman spool 11 on Luna.
- [ ] **Step 4: `main.ts`** picks the cookie by `as`, starts and stops a farm for each shot with
  `setUp`, and keeps the shared farm for the rest.
- [ ] **Step 5:** `pnpm exec vitest run tools/doc-screenshots tools/user-docs`; then
  `pnpm docs:screenshots` writes nothing for the batch 1 shots.

### Task 2: the English pages

- [ ] **Step 1:** write the ten pages from the table, in order, each with a "Next" link.
- [ ] **Step 2:** add the shots to `shots.ts`, take them with `--only`, look at every picture in both
  languages, and link them.
- [ ] **Step 3:** run the `humanizer` and `avoid-ai-writing` passes on every page.
- [ ] **Step 4:** fix `getting-started/telegram-bot.md`, add the **Daily work** section to
  `docs/user/README.md`.

### Task 3: the Ukrainian pages

- [ ] **Step 1:** translate each page; button and field names from the Ukrainian catalog, the reader
  addressed with «ви», the farm's terms («обхід», «плита», «заборона зняття», «блокування»).
- [ ] **Step 2:** `pnpm docs:user --stamp` each page, update `docs/user/uk/README.md`, restamp
  `telegram-bot.md`.
- [ ] **Step 3:** `pnpm docs:user --check` passes.

### Task 4: hand over

- [ ] `pnpm typecheck` at the root, the tools' tests, `pnpm docs:user --check`; the pull request lists the
  pages, the shots, what the pages say about behaviour nobody checked by hand, and the mismatches between
  code and earlier documents found on the way.

## Departures from the plan (2026-11-15)

- No `confirm-start` shot. A start that waits for a confirmation needs the scheduler to reserve a plate,
  and the docs farm's catalog gives it none to reserve; the page describes the dialog in words.
- A cropped phone shot is taken on a 390×1600 screen, so the bar fixed to the bottom of the screen does
  not cover the element.
- Every simulated printer reports a Spoolman with no spool on it, so a shot can put spool 11 on Luna; the
  batch 1 shots did not change.
