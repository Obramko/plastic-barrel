# 0020. One message per visit, called before its last printer is ready

Status: Proposed · Date: 2026-11-13 · Spec: 2.1.8, 4.8.5, 4.8.6, 4.8.10; notifications design sections 5 and 6

## Context

ADR 0017 made the planned visit the one model of trips to the printers and left the bot two messages over
it: the announcement of planned visits, edited in place, and the call at the should-go time. Beside them
the bot kept sending a "print finished" line for every printer (4.8.5).

Four days of one farm's records showed how that reads in a chat. People cleared plates in 43 visits of
about five printers; one visit could ring four times. With the grouping window at its maximum, 38 % of
the "print finished" lines never arrived, because the plate was cleared first, and the rest came ten
minutes late. The call waited for the last printer of the visit, while most of its printers already
stood ready. The one message that led to action was the call with "I'm going".

## Decision

- A channel sends one message per visit and chat. It passes through states: planned, time to go, someone
  is on the way, postponed, done. Only "time to go" rings. It replaces the "print finished" lines, the
  announcement and the reminder in channels.
- The call no longer waits for the visit's last printer. It goes out once a first group of the visit's
  printers is ready and no other becomes ready within a few minutes. When another printer of the plan
  follows soon, the message shows that time and lets the person postpone to it.
- People on site are called in turn: first whoever already made a visit today, the others when nobody
  answered.
- The planner of ADR 0017 does not change. The visit, its printers and its should-go time are computed
  as before; the call is derived from that plan. The scheduler's idle cost still counts a group's first
  printer as idle until the planned visit's time.

This replaces the last sentence of the farm-page point of ADR 0017, "The bot keeps two messages over
this one plan". Everything else in ADR 0017 stands.

## Consequences

A phone rings once per visit. A person who wants every finish in their chat switches it on for
themselves.

The call and the planned time can now differ: people may clear a group before the time the engine
planned with. The engine then plans with more idle time than the farm has. Whether it should plan with
the earlier call is left to the farm's history, as the idle allowance was.

A postponed visit is one more answer the farm has to keep, beside "I'm going": one per location, kept
across a restart.
