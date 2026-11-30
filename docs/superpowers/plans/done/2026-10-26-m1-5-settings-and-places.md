# M1.5 Settings, places and web v3 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Everything that is not infrastructure is configured from the UI, with farm defaults and personal overrides; printers stand in named places (racks, tables, the floor); the web UI moves to v3 following the live review.

**Architecture:** Settings are a typed registry in core with two storage layers (farm, per user) and an API that returns farm, personal and effective values. Places are a new table; a printer has a place and a cell. The next visit is computed per person with their tolerance and minimum interval. The web app gets a settings area, a setup area with an edit mode, and the v3 farm and printer pages.

**Tech Stack:** as M1.4.

**Spec:** `docs/superpowers/specs/2026-10-25-farm-manager-design.md` (2.1.8, 3.1a, 3.2, 4.8.4a, 5.1.7, 9.4, 9.4a), ADR 0011, ADR 0006, ADR 0010. UI review: `.local-data/ui-review/review.md` and `owner-notes.md` (local).

## Global Constraints

- All earlier constraints apply (Node 24, exact versions, Biome, TS 7 `erasableSyntaxOnly`, tests first, cats in examples, AI disclosure trailer, `describeTable` for every new table and column, `pnpm docs:schema`, `pnpm api:generate`, Lingui en + uk).
- Environment variables only for infrastructure and first start (spec 9.4). `PB_VISIT_TOLERANCE_MIN` (api) and `PB_TELEGRAM_GROUP_S` (ext-telegram) are removed; their values come from settings.
- Every setting has a default in code, so a fresh database works without setup.
- Per-person results use that person's effective settings; an API token acts with its owner's settings.

## Review Focus

1. A user clears an override: the effective value falls back to the farm value at once, everywhere (visit, language).
2. The minimum interval delays a visit past a waiting printer (owner's rule), but a farm with no recorded visit is not blocked.
3. Moving a printer into an occupied cell, or shrinking a place under its printers, is refused with a clear error.
4. Existing printers with an old rack position survive the migration in the same visual spot.
5. A group chat and a private chat linked by the same user get different languages.

---

### Task 1: Settings registry, storage and API

**Files:** `packages/core/src/settings.ts` (+ test), `packages/db/src/migrations/0004-settings.ts`, `packages/db/src/settings.ts` (+ test), `packages/api/src/routes/settings.ts` (+ test), `packages/api/src/permissions.ts`, `docs/api/permissions.md`, remove `PB_VISIT_TOLERANCE_MIN` from `packages/api/src/config.ts` and docs.

- Registry: `SETTINGS` with `language` (`en`|`uk`, default `en`, farm+user), `timeZone` (IANA name, validated by formatting with `Intl.DateTimeFormat` so aliases such as `Asia/Kolkata` pass, default `UTC`, farm+user), `visitToleranceMin` (0-240, default 20, farm+user), `visitIntervalMin` (0-720, default 0, farm+user), `telegramGroupS` (0-600, default 30, farm only). `effectiveSettings(farm, user)`.
- Tables `farm_settings(key pk, value jsonb, updated_at)` and `user_settings(user_id fk cascade, key, value jsonb, pk(user_id,key))`. Unknown or invalid stored values fall back to defaults. The migration grants `settings.manage` to `admin`.
- `GET /api/settings` (authenticated) → `{ farm, mine, effective }`; `PUT /api/settings/farm` (`settings.manage`) and `PUT /api/settings/mine` (authenticated, user-scope keys only) take partial objects; `null` in `mine` clears an override. The visit route reads tolerance from settings instead of config.
- [ ] Tests: defaults on an empty database; override and clear; farm-only key refused in `mine`; invalid values 400; `settings.manage` required for farm. Commit `feat: store settings with farm defaults and personal overrides`.

### Task 2: Per-person visit with a minimum interval

**Files:** `packages/core/src/visit.ts` (+ test), `packages/core/src/farm.ts` (+ test), `packages/db/src/system.ts`, `packages/api/src/routes/visit.ts`, `packages/api/src/events.ts` (+ tests), `docs/api/events.md`.

- `nextVisits(views, now, { toleranceS, intervalS, lastVisitAt })`: the earliest allowed time `E = lastVisitAt + intervalS` (no limit without a last visit). First visit: window from the first ready time to `max(firstReady + tolerance, E)`; `at = max(last ready in group, E, now)`. Each following visit uses `E = previous at + intervalS`.
- `FarmRuntime` records the last visit (the clock time of a confirmed check) in `system_state` (`last_visit_at`) and exposes it.
- `GET /api/visit` and the `visit` event use the viewer's effective tolerance and interval; the event stream computes per client (cache by settings) and re-sends when that client's settings change.
- [ ] Tests: the owner's example (interval 60: a check at 14:00, Luna ready 14:10, Mittens 14:40 → visit at 15:00 with both); no last visit → no delay; per-user results differ; settings change re-sends. Commit `feat: plan the next visit with each person's tolerance and interval`.

### Task 3: Places

**Files:** `packages/db/src/migrations/0005-places.ts`, `packages/db/src/places.ts` (+ test), `packages/db/src/printers.ts`, `packages/api/src/routes/places.ts` (+ test), `packages/api/src/routes/printers.ts`, `packages/api/src/schemas.ts`, `packages/core/src/hooks.ts`/`farm.ts` (`PrinterView.place`).

- Table `places(id uuid pk, name, kind rack|table|floor, rows 1-20, columns 1-20, sort int, created_at)`; printers get `place_id` (fk, set null), `place_row`, `place_column`, unique per place and cell; the migration moves `grid_x/grid_y` into one place "Rack" (kind rack, size from the largest position) and drops the old columns.
- `PrinterView.place: { id, name, row, column } | null` replaces `grid`. `GET /api/places` (`printers.view`), `POST/PATCH/DELETE /api/places/{id}` (`printers.manage`); printer create/update take `placement: { placeId, row, column } | null`. Refuse occupied cells (409) and resizing a place under its printers (400); deleting a place unplaces its printers.
- The web app keeps compiling: adapt it minimally to `place` (render places as the current shelf did); the real UI comes in Task 5.
- [ ] Tests: migration of old positions; occupied cell; shrinking refused; delete unplaces. Commit `feat: put printers in named places`.

### Task 4: Telegram reads settings and picks a language per chat kind

**Files:** `packages/db/src/migrations/0006-channel-chat-kind.ts`, `packages/db/src/channels.ts`, `packages/api/src/routes/channels.ts`, `packages/ext-telegram/src/{bot,notifier,links,config,main}.ts` (+ tests), `CONTRIBUTING.md`.

- Links store `chat_kind` (`private`|`group`) from the redeem body; `GET /api/channel-links` returns each link's `language` by the rule (private: the user's effective language; group: the farm language). The bot sends `chatKind` on `/link`; the notifier uses the link's `language`; the group window comes from `GET /api/settings` (`telegramGroupS`, re-read with the links), and `PB_TELEGRAM_GROUP_S` is removed.
- [ ] Tests: private vs group language; group window from settings. Commit `feat(ext-telegram): follow settings for language and grouping`.

### Task 5: Web v3

From the live UI review (`.local-data/ui-review/review.md`, sections "Findings" and "Direction for v3"; the owner's complaints in `owner-notes.md` come first). Follow the review's tokens, typography and density rules; build our own components on React Aria; never copy Better Design kit code. Each sub-task is one commit, tests first.

- **5a Foundation.** Tokens v3: fewer surfaces (page ground, one raised surface, hairline rules; no panel inside a panel), `control-edge` at least 3:1, greys warmed towards brass, status colour only on icon and label, brass only for the primary action, focus and the current nav item, five type steps in rem, Geist Mono only for changing numbers and file names, nothing under 12 px. Components: `Section` (heading + rule), `StatusMark`, `Alert` (info, warning, error), `SegmentedControl`, `ProgressBar` with an overrun state, `ConfirmDialog` (replaces the copies), `Button` with `size` and a pending spinner.
- **5b Farm page.** Top zone: one "Needs you" list sorted by urgency (needs a check, error, finished/plate, paused, past estimate), each row the printer, the reason and its one action, then one quiet line "Next: Mittens at 14:20, Whiskers at 14:35" from the server's visit. It replaces the next-visit card, the waiting panel and the printing list. "Waiting" is only what the server says (`waitingSince`); a print past its estimate (`endsAt` in the past while printing) is its own reason, "past estimate by N min" (review C1). Places zone after a full-width rule: one block per place drawn by kind (rack as stacked levels, table as a top-down square of cells, floor as one cell), row labels only with more than one row, compact two-line tiles of fixed height, then "Unplaced" without buttons. No setup controls on this page except a quiet "Edit farm" menu entry. Phone: the attention list is the first screen; places collapse with a count ("Central table · 4 printers, 1 needs you").
- **5c Edit mode and printer settings.** "Edit farm": add, rename, resize and delete places; add a printer; move printers between cells (drag on desktop, pick a cell on the phone). A printer settings page holds the name, tags, Moonraker address, API key, connection state, capabilities and delete.
- **5d Printer page.** Header: name, state, place, mode switch. Main: the current print (large progress, end time or "past estimate by N min", file, print time against estimate), heaters, recent events; a one-line camera stub; a "Printer settings" link.
- **5e Settings.** Sidebar: Farm, Notifications; a "Setup" group with Printers and places, Access, Farm settings (`settings.manage`); the account at the bottom. "Farm settings": language, time zone, visit tolerance and minimum interval, Telegram grouping window. "My settings" (the account page): language, time zone, my tolerance and interval with "use the farm's value" (clears the override) and the farm value shown, then Telegram links and tokens. Times in the UI use my effective time zone.
- **5f Notifications.** Rows link to the printer, state the reason, collapse repeats; opening the page marks what it shows as read.
- [ ] For each: tests (behaviour, permissions, phone layout, uk plurals), `pnpm check`, commit `feat(web): …`. After 5f: run the app and walk every screen at desktop and 390 px in both languages.
