# Clearing hold Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A person with the `clearing.hold` permission puts the farm on hold, for example while visitors are shown around. While the hold lasts, everyone is told to leave finished prints on the bed: every page and every operator's chat says so, and nobody is called to the farm. A plate someone cleared anyway is still recorded.

**Architecture:** The hold is farm state owned by `FarmRuntime` in core, next to the last visit: it is loaded at start, stored through `FarmStore` in a new `clearing_holds` table. `clearPlates` does not check it: every source of "plate cleared" (API today, macros, service files and bots in M2) records the clear as usual. Whether a hold is active is decided by the injected clock, so it stops at its end time to the second; a periodic check in the runtime then records the end and announces it. Setting, changing and ending a hold publishes a `holdChanged` hook and a farm notification; the event stream, the visit plan, the Telegram extension and the web app follow from those.

**Tech Stack:** as M1.5.

**Spec:** `docs/superpowers/specs/2026-10-25-farm-manager-design.md` (backlog 12.4b, 2.1.8, 4.2, 4.8), ADR 0011.

## Global Constraints

- All earlier constraints apply (Node 24, exact versions, Biome, TS 7 `erasableSyntaxOnly`, tests first, cats in examples, AI disclosure trailer, `describeTable` for every new table and column, `pnpm docs:schema`, `pnpm api:generate`, Lingui en + uk with correct plurals, every route declares `config.permission`).
- Domain code reads time only from the `Clock`.

## Rulings

Calls made without the owner, except where marked; each can be revisited.

0. **The hold warns, it does not refuse (owner).** If someone has already cleared a plate, the app
   has to record it; the point of the hold is to tell operators not to clear. `clearPlates` records
   a clear during a hold and it counts as a visit as usual. The web "Cleared" buttons stay enabled
   and ask for confirmation first ("Clearing is on hold until 17:00: visitors on site. Mark the
   plate as already cleared?"); macros and bots follow the same rule in M2, with no refusal. The
   hold concerns clearing only: the next plate may start, since the owner shows the farm working to
   visitors.

1. **The whole farm only.** A hold covers every printer. Holding chosen printers needs a per-printer check in `clearPlates` and a visit plan that leaves those printers out of the call, which is more than the visitor case needs. The table has no printer list yet; adding one later is a new column, not a new model.
2. **One hold at a time, with history.** `clearing_holds` keeps every hold; at most one row is open (a partial unique index). Setting a hold while one is open changes it: the note and end time are replaced and `set_by` becomes the person who changed it, so the banner names whoever is answerable now. The start time stays.
3. **A note is required** (1 to 200 characters): the banner and the announcements have to say why. The end time is optional and must be in the future.
4. **Ending.** By hand (`DELETE /api/hold`) or at the end time. The effects stop exactly at the end time because activity is computed from the clock; the runtime checks every 15 seconds and on start, records the end and announces it, so the announcement is at most that late.
5. **Visits.** While a hold is active, the plan (`GET /api/visit`, the `visit` event, visit reminders) calls nobody: every `shouldGoAt` is `null`, `idleWithinAllowance` is empty and the plan says `onHold: true`. `canGoAt` stays, so people still see when printers are ready. When the hold ends, the plan is computed again and a reminder can follow at once for printers that waited through it.
6. **Announcements.** Three notification kinds: `clearing_hold_set`, `clearing_hold_changed`, `clearing_hold_ended`. A notification gains a nullable `hold` object `{ by, note, endsAt }` (`by` is `null` when the hold ran out by itself); hold notifications have no printer (`printerId` null, `printerName` empty). Telegram sends them at once, outside the grouping window, to every linked chat whose user has `printers.operate` (the operators until schedules exist, M3) or `notifications.view` (the usual rule). Times are written in the chat's time zone, so `GET /api/channel-links` gains `timeZone` next to `language` (private chat: the user's; group: the farm's).
7. **Auto-start (M2).** Not affected: the scheduler starts plates during a hold as at any other time (ruling 0).
8. **Web.** A banner under the connection banner on every signed-in page; "Hold clearing…" and "Change hold" / "End hold" sit in the farm page menu for `clearing.hold`. During a hold the "Cleared" buttons stay enabled, a line near them says why prints should stay on the beds, and pressing one asks for confirmation before the clear is recorded; cancelling records nothing.

## Review Focus

1. Clearing during a hold is recorded and counts as a visit; the web asks for confirmation first, and cancelling records nothing. Confirming a check works as usual.
2. A hold with an end time stops at that time without any request (the banner goes, people are called again), and the end is announced once.
3. While a hold is active no visit reminder goes out; right after it ends one may.
4. A private chat and a group chat get the announcement in their own language and time zone.
5. Changing a hold announces a change, not a new hold.

---

### Task 1: Model and storage

**Files:** `packages/core/src/hold.ts` (+ test), `packages/core/src/farm.ts` (+ test), `packages/core/src/hooks.ts`, `packages/db/src/migrations/0012-clearing-holds.ts`, `packages/db/src/holds.ts` (+ test), `packages/db/src/database.ts`, `packages/api/src/store.ts`, `packages/api/src/permissions.ts`, `docs/schema.md`.

- `ClearingHold { id, note, setById, setBy, startedAt, endsAt }`, `holdActive(hold, now)`.
- Table `clearing_holds(id, note, set_by_id fk users set null, set_by_name, started_at, ends_at, ended_at, ended_by_name)`, a partial unique index on open holds; the migration grants `clearing.hold` to `admin`.
- `FarmStore`: `openHold`, `startHold`, `changeHold`, `endHold`. `FarmRuntime`: `hold()`, `setHold({ note, endsAt, by })`, `endHold(by)`, `expireHold()`; hook `holdChanged`.
- [x] Tests: start, change, end by hand, expire by clock (effects end at the time, the end is recorded once), reload at start, an expired hold found at start ends then. Commit `feat(core): put the farm on a clearing hold`.

### Task 2: Effects

**Files:** `packages/core/src/farm.ts`, `packages/core/src/visit.ts` (+ tests), `packages/api/src/routes/printers.ts`, `packages/api/src/routes/visit.ts` (+ tests).

- `clearPlates` records the clear during a hold (ruling 0); `POST /api/printers/plate-cleared` answers as usual.
- `nextVisits(..., { onHold })` calls nobody; `visitPlan` and the reminders route pass the hold; the plan gains `onHold`.
- [x] Tests: a clear during a hold is recorded as a visit, a check works, no reminders during a hold and one after. Commit `feat: refuse clearing and call nobody during a hold`; the refusal was dropped afterwards on the owner's correction.

### Task 3: Announcements

**Files:** `packages/core/src/{hooks,farm}.ts`, `packages/db/src/migrations/0012-clearing-holds.ts` (notification columns), `packages/db/src/notifications.ts`, `packages/api/src/{store.ts,schemas.ts}`, `packages/api/src/routes/channels.ts`, `packages/ext-telegram/src/{events-client,notifier,messages,links}.ts` (+ tests).

- The runtime adds a notification for every set, change and end, with `hold: { by, note, endsAt }`.
- The notifier sends hold notifications at once to chats with `printers.operate` or `notifications.view`, in the link's language and time zone.
- [x] Tests: each kind stored and published; private vs group language and time zone; operator without `notifications.view` gets it, a viewer without either does not. Commit `feat: announce clearing holds on every channel`.

### Task 4: API

**Files:** `packages/api/src/routes/hold.ts` (+ test), `packages/api/src/events.ts` (+ test), `packages/api/src/app.ts`, `packages/sdk/*`, `docs/api/events.md`, `docs/api/permissions.md`.

- `GET /api/hold` (`printers.view`) → `{ hold }`; `PUT /api/hold` (`clearing.hold`) sets or changes it (without `endsAt` a change keeps the current end; `endsAt: null` makes the hold open-ended); `DELETE /api/hold` (`clearing.hold`) ends it (404 without one).
- Event `{ type: 'hold', hold }` on connect and on every change, to `printers.view`; a hold change re-offers the visit.
- [x] Tests: permissions, validation (note, end time in the past), event on change. Commit `feat(api): serve the clearing hold`.

### Task 5: Web

**Files:** `packages/web/src/app/{events.ts,printers.ts,Shell.tsx,HoldBanner.tsx}`, `packages/web/src/features/farm/{FarmOverview,NeedsYou,HoldDialog,NextVisit}.tsx`, `packages/web/src/features/printer/*` (the Cleared button), `packages/web/src/features/notifications/kinds.tsx`, locales.

- Banner: "Clearing on hold until 17:00: visitors on site — set by whiskers" (without an end time: "Clearing on hold: …").
- Farm menu: "Hold clearing…" opens a dialog with the note and an optional end time; during a hold "Change hold…" and "End hold".
- "Cleared" buttons stay enabled during a hold, with a line explaining it, and confirm first; the next visit says nobody is called during the hold.
- [x] Tests: banner on every page, dialog for `clearing.hold` only, Cleared asks first and records on confirm, cancel records nothing, uk plurals. Commit `feat(web): show and set the clearing hold`.

### Task 6: Spec

- [x] Move 12.4b into the numbered spec as 4.2.15 with what was built; leave a pointer in the backlog. Commit `docs(spec): describe the clearing hold`.
