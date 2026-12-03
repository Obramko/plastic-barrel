# Plan: the queue condition "who is on shift"

Spec: `docs/superpowers/specs/2026-12-02-queue-who-is-on-shift-design.md`. Mockups:
`docs/design/queue-who-is-on-shift/`. Each task is one commit, its failing test first.

## Shape

- A queue carries `shift: { only, notOnly, someOf, noneOf }`, four lists of user ids; an empty list is off.
- A location as the player sees it carries `people`: its presence stretches with their `userId` (null for
  unnamed working hours), beside the merged `presence` windows it has now.
- `hereAt(people, readyAt)` in `packages/core/src/player/shift.ts` gives who clears a plate: the people
  whose stretch covers the moment, else the people at the start of the next stretch, and whether unnamed
  hours cover that moment.
- `shiftFailure(shift, here)` names the first line that fails, in the order of the dialog; `passes` refuses
  a plate when there is one.
- A queue passed over for this reason carries the failed line, the moment and who is there, so the log,
  the panel and the web can say it in one sentence.
- Storage: a table `queue_shift_people (queue_id, kind, user_id)`, one row per person and line, removed
  with its queue. A removed or switched-off account keeps its rows; it never has presence, so it is never
  here.

## Tasks

1. **Who is here at a moment.** `packages/core/src/player/shift.ts`, `shift.test.ts`. Failing test: "a
   plate of Luna ready at 03:00 is cleared by whoever comes first in the morning" (`hereAt` returns the
   morning's people), plus the moment covered, no presence ahead (empty), and unnamed hours.
2. **The four lines.** Same files. Failing test per line with Barsik, Murka and Sokil, the spec's
   table and the unnamed-hours rule: "Only these people: Barsik fails when Murka stays late too".
3. **The queue and the player.** `packages/core/src/queues.ts` (`shift` on `Queue`, optional),
   `player/model.ts` (`people` on `DecideLocation`), `player/candidates.ts` (`passes`), `player/fixtures.ts`.
   Failing test in `candidates.test.ts`: "Barsik's evening gives no plate while Murka is here at 20:30".
4. **The reason and the sentence.** `player/model.ts` (`PassedQueue.shift`), `player/walk.ts`,
   `player/explain.ts`. Failing test in `explain.test.ts`: "Barsik's evening: no plate is ready while only
   Barsik is here; Murka is here at 20:30." Names come from `DecideInput.personNames`.
5. **Storage.** Migration `0145-queue-shift-people.ts` (next free number at PR time) with `describeTable`,
   `packages/db/src/queues.ts` reads and writes the lists. Failing test in `packages/db/src/queues.test.ts`:
   a queue keeps Barsik in **Only these people** and loses the rows when it is removed. `pnpm docs:schema`.
6. **The player's input and the forecast.** `packages/api/src/player-input.ts` (`people`, `personNames`),
   `packages/core/src/player/forecast.ts` (each step's location keeps `people`). Failing test in the
   player-input test: a location's `people` keeps Barsik's and the unnamed stretches.
7. **The API.** `packages/api/src/routes/queues.ts`: the four lists on read and on `PATCH /api/queues/{id}`
   with the same permission as the other conditions; unknown user ids are refused. Failing route test;
   `pnpm api:generate`.
8. **The dialog.** The section **Who is on shift** after **Window**, four fixed lines with a people
   field each (chips in the person's calendar colour, **Off** while empty, "no account" greyed). Failing
   component test: picking Barsik under **Only these people** sends `shift.only` in the PATCH.
9. **The queue's line and the web's reasons.** `queueText.ts` names the filled lines after the others
   ("only Barsik", "+2" past two); the web's words for the passed-over reason. Failing tests in their
   test files. `pnpm i18n:extract`, `pnpm i18n:check`, Ukrainian from the catalog's terms.
10. **User documentation.** `docs/user/{en,uk}/daily-work/queues.md`: the four lines in the Conditions
    table, the moment and unnamed hours with the Barsik example, the dialog's section; stamp the Ukrainian
    page; retake the queue dialog shot if one shows it.
11. **Render and review.** The dialog at 390 and 1440, light and dark, the style guide's Review.

## Checks

Only the tests and typecheck of the touched packages, `nice -n 19`, one worker; `pnpm typecheck` at the
root once before the hand-over. The coordinator runs the full `pnpm check`.
