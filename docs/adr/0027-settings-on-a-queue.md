# 0027. A queue holds settings of its own

Status: Accepted · Date: 2026-12-23 · Spec: order dates design, "The setting" · Extends: 0013

## Context

An order can have several dates, and the player prints the part the nearest date lacks first. At night the
owner would rather keep the printers busy: an idle printer costs more there than the order of parts. The
same choice therefore needs a different value for the farm, for one location and for one queue.

ADR 0013 has no level for a queue. A column on the queue would hold the value, but the screen could not
say where an inherited value comes from, and the next setting of a queue would need a column of its own.

## Decision

- **A new level, `queue`, and a new scale: farm, location, queue.** The most specific value wins. A
  printer's own queue reaches the printer's location. A queue never meets a place, a printer or a model on
  one scale.
- **Permission.** Whoever may change a queue may change its settings: `queues.manage`, or `prints.start`
  for a printer's own queue. The Manual queue takes no settings, as it takes no other change.
- **Deleting a queue deletes its values**, also when it goes with its location or its printer.
- **The first setting is `groupPick`**, what a queue takes first from a group with several rows of one
  order. The Night queue the farm makes for a location starts with a value of its own, `least_idle`. The
  farm knows it by its preset, so a queue a person named "Night" inherits like any other.

## Consequences

A queue's next setting needs a definition with the scope `queue` and a control in the queue dialog. The
player reads the values of all queues the printers walk together, not queue by queue. The value of a Night
queue does not follow the farm or its location until a person sets it to inherit.
