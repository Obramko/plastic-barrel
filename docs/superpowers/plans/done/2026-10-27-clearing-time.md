# Clearing time Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** Clearing a printer takes a person somewhere between a shortest and a longest time (by default
15 seconds and 1.5 minutes). The farm sets the range and each person may set their own. The next visit
uses the shortest time: a person can go before the last print of a visit ends, because they clear the
printers already waiting while it finishes. The scheduler (M3) will use the longest time when it plans
the start of the next printer in a round, so it never promises a start too early.

**Architecture:** Two new settings in the key-value store, `clearMinS` and `clearMaxS`, both with a
farm value and a personal override. `nextVisits` in core takes `clearMinS` and moves the can-go and
should-go times earlier by the rule below; the API passes each viewer's effective value, as it does for
the tolerance. `clearMaxS` is stored and shown, nothing reads it yet.

**Tech Stack:** as M1.5.

**Spec:** `docs/superpowers/specs/2026-10-25-farm-manager-design.md` (backlog 12.4l, 2.1.8, 4.3.4, 9.4a),
ADR 0011.

## Global Constraints

- All earlier constraints apply (Node 24, Biome, tests first, cats in examples, AI disclosure trailer,
  `pnpm api:generate`, Lingui en + uk with correct plurals).
- Domain code reads time only from the `Clock`. No migration: settings are key-value rows.

## Rulings

Calls made without the owner, except where marked; each can be revisited.

0. **The next visit uses the shortest time, the scheduler the longest (owner).** "If 9 printers take
   at least 9 minutes to clear, the person can come 9 minutes earlier: while they clear those 9, the
   last one finishes." A faster person only starts the next plate earlier, and the next scheduler run
   replans.
1. **The rule.** The printers of a visit, in the order they become ready, are r1 ≤ r2 ≤ … ≤ rk, and c
   is the shortest clearing time. A person who arrives at T and clears them in that order, c each,
   never waits for a printer when T ≥ ri − (i − 1)·c for every i. The visit's earliest time is the
   largest of these, max over i of (ri − (i − 1)·c). The i = 1 term keeps it at or after the first
   ready time; c = 0 gives rk, today's time exactly. Coming any earlier would not end the visit sooner,
   it would only add waiting between printers.
   - `canGoAt` is that time over the visit's printers, and never earlier than now.
   - `shouldGoAt` is that time over the printers counted for the call (the idle allowance may count
     the visits after it, as today), and never earlier than the minimum interval after the last
     visit. It is not held at now: once passed it stays put, as today, so a reminder is sent once.
   - Grouping does not change: the tolerance still decides which printers make a visit.
2. **Reminders.** `dueReminder` keeps its rule. A reminder can now come while the last print of the
   visit still runs; it names the printers that already wait, as before. The Telegram extension sends
   nothing more when the last printer joins, since the should-go minute and the printers overlap.
3. **The range must hold.** Both values are whole seconds: `clearMinS` 0 to 600 (default 15),
   `clearMaxS` 0 to 1800 (default 90). A change that leaves the shortest time above the longest one is
   refused with `400 clearing_range_inverted`: for the farm, with the farm values; for a person, with
   their own values over the farm's. Only a change that touches one of the two keys is checked.
4. **A farm change can still invert a person's range.** A person sets 120 seconds as their shortest
   time, the farm later lowers its longest to 60. The farm change is not refused, since the admin
   should not be blocked by someone's preference. In the person's effective settings their own value
   stands and the farm's value moves to meet it: the longest time becomes 120 seconds as well (or the
   shortest drops to the person's longest, in the opposite case). `GET /api/settings` shows the moved
   value under `effective`, and My settings says why it differs from the farm's.
5. **The visit body** gains `clearMinS` next to `toleranceMin`, and the plan cache key includes it.

## Review Focus

1. The owner's case: 9 printers waiting, one ends in 10 minutes, shortest time 60 seconds: can go in
   1 minute.
2. With a shortest time of 0 every plan is exactly as before.
3. A reminder that comes before the last print ends is sent once, not again when that print ends.
4. A farm change that inverts a person's range is accepted, and the person sees why their value moved.

---

### Task 1: Settings

**Files:** `packages/core/src/settings.ts` (+ test), `packages/api/src/routes/settings.ts` (+ test),
`packages/api/src/errors.ts`, `docs/api/errors.md`, `packages/sdk`.

- `clearMinS`, `clearMaxS` in the registry, both scopes. `effectiveSettings` resolves an inverted range
  (ruling 4); `clearingRangeInverted(farm, user)` checks a change (ruling 3).
- [x] Tests first. Commit `feat(core): store the clearing time as a range`.

### Task 2: Next visit

**Files:** `packages/core/src/visit.ts` (+ test).

- `VisitOptions.clearMinS` (optional, 0 by default), the rule from ruling 1.
- [x] Tests: the owner's case, nothing ready yet, everything ready, printers that become ready
  in between, never before the first ready time, the interval and the allowance still bound the call,
  0 changes nothing, a reminder before the last print ends. Commit
  `feat(core): go earlier by the shortest clearing time`.

### Task 3: API and events

**Files:** `packages/api/src/routes/visit.ts` (+ test), `packages/api/src/events.ts` (+ test).

- [x] `planFor` passes `clearMinS`; `visitSettingsKey` and the body include it.
  Commit `feat(api): plan visits with each person's clearing time`.

### Task 4: Settings pages

**Files:** `packages/web/src/features/settings/*`, `packages/web/src/app/api.ts`, catalogs.

- [x] Two number fields on Farm settings and My settings, with a one-line description and an example;
  My settings explains a value moved by ruling 4. Commit `feat(web): set the clearing time range`.

### Task 5: Spec

- [x] 2.1.8 and 4.3.4 describe the range, 9.4a lists it, 12.4l leaves the backlog.
  Commit `docs: describe the clearing time range`.
