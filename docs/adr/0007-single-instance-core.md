# 0007. One core instance per farm

Status: Accepted · Date: 2026-10-25 · Spec: 5.1.2, 5.1.3, 12.4

## Context

Printer adapters keep one WebSocket per printer, the scheduler makes decisions that must not run twice,
and hooks run in-process. Running several core instances would need printer connection ownership,
failover, cross-instance events and idempotent commands across nodes.

## Decision

The core runs as a single instance. A PostgreSQL advisory lock guards against an accidental second copy;
it is not a clustering mechanism. The design target is up to about 50 printers per instance, which sets
how much effort goes into telemetry fan-out. Horizontal scaling is in the backlog.

## Consequences

The core stays simple. A crash stops scheduling until the process restarts, while printers keep printing
on their own. Farms well beyond 50 printers will need the scaling work first.
