# Deterministic print-start bed mesh test: design and plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The Moonraker adapter test "judges a print-start mesh against the profiles saved before it, as
on Klipper" passes every time, on a quiet machine and under load.

**Architecture:** One test, possibly one fix in the adapter. Design and plan share this file because the
task is small (contributor agent workflow design, "What can become an issue").

**Tech Stack:** TypeScript, Vitest, the Moonraker simulator in `packages/moonraker-sim`.

**Spec:** this file. Background: the bed level check design,
`docs/superpowers/specs/2026-10-27-bed-level-check-design.md`.

**Checked against main at:** `45e011b`

## Global Constraints

- Write the failing test first. A test that only fails sometimes counts once you have a command that
  makes it fail reliably.
- No retries, no longer timeouts and no `settle()`-style fixed delays as the fix. A fixed delay is
  acceptable only if this file's Rulings explain why no explicit condition exists.
- `Date.now()` and `new Date()` are rejected in package sources (Biome plugin
  `tools/biome/no-direct-time.grit`).
- Examples use cats and cat toys. No Russian. Commits end with the `Co-Authored-By` trailer
  (`AGENTS.md`).

## What happens

The test is in `packages/adapter-moonraker/src/adapter.test.ts` (line 270 at `45e011b`).

1. The simulator starts with a saved profile `default` = `A`.
2. The test waits for the adapter to report `online`, then starts a print whose start probes a new mesh
   `MESH`. Like Klipper, the simulator saves `MESH` into `default` at once.
3. The test expects the bed mesh event to carry the profiles saved before the probe:
   `probed.savedProfiles.default` = `A` (line 285).

The adapter (`packages/adapter-moonraker/src/adapter.ts`) keeps the profiles it last read in
`#savedProfiles`. Each bed mesh event carries those as "saved before" and then stores the profiles read
for this event for the next one. At connection time, `#seedSavedProfiles` queues one read of the
profiles in the same queue as the mesh events. Reporting `online` does not wait for that read.

## Evidence

At `45e011b`, on an idle machine:

- run alone, the test passed 5 times out of 5;
- `pnpm exec vitest run packages/adapter-moonraker/src/adapter.test.ts -t "judges a print-start mesh" --repeats 4`
  failed once in five tries, and `--repeats 9` passed three times. In all, roughly one run in 35 failed;
- the failure is always at line 285: `savedProfiles.default` holds `MESH` instead of `A`.

It also failed once during a full `pnpm check`.

## Hypothesis

When the probe happens before the seeding read is answered, the read returns the profiles after
Klipper already saved `MESH` into `default`. The adapter then treats `MESH` as the profile saved before
`MESH`.

The neighbouring test "reads the saved profiles again after a reconnect" waits with `settle()` before it
probes, and has not been seen failing. That fits the hypothesis but does not prove it.

## The question this task answers

Is this only a test that probes too early, or can a real printer hit it? A real printer can start a
print with a mesh probe right after the manager connects, for example when the manager restarts during
a print start. If it can, the adapter is wrong and a mesh may be judged against itself, which hides a
real bed level change.

## Tasks

### Task 1: Reproduce on purpose

**Files:**
- Modify: `packages/moonraker-sim/src/sim.ts` only if the simulator needs a way to delay one answer
- Test: `packages/adapter-moonraker/src/adapter.test.ts`

- [ ] **Step 1:** Find a way to make the failure certain, for example by delaying the simulator's
  answer to the first `printer.objects.query` for `bed_mesh.profiles` until after the probe. Prefer a
  small, general simulator option (such as holding the answer to the next matching query until the test
  releases it) over a test-only hack in the adapter.
- [ ] **Step 2:** Write a test that uses it and fails every time against the current adapter. Run it
  10 times in a row. Expected: 10 failures, all with `savedProfiles.default` = `MESH`.
- [ ] **Step 3:** Record the result in "Rulings": confirmed, or a different cause and what it is.

### Task 2: Fix

- [ ] **Step 1:** If Task 1 confirmed the hypothesis, decide where the fix belongs and record the
  decision in "Rulings":
  - in the adapter, when a real printer can hit the race (see "The question this task answers"). The
    adapter must not judge a mesh against profiles read after that mesh was saved;
  - in the test only, when the adapter's behaviour is right and only the test probes too early. Then the
    test waits for an explicit condition (the seeding read answered), not for a delay.
  If the fix changes what the adapter reports, ask in the issue first.
- [ ] **Step 2:** Make Task 1's test pass. Keep the original test unchanged unless the ruling says it
  tested the wrong thing.
- [ ] **Step 3:** Run
  `pnpm exec vitest run packages/adapter-moonraker/src/adapter.test.ts -t "judges a print-start mesh" --repeats 49`
  Expected: 50 passes. Run it again while `pnpm test` runs in another terminal. Expected: 50 passes.
- [ ] **Step 4:** Run `pnpm check`. Expected: it passes.
- [ ] **Step 5:** Commit: `fix(adapter-moonraker): ...` for an adapter fix, or
  `test(adapter-moonraker): ...` for a test-only change.

## Review Focus

- A fix that only makes the race less likely (a longer wait, a retry) instead of removing it.
- An adapter change that delays `online` for every printer when a narrower fix exists.
- A simulator option that changes the default behaviour of other tests.
- A reconnect in the middle of the seeding read: the `#generation` checks must still drop stale reads.

## Rulings

Checked again at `d7541a1`: the test now starts at line 278 of `adapter.test.ts`; the rest of "What
happens" still holds.

**Task 1: confirmed.** `MoonrakerSim.queueStatusAfterSubscribe` applies a status change when a subscribed
client sends its next request, before that request is answered. It is off unless a test sets it. The
plan's example, holding the answer to the profiles query, would hang once a fix removes that query; this
hook works with any adapter. The new test, "judges a mesh probed right after connecting against the
profiles before it", failed 10 runs out of 10 against the old adapter, each with
`savedProfiles.default` holding `MESH`.

**Task 2: the fix is in the adapter.** A real printer can hit the race: a manager that restarts while a
print is starting connects and sees the probe within the same second, and the mesh is then judged
against itself and skipped as a saved profile (bed level design, 13.4).

The adapter now reads `bed_mesh.profiles` in the `configfile` query that `#onReady` already sends before
it subscribes. A mesh reported by the subscription always comes after that read, so the profiles cannot
hold it. A probe that lands between the read and the subscription raises no event, and the profiles
then stay one mesh behind until the next event; that mesh is compared with the older profiles, never
with itself.

- It adds no request and does not delay `online`: the seeding query is gone.
- `#savedProfiles` is set after the `#generation` check, so a read from before a reconnect is dropped.
- Subscribing to `profiles` would give the same result without a window, and was rejected: the design
  keeps them out of the subscription (bed level design, 4.1 and D9), and a test pins that.
- What the adapter reports changes only in the race, where it used to be wrong.

The original test is unchanged. `--repeats 49` passed for both tests with a load average of 30.
