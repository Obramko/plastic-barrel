# Queue conditions as a tree of AND, OR and NOT: plan

Spec: `docs/superpowers/specs/2026-12-03-queue-condition-groups-design.md`. Schematic:
`docs/design/queue-condition-groups/`.

**Goal.** A queue's conditions become one root group of a tree (AND, OR, NOT, any depth). The player, the
forecast, the decision log, the API and the queue dialog read and write the tree; the migration turns every
queue into an AND group of the conditions it has, so no queue decides differently.

**Order.** Core first (tree, evaluation, legacy conversion, validation, clauses), then the player switch,
then the database and API, then the web app, then the user docs. Each task is one commit, test first.

## Calls left to the builder (made here)

- Storage: a `conditions jsonb` column on `queue`. The tree is small (at most 50 nodes) and always read with
  the queue; a table of nodes buys nothing.
- Per-node results in a decision: a `ConditionResult` tree (`{ pass, children? }` mirroring the queue's
  tree) on `PassedQueue`, stored as JSON with the decision. It replaces `ShiftMiss` as the carrier of why a
  queue was passed over; the shift details a clause needs (who is here, when) travel in the leaf result.
- Node ids: the tree in the API has no ids; the editor gives nodes client-side keys for drag and drop and
  drops them on save.

## Tasks

### 1. Core: the tree and its evaluation

Files: `packages/core/src/queue-conditions.ts` (new), `packages/core/src/player/shift.ts` (export the line
check), `packages/core/src/index.ts`.
Test first: `packages/core/src/queue-conditions.test.ts`: an AND of `days` and `here`, an OR of two AND
groups (the owner's "Weekend" on a Saturday and on a Wednesday with only Murka), NOT on a condition and on a
group, an empty tree and an empty inner group pass, an empty group with NOT fails, and every leaf kind keeps
today's meaning (`onCalendar`, `ends`, `meetsPeople`, the four shift lines).

### 2. Core: legacy fields to a tree, and validation

Files: `packages/core/src/queue-conditions.ts`.
Test first: `fromLegacy` turns `ends`, `spoolLasts`, `days`, `from`/`to` and `shift` into a root AND in the
dialog's order and drops `ends: any` and empty values; `validateConditions` refuses more than 50 nodes or
more than 8 levels (`too_many`), a window that ends before it starts (`bad_window`) and a condition without a
value (`bad_condition`).

### 3. Core: the player reads the tree

Files: `packages/core/src/queues.ts` (`Queue.conditions` replaces `ends`, `spoolLasts`, `days`, `from`,
`to`, `shift`), `player/candidates.ts` (`passes` evaluates the tree), `player/walk.ts`, `player/model.ts`
(`PassedQueue.result`), every test fixture that builds a `Queue`.
Test first: `walk.test.ts` cases for the owner's "Weekend" tree: passed over on a Wednesday with Barsik
there, taken on a Wednesday with only Murka, taken on a Saturday.

### 4. Core: sentences

Files: `packages/core/src/player/explain.ts`, `packages/core/src/queue-conditions-text.ts` (new: short form
and clauses, English; the web app has its own Lingui copy).
Test first: the passed-over sentence of the owner's example ("Weekend: Sat, Sun — it is Wednesday; Mon–Fri
and only Murka — Barsik is here too at 20:30"), at most three branches then "+N", NOT clauses, the new Days
and Window clauses ("it runs into Monday", "it would start before …"), a tree with no OR reads as today; a
start names the first passing child of the topmost OR.

### 5. Database: migration 0149

Files: `packages/db/src/migrations/0149-queue-conditions.ts`, `packages/db/src/queues.ts`, `docs/schema.md`.
Test first: migration test on three real-looking queues (days and a window; the four on-shift lines;
"Spool lasts") gives the expected trees and the old columns and the shift table are gone; preset queues of a
new location get trees.

### 6. API and SDK

Files: `packages/api/src/` queue routes, `player-input.ts`, `scheduler-request-input.ts`,
`queue-outlook.ts`, `player-forecast.ts`, `packages/sdk/openapi.json`.
Test first: route tests: `GET` returns `conditions`; `POST`/`PATCH` take the tree whole and answer 400
`too_many`, `bad_window`, `bad_condition`; the old fields are refused as unknown.

### 7. Web: the queue's line

Files: `packages/web/src/features/queues/queueText.ts`.
Test first: an AND tree without NOT reads as today (" · "); the owner's tree reads with brackets, "and",
"or", "not (…)"; people as two names and "+2".

### 8. Web: the condition editor

Files: `packages/web/src/features/queues/ConditionTree*.tsx` (new), `QueueDialog.tsx`.
Test first: component tests: add a condition and a group, switch AND/OR, NOT, remove, duplicate, up/down
in and out of groups (the spec's four rules), save refused while a condition has no value. Drag and drop with
React Aria's `useDragAndDrop` (keyboard mode). Render at 390 and 1440, style guide Review.

### 9. Web: ticks and crosses

Files: the decision log and "Next from the queues" panels.
Test first: a passed-over sentence opens to the tree with a tick or a cross per node.

### 10. Docs

`docs/user/{en,uk}/daily-work/queues.md`, stamp, retake the shots of the queue dialog and the queue line.
`pnpm i18n:extract`, `pnpm i18n:check`, `pnpm api:generate`.
