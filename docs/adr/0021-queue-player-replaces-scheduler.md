# 0021. A queue player replaces the scheduler, stock and batches

Status: Accepted · Date: 2026-11-23 · Spec: scheduler rethink design (`2026-11-23-scheduler-rethink-design.md`)

## Context

The scheduler of the 28 October design ranked every plate against every printer with costs for idle
time, visits, spool swaps, hassle, free hours and deadlines, reserved plates ahead and compared itself
with the operators in shadow mode. When the farm ran it on 16 and 17 November, the owner disliked its
starts and could not find out why it made them; neither could the agent that built it. The farm switched
it off on 19 November and has laid out its plates by hand since.

Stock and batches (M2a 2.6 to 2.8, 3.1 to 3.9) fed that scheduler. On the live farm their 846 stock
movements hold one manual correction; everything else the system wrote for itself. The queues of M2c
grouped orders for the scheduler and held one queue for all printers.

## Decision

- The old scheduler goes, with its shadow mode, reservations, person picks, spool swap planning, hassle,
  free hours, deadline warnings and its decision log. Stock, batches and the M2c queues go too.
- A person lays out what to print in ordered queues on locations and printers. Each queue carries
  conditions on when its prints may end; each row holds plate variants, a target in parts and a colour
  rule. Every location and printer has a Manual queue that cannot be deleted.
- A scheduler is a pure function behind one interface: a snapshot of the farm in, decisions with reasons
  out. The first one is the player: it takes the first open queue, the first group with a fitting
  candidate, and among the candidates the one that best lines up ends with planned visits. Other
  schedulers may follow, in the server or, later, outside it through the API with the same contract.
- Every decision explains itself in one sentence. A decision that cannot be explained that way counts as
  a failure.
- Planned visits, presence, notification recipients, print blocks, print times, the runout advice, the
  shift-end question, the bed check and the power budget are not the scheduler. They stay and move out
  of `core/src/scheduler/`.
- Order progress comes from the runs of the order's rows. Data of what goes is deleted; the farm's
  backup keeps it.

This supersedes the scheduler design of 28 October 2026 except where the new design keeps a part of it,
M2a sections 2.7, 2.8 and 3.1 to 3.9 on stock and batches, the M2c queues design, and the scheduler
switch design as far as it names shadow mode. ADR 0017 stays: planned visits are the one model of trips
to the printers, and the player uses them.

## Consequences

The farm loses automatic choices it never trusted, and gains automatic starts it can predict from the
list on the screen. A person does the planning the old scheduler tried to do. Conditions and queues
let them say "long plates at night" without a rule built into the code.

The work lands in stages: carve out what stays, remove the old scheduler, remove stock and batches,
build queues and rows, build the player, then time bars. Until the player lands, the farm runs with the
switch off and starts by hand, as it does now. Each stage that drops data is checked on a copy of the
live database first.

Without stock, spare parts a plate makes beyond a row's target count nowhere except as a cover for
later rejects of that row.
