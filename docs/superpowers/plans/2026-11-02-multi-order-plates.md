# Plates for Several Orders Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let one plate serve several orders in the M3 engine: a candidate hands its parts out to
every order that needs them, its print lowers the demand of each, and it ranks by the owner's two
rules (scheduler spec 9.5 to 9.8).

**Architecture:** Candidates stop being (order, plate) pairs. `candidatesFor` lists each plate that
fits the printer once, with an `Allocation`: the plate's parts handed out count by count over the
orders, printer-queue orders first. The order that comes first in it, the lead order, gives the
candidate its rank; `onlyAtRisk` lifts a plate whose every part goes to orders at risk. `consume`,
`surplus`, reservations, the lookahead, the deadline replay and the explanations read the allocation
instead of one order. Pure core, no database or API change.

**Tech Stack:** TypeScript on Node 24, vitest.

**Spec:** `docs/superpowers/specs/2026-10-28-scheduler-design.md` sections 6.2, 6.7, 6.8 and 9.2 to
9.8 (called "the spec"; bare numbers below are its sections). Braced numbers such as {4.3.18} are the
main design, `docs/superpowers/specs/2026-10-25-farm-manager-design.md`.

**Where `main` stands (2 November 2026):** M3 phases 0 to 6 are built: the engine in
`packages/core/src/scheduler/`. M2a is planned, not built. This plan builds on the engine as it is,
with `SchedulerOrder.remaining` and `Demand = Map<string, Record<string, number>>`; the M2a plan's
Task 14 later moves both to per-part demand with colour and adds colour to `allocate` (M2a plan R28).
It may run any time before that task.

## Global Constraints

- Node 24 (`nvm use`); `pnpm check:changed` while working, `pnpm check` once before handing over; one
  logical change per commit in the format of `CONTRIBUTING.md`, header at most 72 characters, body
  lines at most 100, last line `Co-Authored-By: Claude <noreply@anthropic.com>`.
- Write the failing test first. Domain code reads no system time (the Biome plugin rejects
  `Date.now()` and `new Date()`); tests use fixed dates.
- Allocation order (9.5): orders from the printer's queues first, then every other order; within each
  group orders at risk first, then queue priority, then order priority (1 is highest), then the order's
  age. `SchedulerInput.orders` comes oldest first, so a stable sort gives age; a queue missing from
  the input ranks last.
- An order takes at most its remaining demand of a part. What no order takes is surplus.
- A plate is a candidate only when an order of the printer's queues gets a part (9.5). Orders outside
  those queues take parts but never set a rank.
- Ranking (6.2): `deadlineAtRisk`, then `onlyAtRisk`, then queue priority, order priority, cost,
  same-part round, surplus, plate id, order id. A lower-ranked plate replaces a higher one only by
  saving N, and nothing without an order at risk replaces a plate with one (6.7).
- Examples use the cat wand toy (handle, feather clip A, feather clip B), the scratching post (base,
  pole), printers Luna, Mittens, Tiger and Socks. No real products, people or places.

## Review Focus

1. In a variant of the fixture, Luna serves "Wands" (priority 2); the cat wand order there and an
   order in "Kits" (priority 1, printed elsewhere) both need handles. Expected: the "Wands" order gets the handle first, because
   printer-queue orders come first; the "Kits" order gets only what is left. Pinned in Task 1
   (`printer-queue orders take parts before a higher-priority order elsewhere`).
2. Luna holds a locked reservation for "handle + post base" serving the cat wands and the scratching
   posts; Tiger, which serves only "Posts", chooses in the same run. Expected: the base is already
   consumed, so Tiger does not print it again. Pinned in Task 2 (`a reservation consumes every order
   in its allocation`).
3. A plate yields only a part that an order outside the printer's queues needs. Expected: no candidate
   and, when nothing else fits, the wait reason stays `no_matching_plate` or `no_demand` as today.
   Pinned in Task 1 (`a plate that serves only orders outside the printer's queues is no candidate`).
4. The cat wands are at risk with two handles left, and "Wand handles x4" yields four. Expected: it is
   still `onlyAtRisk`; surplus counts do not spoil it (9.7). Pinned in Task 1.
5. Two orders are at risk and a plate serves exactly those two. Expected: `onlyAtRisk` is true and it
   ranks with the dedicated plates. Pinned in Task 1.

---

## File structure

```
packages/core/src/scheduler/
  model.ts         OrderShare, Allocation; Option.allocation and .onlyAtRisk; the reserved state's allocation
  candidates.ts    allocate, Candidate.allocation and .onlyAtRisk, consume and surplus over an allocation, candidatesFor per plate
  decide.ts        ranking keys, reservations and lookahead through the allocation
  forecast.ts      the deadline replay credits every order in the allocation
  explain.ts       a label that names every order a plate serves
  fixtures/        a "handle + post base" fixture (Task 1), reused by Tasks 2 and 3
```

---

### Task 1: Allocation and candidates

**Files:**
- Modify: `packages/core/src/scheduler/model.ts`, `candidates.ts`, `candidates.test.ts`
- Create: `packages/core/src/scheduler/fixtures/kit-plates.ts`

**Interfaces:**
- Produces in `model.ts`:
  ```ts
  /** The parts of one plate that go to one order (scheduler spec 9.5). */
  export interface OrderShare { orderId: string; parts: Record<string, number> }
  /** Who gets a plate's parts, in allocation order; only orders that get at least one part. */
  export type Allocation = OrderShare[];
  ```
- Produces in `candidates.ts`:
  ```ts
  export interface Candidate {
    plate: SchedulerPlate;
    /** The lead order: the first in the allocation, always from the printer's queues. */
    order: SchedulerOrder;
    queue: SchedulerQueue;
    allocation: Allocation;
    deadlineAtRisk: boolean;   // the lead order is at risk
    onlyAtRisk: boolean;       // every part type goes to orders at risk and to no other order (9.7)
  }
  export function allocate(printer: SchedulerPrinter, plate: SchedulerPlate, input: Pick<SchedulerInput, 'orders' | 'queues'>, demand: Demand, atRisk: Set<string>): Allocation;
  export function consume(demand: Demand, allocation: Allocation): Demand;
  export function surplus(plate: SchedulerPlate, allocation: Allocation): number;
  // candidatesFor keeps its signature and returns at most one candidate per plate.
  ```
  `needs` goes; nothing outside `candidates.ts` uses it.
- Produces `fixtures/kit-plates.ts`: queues "Wands" (priority 1) and "Posts" (priority 2); orders
  "Cat wands" (Wands, priority 1, remaining handle 2, clip A 2) and "Scratching posts" (Posts,
  priority 1, remaining base 1); plates "Wand handles x4" (handle 4), "Handle + post base" (handle 1,
  base 1), "Clips A x6" (clip A 6), "Post bases x2" (base 2); Luna serving Wands, Tiger serving Posts,
  both on the same profile and spool.

- [ ] **Step 1: Write the failing tests** in `candidates.test.ts`, on the fixture:
  - `a handle and post base plate gives the handle to the cat wands and the base to the scratching
    posts`: `allocate(luna, handlePlusBase, …)` equals `[{ orderId: 'cat-wands', parts: { handle: 1 }
    }, { orderId: 'scratching-posts', parts: { base: 1 } }]`;
  - `six A clips split between two orders`: with a second "Wands" order "Cat wand kit" needing clip A 4,
    `allocate` of "Clips A x6" gives `{ clipA: 2 }` to "Cat wands" and `{ clipA: 4 }` to "Cat wand kit";
  - `printer-queue orders take parts before a higher-priority order elsewhere` (Review Focus 1);
  - `orders at risk take parts first within a group`;
  - `a plate that serves only orders outside the printer's queues is no candidate` (Review Focus 3):
    `candidatesFor(luna, …)` has no "Post bases x2";
  - `a plate appears once even when two orders need it`;
  - `the lead order is the first in the allocation`, and its queue is the candidate's queue;
  - `onlyAtRisk holds when every part goes to orders at risk`: cat wands at risk, "Wand handles x4"
    true (Review Focus 4: four handles with two left), "Handle + post base" false;
  - `onlyAtRisk holds for a plate that serves two orders at risk` (Review Focus 5);
  - `consume subtracts every share and never goes below zero`;
  - `surplus is what the allocation leaves to no order`: "Wand handles x4" with two left gives 2.
  Existing tests that counted (order, plate) pairs now count plates; change their expectations only
  where one plate served two orders.
- [ ] **Step 2: Run** `pnpm exec vitest run packages/core/src/scheduler/candidates.test.ts`; expected
  FAIL.
- [ ] **Step 3: Implement** `allocate`: sort `input.orders` stably by the key of Global Constraints,
  then walk the plate's yields part by part, giving each order `min(left, remaining)`; drop orders
  that got nothing. `candidatesFor` keeps its `allowed` and `atRisk` options; for each plate that
  `fits` and passes `allowed`, it allocates and skips the plate unless the first share's order is in
  `printer.queueIds` with a queue in the input.
- [ ] **Step 4: Keep `decide.ts` compiling.** Change its call sites mechanically: `option` and the
  choice pass `candidate.allocation` to `consume` and `surplus`; a reservation passes
  `[{ orderId: state.orderId, parts: plate.yields }]` until Task 2 gives it an allocation.
- [ ] **Step 5: Run** every scheduler test (`pnpm exec vitest run packages/core/src/scheduler`) and
  `pnpm --filter @plastic-barrel/core typecheck`; expected PASS.
- [ ] **Step 6: Commit** `feat(core): allocate a plate's parts across orders`.

### Task 2: Ranking, reservations and the lookahead

**Files:**
- Modify: `packages/core/src/scheduler/model.ts`, `decide.ts`, `decide.test.ts`

**Interfaces:**
- Consumes: Task 1 (`Allocation`, `Candidate`, `allocate`, `consume`, `surplus`).
- Produces in `model.ts`: `Option` gains `allocation: Allocation` and `onlyAtRisk: boolean`;
  `Option.orderId`, `queuePriority` and `orderPriority` are the lead order's, and `surplus` is
  `surplus(plate, allocation)`. The `reserved` printer state gains `allocation: Allocation`; its
  `orderId` stays as the lead order (the M3 plan's reservations table stores both).
- `decide` consumes a locked reservation with `consume(demand, state.allocation)` and a choice with
  `consume(demand, chosen.allocation)`; the lookahead's follow-up sees
  `consume(demand, candidate.allocation)`. A reservation whose `allocation` is empty consumes nothing.

- [ ] **Step 1: Write the failing tests** in `decide.test.ts`, on the fixture of Task 1 with rounds
  from the existing helpers:
  - `a combined plate ranks by the highest priority it serves`: with equal cost, "Handle + post base"
    and "Wand handles x4" are both priority 1.1 on Luna and the surplus tie-break picks "Handle + post
    base" when one handle is left;
  - `a plate only for orders at risk ranks above a combined plate`: cat wands at risk, equal cost,
    Luna gets "Wand handles x4" with rule `deadline`;
  - `a combined plate at risk replaces it only by saving N`: "Wand handles x4" ends 23:15 and idles to
    08:00, "Handle + post base" ends 22:40 and is cleared at 23:00; with N 2 h Luna prints the combined
    plate with rule `idle_swap` and passes over handles x4 as `swapped_out`; with N 10 h it prints
    handles x4 (spec 9.7);
  - `nothing without an order at risk replaces a plate with one`: a cheaper "Clips A x6" for an
    on-time order never beats an at-risk plate;
  - `a reservation consumes every order in its allocation` (Review Focus 2): Luna's locked reservation
    of "Handle + post base", Tiger in the same run gets no "Post bases x2" and waits `no_demand`;
  - `a choice consumes every order before the next printer chooses`: Luna then Tiger in one run, the
    base is printed once;
  - `the worked example still gives the table of spec 10.6` (existing test, unchanged).
- [ ] **Step 2: Run** `pnpm exec vitest run packages/core/src/scheduler/decide.test.ts`; expected FAIL.
- [ ] **Step 3: Implement.** `compareOptions` puts `Number(b.onlyAtRisk) - Number(a.onlyAtRisk)` right
  after `deadlineAtRisk`; `samePriority` also compares `onlyAtRisk`, so `onlyAtRisk` is a priority step
  that N has to pay for. `stepByStep` and `cheapestSaving` keep their `deadlineAtRisk` guard. Matching
  a reservation to an option keeps comparing `plateId` and `orderId`.
- [ ] **Step 4: Run** every scheduler test (`pnpm exec vitest run packages/core/src/scheduler`) and
  the core typecheck; expected PASS.
- [ ] **Step 5: Commit** `feat(core): rank plates that serve several orders`.

### Task 3: Deadline replay and explanations

**Files:**
- Modify: `packages/core/src/scheduler/forecast.ts`, `explain.ts`, `deadline-forecast.test.ts`,
  `explain.test.ts`

**Interfaces:**
- Consumes: Task 2 (`Option.allocation`).
- `forecast.ts`: the replay subtracts each share from that order's remaining and moves each served
  order's last part to the plate's end, instead of crediting `chosen.orderId` with the whole plate.
- `explain.ts`: the label of an option with one share is unchanged; with several it names each
  served order with its priority, lead order first, for example `Handle + post base (Cat wands,
  priority 1.1; Scratching posts, priority 2.1)`, with `, deadline at risk` after an order at risk.
  The part counts reach the web app and the bots through `chosen.allocation` (spec 11.1); the core
  text has no part names.

- [ ] **Step 1: Write the failing tests:** `a combined plate brings both orders closer to done in the
  replay` (the scratching posts land at the end of Luna's "Handle + post base", not later on Tiger),
  `an order served only by combined plates is not flagged when they finish it in time`, and in
  `explain.test.ts` `a plate for two orders names both, lead first` and `an order at risk is marked in
  a combined label`.
- [ ] **Step 2: Run** the two test files; expected FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** every scheduler test, then `pnpm check`; expected PASS.
- [ ] **Step 5: Commit** `feat(core): replay and explain plates for several orders`.

---

## Self-review notes

- Spec coverage: 9.5 → Task 1 (allocation order, split parts, printer-queue rule, surplus), Task 2
  (reservations, consume per choice); 9.6 → Task 2; 9.7 and 6.7 → Tasks 1 (`onlyAtRisk`) and 2
  (ranking, N); 6.8 → Task 3; 9.2 and 9.3 → Tasks 1 and 2; 9.8 and 11.2 → Task 3. Colour in the
  allocation (9.5 item 3) is the M2a plan's Task 14; the dispatch job's turn from orders into batches
  is M2b 11.1 and the M3 plan's Task 7.4.
- Names used across tasks: `OrderShare`, `Allocation`, `allocate`, `consume`, `surplus`,
  `Candidate.allocation`, `Candidate.onlyAtRisk`, `Option.allocation`, `Option.onlyAtRisk`, the
  `reserved` state's `allocation`. The M2a plan's `AllocationLine` lives in `production/` and names
  batch lines; it is a different type.
