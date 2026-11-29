# Shadow mode

Built with the first scheduler, removed on 23 November 2026 by [ADR 0021](../../adr/0021-queue-player-replaces-scheduler.md).

## What it was

A third value of the scheduler switch, between on and off. In shadow the scheduler decided as if it were
on but started nothing, and the farm compared its picks with what the operators actually started, so the
owner could judge it before trusting it. The switch design is
[`2026-11-16-scheduler-switch-design.md`](../../superpowers/specs/2026-11-16-scheduler-switch-design.md).

## Why it went

The comparison showed that the scheduler chose differently from people, but not why, so it did not help
anyone trust or fix it. It went with [the first scheduler](first-scheduler.md).

## What replaced it

The farm switch has two values, Auto on and off. A migration turned `on` and `shadow` into `off`. The
queue player's decisions explain themselves, so there is nothing to compare: a person reads the sentence
on the printer page.
