# Rounds

Part of the first scheduler design (28 October 2026), replaced on 5 November 2026 by
[ADR 0017](../../adr/0017-planned-visits-replace-rounds.md).

## What it was

The scheduler's own model of when plates get cleared. A stretch of presence had a round at its start and
one at its end, and rounds in between followed the predicted print ends, no closer than a minimum
interval. Separately, the farm page had the next visit: when a person can and should go.

## Why it went

Two models answered one question with different arithmetic. A round's time was the ready time of its
first printer, a visit's time was when the person is called. A print that ended while someone was there
cost the scheduler nothing, so it had no reason to make printers finish together, and the farm page
could show a round beside a next visit at another time. The review is
[`2026-11-05-rounds-review.md`](../../superpowers/specs/2026-11-05-rounds-review.md).

## What replaced it

One model of trips to the printers, the planned visit (uk: обхід), used by the farm page, the bots and the
scheduler. The word "round" left the specs, the code and the UI.
