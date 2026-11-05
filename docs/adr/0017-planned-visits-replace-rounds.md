# 0017. Planned visits replace the scheduler's rounds

Status: Proposed · Date: 2026-11-05 · Spec: 2.1.8, 3.12, 4.3.4, 4.3.12; scheduler design section 4; rounds review

## Context

The scheduler design of 28 October 2026 gave the scheduler its own model of when plates get cleared, the
round: a merged stretch of presence has a round at its start and one at its end, and rounds between them
follow the predicted finishes no closer than the minimum interval (scheduler design 4.3 to 4.7, owner's
answers SQ12 and D2, plan hole H24). The main spec already had the next visit (2.1.8): when a person can
go and when they should go, from the same ready times, the same tolerance and the same interval.

The two answered one question with different arithmetic. A round's time was the ready time of its first
printer; a visit's time was when the person is called, once the last printer of the group is ready. A
print that ended while someone was there cost the scheduler nothing, because its own finish opened its
round, so the engine had no reason to make printers finish together. Rounds existed at the start and the
end of every stretch and at the last visit plus the interval, whether or not anything needed a person,
and the farm page showed such a round beside a next visit that said another time. The review
`docs/superpowers/specs/2026-11-05-rounds-review.md` has the details and the owner's decisions.

## Decision

- There is one model of trips to the printers, the planned visit (uk: обхід). It serves the scheduler's
  idle cost, the farm page and the bots. The word "round" and the Ukrainian «раунд» leave the specs, the
  code and the UI.
- A visit exists only when something is ready. It opens at the first ready time not yet taken, or at the
  start of the presence window when that time lies before it, and takes every ready time within the
  tolerance after its opening inside the same window. Its time is when the person is called, as 2.1.8
  computes it, never before the last visit or the planned visit before it plus the minimum interval. The
  k-th printer of a visit is cleared its place in the walk after that time.
- The start and the end of a presence window are boundaries. A print ready after the last visit a window
  can hold waits for the first visit of the next window. No visit is made for a boundary or for the
  interval.
- The scheduler counts the first printer of a group as idle until the visit's time. It plans with an idle
  allowance of 0; planning around a person's allowance is backlog, to be tried on the farm's history.
- The next visit knows the presence windows and warns when a print becomes ready shortly after the farm
  empties, with what staying would save. It never drops a printer or moves the time for that.
- The farm page shows one "Next visit" card per location, with the values of the people on shift and a
  one-line note when the viewer's own values would call them at another time. The bot keeps two messages
  over this one plan: the announcement of planned visits, edited in place, and the call at the should-go
  time.

This supersedes scheduler design 4.3 to 4.5 and 4.12, the answer to SQ12 as far as it names rounds, D2
as far as the two settings had two meanings, and plan hole H24.

## Consequences

The scheduler's cost pulls toward prints that finish together, which operators did by hand before. The
numbers of the design's worked example (section 10) do not change, since every clear time there falls at
a window boundary.

One planner serves the next visit, the reminders, the announcements and the engine, so a change to the
grouping rules reaches all of them. The engine's cost model changes in `decide.ts`, which the fixture
tests and the simulation guard.

Phase 3 of the M3 plan, already built, is replaced by a plan of its own before Phase 7 is built; the core
planner does not depend on M2b. `GET /api/rounds`, the `rounds` stream message, the round card and the
bot's round announcer are rebuilt around planned visits.
