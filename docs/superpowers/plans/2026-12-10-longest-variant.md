# The longest variant of a row while people are here: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** the queue player lets the longest variant of a row that people clear today stand for the
row, and says so in its sentence.

**Architecture:** one helper in `choose.ts` works out which variants of each row stand; `chooseOne`
applies it to the landing candidates (rule 1) and to all candidates (rules 3 and 4), and `commonEnd`
builds its windows from the variants left standing (rule 2). Dropped variants travel as lost candidates
with two new reasons; the sentences read the clause from them.

**Tech Stack:** TypeScript, vitest, TypeBox (API schema), Lingui (web catalogs).

**Spec:** `docs/superpowers/specs/2026-12-10-longest-variant-design.md`, and {7.3d} in
`docs/superpowers/specs/2026-11-23-scheduler-rethink-design.md`.

## Global Constraints

- Cleared today: `insidePresence(readyAt) && presenceEnd !== null && readyAt <= presenceEnd`.
- Length: `endsAt - printAt`. Ties in length keep every tied variant standing; the old rules decide.
- A variant that lands in a planned visit is never dropped outside rule 1's own pool.
- New lost reasons: `shorter` and `ends_without_people`.
- Clauses: "the longest that lands in a visit" (rule 1), "the longest while people are here" (rules 2,
  3, 4); Ukrainian «найдовша з тих, що потрапляють в обхід», «найдовша, поки люди на місці»; lost
  reasons «коротша», «закінчиться без людей».
- No real names in code, tests or docs: cats and cat toys.
- Tests and typecheck only for touched packages, under `nice -n 19`; no full `pnpm check`.

## Review Focus

1. A row whose only cleared-today variant is the shortest: the longer ones drop out as
   `ends_without_people`, the short one starts (Task 1 test "15:00").
2. No presence left today (`presenceEnd` null, or every variant after it): nothing drops, decisions as
   before (Task 1 test "16:00").
3. Two variants of equal length cleared today: both stay, row order decides (Task 1 test).
4. Two rows in one group: a short row is never dropped for a long row (Task 1 test).
5. The alike shortcut of {7.6a} gives the same decisions (existing `alike.test.ts` runs in Task 2).

---

### Task 1: the standing variants and `chooseOne`

**Files:**
- Modify: `packages/core/src/player/choose.ts`
- Modify: `packages/core/src/player/model.ts` (`LostCandidate['why']`)
- Test: `packages/core/src/player/choose.test.ts`

**Interfaces:**
- Produces: `export function standing(pool: Candidate[], location: DecideLocation): { kept: Candidate[]; dropped: Map<Candidate, 'shorter' | 'ends_without_people'> }`
  in `choose.ts`; `LostCandidate['why']` gains `'shorter' | 'ends_without_people'`.
- `chooseOne` keeps its signature; its `others` list dropped variants with their reason.

Fixture times: presence 08:00 to 18:00, `Wand handles x6` 2.5 h and `Wand handles x10` 4 h in one
row, in that order; `Feather clips x24` 1.75 h in a second row.

- [ ] **Step 1: Write the failing tests** in a new `describe('the longest variant of a row while people are here (rethink spec 7.3d)')`:
  - "at 08:00 Tom takes x10, ready 12:00, over x6 first in the row": chosen `Wand handles x10`, rule
    `order`, others `[{ plateId: 'Wand handles x6', why: 'shorter' }]`.
  - "at 15:00 x10 is ready at 19:00, after people leave: x6 stays": chosen x6, others x10 with
    `ends_without_people`.
  - "at 16:00 neither is cleared today: nothing drops": chosen as today's rules choose it (x6 by order),
    others x10 `later_in_order`.
  - "a visit at 10:30 takes x6, x10 lands nowhere: the visit comes first": chosen x6, rule
    `planned_visit`, x10 `misses_visit`.
  - "visits at 10:30 and 12:15: x10 lands in the later one and wins": chosen x10, rule
    `planned_visit`, x6 `shorter`.
  - "clips in another row stay in: x10 stands for its row, clips first in the group win by order":
    row order clips then handles, chosen clips, others contain x6 `shorter` and x10 `later_in_order`.
  - "two variants of one length both stay": a row with `Wand handles x10` and `Laser mouse x2` (both
    4 h; use `plate()` to give them one part) → chosen the first in the row, nothing `shorter`.

- [ ] **Step 2: Run them, expect failures**

Run: `nice -n 19 pnpm exec vitest run packages/core/src/player/choose.test.ts`
Expected: the new tests fail (x6 chosen at 08:00, no `shorter`).

- [ ] **Step 3: Implement `standing` and use it in `chooseOne`**

`standing` groups the pool by `rowId`; in a row with a cleared-today variant it keeps the variants of
the greatest length among the cleared-today ones and drops the rest (`shorter` when cleared today,
`ends_without_people` otherwise). `chooseOne` runs `standing` on `landing` in rule 1 and on all
candidates otherwise, chooses among `kept`, and gives a dropped candidate its dropped reason in
`others`. Add the two reasons to `LostCandidate['why']`.

- [ ] **Step 4: Run the file and the player tests, expect them to pass**

Run: `nice -n 19 pnpm exec vitest run packages/core/src/player`
Expected: PASS. An older test that expected the shorter variant of one row while both are cleared
today is updated to the new rule, with a comment naming {7.3d}.

- [ ] **Step 5: Commit** `feat: the longest variant of a row stands for it while people are here`

### Task 2: rule 2 windows from the standing variants

**Files:**
- Modify: `packages/core/src/player/player.ts` (`decide`, `commonEnd`)
- Test: `packages/core/src/player/player.test.ts`

**Interfaces:**
- Consumes: `standing` from Task 1.

- [ ] **Step 1: Write the failing test** "Whiskers and Mittens free at 08:00 take x10 together, not x6"
  (Mittens `startS` 20 min, tolerance 30 min): both start `Wand handles x10`, rule `common_end`,
  `visitAt` 12:20, each `others` has x6 with `shorter`.

- [ ] **Step 2: Run it, expect a failure** (`nice -n 19 pnpm exec vitest run packages/core/src/player/player.test.ts`): both take x6.

- [ ] **Step 3: Implement** in `decide`: the sets handed to `commonEnd` hold `standing(...).kept`;
  a member's `others` lists its dropped variants with their reason and the rest as
  `not_in_common_end`.

- [ ] **Step 4: Run** `nice -n 19 pnpm exec vitest run packages/core/src/player` and expect PASS,
  `alike.test.ts` included.

- [ ] **Step 5: Commit** `feat: printers ready together compare the longest variants of their rows`

### Task 3: sentences, API, SDK and the web

**Files:**
- Modify: `packages/core/src/player/explain.ts`, test `explain.test.ts`
- Modify: `packages/api/src/scheduler-decisions.ts` (the `why` union), then `pnpm api:generate`
  (`packages/sdk/openapi.json`, `packages/sdk/src/schema.d.ts`)
- Modify: `packages/web/src/features/scheduler/decisionText.tsx`, `DecisionLogPage.tsx`, catalogs
  `packages/web/src/i18n/locales/{en,uk}/messages.po`

**Interfaces:**
- A start "dropped a variant" when one of its `others` has the chosen row's `rowId` and a reason
  `shorter` or `ends_without_people`.

- [ ] **Step 1: Write the failing tests** in `explain.test.ts`: the 08:00 case of Task 1 reads
  "Tom takes Wand handles x10 from Day: it ends at 12:00, the longest while people are here."; the
  visit case at 12:15 reads "…: it ends at 12:00, in the visit at 12:15, the longest that lands in a
  visit."; a start that dropped nothing keeps today's sentence.
- [ ] **Step 2: Run, expect failures**, then implement the clause in `why()` of `explain.ts` (for
  `order` it replaces "first in its row/group").
- [ ] **Step 3: Add the reasons** to the API schema, run `nice -n 19 pnpm api:generate`.
- [ ] **Step 4: Web**: the same clause in `useStartWhy`, the two lost reasons in
  `DecisionLogPage.tsx`; run `pnpm i18n:extract`, fill the Ukrainian strings of Global Constraints,
  run `pnpm i18n:check`.
- [ ] **Step 5: Run** `nice -n 19 pnpm exec vitest run packages/core/src/player packages/api/src/scheduler-decisions* packages/web/src/features/scheduler`
  and the typecheck of core, api, sdk and web; expect PASS.
- [ ] **Step 6: Commit** `feat: say when the longest variant of a row won`

### Task 4: user documentation

**Files:**
- Modify: `docs/user/en/daily-work/scheduler.md`, `docs/user/uk/daily-work/scheduler.md`

- [ ] **Step 1:** add to "How the player picks a plate" a paragraph and an example: while people are
  here, of a row's variants that end before they leave the longest stands for the row; a variant that
  ends in a planned visit still comes first; other rows are compared as before.
- [ ] **Step 2:** the Ukrainian page in the same words of the catalog, «ви»; run
  `pnpm docs:user --stamp docs/user/uk/daily-work/scheduler.md` and `pnpm docs:user --check`.
- [ ] **Step 3: Commit** `docs: the longest variant of a row in the scheduler pages`

### Task 5: hand over

- [ ] Run `nice -n 19 pnpm lint` on the changed files, `pnpm docs:schema --check` is not needed (no
  migration).
- [ ] Copy `.private-terms` is in place; run `node tools/private-terms/check.ts --staged` before each
  commit (the hook does it).
- [ ] Push the branch and open one pull request against `main`; check its body against
  `.private-terms` by hand; end it with the AI line.
